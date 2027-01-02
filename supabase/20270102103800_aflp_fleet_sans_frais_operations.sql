-- AFLP FLEET : opérations sans frais saisies atomiquement par le BM, sans devis fictif.
-- Aucun changement des droits, des contrôles techniques ou de la levée d'immobilisation.
CREATE OR REPLACE FUNCTION public.moto_maintenance_programmer(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare mt public.moto_maintenances; v_eng numeric := coalesce(private.moto_num(p, 'montant_engage'), 0); v_aut numeric;
        v_sans boolean := coalesce((p ->> 'sans_frais')::boolean, false); v_classe text; t jsonb;
begin
  v_classe := private.moto_exiger_classe(array['BM','ABM','LOGISTIQUE']);
  select * into mt from public.moto_maintenances where id = private.moto_uuid(p, 'maintenance_id') for update;
  if not found then perform private.moto_erreur('Dossier introuvable.'); end if;
  v_aut := private.moto_total_autorise(mt.id);
  if v_sans and v_classe <> 'BM' then
    perform private.moto_refus('Qualifier une intervention « sans frais » est une décision du Branch Manager.');
  end if;
  if v_sans then
    if mt.statut not in ('DEMANDEE','DIAGNOSTIC','DEVIS_RECU') or v_aut > 0 then perform private.moto_erreur('« Sans frais » : uniquement avant toute autorisation.'); end if;
    if length(btrim(coalesce(p ->> 'sans_frais_motif', ''))) < 10 then perform private.moto_erreur('Motif « sans frais » obligatoire (garantie, intervention interne…).'); end if;
    if v_eng <> 0 then perform private.moto_refus('Intervention sans frais : aucun montant ne peut être engagé.'); end if;
    if not exists (select 1 from public.moto_maintenance_travaux where maintenance_id = mt.id) then
      if jsonb_typeof(p -> 'travaux') is distinct from 'array' then
        perform private.moto_erreur('Nature des travaux obligatoire : renseignez au moins une opération sans frais.');
      end if;
      if jsonb_array_length(p -> 'travaux') not between 1 and 3 then
        perform private.moto_erreur('Renseignez entre une et trois opérations sans frais.');
      end if;
      perform private.moto_motif(coalesce(nullif(p ->> 'motif', ''), 'Programmation des travaux sans frais'));
      for t in select value from jsonb_array_elements(p -> 'travaux') loop
        if jsonb_typeof(t) is distinct from 'object'
           or coalesce(t ->> 'operation_code', '') not in ('VIDANGE','ENTRETIEN','REVISION','REPARATION','DIAGNOSTIC','PNEUMATIQUE','AUTRE')
           or length(btrim(coalesce(t ->> 'libelle', ''))) not between 3 and 500 then
          perform private.moto_erreur('Chaque opération sans frais nécessite un type valide et un détail de 3 à 500 caractères.');
        end if;
        insert into public.moto_maintenance_travaux (maintenance_id, operation_code, libelle)
        values (mt.id, t ->> 'operation_code', btrim(t ->> 'libelle'));
      end loop;
    elsif p ? 'travaux' then
      perform private.moto_erreur('Des opérations existent déjà : réouvrez le dossier avant de poursuivre.');
    end if;
  else
    if mt.statut not in ('AUTORISEE','PROGRAMMEE','EN_COURS') then
      perform private.moto_refus('Engagement impossible : aucune autorisation du Branch Manager enregistrée pour ce dossier.');
    end if;
    if v_aut <= 0 then perform private.moto_refus('Engagement impossible sans autorisation BM.'); end if;
    if v_eng <= 0 then perform private.moto_erreur('Montant engagé obligatoire.'); end if;
    if v_eng > v_aut then
      perform private.moto_refus(format('Engagement de %s FCFA supérieur au plafond autorisé par le BM (%s FCFA) : soumettez un supplément.', v_eng, v_aut));
    end if;
    if v_eng < mt.montant_engage then perform private.moto_erreur('Un engagement ne se réduit pas ici : tracez l''écart à la facture.'); end if;
    if exists (select 1 from public.moto_garages where id = mt.garage_id and statut = 'SUSPENDU') then
      perform private.moto_refus('Garage suspendu : aucun engagement possible.');
    end if;
    if private.moto_uuid(p, 'garage_id') is not null and private.moto_uuid(p, 'garage_id') is distinct from mt.garage_id then
      perform private.moto_refus('Garage différent du garage autorisé : nouvelle autorisation requise.');
    end if;
  end if;
  if mt.statut in ('DEMANDEE','DIAGNOSTIC','DEVIS_RECU','AUTORISEE','PROGRAMMEE') and nullif(p ->> 'date_prevue', '') is null then
    perform private.moto_erreur('Date d''intervention prévue obligatoire.');
  end if;
  perform private.moto_motif(coalesce(nullif(p ->> 'motif', ''), 'Programmation des travaux'));
  update public.moto_maintenances set
    statut = case when mt.statut = 'EN_COURS' then 'EN_COURS' else 'PROGRAMMEE' end,
    montant_engage = case when v_sans then 0 else v_eng end, sans_frais = v_sans or mt.sans_frais,
    sans_frais_motif = case when v_sans then btrim(p ->> 'sans_frais_motif') else sans_frais_motif end,
    date_prevue = coalesce(nullif(p ->> 'date_prevue', '')::date, date_prevue),
    date_fin_prevue = coalesce(nullif(p ->> 'date_fin_prevue', '')::date, date_fin_prevue),
    programme_par = auth.uid(), programme_at = now()
  where id = mt.id;
  return jsonb_build_object('id', mt.id, 'statut', case when mt.statut = 'EN_COURS' then 'EN_COURS' else 'PROGRAMMEE' end, 'montant_engage', v_eng);
end $function$;
