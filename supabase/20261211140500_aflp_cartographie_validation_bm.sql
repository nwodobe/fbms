-- Exception ciblée : aucune autorisation sans configuration privée par environnement.
CREATE TABLE IF NOT EXISTS private.plot_map_self_validator (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  user_id uuid NOT NULL
);
REVOKE ALL ON private.plot_map_self_validator FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.plot_map_peut_valider_son_trace() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'private', 'pg_temp'
AS $allow$
  SELECT auth.uid() IS NOT NULL
    AND coalesce(private.plot_map_classe() = 'BM', false)
    AND EXISTS (
      SELECT 1 FROM private.plot_map_self_validator s
      WHERE s.singleton AND s.user_id = auth.uid()
    )
$allow$;
REVOKE ALL ON FUNCTION public.plot_map_peut_valider_son_trace() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.plot_map_peut_valider_son_trace() TO authenticated;

CREATE OR REPLACE FUNCTION public.plot_map_decider(p_geometry uuid, p_decision text, p_commentaire text DEFAULT NULL::text, p_version integer DEFAULT NULL::integer, p_exception boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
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
  if v.created_by = auth.uid() and not (p_decision = 'VALIDER' and public.plot_map_peut_valider_son_trace()) then raise exception 'Vous ne pouvez pas décider sur votre propre tracé : il revient à l''autre validateur (Branch Manager ou suppléant).' using errcode = 'PM001'; end if;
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
end $function$
;