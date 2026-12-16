-- =====================================================================
-- FIELD OPERATIONS MONITORING (FOM) · migration 2 — chefs de zone
-- ---------------------------------------------------------------------
-- Demande du Branch Manager du 16/12/2026 : les chefs de zone (Zonal Head)
-- planifient eux-mêmes les missions des agents de leurs clusters, et suivent
-- ces missions dans le tableau de bord.
--
-- PÉRIMÈTRE
--   Branch Manager, Assistant Branch Manager : toute la branche (inchangé).
--   Chef de zone : les clusters de sa zone, lus à chaque appel dans
--     public.profils.zone et public.aflp_clusters (code → zone_code).
--     Il crée et annule les missions de ces agents, voit leurs positions,
--     leurs écarts, leur historique et le rapport ; chaque lecture est
--     journalisée comme pour le BM.
--   INCHANGÉ : activation de la collecte (Branch Manager seul), désactivation,
--     conservation et journal des consultations (BM et ABM).
--
-- Aucune table ni colonne ajoutée. Rejouable. Exige la migration 1.
-- Retour arrière : 03_rollback.sql (retire tout le module).
-- =====================================================================
begin;

create or replace function private.fom_est_chef_zone() returns boolean
language sql stable security definer set search_path to 'public', 'private', 'pg_temp' as $$
  select coalesce(private.fom_role() in ('Zonal Head', 'Chef de Zone'), false)
$$;

-- Clusters visibles : NULL = toute la branche ; tableau vide = rien.
create or replace function private.fom_perimetre() returns text[]
language sql stable security definer set search_path to 'public', 'private', 'pg_temp' as $$
  select case
    when private.fom_est_superviseur() then null
    when private.fom_est_chef_zone() then coalesce((
      select array_agg(distinct upper(c.code))
        from public.aflp_clusters c
        join public.profils p on p.user_id = auth.uid() and p.actif
       where upper(btrim(c.zone_code)) = upper(btrim(p.zone))), '{}')
    else '{}'::text[] end
$$;

create or replace function private.fom_dans_perimetre(p_cluster text) returns boolean
language sql stable security definer set search_path to 'public', 'private', 'pg_temp' as $$
  select case when private.fom_est_superviseur() then true
              else coalesce(upper(btrim(p_cluster)) = any (private.fom_perimetre()), false) end
$$;

create or replace function private.fom_exiger_planificateur() returns void
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if auth.uid() is null or not (private.fom_est_superviseur() or private.fom_est_chef_zone()) then
    raise exception 'Réservé au Branch Manager, à l''Assistant Branch Manager et aux chefs de zone.' using errcode = 'FOM01';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Missions
