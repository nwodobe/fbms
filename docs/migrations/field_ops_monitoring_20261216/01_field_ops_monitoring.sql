-- =====================================================================
-- FIELD OPERATIONS MONITORING (FOM) · migration 1
--   Géolocalisation des activités terrain pendant une mission autorisée
-- ---------------------------------------------------------------------
-- Demande du Branch Manager du 16/12/2026 : mettre en œuvre la proposition
-- « FBMS Field Operations Monitoring » (capture GPS à l'ouverture de FBMS et
-- à chaque activité, pendant une mission autorisée seulement).
--
-- CE FICHIER N'EST PAS APPLIQUÉ. Il est déposé dans docs/migrations/ pour une
-- application humaine, après la décision de la Direction générale.
--
-- DEUX VERROUS, VOLONTAIREMENT SÉPARÉS
--   1. Appliquer cette migration NE DÉCLENCHE AUCUNE COLLECTE : la collecte
--      naît désactivée (private.fom_parametres.collecte_active = false).
--   2. Seul un Branch Manager peut l'activer, cluster par cluster, avec la
--      référence écrite de l'autorisation (ARTCI / décision interne) :
--      public.fom_activer(clusters, reference). Tant que ce n'est pas fait,
--      le serveur REFUSE tout point (FOM001), même envoyé par appel direct.
--
-- PRINCIPES
--   - Pas de mission autorisée = aucune capture. Pas de suivi continu.
--   - Une absence de position n'est jamais une preuve d'inactivité : un point
--     sans GPS est enregistré « INDISPONIBLE » ou « REFUSE », sans coordonnées,
--     et n'est jamais compté comme une faute.
--   - Les écarts sont des éléments « À VÉRIFIER », jamais des sanctions.
--   - Seuls le Branch Manager et l'Assistant Branch Manager lisent les
--     positions des autres, et uniquement par fonctions serveur qui
--     journalisent chaque consultation. Un agent ne lit que ses propres points.
--
-- MODÈLE
--   private.fom_parametres  : une ligne, l'interrupteur et sa référence.
--   public.fom_missions     : mission d'un agent pour un jour, villages prévus.
--   public.fom_points       : un point par événement (ouverture, activité).
--   private.fom_journal     : qui a consulté ou modifié quoi, et quand.
--
-- CONSERVATION (proposition à valider) : points 90 jours, missions 365 jours,
--   journal 365 jours — public.fom_purger(), appelée par le Branch Manager
--   (pg_cron n'est pas installé sur le projet au 16/12/2026).
--
-- RETOUR ARRIÈRE : 03_rollback.sql · REJOUABLE : oui.
-- =====================================================================
begin;

create schema if not exists private;

-- ---------------------------------------------------------------------
-- Rôles : relus dans public.profils à chaque appel, jamais crus du client.
-- ---------------------------------------------------------------------
create or replace function private.fom_role() returns text
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select role from public.profils where user_id = auth.uid() and actif = true limit 1
$$;

create or replace function private.fom_est_superviseur() returns boolean
language sql stable security definer set search_path to 'public', 'private', 'pg_temp' as $$
  select coalesce(private.fom_role() in ('Branch Manager', 'Assistant Branch Manager'), false)
$$;

create or replace function private.fom_cluster_de(p_user uuid) returns text
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select nullif(upper(btrim(cluster)), '') from public.profils where user_id = p_user and actif = true limit 1
$$;

-- Distance orthodromique en mètres (sphère de rayon 6 371 008,8 m).
create or replace function private.fom_distance_m(lat1 numeric, lng1 numeric, lat2 numeric, lng2 numeric) returns numeric
language sql immutable set search_path to 'pg_temp' as $$
  select case when lat1 is null or lng1 is null or lat2 is null or lng2 is null then null else
    round((2 * 6371008.8 * asin(sqrt(
      power(sin(radians((lat2 - lat1)::float8) / 2), 2)
      + cos(radians(lat1::float8)) * cos(radians(lat2::float8)) * power(sin(radians((lng2 - lng1)::float8) / 2), 2)
    )))::numeric, 1) end
$$;

-- ---------------------------------------------------------------------
-- Interrupteur de collecte
-- ---------------------------------------------------------------------
create table if not exists private.fom_parametres (
  id                     boolean primary key default true check (id),
  collecte_active        boolean not null default false,
  clusters_actifs        text[] not null default '{}',
  reference_autorisation text,
  active_par             uuid,
  active_le              timestamptz,
  modifie_le             timestamptz not null default now(),
  constraint fom_parametres_reference_chk check (not collecte_active or length(btrim(coalesce(reference_autorisation, ''))) >= 5)
);
insert into private.fom_parametres (id) values (true) on conflict (id) do nothing;

create table if not exists private.fom_journal (
  id         bigserial primary key,
  user_id    uuid,
  role       text,
  action     text not null,
  details    jsonb not null default '{}'::jsonb,
  cree_le    timestamptz not null default now()
);
create index if not exists fom_journal_date_idx on private.fom_journal (cree_le);

create or replace function private.fom_journaliser(p_action text, p_details jsonb default '{}'::jsonb) returns void
language sql security definer set search_path to 'public', 'private', 'pg_temp' as $$
  insert into private.fom_journal (user_id, role, action, details) values (auth.uid(), private.fom_role(), p_action, coalesce(p_details, '{}'::jsonb))
$$;

create or replace function private.fom_collecte_active_pour(p_user uuid) returns boolean
language sql stable security definer set search_path to 'public', 'private', 'pg_temp' as $$
  select coalesce((select p.collecte_active and private.fom_cluster_de(p_user) = any (p.clusters_actifs)
                   from private.fom_parametres p where p.id), false)
$$;

-- ---------------------------------------------------------------------
-- Missions
-- ---------------------------------------------------------------------
create table if not exists public.fom_missions (
  id               uuid primary key default gen_random_uuid(),
  agent_id         uuid not null,
  date_mission     date not null,
  villages_prevus  text[] not null,
  objet            text not null,
  statut           text not null default 'PLANIFIEE',
  motif_annulation text,
  created_by       uuid not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint fom_missions_statut_chk   check (statut in ('PLANIFIEE', 'ANNULEE')),
  constraint fom_missions_villages_chk check (cardinality(villages_prevus) between 1 and 20),
  constraint fom_missions_objet_chk    check (length(btrim(objet)) between 3 and 300),
  constraint fom_missions_annul_chk    check (statut <> 'ANNULEE' or length(btrim(coalesce(motif_annulation, ''))) >= 5)
);
create unique index if not exists fom_missions_agent_jour_unique on public.fom_missions (agent_id, date_mission) where statut = 'PLANIFIEE';
create index if not exists fom_missions_date_idx on public.fom_missions (date_mission);

comment on table public.fom_missions is
  'Mission professionnelle autorisée d''un agent pour un jour. Sans mission planifiée, FBMS ne capture aucune position.';

-- ---------------------------------------------------------------------
-- Points
-- ---------------------------------------------------------------------
create table if not exists public.fom_points (
  id                  uuid primary key default gen_random_uuid(),
  mission_id          uuid not null references public.fom_missions(id),
  agent_id            uuid not null,
  cluster_code        text,
  evenement           text not null,
  activite_type       text,
  activite_village_id text,
  statut_gps          text not null,
  latitude            numeric(10,7),
  longitude           numeric(10,7),
  precision_m         numeric(8,1),
  releve_le           timestamptz not null,
  village_proche_id   text,
  distance_village_m  numeric(10,1),
  dans_village        boolean,
  device_id           text,
  client_operation_id text not null,
  recu_le             timestamptz not null default now(),
  constraint fom_points_evenement_chk check (evenement in ('OUVERTURE', 'ACTIVITE')),
  constraint fom_points_activite_chk  check ((evenement = 'ACTIVITE') = (activite_type is not null)),
  constraint fom_points_activite_len  check (activite_type is null or activite_type ~ '^[A-Z_]{3,40}$'),
  constraint fom_points_statut_chk    check (statut_gps in ('OK', 'INDISPONIBLE', 'REFUSE')),
  constraint fom_points_coord_chk     check (
    (statut_gps = 'OK' and latitude between -90 and 90 and longitude between -180 and 180
       and not (latitude = 0 and longitude = 0) and precision_m > 0 and precision_m <= 100000)
    or (statut_gps <> 'OK' and latitude is null and longitude is null and precision_m is null)),
  constraint fom_points_client_unique unique (agent_id, client_operation_id)
);
create index if not exists fom_points_agent_date_idx on public.fom_points (agent_id, releve_le desc);
create index if not exists fom_points_mission_idx on public.fom_points (mission_id);

comment on column public.fom_points.statut_gps is
  'OK = position mesurée. INDISPONIBLE / REFUSE = pas de position : ce n''est PAS une preuve d''inactivité.';
comment on column public.fom_points.dans_village is
  'Distance au village prévu le plus proche ≤ rayon du village + précision (plafonnée à 500 m). NULL si pas de position.';

-- ---------------------------------------------------------------------
-- Droits : rien pour anon ; un agent lit ses propres lignes ; aucune
-- écriture directe (seules les fonctions SECURITY DEFINER écrivent).
-- ---------------------------------------------------------------------
revoke all on public.fom_missions, public.fom_points from public, anon, authenticated;
grant select on public.fom_missions, public.fom_points to authenticated;
revoke all on private.fom_parametres, private.fom_journal from public, anon, authenticated;

alter table public.fom_missions enable row level security;
alter table public.fom_points enable row level security;
alter table private.fom_parametres enable row level security;
alter table private.fom_journal enable row level security;

drop policy if exists fom_missions_mes_missions on public.fom_missions;
create policy fom_missions_mes_missions on public.fom_missions for select to authenticated
  using (agent_id = (select auth.uid()));
drop policy if exists fom_points_mes_points on public.fom_points;
create policy fom_points_mes_points on public.fom_points for select to authenticated
  using (agent_id = (select auth.uid()));

-- ---------------------------------------------------------------------
-- Erreurs : FOM001 accès refusé / collecte inactive · FOM002 donnée invalide
-- ---------------------------------------------------------------------
create or replace function private.fom_exiger_superviseur() returns void
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if auth.uid() is null or not private.fom_est_superviseur() then
    raise exception 'Réservé au Branch Manager et à l''Assistant Branch Manager.' using errcode = 'FOM01';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Activation / désactivation (Décision 2 de la proposition)
-- ---------------------------------------------------------------------
create or replace function public.fom_activer(p_clusters text[], p_reference text) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_clusters text[]; v_inconnus text[];
begin
  if auth.uid() is null or coalesce(private.fom_role(), '') <> 'Branch Manager' then
    raise exception 'Seul le Branch Manager peut activer la collecte.' using errcode = 'FOM01';
  end if;
  if length(btrim(coalesce(p_reference, ''))) < 5 then
    raise exception 'Indiquez la référence écrite de l''autorisation (ARTCI ou décision de la Direction).' using errcode = 'FOM02';
  end if;
  select coalesce(array_agg(distinct upper(btrim(c))), '{}') into v_clusters from unnest(coalesce(p_clusters, '{}')) c where btrim(c) <> '';
  if cardinality(v_clusters) = 0 then raise exception 'Choisissez au moins un cluster.' using errcode = 'FOM02'; end if;
  select coalesce(array_agg(c), '{}') into v_inconnus from unnest(v_clusters) c
   where not exists (select 1 from public.villages v where upper(v.cluster_code) = c and not coalesce(v.deleted, false));
  if cardinality(v_inconnus) > 0 then
    raise exception 'Cluster inconnu : %.', array_to_string(v_inconnus, ', ') using errcode = 'FOM02';
  end if;
  update private.fom_parametres set collecte_active = true, clusters_actifs = v_clusters,
         reference_autorisation = btrim(p_reference), active_par = auth.uid(), active_le = now(), modifie_le = now() where id;
  perform private.fom_journaliser('ACTIVATION', jsonb_build_object('clusters', v_clusters, 'reference', btrim(p_reference)));
  return jsonb_build_object('collecte_active', true, 'clusters_actifs', v_clusters);
end $$;

create or replace function public.fom_desactiver(p_motif text) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  perform private.fom_exiger_superviseur();
  update private.fom_parametres set collecte_active = false, clusters_actifs = '{}', modifie_le = now() where id;
  perform private.fom_journaliser('DESACTIVATION', jsonb_build_object('motif', btrim(coalesce(p_motif, ''))));
  return jsonb_build_object('collecte_active', false);
end $$;

-- ---------------------------------------------------------------------
-- Missions : création et annulation par la supervision
-- ---------------------------------------------------------------------
create or replace function public.fom_mission_enregistrer(p jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  v_agent uuid; v_date date; v_objet text := btrim(coalesce(p->>'objet', ''));
  v_villages text[]; v_inconnus text[]; v_cluster text; v_m public.fom_missions;
begin
  perform private.fom_exiger_superviseur();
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
  select coalesce(array_agg(x), '{}') into v_inconnus from unnest(v_villages) x
   where not exists (select 1 from public.villages v where v.id = x and not coalesce(v.deleted, false));
  if cardinality(v_inconnus) > 0 then raise exception 'Village introuvable : %.', array_to_string(v_inconnus, ', ') using errcode = 'FOM02'; end if;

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
  perform private.fom_exiger_superviseur();
  if length(btrim(coalesce(p_motif, ''))) < 5 then raise exception 'Motif d''annulation obligatoire (5 caractères minimum).' using errcode = 'FOM02'; end if;
  update public.fom_missions set statut = 'ANNULEE', motif_annulation = btrim(p_motif), updated_at = now()
   where id = p_id and statut = 'PLANIFIEE' returning * into v_m;
  if v_m.id is null then raise exception 'Mission introuvable ou déjà annulée.' using errcode = 'FOM02'; end if;
  perform private.fom_journaliser('MISSION_ANNULEE', jsonb_build_object('mission_id', p_id));
  return to_jsonb(v_m);
end $$;

-- ---------------------------------------------------------------------
-- État pour le téléphone de l'agent (lu à l'ouverture, mis en cache)
-- ---------------------------------------------------------------------
create or replace function public.fom_mon_etat() returns jsonb
language plpgsql stable security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_m public.fom_missions; v_active boolean;
begin
  if auth.uid() is null then raise exception 'Connexion requise.' using errcode = 'FOM01'; end if;
  v_active := private.fom_collecte_active_pour(auth.uid());
  select * into v_m from public.fom_missions
   where agent_id = auth.uid() and statut = 'PLANIFIEE' and date_mission between current_date and current_date + 1
   order by date_mission limit 1;
  return jsonb_build_object(
    'collecte_active', v_active,
    'superviseur', private.fom_est_superviseur(),
    'date_serveur', current_date,
    'missions', case when v_active and v_m.id is not null then jsonb_build_array(jsonb_build_object(
        'id', v_m.id, 'date_mission', v_m.date_mission, 'objet', v_m.objet,
        'villages', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'nom', v.village) order by v.village), '[]'::jsonb)
                       from public.villages v where v.id = any (v_m.villages_prevus))))
      else '[]'::jsonb end);
