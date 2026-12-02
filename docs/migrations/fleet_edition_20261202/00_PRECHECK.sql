-- AFLP FLEET — édition affectations/documents : contrôle AVANT application (lecture seule).
-- Attendu : 0 ligne dans « deja_presentes », 6 lignes dans « prerequis ».
select 'deja_presentes' as controle, proname from pg_proc
 where pronamespace = 'public'::regnamespace and proname in ('moto_document_modifier','moto_affectation_modifier');
select 'prerequis' as controle, n.nspname || '.' || p.proname as fonction
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where (n.nspname, p.proname) in (('private','moto_exiger_classe'),('private','moto_charger'),('private','moto_peut_operer'),
                                  ('private','moto_stockage_valide'),('private','moto_recalculer_statuts'),('public','moto_preaffecter'))
 order by 2;
