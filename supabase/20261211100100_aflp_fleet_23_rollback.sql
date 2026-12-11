-- AFLP FLEET 23 — rollback : retire le cas VIDANGE_FAITE du lot hors ligne puis la RPC.
-- Les dossiers déjà créés par la RPC restent (ce sont des dossiers de maintenance ordinaires).
do $do$
declare v_def text := pg_get_functiondef('public.moto_sync_batch(jsonb)'::regprocedure);
        v_ligne text := E'        when ''VIDANGE_FAITE'' then public.moto_vidange_declarer_faite(v_payload)\n';
begin
  if position(v_ligne in v_def) > 0 then execute replace(v_def, v_ligne, ''); end if;
end $do$;
drop function if exists public.moto_vidange_declarer_faite(jsonb);
