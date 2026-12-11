-- =====================================================================
-- MAPPING DES CHAMPS SANS RÉSEAU · RETOUR ARRIÈRE de la migration 1
-- ---------------------------------------------------------------------
-- Remet plot_map_sync_batch à l'identique de 20261120090100 (type ACCORD_GPS
-- retiré) et supprime la fonction d'accord hors ligne.
-- NE DÉTRUIT AUCUNE DONNÉE : les décisions déjà ajoutées à farmer_consents et
-- les lignes du journal restent. Les accords encore en file sur les téléphones
-- seront refusés (« Type d'opération inconnu ») jusqu'à la remise en service.
-- REJOUABLE : oui.
-- =====================================================================
begin;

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

drop function if exists private.plot_map_accord_gps_hors_ligne(jsonb);

commit;
