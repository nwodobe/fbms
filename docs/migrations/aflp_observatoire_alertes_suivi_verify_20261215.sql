-- Contrôles après application (lecture seule).
-- 1. La fonction existe, en SECURITY DEFINER, exécutable par authenticated seulement.
select p.proname, p.prosecdef,
  has_function_privilege('anon', p.oid, 'execute') as anon_peut,
  has_function_privilege('authenticated', p.oid, 'execute') as authentifie_peut
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'pheno_alertes_suivi';
-- 2. Sans session (auth.uid() nul), l'appel doit être refusé (PH001).
--    select * from public.pheno_alertes_suivi((select id from campaigns where is_current limit 1));
-- 3. Depuis l'application, connecté en Branch Manager : six lignes, une par cluster.
