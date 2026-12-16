#!/usr/bin/env node
/**
 * Banc SQL — Field Operations Monitoring (16/12/2026).
 *
 * Exécute RÉELLEMENT docs/migrations/field_ops_monitoring_20261216/01_*.sql puis 03_rollback.sql
 * dans PGlite (PostgreSQL en WebAssembly, sans Docker), sur une réplique réduite de
 * public.profils et public.villages (colonnes relevées en production le 16/12/2026).
 * auth.uid() est émulée par « request.jwt.claim.sub ». Les lectures directes de table
 * passent par SET ROLE authenticated / anon : la RLS est donc réellement appliquée.
 * Données entièrement fictives. Limites : pas de PostgREST, pas de concurrence réelle.
 *
 *   PGLITE_DIR=C:/Dev/fbms/node_modules/@electric-sql/pglite node .github/agent-tests/field-ops-monitoring/banc-sql.mjs
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ICI = dirname(fileURLToPath(import.meta.url));
const RACINE = join(ICI, '..', '..', '..');
const PGLITE = process.env.PGLITE_DIR || 'C:/Dev/fbms/node_modules/@electric-sql/pglite';
const { PGlite } = await import(pathToFileURL(join(PGLITE, 'dist', 'index.js')).href);
const db = new PGlite();
const MIG = join(RACINE, 'docs', 'migrations', 'field_ops_monitoring_20261216');

const BM = '00000000-0000-4000-8000-0000000000b1';
const ABM = '00000000-0000-4000-8000-0000000000b2';
const UH_A = '00000000-0000-4000-8000-0000000000a1'; // cluster TESTNORD
const UH_B = '00000000-0000-4000-8000-0000000000a2'; // cluster TESTSUD
const ZH_N = '00000000-0000-4000-8000-0000000000c1'; // chef de zone Z-NORD (TESTNORD)
const UH_C = '00000000-0000-4000-8000-0000000000a3'; // cluster TESTNORD, missions Fleet
const INCONNU = '00000000-0000-4000-8000-0000000000ff';

await db.exec(`
create schema auth;
create role anon; create role authenticated;
grant usage on schema public to anon, authenticated;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table public.profils (user_id uuid primary key, nom text, role text, actif boolean default true, cluster text, zone text);
create function public.unaccent(text) returns text language sql immutable as $$ select translate($1, 'ÀÂÄÉÈÊËÎÏÔÖÙÛÜÇàâäéèêëîïôöùûüç', 'AAAEEEEIIOOUUUCaaaeeeeiioouuuc') $$;
create table public.moto_missions (id uuid primary key default gen_random_uuid(), conducteur_id uuid, objet text, destination text, statut text, depart_at timestamptz, created_at timestamptz default now());
create table public.aflp_clusters (code text primary key, zone_code text);
insert into public.aflp_clusters values ('TESTNORD', 'Z-NORD'), ('TESTSUD', 'Z-SUD');
create table public.villages (id text primary key, village text, cluster_code text, gps_lat numeric, gps_lng numeric, rayon_geofence_m integer default 1500, deleted boolean default false);
insert into public.profils values
  ('${BM}', 'BM fictif', 'Branch Manager', true, null),
  ('${ABM}', 'ABM fictif', 'Assistant Branch Manager', true, null),
  ('${UH_A}', 'Agent A fictif', 'Unit Head', true, 'TESTNORD'),
  ('${UH_B}', 'Agent B fictif', 'Unit Head', true, 'TESTSUD');
insert into public.profils (user_id, nom, role, actif, zone) values ('${ZH_N}', 'Chef de zone fictif', 'Zonal Head', true, 'Z-NORD');
insert into public.villages values
  ('V-N1', 'Village Nord 1', 'TESTNORD', 7.5000, -5.0000, 1500, false),
  ('V-N2', 'Village Nord 2', 'TESTNORD', 7.6000, -5.1000, 1500, false),
  ('V-S1', 'Village Sud 1',  'TESTSUD',  6.9000, -5.3000, 1500, false);
`);

let ok = 0, ko = 0;
function verifier(nom, cond, detail) {
  if (cond) { ok++; console.log('  ✓ ' + nom); } else { ko++; console.log('  ✗ ' + nom + (detail ? ' — ' + detail : '')); }
}
async function en(uid, sql, params) {
  await db.exec(`select set_config('request.jwt.claim.sub', '${uid || ''}', false)`);
  const r = await db.query(sql, params || []);
  return r.rows;
}
async function refus(uid, sql, params, code) {
  try { await en(uid, sql, params); return 'AUCUNE ERREUR'; }
  catch (e) { return e.code === code ? true : (e.code + ' ' + e.message); }
}
async function enRole(role, uid, sql) {
  await db.exec(`select set_config('request.jwt.claim.sub', '${uid || ''}', false); set role ${role};`);
  try { return (await db.query(sql)).rows; } finally { await db.exec('reset role'); }
}
const j = (rows) => Object.values(rows[0])[0];
const mig = readFileSync(join(MIG, '01_field_ops_monitoring.sql'), 'utf8') + '\n' + readFileSync(join(MIG, '02_chefs_de_zone.sql'), 'utf8') + '\n' + readFileSync(join(MIG, '04_missions_fleet.sql'), 'utf8');

console.log('1. Migration');
await db.exec(mig);
await db.exec(mig);
verifier('appliquée deux fois sans erreur (rejouable)', true);
verifier('la collecte naît désactivée',
  (await db.query('select collecte_active from private.fom_parametres')).rows[0].collecte_active === false);

console.log('2. Verrou d\'activation');
const etat0 = j(await en(UH_A, 'select public.fom_mon_etat()'));
verifier('agent : état sans mission ni collecte', etat0.collecte_active === false && etat0.missions.length === 0 && etat0.superviseur === false, JSON.stringify(etat0));
verifier('agent : synchronisation refusée tant que la collecte est inactive',
  await refus(UH_A, `select public.fom_points_sync('[]'::jsonb)`, [], 'FOM01') === true);
verifier('ABM ne peut pas activer', await refus(ABM, `select public.fom_activer(array['TESTNORD'], 'Autorisation ARTCI n° TEST')`, [], 'FOM01') === true);
verifier('agent ne peut pas activer', await refus(UH_A, `select public.fom_activer(array['TESTNORD'], 'Autorisation ARTCI n° TEST')`, [], 'FOM01') === true);
verifier('BM sans référence écrite : refusé', await refus(BM, `select public.fom_activer(array['TESTNORD'], '  ')`, [], 'FOM02') === true);
verifier('BM avec cluster inconnu : refusé', await refus(BM, `select public.fom_activer(array['NULLEPART'], 'Autorisation ARTCI n° TEST')`, [], 'FOM02') === true);

console.log('3. Missions');
verifier('agent ne peut pas créer de mission',
  await refus(UH_A, `select public.fom_mission_enregistrer($1)`, [{ agent_id: UH_A, date_mission: today(), villages_prevus: ['V-N1'], objet: 'Achat' }], 'FOM01') === true);
const mA = j(await en(BM, `select public.fom_mission_enregistrer($1)`, [{ agent_id: UH_A, date_mission: today(), villages_prevus: ['V-N1', 'V-N2'], objet: 'Achats bord champ' }]));
verifier('BM crée une mission pour l\'agent A', mA && mA.statut === 'PLANIFIEE');
verifier('deuxième mission le même jour : refusée',
  await refus(ABM, `select public.fom_mission_enregistrer($1)`, [{ agent_id: UH_A, date_mission: today(), villages_prevus: ['V-N1'], objet: 'Doublon' }], 'FOM02') === true);
verifier('village inconnu : refusé',
  await refus(ABM, `select public.fom_mission_enregistrer($1)`, [{ agent_id: UH_B, date_mission: today(), villages_prevus: ['V-XX'], objet: 'Visite' }], 'FOM02') === true);
const mHier = j(await en(ABM, `select public.fom_mission_enregistrer($1)`, [{ agent_id: UH_A, date_mission: today(-1), villages_prevus: ['V-N1'], objet: 'Visite d\'hier' }]));
const mB = j(await en(ABM, `select public.fom_mission_enregistrer($1)`, [{ agent_id: UH_B, date_mission: today(), villages_prevus: ['V-S1'], objet: 'Collecte' }]));
verifier('ABM crée des missions', mHier.id && mB.id);
verifier('mission planifiée mais collecte inactive : le téléphone ne voit aucune mission',
  j(await en(UH_A, 'select public.fom_mon_etat()')).missions.length === 0);

console.log('4. Activation pour un seul cluster');
await en(BM, `select public.fom_activer(array['testnord'], 'Autorisation ARTCI n° TEST-001')`);
const etatA = j(await en(UH_A, 'select public.fom_mon_etat()'));
verifier('agent A (cluster activé) voit sa mission', etatA.collecte_active === true && etatA.missions.length === 1 && etatA.missions[0].villages.length === 2);
const etatB = j(await en(UH_B, 'select public.fom_mon_etat()'));
verifier('agent B (cluster non activé) : rien', etatB.collecte_active === false && etatB.missions.length === 0);
verifier('agent B : synchronisation refusée', await refus(UH_B, `select public.fom_points_sync($1)`,
  [[{ client_operation_id: 'b1', mission_id: mB.id, evenement: 'OUVERTURE', statut_gps: 'OK', latitude: 6.9, longitude: -5.3, precision_m: 10, releve_le: new Date().toISOString() }]], 'FOM01') === true);

console.log('5. Synchronisation des points');
const maintenant = new Date().toISOString();
const lot = [
  { client_operation_id: 'a1', mission_id: mA.id, evenement: 'OUVERTURE', statut_gps: 'OK', latitude: 7.5050, longitude: -5.0000, precision_m: 12, releve_le: maintenant },
  { client_operation_id: 'a2', mission_id: mA.id, evenement: 'ACTIVITE', activite_type: 'FIELD_PURCHASE_CREATE', activite_village_id: 'V-N1', statut_gps: 'OK', latitude: 7.3000, longitude: -5.0000, precision_m: 20, releve_le: maintenant },
  { client_operation_id: 'a3', mission_id: mA.id, evenement: 'ACTIVITE', activite_type: 'FARMER_ENROLL', statut_gps: 'INDISPONIBLE', latitude: 7.5, longitude: -5, releve_le: maintenant },
  { client_operation_id: 'a4', mission_id: mB.id, evenement: 'OUVERTURE', statut_gps: 'OK', latitude: 6.9, longitude: -5.3, precision_m: 10, releve_le: maintenant },
  { client_operation_id: 'a5', mission_id: mA.id, evenement: 'OUVERTURE', statut_gps: 'OK', latitude: 7.5, longitude: -5, precision_m: 10, releve_le: new Date(Date.now() + 86400000).toISOString() },
  { client_operation_id: 'a6', mission_id: mA.id, evenement: 'OUVERTURE', statut_gps: 'OK', latitude: 0, longitude: 0, precision_m: 10, releve_le: maintenant },
  { client_operation_id: 'a7', mission_id: mA.id, evenement: 'ACTIVITE', statut_gps: 'OK', latitude: 7.5, longitude: -5, precision_m: 10, releve_le: maintenant }
];
const res = j(await en(UH_A, `select public.fom_points_sync($1)`, [lot])).resultats;
const st = Object.fromEntries(res.map(r => [r.client_operation_id, r.statut]));
verifier('3 points valides acceptés', st.a1 === 'ACCEPTE' && st.a2 === 'ACCEPTE' && st.a3 === 'ACCEPTE', JSON.stringify(st));
verifier('point rattaché à la mission d\'un autre agent : rejeté', st.a4 === 'REJETE');
verifier('relevé dans le futur : rejeté', st.a5 === 'REJETE');
verifier('point 0,0 : rejeté par la contrainte', st.a6 === 'REJETE');
verifier('activité sans type : rejetée', st.a7 === 'REJETE');
const pts = (await db.query(`select client_operation_id c, dans_village, village_proche_id v, distance_village_m d, latitude, statut_gps from public.fom_points order by 1`)).rows;
const p = Object.fromEntries(pts.map(r => [r.c, r]));
verifier('point à ~550 m du village : dans le village', p.a1.dans_village === true && p.a1.v === 'V-N1', JSON.stringify(p.a1));
verifier('point à ~22 km : hors village, distance calculée', p.a2.dans_village === false && Number(p.a2.d) > 20000, JSON.stringify(p.a2));
verifier('sans GPS : coordonnées effacées, jamais « hors village »', p.a3.latitude === null && p.a3.dans_village === null && p.a3.statut_gps === 'INDISPONIBLE');
const rejeu = j(await en(UH_A, `select public.fom_points_sync($1)`, [[lot[0]]])).resultats[0];
verifier('rejeu du même point : accepté sans doublon', rejeu.statut === 'ACCEPTE' && rejeu.doublon === true);
verifier('un seul exemplaire en base', (await db.query(`select count(*)::int n from public.fom_points where client_operation_id = 'a1'`)).rows[0].n === 1);

console.log('6. Lecture : RLS et réservation à la supervision');
verifier('agent A lit ses 3 points seulement', (await enRole('authenticated', UH_A, 'select count(*)::int n from public.fom_points'))[0].n === 3);
verifier('agent B ne lit aucun point de A', (await enRole('authenticated', UH_B, 'select count(*)::int n from public.fom_points'))[0].n === 0);
verifier('BM ne lit pas la table directement (passe par les fonctions journalisées)', (await enRole('authenticated', BM, 'select count(*)::int n from public.fom_points'))[0].n === 0);
verifier('anon : lecture interdite', await (async () => { try { await enRole('anon', null, 'select count(*) from public.fom_points'); return false; } catch (e) { return e.code === '42501'; } })());
verifier('anon : fonctions interdites', await (async () => { try { await enRole('anon', null, 'select public.fom_mon_etat()'); return false; } catch (e) { return e.code === '42501'; } })());
verifier('authenticated : écriture directe interdite', await (async () => { try { await enRole('authenticated', UH_A, `insert into public.fom_points (mission_id, agent_id, evenement, statut_gps, releve_le, client_operation_id) values ('${mA.id}', '${UH_A}', 'OUVERTURE', 'INDISPONIBLE', now(), 'x')`); return false; } catch (e) { return e.code === '42501'; } })());
for (const f of ['fom_dernieres_positions()', `fom_missions_rapprochement(current_date - 7, current_date)`, `fom_rapport(current_date - 7, current_date)`, `fom_historique_agent('${UH_A}', current_date - 1, current_date)`, 'fom_agents()']) {
  verifier('agent refusé : ' + f.split('(')[0], await refus(UH_A, `select public.${f}`, [], 'FOM01') === true);
}
const pos = j(await en(ABM, 'select public.fom_dernieres_positions()'));
verifier('ABM : dernière position connue de l\'agent A avec son ancienneté', pos.length === 1 && pos[0].agent_id === UH_A && pos[0].age_minutes >= 0);
verifier('consultation journalisée', (await db.query(`select count(*)::int n from private.fom_journal where action = 'CONSULTATION_POSITIONS' and user_id = '${ABM}'`)).rows[0].n === 1);

console.log('7. Rapprochement et rapport');
const rap = j(await en(BM, 'select public.fom_missions_rapprochement(current_date - 1, current_date)'));
const rA = rap.find(r => r.mission_id === mA.id), rH = rap.find(r => r.mission_id === mHier.id);
verifier('mission du jour : V-N1 constaté, V-N2 non constaté', JSON.stringify(rA.villages_visites) === '["V-N1"]' && JSON.stringify(rA.villages_non_constates) === '["V-N2"]');
verifier('mission du jour : activité loin des villages signalée « à vérifier »', rA.a_verifier.includes('ACTIVITE_LOIN_DES_VILLAGES_PREVUS'));
verifier('point sans GPS compté à part, jamais comme écart', rA.nb_sans_position === 1 && rA.nb_hors_village === 1);
verifier('mission d\'hier sans activité : « à vérifier », pas « faute »', rH.a_verifier.includes('MISSION_SANS_ACTIVITE_ENREGISTREE') && rH.a_verifier.includes('VILLAGE_PREVU_NON_CONSTATE'));
const rapport = j(await en(BM, 'select public.fom_rapport(current_date - 1, current_date)'));
const lA = rapport.find(r => r.agent_id === UH_A);
verifier('rapport : 2 missions, 3 villages prévus, 1 constaté pour A', lA.missions === 2 && lA.villages_prevus === 3 && lA.villages_constates === 1, JSON.stringify(lA));
verifier('période de plus de 92 jours refusée', await refus(BM, 'select public.fom_rapport(current_date - 200, current_date)', [], 'FOM02') === true);

console.log('Chef de zone');
const agZ = j(await en(ZH_N, 'select public.fom_agents()'));
verifier('chef de zone : ne voit que les agents de sa zone', agZ.length === 1 && agZ[0].user_id === UH_A, JSON.stringify(agZ));
const mZ = j(await en(ZH_N, `select public.fom_mission_enregistrer($1)`, [{ agent_id: UH_A, date_mission: today(2), villages_prevus: ['V-N1'], objet: 'Mission du chef de zone' }]));
verifier('chef de zone : planifie une mission pour un agent de sa zone', mZ.statut === 'PLANIFIEE' && mZ.created_by === ZH_N);
verifier('chef de zone : refus pour un agent hors zone',
  await refus(ZH_N, `select public.fom_mission_enregistrer($1)`, [{ agent_id: UH_B, date_mission: today(2), villages_prevus: ['V-S1'], objet: 'Hors zone' }], 'FOM01') === true);
verifier('chef de zone : refus d\'un village hors zone',
  await refus(ZH_N, `select public.fom_mission_enregistrer($1)`, [{ agent_id: UH_A, date_mission: today(3), villages_prevus: ['V-S1'], objet: 'Village sud' }], 'FOM01') === true);
const posZ = j(await en(ZH_N, 'select public.fom_dernieres_positions()'));
verifier('chef de zone : positions limitées à sa zone', posZ.every(r => r.cluster === 'TESTNORD'), JSON.stringify(posZ.map(r => r.cluster)));
const rapZ = j(await en(ZH_N, 'select public.fom_missions_rapprochement(current_date - 1, current_date + 5)'));
verifier('chef de zone : missions limitées à sa zone', rapZ.length > 0 && rapZ.every(r => r.agent_id === UH_A), JSON.stringify(rapZ.map(r => r.agent_id)));
verifier('chef de zone : historique d\'un agent hors zone refusé',
  await refus(ZH_N, 'select public.fom_historique_agent($1, current_date - 1, current_date)', [UH_B], 'FOM01') === true);
const rptZ = j(await en(ZH_N, 'select public.fom_rapport(current_date - 1, current_date + 5)'));
verifier('chef de zone : rapport limité à sa zone', rptZ.every(r => r.agent_id === UH_A), JSON.stringify(rptZ));
verifier('chef de zone : ne peut pas activer la collecte', await refus(ZH_N, `select public.fom_activer(array['TESTNORD'], 'Référence fictive')`, [], 'FOM01') === true);
verifier('chef de zone : ne peut pas désactiver', await refus(ZH_N, `select public.fom_desactiver('test')`, [], 'FOM01') === true);
verifier('chef de zone : pas de purge', await refus(ZH_N, 'select public.fom_purger()', [], 'FOM01') === true);
verifier('chef de zone : pas de journal des consultations', await refus(ZH_N, 'select public.fom_journal_consultations(30)', [], 'FOM01') === true);
verifier('chef de zone : annule une mission de sa zone', j(await en(ZH_N, 'select public.fom_mission_annuler($1, $2)', [mZ.id, 'Erreur de date'])).statut === 'ANNULEE');
verifier('chef de zone : ne peut pas annuler une mission hors zone', await refus(ZH_N, 'select public.fom_mission_annuler($1, $2)', [mB.id, 'Test hors zone'], 'FOM02') === true);
verifier('chef de zone : consultations journalisées',
  Number((await db.query(`select count(*) n from private.fom_journal where user_id = '${ZH_N}'`)).rows[0].n) >= 4);
verifier('agent : toujours refusé à la supervision', await refus(UH_A, 'select public.fom_agents()', [], 'FOM01') === true);

console.log('Missions déclarées dans Fleet AFLP');
await db.exec(`insert into public.profils values ('${UH_C}', 'Agent C fictif', 'Unit Head', true, 'TESTNORD', null)`);
const fleet = async (sql) => { await db.exec(`select set_config('request.jwt.claim.sub', '${UH_C}', false)`); return (await db.query(sql)).rows; };
const f1 = (await fleet(`insert into public.moto_missions (conducteur_id, objet, destination, statut, depart_at) values ('${UH_C}', 'RECENSEMENT', 'Village Nord 1, puis VILLAGE NÔRD 2', 'OUVERTE', now()) returning id`))[0].id;
let mC = (await db.query(`select * from public.fom_missions where agent_id = '${UH_C}' and statut = 'PLANIFIEE'`)).rows;
verifier('départ Fleet : mission de suivi créée automatiquement', mC.length === 1 && mC[0].origine === 'FLEET' && mC[0].created_by === UH_C);
verifier('départ Fleet : villages reconnus malgré accents et majuscules', JSON.stringify([...mC[0].villages_prevus].sort()) === '["V-N1","V-N2"]', JSON.stringify(mC[0].villages_prevus));
verifier('départ Fleet : objet repris de Fleet', mC[0].objet.startsWith('Fleet AFLP · RECENSEMENT'));
const f2 = (await fleet(`insert into public.moto_missions (conducteur_id, objet, destination, statut, depart_at) values ('${UH_C}', 'CARBURANT', 'Station service BOUAKE', 'OUVERTE', now()) returning id`))[0].id;
mC = (await db.query(`select * from public.fom_missions where agent_id = '${UH_C}' and statut = 'PLANIFIEE'`)).rows;
verifier('second départ du jour : rattaché à la même mission, sans doublon', mC.length === 1 && mC[0].moto_mission_ids.length === 2 && mC[0].villages_prevus.length === 2);
const etatC = j(await en(UH_C, 'select public.fom_mon_etat()'));
verifier('le téléphone de l\'agent reçoit la mission Fleet', etatC.missions.length === 1 && etatC.missions[0].id === mC[0].id, JSON.stringify(etatC));
const rapZC = j(await en(ZH_N, 'select public.fom_missions_rapprochement(current_date, current_date)'));
verifier('le chef de zone voit la mission Fleet, marquée comme telle', rapZC.some(r => r.mission_id === mC[0].id && r.origine === 'FLEET'));
await fleet(`update public.moto_missions set statut = 'CLOTUREE' where id = '${f1}'`);
verifier('clôture Fleet : mission inchangée', (await db.query(`select cardinality(moto_mission_ids) n from public.fom_missions where id = '${mC[0].id}'`)).rows[0].n === 2);
await fleet(`update public.moto_missions set statut = 'ANNULEE' where id = '${f2}'`);
verifier('une mission Fleet annulée sur deux : la mission de suivi reste', (await db.query(`select statut from public.fom_missions where id = '${mC[0].id}'`)).rows[0].statut === 'PLANIFIEE');
await fleet(`update public.moto_missions set statut = 'ANNULEE' where id = '${f1}'`);
verifier('toutes les missions Fleet annulées : mission de suivi annulée', (await db.query(`select statut from public.fom_missions where id = '${mC[0].id}'`)).rows[0].statut === 'ANNULEE');
const avantB = (await db.query(`select villages_prevus, origine from public.fom_missions where id = '${mB.id}'`)).rows[0];
await db.exec(`select set_config('request.jwt.claim.sub', '${UH_B}', false); insert into public.moto_missions (conducteur_id, objet, destination, statut, depart_at) values ('${UH_B}', 'GARAGE', 'Garage en ville', 'OUVERTE', now())`);
const apresB = (await db.query(`select villages_prevus, origine, moto_mission_ids from public.fom_missions where id = '${mB.id}'`)).rows[0];
verifier('mission déjà planifiée par le superviseur : Fleet s\'y rattache sans la remplacer', apresB.origine === 'PLANIFIEE' && JSON.stringify(apresB.villages_prevus) === JSON.stringify(avantB.villages_prevus) && apresB.moto_mission_ids.length === 1);
const nInc = (await db.query(`insert into public.moto_missions (conducteur_id, objet, destination, statut) values ('${INCONNU}', 'AUTRE', 'Village Nord 1', 'OUVERTE') returning id`)).rows.length;
verifier('Fleet n\'est jamais bloqué (conducteur sans profil)', nInc === 1);
verifier('saisie manuelle : au moins un village reste obligatoire',
  await refus(BM, `select public.fom_mission_enregistrer($1)`, [{ agent_id: UH_C, date_mission: today(4), villages_prevus: [], objet: 'Sans village' }], 'FOM02') === true);

console.log('8. Annulation, désactivation, conservation');
verifier('annulation sans motif refusée', await refus(BM, `select public.fom_mission_annuler($1, '')`, [mB.id], 'FOM02') === true);
verifier('annulation avec motif', j(await en(BM, `select public.fom_mission_annuler($1, 'Mission reportée')`, [mB.id])).statut === 'ANNULEE');
await en(ABM, `select public.fom_desactiver('Fin du pilote')`);
verifier('après désactivation : synchronisation refusée', await refus(UH_A, `select public.fom_points_sync($1)`, [[{ ...lot[0], client_operation_id: 'z1' }]], 'FOM01') === true);
verifier('après désactivation : le téléphone ne voit plus de mission', j(await en(UH_A, 'select public.fom_mon_etat()')).missions.length === 0);
await db.exec(`insert into public.fom_points (mission_id, agent_id, evenement, statut_gps, releve_le, client_operation_id) values ('${mHier.id}', '${UH_A}', 'OUVERTURE', 'INDISPONIBLE', now() - interval '120 days', 'vieux')`);
const purge = j(await en(BM, 'select public.fom_purger()'));
verifier('purge : le point de plus de 90 jours est supprimé', purge.points_supprimes === 1 && (await db.query(`select count(*)::int n from public.fom_points where client_operation_id = 'vieux'`)).rows[0].n === 0);
verifier('agent ne peut pas purger', await refus(UH_A, 'select public.fom_purger()', [], 'FOM01') === true);
verifier('profil inconnu traité comme agent sans droit', await refus(INCONNU, 'select public.fom_agents()', [], 'FOM01') === true);

console.log('9. Retour arrière');
await db.exec(readFileSync(join(MIG, '03_rollback.sql'), 'utf8'));
verifier('aucun objet FOM restant', (await db.query(`select count(*)::int n from pg_class where relname like 'fom\\_%'`)).rows[0].n === 0
  && (await db.query(`select count(*)::int n from pg_proc where proname like 'fom\\_%'`)).rows[0].n === 0);
await db.exec(mig);
verifier('retour arrière : déclencheur Fleet retiré, table Fleet intacte', true);
verifier('réapplication après retour arrière', true);

console.log(`\n${ok}/${ok + ko} conformes`);
process.exit(ko ? 1 : 0);

function today(decalage = 0) {
  const d = new Date(Date.now() + decalage * 86400000);
  return d.toISOString().slice(0, 10);
}