-- ---------------------------------------------------------------------
create or replace function public.fom_mission_enregistrer(p jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  v_agent uuid; v_date date; v_objet text := btrim(coalesce(p->>'objet', ''));
  v_villages text[]; v_inconnus text[]; v_hors text[]; v_cluster text; v_m public.fom_missions;
begin
  perform private.fom_exiger_planificateur();
  begin
    v_agent := (p->>'agent_id')::uuid; v_date := (p->>'date_mission')::date;
    select coalesce(array_agg(distinct btrim(x)), '{}') into v_villages from jsonb_array_elements_text(coalesce(p->'villages_prevus', '[]'::jsonb)) x where btrim(x) <> '';
  exception when others then
    raise exception 'Agent, date ou villages illisibles.' using errcode = 'FOM02';
  end;
  if v_agent is null or v_date is null then raise exception 'Agent et date sont obligatoires.' using errcode = 'FOM02'; end if;
  if v_date < current_date - 1 or v_date > current_date + 60 then
    raise exception 'La date de mission doit être comprise entre hier et les 60 prochains jours.' using errcode = 'FOM02'; end if;
  if length(v_objet) < 3 then raise exception 'Précisez l''objet de la mission.' using errcode = 'FOM02'; end if;
  if cardinality(v_villages) = 0 then raise exception 'Choisissez au moins un village prévu.' using errcode = 'FOM02'; end if;
  v_cluster := private.fom_cluster_de(v_agent);
  if v_cluster is null then raise exception 'Cet agent n''est pas actif ou n''est rattaché à aucun cluster.' using errcode = 'FOM02'; end if;
  if not private.fom_dans_perimetre(v_cluster) then
    raise exception 'Cet agent n''appartient pas à un cluster de votre zone.' using errcode = 'FOM01'; end if;
  select coalesce(array_agg(x), '{}') into v_inconnus from unnest(v_villages) x
   where not exists (select 1 from public.villages v where v.id = x and not coalesce(v.deleted, false));
  if cardinality(v_inconnus) > 0 then raise exception 'Village introuvable : %.', array_to_string(v_inconnus, ', ') using errcode = 'FOM02'; end if;
  select coalesce(array_agg(v.village), '{}') into v_hors from public.villages v
   where v.id = any (v_villages) and not private.fom_dans_perimetre(v.cluster_code);
  if cardinality(v_hors) > 0 then
    raise exception 'Village hors de votre zone : %.', array_to_string(v_hors, ', ') using errcode = 'FOM01'; end if;

  begin
    insert into public.fom_missions (agent_id, date_mission, villages_prevus, objet, created_by)
    values (v_agent, v_date, v_villages, v_objet, auth.uid()) returning * into v_m;
  exception when unique_violation then
    raise exception 'Cet agent a déjà une mission planifiée ce jour-là : annulez-la avant d''en créer une autre.' using errcode = 'FOM02';
  end;
  perform private.fom_journaliser('MISSION_CREEE', jsonb_build_object('mission_id', v_m.id, 'agent_id', v_agent, 'date', v_date));
  return to_jsonb(v_m);
end $$;

create or replace function public.fom_mission_annuler(p_id uuid, p_motif text) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_m public.fom_missions;
begin
  perform private.fom_exiger_planificateur();
  if length(btrim(coalesce(p_motif, ''))) < 5 then raise exception 'Motif d''annulation obligatoire (5 caractères minimum).' using errcode = 'FOM02'; end if;
  select * into v_m from public.fom_missions where id = p_id;
  if v_m.id is null or not private.fom_dans_perimetre(private.fom_cluster_de(v_m.agent_id)) then
    raise exception 'Mission introuvable dans votre périmètre.' using errcode = 'FOM02'; end if;
  update public.fom_missions set statut = 'ANNULEE', motif_annulation = btrim(p_motif), updated_at = now()
   where id = p_id and statut = 'PLANIFIEE' returning * into v_m;
  if v_m.id is null then raise exception 'Mission introuvable ou déjà annulée.' using errcode = 'FOM02'; end if;
  perform private.fom_journaliser('MISSION_ANNULEE', jsonb_build_object('mission_id', p_id));
  return to_jsonb(v_m);
end $$;

-- ---------------------------------------------------------------------
-- Lectures du tableau de bord, limitées au périmètre
-- ---------------------------------------------------------------------
create or replace function public.fom_agents() returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  perform private.fom_exiger_planificateur();
  return (select coalesce(jsonb_agg(jsonb_build_object('user_id', p.user_id, 'nom', p.nom, 'role', p.role, 'cluster', upper(p.cluster)) order by p.cluster, p.nom), '[]'::jsonb)
            from public.profils p where p.actif and nullif(btrim(p.cluster), '') is not null and private.fom_dans_perimetre(p.cluster));
end $$;

create or replace function public.fom_etat_collecte() returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  perform private.fom_exiger_planificateur();
  return (select jsonb_build_object('collecte_active', collecte_active, 'clusters_actifs', clusters_actifs,
                 'reference_autorisation', reference_autorisation, 'active_le', active_le) from private.fom_parametres where id);
end $$;

create or replace function public.fom_dernieres_positions() returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v jsonb;
begin
  perform private.fom_exiger_planificateur();
  select coalesce(jsonb_agg(r order by r->>'releve_le' desc), '[]'::jsonb) into v from (
    select jsonb_build_object('agent_id', d.agent_id, 'nom', p.nom, 'role', p.role, 'cluster', d.cluster_code,
             'latitude', d.latitude, 'longitude', d.longitude, 'precision_m', d.precision_m, 'releve_le', d.releve_le,
             'age_minutes', floor(extract(epoch from (now() - d.releve_le)) / 60), 'evenement', d.evenement,
             'activite_type', d.activite_type, 'village_proche_id', d.village_proche_id, 'dans_village', d.dans_village) r
      from (select distinct on (agent_id) * from public.fom_points where statut_gps = 'OK'
             order by agent_id, releve_le desc) d
      left join public.profils p on p.user_id = d.agent_id
     where private.fom_dans_perimetre(d.cluster_code)) t;
  perform private.fom_journaliser('CONSULTATION_POSITIONS');
  return v;
end $$;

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
      'mission_id', m.id, 'date_mission', m.date_mission, 'statut', m.statut, 'objet', m.objet,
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

create or replace function public.fom_historique_agent(p_agent uuid, p_debut date, p_fin date) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v jsonb;
begin
  perform private.fom_exiger_planificateur();
  if p_agent is null or p_debut is null or p_fin is null or p_fin < p_debut or p_fin - p_debut > 92 then
    raise exception 'Agent ou période invalide (92 jours au plus).' using errcode = 'FOM02'; end if;
  if not private.fom_dans_perimetre(private.fom_cluster_de(p_agent)) then
    raise exception 'Cet agent n''appartient pas à un cluster de votre zone.' using errcode = 'FOM01'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('mission_id', mission_id, 'evenement', evenement, 'activite_type', activite_type,
           'statut_gps', statut_gps, 'latitude', latitude, 'longitude', longitude, 'precision_m', precision_m,
           'releve_le', releve_le, 'recu_le', recu_le, 'village_proche_id', village_proche_id,
           'distance_village_m', distance_village_m, 'dans_village', dans_village) order by releve_le), '[]'::jsonb) into v
    from public.fom_points where agent_id = p_agent and (releve_le at time zone 'UTC')::date between p_debut and p_fin;
  perform private.fom_journaliser('CONSULTATION_HISTORIQUE', jsonb_build_object('agent_id', p_agent, 'debut', p_debut, 'fin', p_fin));
  return v;
