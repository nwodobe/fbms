-- =====================================================================
-- MAPPING DES CHAMPS SANS RÉSEAU · migration 2 : circuit de validation des contours
-- ---------------------------------------------------------------------
-- Décision du Branch Manager du 11/12/2026 : plus de pré-vérification par le Chef
-- d'Unité ni de décision par le Chef de Zone. Tout contour soumis arrive directement
-- au Branch Manager. Un suppléant, Assistant Branch Manager désigné nommément par le
-- Branch Manager (paramètre « validation »), a exactement les mêmes droits.
--
--   * private.plot_map_peut_valider_contour() : Branch Manager, ou Assistant Branch
--     Manager dont le compte figure dans plot_map_parametres.validation.suppleants.
--     Un autre Assistant Branch Manager n'a AUCUN droit de validation.
--   * plot_map_decider : réservé à ces validateurs, sans « exception » ; jamais sur
--     son propre tracé (le contour du Branch Manager revient au suppléant).
--   * plot_map_classer_anomalie : mêmes validateurs.
--   * plot_map_preverifier : refuse avec un message clair (étape supprimée).
--   * plot_map_parametre_definir : accepte la clé « validation » (Branch Manager seul).
--   * Les contours déjà « SOUMIS » ne changent pas de statut : ils apparaissent
--     aussitôt dans la liste « À valider » du Branch Manager. Aucune donnée réécrite.
--
-- CE QUE LA MIGRATION NE FAIT PAS : elle ne désigne AUCUN suppléant (liste vide) et
-- ne change aucun rôle ni compte. La désignation se fait ensuite par le Branch
-- Manager dans l'application (Carte des parcelles > Validation des contours).
-- REJOUABLE : oui. Retour arrière : fichier _rollback.sql du même nom.
-- =====================================================================
begin;

insert into public.plot_map_parametres (cle, valeur) values ('validation', '{"circuit": "BRANCH_DIRECT", "suppleants": []}'::jsonb)
on conflict (cle) do nothing;

create or replace function private.plot_map_peut_valider_contour() returns boolean
language sql stable security definer set search_path = public, private, pg_temp as $$
  select case private.plot_map_classe()
    when 'BM' then true
    when 'ABM' then exists (select 1 from jsonb_array_elements_text(coalesce(private.plot_map_param('validation')->'suppleants', '[]'::jsonb)) s
                            where s = auth.uid()::text)
    else false end
$$;
revoke all on function private.plot_map_peut_valider_contour() from public, anon, authenticated;

