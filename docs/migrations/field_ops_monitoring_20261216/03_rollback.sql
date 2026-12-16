-- =====================================================================
-- FIELD OPERATIONS MONITORING · retour arrière complet de la migration 1
-- Supprime les points, missions, paramètres et journal FOM. Irréversible :
-- exporter d'abord ce qui doit être conservé.
-- =====================================================================
begin;
-- Migration 4 : le déclencheur vit sur une table Fleet qui, elle, reste.
drop trigger if exists fom_depuis_fleet_trg on public.moto_missions;
drop function if exists private.fom_depuis_fleet();
drop function if exists private.fom_villages_depuis_texte(text, text);
drop function if exists private.fom_normaliser(text);
drop function if exists public.fom_purger();
drop function if exists public.fom_journal_consultations(integer);
drop function if exists public.fom_rapport(date, date);
drop function if exists public.fom_historique_agent(uuid, date, date);
drop function if exists public.fom_missions_rapprochement(date, date);
drop function if exists public.fom_dernieres_positions();
drop function if exists public.fom_etat_collecte();
drop function if exists public.fom_agents();
drop function if exists public.fom_points_sync(jsonb);
drop function if exists public.fom_mon_etat();
drop function if exists public.fom_mission_annuler(uuid, text);
drop function if exists public.fom_mission_enregistrer(jsonb);
drop function if exists public.fom_desactiver(text);
drop function if exists public.fom_activer(text[], text);
drop function if exists private.fom_exiger_planificateur();
drop function if exists private.fom_dans_perimetre(text);
drop function if exists private.fom_perimetre();
drop function if exists private.fom_est_chef_zone();
drop function if exists private.fom_exiger_superviseur();
drop function if exists private.fom_collecte_active_pour(uuid);
drop function if exists private.fom_journaliser(text, jsonb);
drop function if exists private.fom_distance_m(numeric, numeric, numeric, numeric);
drop function if exists private.fom_cluster_de(uuid);
drop function if exists private.fom_est_superviseur();
drop function if exists private.fom_role();
drop table if exists public.fom_points;
drop table if exists public.fom_missions;
drop table if exists private.fom_journal;
drop table if exists private.fom_parametres;
commit;
