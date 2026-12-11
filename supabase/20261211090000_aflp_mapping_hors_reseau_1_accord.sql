-- =====================================================================
-- MAPPING DES CHAMPS SANS RÉSEAU · migration 1 : accord GPS recueilli hors ligne
-- ---------------------------------------------------------------------
-- Décision du Branch Manager du 11/12/2026 : au champ, sans réseau, l'agent coche
-- « Accord recueilli » et continue. Pas de photo, pas de signature : le
-- consentement est recueilli en amont. Le téléphone note la date, l'heure, l'agent
-- et sa position ; l'accord part dans la file hors ligne AVANT le point GPS et le
-- contour, et le serveur le revérifie à la réception.
--
-- RÈGLES DU SERVEUR (l'écran n'est qu'un reflet)
--   * Mêmes droits que la localisation : UH / AUH de son cluster, Branch Manager,
--     cluster pilote activé, producteur dans le périmètre.
--   * Heure de recueil obligatoire : ni dans le futur (10 min de tolérance), ni plus
--     vieille que 30 jours.
--   * Le producteur a déjà accordé la portée GPS : rien n'est ajouté (ACCEPTEE).
--   * Le producteur avait REFUSÉ ou RETIRÉ son accord, ou une décision plus récente
--     que la case existe : CONFLIT. Rien n'est écrit ; une nouvelle décision se prend
--     avec réseau, formulaire complet. Une case cochée hors ligne ne renverse jamais
--     un refus enregistré.
--   * Sinon : une décision est AJOUTÉE à farmer_consents (registre append-only),
--     portée « gps » accordée, autres portées déjà accordées conservées, méthode
--     VERBAL, source FIELD_GPS_OFFLINE_CHECKBOX, datée de l'heure de recueil.
--     La position de l'agent va dans le journal de cartographie, pas dans le registre.
--   * plot_map_sync_batch reçoit le type ACCORD_GPS ; le reste est inchangé.
--
-- ORDRE DE MISE EN SERVICE : cette migration AVANT la publication de l'application.
-- Un téléphone qui envoie ACCORD_GPS à un serveur sans cette migration reçoit
-- « Type d'opération inconnu » et le point GPS qui suit est refusé (rien n'est perdu
-- sur le téléphone : « Réessayer » après la migration).
-- REJOUABLE : oui. Retour arrière : fichier _rollback.sql du même nom.
-- =====================================================================
begin;

