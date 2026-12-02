-- AFLP FLEET — édition affectations/documents : contrôle APRÈS application (lecture seule).
-- Attendu : 2 lignes, security_definer = true, anon_execute = false, auth_execute = true.
select p.proname, p.prosecdef as security_definer,
       has_function_privilege('anon', p.oid, 'execute') as anon_execute,
       has_function_privilege('authenticated', p.oid, 'execute') as auth_execute
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace and p.proname in ('moto_document_modifier','moto_affectation_modifier')
 order by 1;