end $$;

create or replace function public.fom_rapport(p_debut date, p_fin date) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v jsonb;
begin
  perform private.fom_exiger_planificateur();
  if p_debut is null or p_fin is null or p_fin < p_debut or p_fin - p_debut > 92 then
    raise exception 'Période invalide (92 jours au plus).' using errcode = 'FOM02'; end if;
  with m as (
    select m.*, upper(p.cluster) as cluster, p.nom from public.fom_missions m left join public.profils p on p.user_id = m.agent_id
     where m.date_mission between p_debut and p_fin and m.statut = 'PLANIFIEE'
       and private.fom_dans_perimetre(private.fom_cluster_de(m.agent_id))
  ), vis as (
    select pt.mission_id, coalesce(array_agg(distinct pt.village_proche_id) filter (where pt.dans_village), '{}') vv,
           count(*) filter (where pt.evenement = 'ACTIVITE') act, count(*) filter (where pt.statut_gps <> 'OK') sans,
           count(*) filter (where pt.dans_village is false) hors
      from public.fom_points pt where pt.mission_id in (select id from m) group by pt.mission_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('cluster', cluster, 'agent_id', agent_id, 'nom', nom,
           'missions', missions, 'villages_prevus', prevus, 'villages_constates', constates,
           'activites', act, 'points_sans_position', sans, 'points_hors_village', hors,
           'missions_sans_activite', sans_act) order by cluster, nom), '[]'::jsonb) into v
  from (
    select m.cluster, m.agent_id, m.nom, count(*) missions,
           sum(cardinality(m.villages_prevus)) prevus,
           sum((select count(*) from unnest(m.villages_prevus) x where x = any (coalesce(vis.vv, '{}')))) constates,
           sum(coalesce(vis.act, 0)) act, sum(coalesce(vis.sans, 0)) sans, sum(coalesce(vis.hors, 0)) hors,
           count(*) filter (where coalesce(vis.act, 0) = 0 and m.date_mission < current_date) sans_act
      from m left join vis on vis.mission_id = m.id group by m.cluster, m.agent_id, m.nom) g;
  perform private.fom_journaliser('CONSULTATION_RAPPORT', jsonb_build_object('debut', p_debut, 'fin', p_fin));
  return v;
end $$;

do $$
declare f text;
begin
  foreach f in array array['private.fom_est_chef_zone()', 'private.fom_perimetre()',
    'private.fom_dans_perimetre(text)', 'private.fom_exiger_planificateur()'] loop
    execute format('revoke all on function %s from public, anon', f);
  end loop;
end $$;

commit;