create or replace function private.plot_map_accord_gps_hors_ligne(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v_plot uuid := nullif(p->>'plot_id', '')::uuid;
  v_le timestamptz := nullif(p->>'recueilli_le', '')::timestamptz;
  v_version text := coalesce(nullif(btrim(p->>'text_version'), ''), 'AFLP-GPS-CONSENT-2026.2');
  cx record; r public.farmer_consents; v_scopes jsonb := '{}'::jsonb; v_statut text; v_id uuid; v_tous boolean;
  v_portees text[] := array['identity','agriculture','gps','photos','training','inspections','transactions'];
  v_pos jsonb;
begin
  if auth.uid() is null or private.plot_map_classe() is null then raise exception 'Accès refusé.' using errcode = 'PM001'; end if;
  if v_plot is null then raise exception 'Parcelle manquante.' using errcode = 'PM002'; end if;
  select * into cx from private.plot_map_contexte(v_plot);
  if cx.plot_id is null or cx.deleted then raise exception 'Parcelle introuvable.' using errcode = 'PM002'; end if;
  if cx.cluster_code is null then raise exception 'Le village de cette parcelle n''est rattaché à aucun cluster AFLP.' using errcode = 'PM002'; end if;
  if not private.plot_map_actif('localisation', cx.cluster_code) then raise exception 'La localisation des champs n''est pas encore activée.' using errcode = 'PM001'; end if;
  if not private.plot_map_peut_saisir(cx.cluster_code, cx.producteur_id) then raise exception 'Cette parcelle est hors de votre périmètre.' using errcode = 'PM001'; end if;
  if coalesce((p->>'accord_recueilli')::boolean, false) is not true then raise exception 'La case « Accord recueilli » n''est pas cochée.' using errcode = 'PM002'; end if;
  if v_le is null then raise exception 'Heure de recueil de l''accord manquante.' using errcode = 'PM002'; end if;
  if v_le > now() + interval '10 minutes' then raise exception 'Heure du téléphone dans le futur : corrigez l''heure du téléphone.' using errcode = 'PM002'; end if;
  if v_le < now() - interval '30 days' then raise exception 'Accord recueilli il y a plus de 30 jours : faites-le confirmer par le producteur avec réseau.' using errcode = 'PM002'; end if;
  if v_version !~ '^AFLP-GPS-CONSENT-' then raise exception 'Version du texte d''accord inconnue.' using errcode = 'PM002'; end if;

  perform pg_advisory_xact_lock(hashtextextended('farmer_consent:' || cx.producteur_id, 0));
  select * into r from public.farmer_consents c where c.producteur_id = cx.producteur_id
   order by c.event_order desc nulls last, c.created_at desc limit 1;
  v_pos := case when p ? 'latitude' and nullif(p->>'latitude', '') is not null
    then jsonb_build_object('latitude', round((p->>'latitude')::numeric, 7), 'longitude', round((p->>'longitude')::numeric, 7),
                            'precision_m', round(nullif(p->>'precision_m', '')::numeric, 2)) end;

  -- Déjà accordé : rien à ajouter, le registre n'est pas touché.
  if r.id is not null and r.status in ('GRANTED','PARTIAL') and coalesce((r.scopes->>'gps')::boolean, false) then
    perform private.plot_map_journaliser(v_plot, null, 'ACCORD_GPS_HORS_LIGNE_DEJA_ACCORDE', null,
      jsonb_build_object('recueilli_le', v_le, 'position_agent', v_pos, 'consentement', private.plot_map_consentement_ref(cx.producteur_id)), null);
    return jsonb_build_object('statut', 'ACCEPTEE', 'plot_id', v_plot, 'deja_accorde', true, 'recu_serveur_le', now());
  end if;
  -- Une décision prise APRÈS la case (par exemple un refus enregistré avec réseau) l'emporte.
  if exists (select 1 from public.farmer_consents c where c.producteur_id = cx.producteur_id and c.consent_at > v_le) then
    raise exception 'Une décision du producteur plus récente que la case cochée existe déjà. Rien n''a été enregistré : vérifiez avec lui, avec réseau.' using errcode = 'PM409'; end if;
  if r.id is not null and (r.status in ('REFUSED','WITHDRAWN') or (r.scopes ? 'gps' and not coalesce((r.scopes->>'gps')::boolean, false))) then
    raise exception 'Le producteur avait refusé ou retiré son accord GPS. Une case cochée hors ligne ne remplace pas ce refus : enregistrez sa nouvelle décision avec réseau.' using errcode = 'PM409'; end if;

  if r.id is not null and r.status in ('GRANTED','PARTIAL') then v_scopes := coalesce(r.scopes, '{}'::jsonb); end if;
  v_scopes := v_scopes || jsonb_build_object('gps', true);
  select bool_and(coalesce((v_scopes->>k)::boolean, false)) into v_tous from unnest(v_portees) k;
  v_statut := case when v_tous then 'GRANTED' else 'PARTIAL' end;
  insert into public.farmer_consents (producteur_id, status, scopes, consent_at, method, text_version, agent_id, created_by, source, notes)
  values (cx.producteur_id, v_statut, v_scopes, v_le, 'VERBAL', v_version, auth.uid(), auth.uid(), 'FIELD_GPS_OFFLINE_CHECKBOX',
          'Accord GPS recueilli au champ sans réseau : case « Accord recueilli » cochée par l''agent le '
          || to_char(v_le at time zone 'UTC', 'DD/MM/YYYY HH24:MI') || ' (UTC), reçu par le serveur au retour du réseau. Consentement recueilli en amont, sans photo ni signature (décision du Branch Manager du 11/12/2026).')
  returning id into v_id;
  perform private.plot_map_journaliser(v_plot, null, 'ACCORD_GPS_HORS_LIGNE', null,
    jsonb_build_object('consent_id', v_id, 'recueilli_le', v_le, 'position_agent', v_pos, 'device_id', p->>'device_id',
                       'consentement', private.plot_map_consentement_ref(cx.producteur_id)), null);
  return jsonb_build_object('statut', 'ACCEPTEE', 'plot_id', v_plot, 'consent_id', v_id, 'recu_serveur_le', now());
end $$;

revoke all on function private.plot_map_accord_gps_hors_ligne(jsonb) from public, anon, authenticated;

-- ------------------------------------------------------------ file hors ligne : type ACCORD_GPS ajouté
create or replace function public.plot_map_sync_batch(p_operations jsonb) returns jsonb
language plpgsql security definer set search_path = public, private, pg_temp as $$
declare v_op jsonb; v_cle text; v_hash text; v_recu private.plot_map_sync_recus; v_res jsonb; v_out jsonb := '[]'::jsonb; v_payload jsonb; v_diag text;
begin
  if auth.uid() is null or private.plot_map_classe() is null then raise exception 'Accès refusé.' using errcode = 'PM001'; end if;
  if jsonb_typeof(p_operations) <> 'array' then raise exception 'Lot invalide.' using errcode = 'PM002'; end if;
  if jsonb_array_length(p_operations) > 30 then raise exception 'Lot trop volumineux (30 opérations au plus).' using errcode = 'PM002'; end if;
  for v_op in select * from jsonb_array_elements(p_operations) loop
    v_cle := v_op->>'idempotency_key';
    if coalesce(v_cle, '') = '' or length(v_cle) > 200 then
      v_out := v_out || jsonb_build_object('idempotency_key', v_cle, 'statut', 'REJETEE', 'message', 'Clé d''idempotence manquante.'); continue;
    end if;
    v_hash := private.plot_map_hex(jsonb_build_object('type', v_op->'type', 'payload', coalesce(v_op->'payload', '{}'::jsonb))::text);
    perform pg_advisory_xact_lock(hashtextextended('plot_map_sync:' || v_cle, 0));
    select * into v_recu from private.plot_map_sync_recus where idempotency_key = v_cle;
    if found then
      if v_recu.user_id = auth.uid() and v_recu.request_hash = v_hash then v_out := v_out || (v_recu.resultat || jsonb_build_object('idempotency_key', v_cle, 'rejoue', true));
      else v_out := v_out || jsonb_build_object('idempotency_key', v_cle, 'statut', 'REJETEE', 'message', 'Clé d''idempotence déjà utilisée pour une autre demande.'); end if;
      continue;
    end if;
    v_payload := coalesce(v_op->'payload', '{}'::jsonb) || jsonb_build_object('device_id', v_op->>'device_id', 'created_at_client', v_op->>'created_at_client', 'client_operation_id', v_cle);
    begin
      case v_op->>'type'
        when 'LOCALISER' then v_res := public.plot_map_localiser(v_payload);
        when 'AJOUTER_PARCELLE' then v_res := public.plot_map_ajouter_parcelle(v_payload);
        when 'SOUMETTRE_CONTOUR' then v_res := public.plot_map_soumettre(v_payload);
        when 'ACCORD_GPS' then v_res := private.plot_map_accord_gps_hors_ligne(v_payload);
        else raise exception 'Type d''opération inconnu : %.', v_op->>'type' using errcode = 'PM002';
      end case;
    exception
      when sqlstate 'PM409' then v_res := jsonb_build_object('statut', 'CONFLIT', 'code', 'PM409', 'message', sqlerrm);
      when sqlstate 'PM001' then v_res := jsonb_build_object('statut', 'REJETEE', 'code', 'PM001', 'message', sqlerrm);
      when sqlstate 'PM002' then v_res := jsonb_build_object('statut', 'REJETEE', 'code', 'PM002', 'message', sqlerrm);
      when others then
        v_diag := substr(private.plot_map_hex(gen_random_uuid()::text), 1, 10);
        insert into public.farmer_plot_map_events (plot_id, acteur, acteur_role, action, apres)
        values (coalesce(nullif(v_payload->>'plot_id', '')::uuid, '00000000-0000-0000-0000-000000000000'), auth.uid(), private.plot_map_classe(), 'ERREUR_TECHNIQUE',
                jsonb_build_object('diagnostic', v_diag, 'sqlstate', sqlstate, 'detail', sqlerrm, 'type', v_op->>'type'));
        v_res := jsonb_build_object('statut', 'REJETEE', 'code', 'TECHNIQUE', 'diagnostic', v_diag,
          'message', 'Opération refusée par le serveur (erreur technique). Communiquez le code ' || v_diag || ' à votre Chef de Zone.');
    end;
    v_res := v_res || jsonb_build_object('idempotency_key', v_cle, 'recu_serveur_le', coalesce(v_res->'recu_serveur_le', to_jsonb(now())));
    if v_res->>'statut' = 'ACCEPTEE' then
      insert into private.plot_map_sync_recus (idempotency_key, user_id, request_hash, resultat) values (v_cle, auth.uid(), v_hash, v_res)
      on conflict (idempotency_key) do nothing;
    end if;
    v_out := v_out || v_res;
  end loop;
  return jsonb_build_object('resultats', v_out, 'serveur_le', now());
end $$;

revoke all on function public.plot_map_sync_batch(jsonb) from public, anon;
grant execute on function public.plot_map_sync_batch(jsonb) to authenticated;

commit;
