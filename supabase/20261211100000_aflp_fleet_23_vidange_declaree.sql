-- AFLP FLEET 23 — « Déclarer une vidange faite » depuis le terrain (décision du BM du 11/12/2026).
--
-- Constat : le formulaire terrain « Demande d'entretien » ne savait qu'ouvrir une DEMANDE ;
-- un agent qui venait de faire sa vidange l'utilisait, lisait « synchronisé » et croyait la
-- vidange enregistrée. L'échéance restait donc dépassée.
--
-- Ce lot ajoute une seule RPC, public.moto_vidange_declarer_faite, et l'ajoute au lot de
-- synchronisation hors ligne. Aucune table nouvelle, aucune donnée existante modifiée :
--   · un dossier moto_maintenances NEUF, type VIDANGE, statut TERMINEE (date, compteur,
--     photo du compteur dans constat_path, termine_par = l'agent) ;
--   · un travail moto_maintenance_travaux VIDANGE au statut REALISE ;
--   · le relevé kilométrique au jour déclaré (private.moto_enregistrer_km, qui refuse un
--     compteur incohérent avec les relevés antérieurs ou postérieurs).
-- L'échéance ne bouge qu'après le contrôle d'une AUTRE personne (BM, ABM, chef de zone,
-- logistique) par le circuit existant « Contrôler les travaux » (moto_maintenance_controler),
-- exactement comme pour un dossier terminé par le garage. Les demandes déjà ouvertes ne sont
-- pas touchées.
--
-- Idempotente : create or replace ; le remplacement dans moto_sync_batch n'est fait que si
-- le cas VIDANGE_FAITE n'y est pas encore. Rollback : 20261211100100_aflp_fleet_23_rollback.sql

create or replace function public.moto_vidange_declarer_faite(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_client uuid := private.moto_uuid(p, 'client_op_id');
  v_prev jsonb;
  v_moto uuid := private.moto_uuid(p, 'moto_id');
  v_km numeric := private.moto_num(p, 'compteur_km');
  v_photo text := nullif(btrim(coalesce(p ->> 'photo_compteur_path', '')), '');
  v_date date;
  v_obs text := nullif(btrim(coalesce(p ->> 'observations', '')), '');
  v_at timestamptz;
  v_id uuid;
  v_res jsonb;
begin
  v_prev := private.moto_op_existant(v_client); if v_prev is not null then return v_prev; end if;
  perform private.moto_exiger_terrain(v_moto);
  begin
    v_date := (p ->> 'date_realisation')::date;
  exception when others then
    perform private.moto_erreur('Date de la vidange invalide.');
  end;
  if v_date is null then perform private.moto_erreur('Indiquez la date de la vidange.'); end if;
  if v_date > current_date then perform private.moto_erreur('La date de la vidange ne peut pas être dans le futur.'); end if;
  if v_date < current_date - 60 then
    perform private.moto_erreur('Vidange de plus de 60 jours : demandez au BM ou à l''ABM de l''enregistrer.');
  end if;
  if v_km is null or v_km <= 0 then perform private.moto_erreur('Indiquez le compteur au moment de la vidange.'); end if;
  if v_photo is null then perform private.moto_erreur('La photo du compteur est obligatoire.'); end if;
  perform private.moto_stockage_valide(v_moto, v_photo, array['photo', 'maintenance', 'controle']);
  perform private.moto_motif('Vidange déclarée faite depuis le terrain');

  insert into public.moto_maintenances (moto_id, type_maintenance, statut, description, compteur_km,
         date_intervention, date_realisation, constat_path, observations_travaux,
         termine_par, termine_at, urgence, client_op_id)
  values (v_moto, 'VIDANGE', 'TERMINEE', 'Vidange déclarée faite par l''utilisateur de la moto', v_km,
          v_date, v_date, v_photo, v_obs, auth.uid(), now(), 'NORMALE', v_client)
  returning id into v_id;
  insert into public.moto_maintenance_travaux (maintenance_id, operation_code, libelle, statut)
  values (v_id, 'VIDANGE', 'Vidange', 'REALISE');

  -- Relevé au jour de la vidange : maintenant si c'est aujourd'hui, sinon midi (UTC = heure d'Abidjan).
  v_at := case when v_date = current_date then now() else (v_date + time '12:00') at time zone 'UTC' end;
  perform private.moto_enregistrer_km(v_moto, v_km, v_at, 'MAINTENANCE');
  perform private.moto_recalculer_statuts(v_moto);

  v_res := jsonb_build_object('id', v_id, 'statut', 'TERMINEE', 'a_controler', true);
  perform private.moto_op_enregistrer(v_client, 'VIDANGE_FAITE', 'SYNCHRONISE', v_res);
  return v_res;
end $function$;

revoke all on function public.moto_vidange_declarer_faite(jsonb) from public, anon;
grant execute on function public.moto_vidange_declarer_faite(jsonb) to authenticated;

-- Ajout du cas VIDANGE_FAITE au lot hors ligne, sans recopier la fonction : on part de la
-- définition en place (production) et on n'insère qu'une ligne avant MAINTENANCE_DEMANDE.
do $do$
declare v_def text := pg_get_functiondef('public.moto_sync_batch(jsonb)'::regprocedure);
        v_cible text := E'        when ''MAINTENANCE_DEMANDE'' then public.moto_maintenance_demander(v_payload)\n';
begin
  if position('VIDANGE_FAITE' in v_def) > 0 then return; end if;
  if position(v_cible in v_def) = 0 then
    raise exception 'moto_sync_batch : ligne MAINTENANCE_DEMANDE introuvable, migration arrêtée.';
  end if;
  execute replace(v_def, v_cible,
    E'        when ''VIDANGE_FAITE'' then public.moto_vidange_declarer_faite(v_payload)\n' || v_cible);
end $do$;
