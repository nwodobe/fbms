-- AFLP Observatoire · Alertes de suivi (15/12/2026)
-- Demande de M. KOUASSI : « Alerte champ sans visite ».
-- Lecture seule : une fonction qui ne modifie aucune table.
-- Part des six clusters (aflp_clusters), pas seulement des champs installés :
-- un cluster qui a des agents mais aucun champ apparaît aussi.
-- À appliquer en recette d'abord, puis en production seulement avec l'accord de M. KOUASSI.

create or replace function public.pheno_alertes_suivi(p_campaign uuid)
returns table (
  cluster_code text,
  zone_code text,
  agents_habilites integer,
  champs_actifs integer,
  champs_sans_visite_semaine integer,
  champs_sans_visite_semaine_precedente integer,
  brouillons integer,
  derniere_visite_recue timestamptz,
  jours_depuis_derniere_observation integer,
  niveau text,
  motif text
)
language plpgsql
stable
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_jour date := (now() at time zone 'Africa/Abidjan')::date;
  v_debut date := date_trunc('week', (now() at time zone 'Africa/Abidjan'))::date;
  v_sem text := to_char((now() at time zone 'Africa/Abidjan')::date, 'IYYY"-W"IW');
  v_sem_prec text := to_char((now() at time zone 'Africa/Abidjan')::date - 7, 'IYYY"-W"IW');
begin
  if coalesce(private.pheno_classe(), '') not in ('BM', 'ABM', 'ZH') then
    raise exception 'Réservé au pilotage (Branch Manager, Chef de Zone).' using errcode = 'PH001';
  end if;
  return query
  with pers as (
    select public.aflp_cluster_code(pr.cluster) as cl,
      count(*) filter (where pr.role in ('Unit Head', 'Assistant Unit Head'))::integer as n
    from public.profils pr where pr.actif group by 1
  ), pan as (
    select pp.id, pp.cluster_code as cl, pp.created_at
    from public.pheno_panels pp
    where pp.campaign_id = p_campaign and pp.statut = 'ACTIF'
  ), vis as (
    select v.panel_id, v.cluster_code as cl, v.semaine_iso, v.statut, v.recu_serveur_le, v.date_observation
    from public.pheno_visites v
    where v.campaign_id = p_campaign
  ), calc as (
    select c.code, c.zone_code,
      coalesce(pers.n, 0) as agents,
      (select count(*) from pan where pan.cl = c.code)::integer as actifs,
      (select count(*) from pan where pan.cl = c.code and not exists (
         select 1 from vis where vis.panel_id = pan.id and vis.semaine_iso = v_sem and vis.statut <> 'BROUILLON'))::integer as sans_sem,
      -- La semaine précédente ne compte que pour les champs déjà installés avant le lundi de cette semaine.
      (select count(*) from pan where pan.cl = c.code and (pan.created_at at time zone 'Africa/Abidjan')::date < v_debut and not exists (
         select 1 from vis where vis.panel_id = pan.id and vis.semaine_iso = v_sem_prec and vis.statut <> 'BROUILLON'))::integer as sans_prec,
      (select count(*) from vis where vis.cl = c.code and vis.statut = 'BROUILLON')::integer as brou,
      (select max(vis.recu_serveur_le) from vis where vis.cl = c.code and vis.statut <> 'BROUILLON') as derniere,
      (select v_jour - max(vis.date_observation) from vis where vis.cl = c.code and vis.statut <> 'BROUILLON')::integer as jours
    from public.aflp_clusters c
    left join pers on pers.cl = c.code
    where private.pheno_peut_lire_cluster(c.code)
  )
  select calc.code, calc.zone_code, calc.agents, calc.actifs, calc.sans_sem, calc.sans_prec, calc.brou, calc.derniere, calc.jours,
    case
      when calc.actifs = 0 and calc.agents > 0 then 'ALERTE'
      when calc.sans_prec > 0 then 'ALERTE'
      when calc.sans_sem > 0 then 'A_SUIVRE'
      when calc.actifs = 0 then 'HORS_DISPOSITIF'
      else 'OK'
    end,
    concat_ws(' ',
      case when calc.actifs = 0 and calc.agents > 0 then 'Aucun champ installé : les agents ne peuvent saisir aucune visite.' end,
      case when calc.sans_prec > 0 then calc.sans_prec || ' champ(s) sans visite reçue la semaine dernière (' || v_sem_prec || ').' end,
      case when calc.sans_sem > 0 then calc.sans_sem || ' champ(s) sans visite reçue cette semaine (' || v_sem || ').' end,
      case when calc.brou > 0 then calc.brou || ' visite(s) en brouillon, jamais soumise(s).' end,
      case when calc.actifs = 0 and calc.agents = 0 then 'Ni champ ni agent habilité.' end)
  from calc
  order by case when calc.actifs = 0 and calc.agents > 0 or calc.sans_prec > 0 then 0 when calc.sans_sem > 0 then 1 else 2 end,
    calc.zone_code, calc.code;
end $function$;

revoke all on function public.pheno_alertes_suivi(uuid) from public, anon;
grant execute on function public.pheno_alertes_suivi(uuid) to authenticated;