end $$;

-- ---------------------------------------------------------------------
-- Synchronisation des points (idempotente par client_operation_id)
-- ---------------------------------------------------------------------
create or replace function public.fom_points_sync(p_points jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  x jsonb; v_res jsonb := '[]'::jsonb; v_mission public.fom_missions; v_cluster text;
  v_evt text; v_act text; v_statut text; v_lat numeric; v_lng numeric; v_prec numeric; v_releve timestamptz;
  v_cid text; v_proche text; v_dist numeric; v_rayon numeric; v_dans boolean; v_id uuid;
begin
  if auth.uid() is null then raise exception 'Connexion requise.' using errcode = 'FOM01'; end if;
  if jsonb_typeof(p_points) <> 'array' or jsonb_array_length(p_points) > 200 then
    raise exception 'Lot invalide (200 points au plus).' using errcode = 'FOM02'; end if;
  if not private.fom_collecte_active_pour(auth.uid()) then
    raise exception 'La collecte des positions n''est pas activée pour votre cluster : aucun point n''a été enregistré.' using errcode = 'FOM01'; end if;
  v_cluster := private.fom_cluster_de(auth.uid());

  for x in select * from jsonb_array_elements(p_points) loop
    v_cid := left(btrim(coalesce(x->>'client_operation_id', '')), 80);
    begin
      if v_cid = '' then raise exception 'Identifiant de point manquant.' using errcode = 'FOM02'; end if;
      v_evt := upper(coalesce(x->>'evenement', ''));
      v_act := nullif(upper(btrim(coalesce(x->>'activite_type', ''))), '');
      v_statut := upper(coalesce(x->>'statut_gps', ''));
      v_releve := (x->>'releve_le')::timestamptz;
      v_lat := nullif(x->>'latitude', '')::numeric; v_lng := nullif(x->>'longitude', '')::numeric;
      v_prec := nullif(x->>'precision_m', '')::numeric;
      if v_releve is null or v_releve > now() + interval '10 minutes' then
        raise exception 'Heure du relevé absente ou dans le futur.' using errcode = 'FOM02'; end if;

      select * into v_mission from public.fom_missions where id = (x->>'mission_id')::uuid;
      if v_mission.id is null or v_mission.agent_id <> auth.uid() then
        raise exception 'Mission inconnue pour cet agent.' using errcode = 'FOM01'; end if;
      if v_mission.statut <> 'PLANIFIEE' then raise exception 'Mission annulée.' using errcode = 'FOM02'; end if;
      if (v_releve at time zone 'UTC')::date not between v_mission.date_mission - 1 and v_mission.date_mission + 1 then
        raise exception 'Relevé hors de la date de mission.' using errcode = 'FOM02'; end if;

      v_proche := null; v_dist := null; v_dans := null;
      if v_statut = 'OK' then
        select v.id, private.fom_distance_m(v_lat, v_lng, v.gps_lat, v.gps_lng), coalesce(v.rayon_geofence_m, 1500)
          into v_proche, v_dist, v_rayon
          from public.villages v
         where v.id = any (v_mission.villages_prevus) and v.gps_lat is not null and v.gps_lng is not null
         order by private.fom_distance_m(v_lat, v_lng, v.gps_lat, v.gps_lng) limit 1;
        if v_proche is not null then v_dans := v_dist <= v_rayon + least(coalesce(v_prec, 0), 500); end if;
      else
        v_lat := null; v_lng := null; v_prec := null;
      end if;

      insert into public.fom_points (mission_id, agent_id, cluster_code, evenement, activite_type, activite_village_id,
          statut_gps, latitude, longitude, precision_m, releve_le, village_proche_id, distance_village_m, dans_village,
          device_id, client_operation_id)
      values (v_mission.id, auth.uid(), v_cluster, v_evt, case when v_evt = 'ACTIVITE' then v_act end,
          nullif(left(btrim(coalesce(x->>'activite_village_id', '')), 80), ''),
          v_statut, round(v_lat, 7), round(v_lng, 7), round(v_prec, 1), v_releve, v_proche, v_dist, v_dans,
          nullif(left(coalesce(x->>'device_id', ''), 80), ''), v_cid)
      on conflict (agent_id, client_operation_id) do nothing
      returning id into v_id;
      v_res := v_res || jsonb_build_object('client_operation_id', v_cid, 'statut', 'ACCEPTE', 'doublon', v_id is null);
    exception
      when sqlstate 'FOM01' or sqlstate 'FOM02' or check_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
        v_res := v_res || jsonb_build_object('client_operation_id', v_cid, 'statut', 'REJETE', 'message', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('resultats', v_res);
end $$;

-- ---------------------------------------------------------------------
-- Tableau de bord de supervision (lecture journalisée)
-- ---------------------------------------------------------------------
create or replace function public.fom_agents() returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  perform private.fom_exiger_superviseur();
  return (select coalesce(jsonb_agg(jsonb_build_object('user_id', p.user_id, 'nom', p.nom, 'role', p.role, 'cluster', upper(p.cluster)) order by p.cluster, p.nom), '[]'::jsonb)
            from public.profils p where p.actif and nullif(btrim(p.cluster), '') is not null);
end $$;

create or replace function public.fom_etat_collecte() returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  perform private.fom_exiger_superviseur();
  return (select jsonb_build_object('collecte_active', collecte_active, 'clusters_actifs', clusters_actifs,
                 'reference_autorisation', reference_autorisation, 'active_le', active_le) from private.fom_parametres where id);
end $$;

create or replace function public.fom_dernieres_positions() returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v jsonb;
begin
  perform private.fom_exiger_superviseur();
  select coalesce(jsonb_agg(r order by r->>'releve_le' desc), '[]'::jsonb) into v from (
    select jsonb_build_object('agent_id', d.agent_id, 'nom', p.nom, 'role', p.role, 'cluster', d.cluster_code,
             'latitude', d.latitude, 'longitude', d.longitude, 'precision_m', d.precision_m, 'releve_le', d.releve_le,
             'age_minutes', floor(extract(epoch from (now() - d.releve_le)) / 60), 'evenement', d.evenement,
             'activite_type', d.activite_type, 'village_proche_id', d.village_proche_id, 'dans_village', d.dans_village) r
      from (select distinct on (agent_id) * from public.fom_points where statut_gps = 'OK'
             order by agent_id, releve_le desc) d
      left join public.profils p on p.user_id = d.agent_id) t;
  perform private.fom_journaliser('CONSULTATION_POSITIONS');
  return v;
end $$;

-- Rapprochement mission par mission : villages prévus / visités / à vérifier.
create or replace function public.fom_missions_rapprochement(p_debut date, p_fin date) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v jsonb;
begin
  perform private.fom_exiger_superviseur();
  if p_debut is null or p_fin is null or p_fin < p_debut or p_fin - p_debut > 92 then
    raise exception 'Période invalide (92 jours au plus).' using errcode = 'FOM02'; end if;
  with m as (
    select * from public.fom_missions where date_mission between p_debut and p_fin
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
  perform private.fom_exiger_superviseur();
  if p_agent is null or p_debut is null or p_fin is null or p_fin < p_debut or p_fin - p_debut > 92 then
    raise exception 'Agent ou période invalide (92 jours au plus).' using errcode = 'FOM02'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('mission_id', mission_id, 'evenement', evenement, 'activite_type', activite_type,
           'statut_gps', statut_gps, 'latitude', latitude, 'longitude', longitude, 'precision_m', precision_m,
           'releve_le', releve_le, 'recu_le', recu_le, 'village_proche_id', village_proche_id,
           'distance_village_m', distance_village_m, 'dans_village', dans_village) order by releve_le), '[]'::jsonb) into v
    from public.fom_points where agent_id = p_agent and (releve_le at time zone 'UTC')::date between p_debut and p_fin;
  perform private.fom_journaliser('CONSULTATION_HISTORIQUE', jsonb_build_object('agent_id', p_agent, 'debut', p_debut, 'fin', p_fin));
  return v;
end $$;

-- Rapport agrégé (jour / semaine / mois selon la période choisie).
create or replace function public.fom_rapport(p_debut date, p_fin date) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v jsonb;
begin
  perform private.fom_exiger_superviseur();
  if p_debut is null or p_fin is null or p_fin < p_debut or p_fin - p_debut > 92 then
    raise exception 'Période invalide (92 jours au plus).' using errcode = 'FOM02'; end if;
  with m as (
    select m.*, upper(p.cluster) as cluster, p.nom from public.fom_missions m left join public.profils p on p.user_id = m.agent_id
     where m.date_mission between p_debut and p_fin and m.statut = 'PLANIFIEE'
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

create or replace function public.fom_journal_consultations(p_jours integer default 30) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  perform private.fom_exiger_superviseur();
  return (select coalesce(jsonb_agg(jsonb_build_object('quand', j.cree_le, 'nom', p.nom, 'role', j.role, 'action', j.action, 'details', j.details)
                   order by j.cree_le desc), '[]'::jsonb)
            from private.fom_journal j left join public.profils p on p.user_id = j.user_id
           where j.cree_le >= now() - make_interval(days => least(greatest(coalesce(p_jours, 30), 1), 365)));
end $$;

-- ---------------------------------------------------------------------
-- Conservation
-- ---------------------------------------------------------------------
create or replace function public.fom_purger() returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare n_pts integer; n_mis integer; n_jr integer;
begin
  perform private.fom_exiger_superviseur();
  delete from public.fom_points where releve_le < now() - interval '90 days';
  get diagnostics n_pts = row_count;
  delete from public.fom_missions m where m.date_mission < current_date - 365
     and not exists (select 1 from public.fom_points p where p.mission_id = m.id);
  get diagnostics n_mis = row_count;
  delete from private.fom_journal where cree_le < now() - interval '365 days';
  get diagnostics n_jr = row_count;
  perform private.fom_journaliser('PURGE', jsonb_build_object('points', n_pts, 'missions', n_mis, 'journal', n_jr));
  return jsonb_build_object('points_supprimes', n_pts, 'missions_supprimees', n_mis, 'journal_supprime', n_jr);
end $$;

-- ---------------------------------------------------------------------
-- Exécution des fonctions : authenticated seulement, jamais anon.
-- ---------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'private.fom_role()', 'private.fom_est_superviseur()', 'private.fom_cluster_de(uuid)',
    'private.fom_distance_m(numeric, numeric, numeric, numeric)', 'private.fom_journaliser(text, jsonb)',
    'private.fom_collecte_active_pour(uuid)', 'private.fom_exiger_superviseur()',
    'public.fom_activer(text[], text)', 'public.fom_desactiver(text)', 'public.fom_mission_enregistrer(jsonb)',
    'public.fom_mission_annuler(uuid, text)', 'public.fom_mon_etat()', 'public.fom_points_sync(jsonb)',
    'public.fom_agents()', 'public.fom_etat_collecte()', 'public.fom_dernieres_positions()',
    'public.fom_missions_rapprochement(date, date)', 'public.fom_historique_agent(uuid, date, date)',
    'public.fom_rapport(date, date)', 'public.fom_journal_consultations(integer)', 'public.fom_purger()']
  loop
    execute format('revoke all on function %s from public, anon', f);
  end loop;
  foreach f in array array[
    'public.fom_activer(text[], text)', 'public.fom_desactiver(text)', 'public.fom_mission_enregistrer(jsonb)',
    'public.fom_mission_annuler(uuid, text)', 'public.fom_mon_etat()', 'public.fom_points_sync(jsonb)',
    'public.fom_agents()', 'public.fom_etat_collecte()', 'public.fom_dernieres_positions()',
    'public.fom_missions_rapprochement(date, date)', 'public.fom_historique_agent(uuid, date, date)',
    'public.fom_rapport(date, date)', 'public.fom_journal_consultations(integer)', 'public.fom_purger()']
  loop
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;
