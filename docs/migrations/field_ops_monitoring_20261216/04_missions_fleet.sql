-- =====================================================================
-- FIELD OPERATIONS MONITORING (FOM) · migration 4 — missions issues de Fleet AFLP
-- ---------------------------------------------------------------------
-- Décision du Branch Manager du 16/12/2026 : la mission que l'agent déclare
-- dans Fleet AFLP au départ de la moto remplit AUTOMATIQUEMENT la planification
-- de suivi. Plus de double saisie.
--
-- RÈGLES
--   * Départ Fleet (moto_missions OUVERTE ou CLOTUREE) → mission de suivi du
--     jour pour le conducteur. S'il en a déjà une (planifiée par le BM, l'ABM
--     ou le chef de zone, ou issue d'un départ précédent), les villages
--     reconnus s'y ajoutent ; sinon elle est créée avec origine = 'FLEET'.
--   * Villages : reconnus dans la destination saisie (accents et ponctuation
--     ignorés, noms de 4 lettres et plus), le cluster de l'agent d'abord.
--     Une destination sans village connu (ville, garage, station) donne une
--     mission sans village prévu : les points sont enregistrés, sans écart
--     « village non constaté ».
--   * Mission Fleet annulée → retirée ; une mission de suivi née de Fleet et
--     qui n'a plus aucune mission Fleet est annulée.
--   * La collecte reste soumise à fom_activer (cluster actif) : cette
--     migration ne déclenche aucune mesure par elle-même.
--   * Un incident ici ne bloque JAMAIS l'enregistrement Fleet : il est
--     journalisé et le départ moto passe.
--   * Le BM, l'ABM et le chef de zone (pour sa zone) voient ces missions dans
--     « Missions et écarts », marquées « Déclarée dans Fleet ».
--
-- Rejouable. Exige les migrations 1 et 2. Retour arrière : 03_rollback.sql.
-- =====================================================================
begin;

alter table public.fom_missions add column if not exists origine text not null default 'PLANIFIEE';
alter table public.fom_missions add column if not exists moto_mission_ids uuid[] not null default '{}';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'fom_missions_origine_chk') then
    alter table public.fom_missions add constraint fom_missions_origine_chk check (origine in ('PLANIFIEE', 'FLEET'));
  end if;
end $$;
alter table public.fom_missions drop constraint if exists fom_missions_villages_chk;
alter table public.fom_missions add constraint fom_missions_villages_chk
  check (cardinality(villages_prevus) <= 20 and (origine = 'FLEET' or cardinality(villages_prevus) >= 1));

create or replace function private.fom_normaliser(p text) returns text
language sql immutable set search_path to 'public', 'pg_temp' as $$
  select btrim(regexp_replace(upper(unaccent(coalesce(p, ''))), '[^A-Z0-9]+', ' ', 'g'))
$$;

-- Villages reconnus dans un texte libre, un seul par nom (cluster de l'agent d'abord).
create or replace function private.fom_villages_depuis_texte(p_texte text, p_cluster text) returns text[]
language sql stable security definer set search_path to 'public', 'private', 'pg_temp' as $$
  select coalesce(array_agg(id), '{}') from (
    select distinct on (private.fom_normaliser(v.village)) v.id
      from public.villages v
     where not coalesce(v.deleted, false)
       and length(private.fom_normaliser(v.village)) >= 4
       and ' ' || private.fom_normaliser(p_texte) || ' ' like '% ' || private.fom_normaliser(v.village) || ' %'
     order by private.fom_normaliser(v.village),
              (upper(coalesce(v.cluster_code, '')) = upper(coalesce(p_cluster, ''))) desc, v.id
     limit 20) t
$$;