create or replace function public.plot_map_preverifier(p_geometry uuid, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public, private, pg_temp as $$
begin
  -- Circuit du 11/12/2026 : plus de pré-vérification. Tout contour soumis va directement
  -- au Branch Manager ou à son suppléant. La signature est conservée pour les téléphones
  -- qui n'ont pas encore la nouvelle version : ils reçoivent un refus clair, sans effet.
  raise exception 'La pré-vérification n''existe plus : les contours soumis vont directement au Branch Manager ou à son suppléant.' using errcode = 'PM001';
end $$;

create or replace function public.plot_map_decider(p_geometry uuid, p_decision text, p_commentaire text default null,
                                                   p_version integer default null, p_exception boolean default false) returns jsonb
language plpgsql security definer set search_path = public, private, pg_temp as $$
declare v public.farmer_plot_geometries; v_classe text := private.plot_map_classe(); v_ancienne uuid; v_bloq int;
begin
  select * into v from public.farmer_plot_geometries where id = p_geometry for update;
  if v.id is null then raise exception 'Contour introuvable.' using errcode = 'PM002'; end if;
  if p_decision not in ('VALIDER','A_CORRIGER') then raise exception 'Décision inconnue.' using errcode = 'PM002'; end if;
  -- Circuit du 11/12/2026 : le Branch Manager, ou le suppléant qu'il a désigné, valide tout
  -- contour soumis, sans pré-vérification ni décision du Chef de Zone. p_exception est conservé
  -- pour la compatibilité des téléphones, mais n'a plus d'effet (toujours enregistré à faux).
  if not private.plot_map_peut_valider_contour() then
    raise exception 'Seuls le Branch Manager et son suppléant désigné valident les contours.' using errcode = 'PM001'; end if;
  if v.created_by = auth.uid() then raise exception 'Vous ne pouvez pas décider sur votre propre tracé : il revient à l''autre validateur (Branch Manager ou suppléant).' using errcode = 'PM001'; end if;
  if v.status <> 'SOUMIS' then raise exception 'Ce contour n''est plus en attente de décision (statut %).', v.status using errcode = 'PM409'; end if;
  if p_version is not null and p_version <> v.row_version then raise exception 'Le contour a changé depuis votre lecture : rechargez la page.' using errcode = 'PM409'; end if;
  if p_decision = 'A_CORRIGER' then
    if length(btrim(coalesce(p_commentaire, ''))) < 5 then raise exception 'Expliquez ce qu''il faut corriger.' using errcode = 'PM002'; end if;
    update public.farmer_plot_geometries set status = 'A_CORRIGER', decided_by = auth.uid(), decided_at = now(), decision_comment = btrim(p_commentaire),
           decision_exception = false, row_version = row_version + 1 where id = v.id;
    update public.farmer_plots set mapping_status = 'A_CORRIGER', updated_by = auth.uid() where id = v.plot_id;
  else
    select count(*) into v_bloq from public.farmer_plot_anomalies where geometry_id = v.id and statut = 'OUVERTE' and bloquante;
    if v_bloq > 0 then raise exception 'Validation impossible : % anomalie(s) bloquante(s) à traiter d''abord.', v_bloq using errcode = 'PM001'; end if;
    select id into v_ancienne from public.farmer_plot_geometries where plot_id = v.plot_id and status = 'VALIDE' for update;
    if v_ancienne is not null then update public.farmer_plot_geometries set status = 'REMPLACE', row_version = row_version + 1 where id = v_ancienne; end if;
    update public.farmer_plot_geometries set status = 'VALIDE', decided_by = auth.uid(), decided_at = now(), decision_comment = nullif(btrim(p_commentaire), ''),
           decision_exception = false, row_version = row_version + 1 where id = v.id;
    update public.farmer_plots set mapping_status = 'VALIDE', current_geometry_id = v.id, mapped_area_ha = round(v.area_m2 / 10000, 4),
           mapped_area_method = case v.method when 'SATELLITE' then 'SATELLITE_ESTIMEE' when 'GPS_POINTS' then 'GPS_MESUREE' when 'IMPORT_FICHIER' then 'IMPORT_FICHIER' else 'MIXTE' end,
           updated_by = auth.uid()
     where id = v.plot_id;
  end if;
  perform private.plot_map_journaliser(v.plot_id, v.id, case when p_decision = 'VALIDER' then 'VALIDER' else 'DEMANDER_CORRECTION' end
    || case when v_classe = 'ABM' then '_SUPPLEANT' else '' end,
    jsonb_build_object('status', v.status, 'remplace', v_ancienne), null, p_commentaire);
  return jsonb_build_object('statut', 'ACCEPTEE', 'decision', p_decision);
end $$;

create or replace function public.plot_map_classer_anomalie(p_anomalie uuid, p_classification text, p_justification text) returns jsonb
language plpgsql security definer set search_path = public, private, pg_temp as $$
declare a public.farmer_plot_anomalies; v_classe text := private.plot_map_classe(); v_ok text[];
begin
  select * into a from public.farmer_plot_anomalies where id = p_anomalie for update;
  if a.id is null then raise exception 'Anomalie introuvable.' using errcode = 'PM002'; end if;
  if not private.plot_map_peut_valider_contour() then
    raise exception 'Seuls le Branch Manager et son suppléant désigné traitent les anomalies des contours.' using errcode = 'PM001'; end if;
  if a.statut <> 'OUVERTE' then raise exception 'Anomalie déjà traitée.' using errcode = 'PM409'; end if;
  if length(btrim(coalesce(p_justification, ''))) < 10 then raise exception 'Justification d''au moins 10 caractères obligatoire.' using errcode = 'PM002'; end if;
  v_ok := case a.type
    when 'CHEVAUCHEMENT' then array['LEGITIME_FAMILIAL','LIMITE_PARTAGEE','ERREUR_TRACE','SUPERPOSITION_DECLAREE']
    when 'CONFLIT_VERSION' then array['CONFLIT_TRAITE']
    when 'ECART_SUPERFICIE' then array['ECART_CONFIRME','ECART_A_CORRIGER']
    when 'PRECISION_GPS' then array['PRECISION_ACCEPTEE','ERREUR_TRACE'] end;
  if not (p_classification = any(v_ok)) then raise exception 'Classement non prévu pour ce type d''anomalie.' using errcode = 'PM002'; end if;
  update public.farmer_plot_anomalies set statut = 'RESOLUE', classification = p_classification, justification = btrim(p_justification),
         decided_by = auth.uid(), decided_at = now() where id = a.id;
  -- Une erreur de tracé renvoie le contour concerné en correction (jamais de modification de la géométrie).
  if p_classification in ('ERREUR_TRACE','ECART_A_CORRIGER') then
    update public.farmer_plot_geometries set status = 'A_CORRIGER', decided_by = auth.uid(), decided_at = now(),
           decision_comment = 'Anomalie ' || a.type || ' : ' || btrim(p_justification), row_version = row_version + 1
     where id = a.geometry_id and status = 'SOUMIS';
    update public.farmer_plots set mapping_status = 'A_CORRIGER' where id = a.plot_id and mapping_status = 'SOUMIS';
  end if;
  perform private.plot_map_journaliser(a.plot_id, a.geometry_id, 'CLASSER_ANOMALIE', jsonb_build_object('type', a.type), jsonb_build_object('classification', p_classification), p_justification);
  return jsonb_build_object('statut', 'ACCEPTEE');
end $$;

create or replace function public.plot_map_parametre_definir(p_cle text, p_valeur jsonb) returns jsonb
language plpgsql security definer set search_path = public, private, pg_temp as $$
declare v_avant jsonb;
begin
  if private.plot_map_classe() is distinct from 'BM' then raise exception 'Paramétrage réservé au Branch Manager.' using errcode = 'PM001'; end if;
  if p_cle not in ('activation','imagerie','seuils','validation') or jsonb_typeof(p_valeur) <> 'object' then raise exception 'Paramètre inconnu.' using errcode = 'PM002'; end if;
  -- Imagerie : « aucun », « osm » (plan), « esri » (ArcGIS Location Platform, Static Basemap Tiles arcgis/imagery,
  -- clé d'API à portée « basemaps » restreinte par référent) ou « tms » (orthophoto dont ANAGROCI détient les droits
  -- ou sous licence libre, avec attribution). Toute imagerie exige une licence confirmée par le Branch Manager.
  if p_cle = 'imagerie' then
    if coalesce(p_valeur->>'fournisseur', 'aucun') not in ('aucun','osm','esri','tms') then raise exception 'Fournisseur d''imagerie inconnu.' using errcode = 'PM002'; end if;
    if p_valeur->>'fournisseur' in ('esri','tms') and not coalesce((p_valeur->>'licence_confirmee')::boolean, false) then
      raise exception 'Imagerie satellite : la licence doit être confirmée avant activation.' using errcode = 'PM001'; end if;
    if p_valeur->>'fournisseur' = 'esri' and length(coalesce(p_valeur->>'cle', '')) < 20 then
      raise exception 'Esri : collez la clé d''API ArcGIS Location Platform (portée « basemaps », restreinte au site FBMS).' using errcode = 'PM002'; end if;
    if p_valeur->>'fournisseur' = 'tms' and (coalesce(p_valeur->>'url', '') !~ '^https://[^ ]+\{z\}[^ ]*\{x\}[^ ]*\{y\}' or length(coalesce(p_valeur->>'attribution', '')) < 3 or length(coalesce(p_valeur->>'licence', '')) < 3) then
      raise exception 'Orthophoto : adresse https avec {z}/{x}/{y}, attribution et licence obligatoires.' using errcode = 'PM002'; end if;
  end if;
  -- Validation des contours : le suppléant est un Assistant Branch Manager actif, désigné
  -- nommément (au plus deux). Le Branch Manager reste toujours validateur.
  if p_cle = 'validation' then
    if jsonb_typeof(coalesce(p_valeur->'suppleants', '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_valeur->'suppleants', '[]'::jsonb)) > 2 then
      raise exception 'Suppléants : une liste de deux comptes au plus.' using errcode = 'PM002'; end if;
    if exists (select 1 from jsonb_array_elements_text(coalesce(p_valeur->'suppleants', '[]'::jsonb)) s
               where not exists (select 1 from public.profils pr where pr.user_id::text = s and pr.actif and pr.role = 'Assistant Branch Manager')) then
      raise exception 'Le suppléant doit être un Assistant Branch Manager actif.' using errcode = 'PM002'; end if;
    p_valeur := jsonb_build_object('circuit', 'BRANCH_DIRECT', 'suppleants', coalesce(p_valeur->'suppleants', '[]'::jsonb));
  end if;
  select valeur into v_avant from public.plot_map_parametres where cle = p_cle for update;
  insert into public.plot_map_parametres (cle, valeur, maj_le, maj_par) values (p_cle, p_valeur, now(), auth.uid())
  on conflict (cle) do update set valeur = excluded.valeur, maj_le = now(), maj_par = auth.uid();
  insert into public.farmer_plot_map_events (plot_id, acteur, acteur_role, action, avant, apres)
  values ('00000000-0000-0000-0000-000000000000', auth.uid(), 'BM', 'PARAMETRE_' || upper(p_cle),
          case when v_avant ? 'cle' then (v_avant - 'cle') || jsonb_build_object('cle_fin', right(v_avant->>'cle', 4)) else v_avant end,
          case when p_valeur ? 'cle' then (p_valeur - 'cle') || jsonb_build_object('cle_fin', right(p_valeur->>'cle', 4)) else p_valeur end);   -- la clé n'est jamais recopiée dans le journal
  return jsonb_build_object('statut', 'ACCEPTEE');
end $$;

commit;
