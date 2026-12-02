-- AFLP FLEET — édition affectations/documents : retour arrière.
-- Supprime uniquement les deux fonctions ajoutées. Les modifications déjà faites
-- restent dans les tables et dans le journal immuable (moto_journal).
drop function if exists public.moto_document_modifier(uuid, jsonb, text);
drop function if exists public.moto_affectation_modifier(uuid, jsonb, text);
notify pgrst, 'reload schema';