create or replace function private.fom_depuis_fleet() returns trigger
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  v_date date; v_villages text[]; v_m public.fom_missions; v_objet text;
begin
  begin
    v_date := (coalesce(new.depart_at, new.created_at, now()) at time zone 'UTC')::date;

    if new.statut = 'ANNULEE' then
      for v_m in select * from public.fom_missions where new.id = any (moto_mission_ids) and statut = 'PLANIFIEE' loop
        update public.fom_missions set moto_mission_ids = array_remove(moto_mission_ids, new.id), updated_at = now()
         where id = v_m.id returning * into v_m;
        if v_m.origine = 'FLEET' and cardinality(v_m.moto_mission_ids) = 0 then
          update public.fom_missions set statut = 'ANNULEE', motif_annulation = 'Mission Fleet AFLP annulée', updated_at = now()
           where id = v_m.id;
        end if;
        perform private.fom_journaliser('MISSION_FLEET_RETIREE', jsonb_build_object('mission_id', v_m.id, 'moto_mission_id', new.id));
      end loop;
      return null;
    end if;

    if new.statut not in ('OUVERTE', 'CLOTUREE') or new.conducteur_id is null then return null; end if;
    -- Rien à refaire si ni le statut utile ni la destination n'ont changé.
    if tg_op = 'UPDATE' and old.statut in ('OUVERTE', 'CLOTUREE')
       and old.destination is not distinct from new.destination
       and exists (select 1 from public.fom_missions where new.id = any (moto_mission_ids)) then
      return null;
    end if;

    v_villages := private.fom_villages_depuis_texte(new.destination, private.fom_cluster_de(new.conducteur_id));
    v_objet := left('Fleet AFLP · ' || coalesce(nullif(btrim(new.objet), ''), 'Mission') ||
                    coalesce(' · ' || nullif(btrim(new.destination), ''), ''), 300);

    select * into v_m from public.fom_missions
     where agent_id = new.conducteur_id and date_mission = v_date and statut = 'PLANIFIEE' for update;

    if v_m.id is null then
      insert into public.fom_missions (agent_id, date_mission, villages_prevus, objet, created_by, origine, moto_mission_ids)
      values (new.conducteur_id, v_date, v_villages, v_objet, new.conducteur_id, 'FLEET', array[new.id])
      returning * into v_m;
      perform private.fom_journaliser('MISSION_FLEET_CREEE',
        jsonb_build_object('mission_id', v_m.id, 'moto_mission_id', new.id, 'villages', to_jsonb(v_villages)));
    else
      update public.fom_missions
         set villages_prevus = (select coalesce(array_agg(x), '{}') from (
                                  select distinct x from unnest(villages_prevus || v_villages) x limit 20) t),
             moto_mission_ids = case when new.id = any (moto_mission_ids) then moto_mission_ids
                                     else moto_mission_ids || new.id end,
             updated_at = now()
       where id = v_m.id;
      perform private.fom_journaliser('MISSION_FLEET_RATTACHEE',
        jsonb_build_object('mission_id', v_m.id, 'moto_mission_id', new.id, 'villages', to_jsonb(v_villages)));
    end if;
  exception when others then
    -- Fleet passe toujours : l'incident est seulement journalisé.
    begin
      perform private.fom_journaliser('MISSION_FLEET_ERREUR', jsonb_build_object('moto_mission_id', new.id, 'erreur', left(sqlerrm, 300)));
    exception when others then null;
    end;
  end;
  return null;
end $$;

drop trigger if exists fom_depuis_fleet_trg on public.moto_missions;
create trigger fom_depuis_fleet_trg
  after insert or update of statut, destination on public.moto_missions
  for each row execute function private.fom_depuis_fleet();

-- Le tableau de bord affiche l'origine de chaque mission.
create or replace function public.fom_missions_rapprochement(p_debut date, p_fin date) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v jsonb;
begin
  perform private.fom_exiger_planificateur();
  if p_debut is null or p_fin is null or p_fin < p_debut or p_fin - p_debut > 92 then
    raise exception 'Période invalide (92 jours au plus).' using errcode = 'FOM02'; end if;
  with m as (
    select * from public.fom_missions where date_mission between p_debut and p_fin
       and private.fom_dans_perimetre(private.fom_cluster_de(agent_id))
  ), pts as (
    select pt.mission_id,
           count(*) as nb_points,
           count(*) filter (where pt.evenement = 'ACTIVITE') as nb_activites,
           count(*) filter (where pt.statut_gps <> 'OK') as nb_sans_position,
           count(*) filter (where pt.statut_gps = 'OK' and pt.dans_village is false) as nb_hors_village,
           coalesce(array_agg(distinct pt.village_proche_id) filter (where pt.dans_village), '{}') as villages_visites
      from public.fom_points pt where pt.mission_id in (select id from m) group by pt.mission_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'mission_id', m.id, 'date_mission', m.date_mission, 'statut', m.statut, 'objet', m.objet, 'origine', m.origine,
      'agent_id', m.agent_id, 'nom', p.nom, 'cluster', upper(p.cluster),
      'villages_prevus', (select coalesce(jsonb_agg(jsonb_build_object('id', vv.id, 'nom', vv.village)), '[]'::jsonb) from public.villages vv where vv.id = any (m.villages_prevus)),
      'villages_visites', to_jsonb(coalesce(pts.villages_visites, '{}')),
      'villages_non_constates', to_jsonb(array(select x from unnest(m.villages_prevus) x where not x = any (coalesce(pts.villages_visites, '{}')))),
      'nb_points', coalesce(pts.nb_points, 0), 'nb_activites', coalesce(pts.nb_activites, 0),
      'nb_sans_position', coalesce(pts.nb_sans_position, 0), 'nb_hors_village', coalesce(pts.nb_hors_village, 0),
      'a_verifier', array_remove(array[
         case when m.statut = 'PLANIFIEE' and m.date_mission < current_date and coalesce(pts.nb_activites, 0) = 0 then 'MISSION_SANS_ACTIVITE_ENREGISTREE' end,
         case when m.statut = 'PLANIFIEE' and m.date_mission < current_date and exists (select 1 from unnest(m.villages_prevus) x where not x = any (coalesce(pts.villages_visites, '{}'))) then 'VILLAGE_PREVU_NON_CONSTATE' end,
         case when coalesce(pts.nb_hors_village, 0) > 0 then 'ACTIVITE_LOIN_DES_VILLAGES_PREVUS' end], null)
    ) order by m.date_mission desc, p.nom), '[]'::jsonb) into v
    from m left join pts on pts.mission_id = m.id left join public.profils p on p.user_id = m.agent_id;
  perform private.fom_journaliser('CONSULTATION_MISSIONS', jsonb_build_object('debut', p_debut, 'fin', p_fin));
  return v;
end $$;

revoke all on function private.fom_normaliser(text) from public, anon;
revoke all on function private.fom_villages_depuis_texte(text, text) from public, anon;
revoke all on function private.fom_depuis_fleet() from public, anon;

commit;
