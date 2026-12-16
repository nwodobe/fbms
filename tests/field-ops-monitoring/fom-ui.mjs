#!/usr/bin/env node
/**
 * Field Operations Monitoring — banc navigateur (16/12/2026).
 *
 * Sert les VRAIS fichiers du dépôt dans Chromium. Sont doublés : la session (auth-gate),
 * le client Supabase (RPC et lectures), la géolocalisation (Playwright) et l'état réseau
 * (navigator.onLine, car context.setOffline couperait aussi le serveur local du banc).
 * Aucune sortie réseau : tout ce qui n'est pas le serveur local est refusé, sauf Leaflet,
 * servi depuis une copie locale si elle existe (LEAFLET_DIR).
 * La logique serveur (droits, RLS, calculs) est vérifiée à part par
 * .github/agent-tests/field-ops-monitoring/banc-sql.mjs.
 *
 *   FBMS_PLAYWRIGHT_MODULE=C:/Dev/fbms/node_modules/playwright node tests/field-ops-monitoring/fom-ui.mjs
 *   Facultatif : FOM_PREUVES=<dossier hors dépôt> pour les captures.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const playwright = require(process.env.FBMS_PLAYWRIGHT_MODULE || 'C:/Dev/fbms/node_modules/playwright');
const SORTIE = resolve(process.env.FOM_PREUVES || join(tmpdir(), 'fbms-fom-' + Date.now()));
assert.ok(SORTIE !== RACINE && !SORTIE.startsWith(RACINE + sep), 'Les preuves restent hors du dépôt.');
mkdirSync(SORTIE, { recursive: true });
const LEAFLET = process.env.LEAFLET_DIR || 'C:/Dev/fbms-officiel/android/.vendor-cache/leaflet@1.9.4/package/dist';

const LARGEURS = [{ nom: '390', width: 390, height: 844 }, { nom: '768', width: 768, height: 1024 }, { nom: '1440', width: 1440, height: 900 }];
const uid = n => '00000000-0000-4000-9400-' + String(n).padStart(12, '0');
const U = { BM: uid(1), ABM: uid(2), AG: uid(3), ZH: uid(5) };
const PROFILS = {
  BM: { user_id: U.BM, nom: 'BM FICTIF', role: 'Branch Manager', actif: true },
  ABM: { user_id: U.ABM, nom: 'ABM FICTIF', role: 'Assistant Branch Manager', actif: true },
  ZH: { user_id: U.ZH, nom: 'CHEF DE ZONE FICTIF', role: 'Zonal Head', actif: true, zone: 'GBEKE_1' },
  AG: { user_id: U.AG, nom: 'AGENT FICTIF', role: 'Unit Head', actif: true, cluster: 'TESTNORD' }
};
const MISSION = uid(100);
const jour = (d = 0) => { const x = new Date(Date.now() + d * 86400000); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
let reussis = 0;
function noter(cas, preuve) { reussis++; console.log('OK ' + cas + (preuve ? ' → ' + preuve : '')); }

/* ------------------------------------------------------------------ serveur local */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const HARNAIS = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Harnais FOM</title>
<script>
  window.__queue = [];
  window.ANAGROCI_OFFLINE = { queue: function (type, payload) { window.__queue.push(type); return Promise.resolve({ id: 'op-' + window.__queue.length }); } };
</script>
<script defer src="/shared/fom-capture.js"></script></head><body><main><h1>Harnais</h1></main></body></html>`;
const serveur = createServer((req, res) => {
  const chemin = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (chemin === '/__harnais.html') { res.writeHead(200, { 'content-type': TYPES['.html'] }); res.end(HARNAIS); return; }
  let fichier = resolve(RACINE, '.' + chemin);
  if (chemin.startsWith('/__leaflet/')) fichier = resolve(LEAFLET, chemin.slice(11));
  else if (!fichier.startsWith(RACINE + sep)) { res.writeHead(403).end(); return; }
  if (!existsSync(fichier) || !statSync(fichier).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': TYPES[extname(fichier)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(fichier));
});
await new Promise(ok => serveur.listen(0, '127.0.0.1', ok));
const BASE = 'http://127.0.0.1:' + serveur.address().port;
const AVEC_LEAFLET = existsSync(join(LEAFLET, 'leaflet.js'));

/* ------------------------------------------------------------------ doublures */
function installerDoublure(arg) {
  window.ANAGROCI_AUTH = { profile: arg.profil };
  window.ANAGROCI_SUPABASE_URL = 'https://donnees-fictives.example.invalid';
  window.ANAGROCI_SUPABASE_ANON = 'cle-fictive';
  if (arg.horsLigne) {
    window.__horsLigne = true;
    Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: function () { return !window.__horsLigne; } });
  }
  if (arg.cache) { for (const k in arg.cache) localStorage.setItem(k, arg.cache[k]); }
  window.supabase = { createClient: function () { return {
    from: function (table) {
      var q = {}; ['select', 'eq', 'gte', 'order', 'limit'].forEach(function (m) { q[m] = function () { return q; }; });
      q.then = function (ok, ko) { return window.__lire(table).then(function (l) { return { data: l, error: null }; }).then(ok, ko); };
      return q;
    },
    rpc: function (nom, args) { return window.__rpc(nom, args || {}); }
  }; } };
}

function etatServeur(o) {
  return Object.assign({
    appels: [], erreurs: [], sorties: [], points: [],
    monEtat: { collecte_active: true, superviseur: false, date_serveur: jour(), missions: [{ id: MISSION, date_mission: jour(), objet: 'Achats fictifs', villages: [{ id: 'V-N1', nom: 'Village Nord 1' }] }] },
    syncErreur: null
  }, o || {});
}

const VILLAGES = [
  { id: 'V-N1', village: 'Village Nord 1', cluster_code: 'TESTNORD', gps_lat: 7.70, gps_lng: -5.03 },
  { id: 'V-N2', village: 'Village Nord 2', cluster_code: 'TESTNORD', gps_lat: 7.75, gps_lng: -5.10 },
  { id: 'V-S1', village: 'Village Sud 1', cluster_code: 'TESTSUD', gps_lat: 7.60, gps_lng: -4.95 }
];
function reponseRpc(etat, nom, args) {
  etat.appels.push({ nom, args: structuredClone(args) });
  if (etat.absent) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.' + nom } };
  switch (nom) {
    case 'fom_mon_etat': return { data: structuredClone(etat.monEtat), error: null };
    case 'fom_points_sync':
      if (etat.syncErreur) return { data: null, error: etat.syncErreur };
      etat.points.push(...args.p_points);
      return { data: { resultats: args.p_points.map(p => ({ client_operation_id: p.client_operation_id, statut: 'ACCEPTE', doublon: false })) }, error: null };
    case 'fom_etat_collecte': return { data: { collecte_active: false, clusters_actifs: [], reference_autorisation: null }, error: null };
    case 'fom_agents': return { data: [{ user_id: U.AG, nom: 'AGENT FICTIF', role: 'Unit Head', cluster: 'TESTNORD' }, { user_id: uid(4), nom: 'AGENT SUD FICTIF', role: 'Unit Head', cluster: 'TESTSUD' }], error: null };
    case 'fom_dernieres_positions': return { data: [{ agent_id: U.AG, nom: 'AGENT FICTIF', role: 'Unit Head', cluster: 'TESTNORD', latitude: 7.701, longitude: -5.031, precision_m: 18, releve_le: new Date(Date.now() - 50 * 60000).toISOString(), age_minutes: 50, evenement: 'ACTIVITE', activite_type: 'FIELD_PURCHASE_CREATE', village_proche_id: 'V-N1', dans_village: true }], error: null };
    case 'fom_missions_rapprochement': return { data: [
      { mission_id: MISSION, date_mission: jour(-1), statut: 'PLANIFIEE', objet: 'Achats fictifs', agent_id: U.AG, nom: 'AGENT FICTIF', cluster: 'TESTNORD',
        villages_prevus: [{ id: 'V-N1', nom: 'Village Nord 1' }, { id: 'V-N2', nom: 'Village Nord 2' }], villages_visites: ['V-N1'], villages_non_constates: ['V-N2'],
        nb_points: 4, nb_activites: 3, nb_sans_position: 1, nb_hors_village: 0, a_verifier: ['VILLAGE_PREVU_NON_CONSTATE'] },
      { mission_id: uid(101), date_mission: jour(-1), statut: 'PLANIFIEE', objet: 'Visite fictive', agent_id: uid(4), nom: 'AGENT SUD FICTIF', cluster: 'TESTSUD',
        villages_prevus: [{ id: 'V-S1', nom: 'Village Sud 1' }], villages_visites: ['V-S1'], villages_non_constates: [], nb_points: 2, nb_activites: 1, nb_sans_position: 0, nb_hors_village: 0, a_verifier: [] }], error: null };
    case 'fom_historique_agent': return { data: [
      { evenement: 'OUVERTURE', statut_gps: 'OK', latitude: 7.7001, longitude: -5.0301, precision_m: 12, releve_le: new Date().toISOString(), recu_le: new Date().toISOString(), village_proche_id: 'V-N1', distance_village_m: 40, dans_village: true },
      { evenement: 'ACTIVITE', activite_type: 'FARMER_ENROLL', statut_gps: 'INDISPONIBLE', releve_le: new Date().toISOString(), recu_le: new Date().toISOString() }], error: null };
    case 'fom_rapport': return { data: [{ cluster: 'TESTNORD', agent_id: U.AG, nom: 'AGENT FICTIF', missions: 5, villages_prevus: 9, villages_constates: 7, activites: 21, points_sans_position: 3, points_hors_village: 1, missions_sans_activite: 0 }], error: null };
    case 'fom_journal_consultations': return { data: [{ quand: new Date().toISOString(), nom: 'BM FICTIF', role: 'Branch Manager', action: 'CONSULTATION_POSITIONS' }], error: null };
    case 'fom_mission_enregistrer': return { data: { id: uid(102), statut: 'PLANIFIEE' }, error: null };
    default: return { data: [], error: null };
  }
}

async function contexte(navigateur, etat, profil, opts) {
  opts = opts || {};
  const ctx = await navigateur.newContext({ viewport: opts.largeur || { width: 390, height: 844 }, serviceWorkers: 'block',
    geolocation: { latitude: 7.7004, longitude: -5.0302, accuracy: 15 }, permissions: opts.refusGps ? [] : ['geolocation'] });
  await ctx.exposeBinding('__rpc', (_s, nom, args) => reponseRpc(etat, nom, args));
  await ctx.exposeBinding('__lire', (_s, table) => table === 'villages' ? structuredClone(VILLAGES)
    : table === 'fom_points' ? [{ releve_le: new Date().toISOString(), evenement: 'OUVERTURE', statut_gps: 'OK', precision_m: 14, dans_village: true }] : []);
  await ctx.addInitScript(installerDoublure, { profil, horsLigne: !!opts.horsLigne, cache: opts.cache || null });
  await ctx.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === BASE) {
      if (url.pathname === '/shared/auth-gate.js') return route.fulfill({ status: 200, contentType: 'text/javascript', body: '/* session fictive */' });
      return route.continue();
    }
    if (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('leaflet') && AVEC_LEAFLET) {
      return route.fulfill({ status: 302, headers: { location: BASE + '/__leaflet/' + url.pathname.split('/dist/')[1].replace('.min', '') } });
    }
    if (url.hostname === 'cdn.jsdelivr.net' || /fonts\.(googleapis|gstatic)\.com/.test(url.hostname)) return route.fulfill({ status: 200, contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: '' });
    if (/tile\.openstreetmap\.org/.test(url.hostname)) return route.fulfill({ status: 204, body: '' });
    etat.sorties.push(url.origin + url.pathname);
    return route.fulfill({ status: 503, body: 'interdit' });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => etat.erreurs.push(e.message));
  return { ctx, page };
}
const attendre = ms => new Promise(r => setTimeout(r, ms));
const capture = async (page, nom) => { const p = join(SORTIE, nom + '.png'); await page.screenshot({ path: p, fullPage: true }); return p; };
async function sansDebordement(page, l) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'Débordement horizontal à ' + l.width + ' px');
}

const navigateur = await playwright.chromium.launch();
try {
  /* ================================================================ CAPTURE */
  { // 1. Migration absente : module inerte
    const etat = etatServeur({ absent: true });
    const { ctx, page } = await contexte(navigateur, etat, PROFILS.AG);
    await page.goto(BASE + '/__harnais.html'); await attendre(800);
    await page.evaluate(() => window.ANAGROCI_OFFLINE.queue('FIELD_PURCHASE_CREATE', { row: { village_id: 'V-N1' } })); await attendre(600);
    assert.equal(etat.appels.filter(a => a.nom === 'fom_points_sync').length, 0);
    assert.equal(await page.evaluate(() => window.FBMS_FOM.estInerte() && window.FBMS_FOM.enAttente() === 0), true);
    assert.deepEqual(await page.evaluate(() => window.__queue), ['FIELD_PURCHASE_CREATE'], 'L\'opération métier passe toujours');
    noter('migration absente : module inerte, aucune mesure, l\'opération métier passe');
    await ctx.close();
  }
  { // 2. Collecte inactive : aucune mesure
    const etat = etatServeur(); etat.monEtat = { collecte_active: false, missions: [] };
    const { ctx, page } = await contexte(navigateur, etat, PROFILS.AG);
    await page.goto(BASE + '/__harnais.html'); await attendre(800);
    await page.evaluate(() => window.FBMS_FOM.activite('FIELD_PURCHASE_CREATE', 'V-N1')); await attendre(600);
    assert.equal(await page.evaluate(() => window.FBMS_FOM.enAttente()), 0);
    assert.equal(etat.points.length, 0);
    noter('collecte inactive : aucune position mesurée ni stockée');
    await ctx.close();
  }
  { // 3. Mission demain seulement : rien aujourd'hui
    const etat = etatServeur(); etat.monEtat.missions[0].date_mission = jour(1);
    const { ctx, page } = await contexte(navigateur, etat, PROFILS.AG);
    await page.goto(BASE + '/__harnais.html'); await attendre(800);
    await page.evaluate(() => window.FBMS_FOM.activite('FARMER_ENROLL', 'V-N1')); await attendre(600);
    assert.equal(etat.points.length, 0);
    noter('mission prévue demain : aucune position aujourd\'hui');
    await ctx.close();
  }
  { // 4. En ligne, mission du jour : ouverture + activité
    const etat = etatServeur();
    const { ctx, page } = await contexte(navigateur, etat, PROFILS.AG);
    await page.goto(BASE + '/__harnais.html');
    await page.waitForFunction(() => document.getElementById('fomAvis'));
    await page.evaluate(() => window.ANAGROCI_OFFLINE.queue('BAG_MOVEMENT_CREATE', { row: { village_id: 'V-N1' } }));
    await page.waitForFunction(() => window.FBMS_FOM.enAttente() === 0); await attendre(500);
    const ouv = etat.points.find(p => p.evenement === 'OUVERTURE'), act = etat.points.find(p => p.evenement === 'ACTIVITE');
    assert.ok(ouv && act, JSON.stringify(etat.points));
    assert.equal(ouv.mission_id, MISSION); assert.equal(ouv.statut_gps, 'OK'); assert.equal(ouv.latitude, 7.7004); assert.equal(ouv.precision_m, 15);
    assert.equal(act.activite_type, 'BAG_MOVEMENT_CREATE'); assert.equal(act.activite_village_id, 'V-N1');
    assert.match(await page.locator('#fomAvis').innerText(), /Position enregistrée pour votre mission \(précision 15 m\)/);
    const p = await capture(page, 'capture-en-ligne');
    // Une seconde ouverture dans les 15 minutes ne recapture pas.
    const n = etat.points.length;
    await page.reload(); await attendre(1200);
    assert.equal(etat.points.filter(x => x.evenement === 'OUVERTURE').length, 1);
    assert.equal(etat.points.length, n);
    noter('en ligne : point à l\'ouverture + point par activité, envoyés et retirés de la file ; pas de 2e ouverture en 15 min', p);
    await ctx.close();
  }
  { // 5. Hors ligne avec état en cache, puis retour du réseau
    const etat = etatServeur();
    const cache = { ['fbms_fom_etat_v1:' + U.AG]: JSON.stringify({ lu_le: Date.now() - 3600000, etat: etat.monEtat }) };
    const { ctx, page } = await contexte(navigateur, etat, PROFILS.AG, { horsLigne: true, cache });
    await page.goto(BASE + '/__harnais.html');
    await page.waitForFunction(() => window.FBMS_FOM.enAttente() === 1);
    await page.evaluate(() => window.ANAGROCI_OFFLINE.queue('FIELD_PURCHASE_CREATE', { row: { village_id: 'V-N1' } }));
    await page.waitForFunction(() => window.FBMS_FOM.enAttente() === 2);
    assert.equal(etat.appels.length, 0, 'Hors ligne : aucun appel serveur');
    const heures = await page.evaluate(uidA => JSON.parse(localStorage.getItem('fbms_fom_file_v1:' + uidA)).map(p => p.releve_le), U.AG);
    await attendre(300);
    await page.evaluate(() => { window.__horsLigne = false; window.dispatchEvent(new Event('online')); });
    await page.waitForFunction(() => window.FBMS_FOM.enAttente() === 0);
    assert.equal(etat.points.length, 2);
    assert.deepEqual(etat.points.map(p => p.releve_le), heures, 'Heure de relevé d\'origine conservée');
    noter('hors ligne : 2 points stockés sur le téléphone, envoyés au retour du réseau avec leur heure d\'origine');
    await ctx.close();
  }
  { // 6. GPS refusé : point sans coordonnées, message non culpabilisant
    const etat = etatServeur();
    const { ctx, page } = await contexte(navigateur, etat, PROFILS.AG, { refusGps: true });
    await page.goto(BASE + '/__harnais.html');
    await page.waitForFunction(() => window.FBMS_FOM.enAttente() === 0 && document.getElementById('fomAvis'));
    await attendre(300);
    const o = etat.points.find(p => p.evenement === 'OUVERTURE');
    assert.equal(o.statut_gps, 'REFUSE'); assert.equal(o.latitude, null); assert.equal(o.precision_m, null);
    assert.match(await page.locator('#fomAvis').innerText(), /Ce n.est pas une faute/);
    noter('GPS refusé : point « REFUSE » sans coordonnées, message « ce n\'est pas une faute »', await capture(page, 'capture-gps-refuse'));
    await ctx.close();
  }
  { // 7. Collecte désactivée côté serveur pendant l'absence de réseau : la file est supprimée
    const etat = etatServeur({ syncErreur: { code: 'FOM01', message: 'La collecte des positions n\'est pas activée pour votre cluster' } });
    const { ctx, page } = await contexte(navigateur, etat, PROFILS.AG);
    await page.goto(BASE + '/__harnais.html');
    await page.waitForFunction(() => etat => true);
    await attendre(1500);
    assert.equal(await page.evaluate(() => window.FBMS_FOM.enAttente()), 0);
    noter('refus serveur « collecte non activée » : les points locaux sont supprimés, pas conservés');
    await ctx.close();
  }

  /* ================================================================ SUPERVISION */
  { // Agent : accès réservé, aucune lecture de supervision
    const etat = etatServeur();
    const { ctx, page } = await contexte(navigateur, etat, PROFILS.AG);
    await page.goto(BASE + '/operations/fom-supervision.html');
    await page.getByRole('heading', { name: 'Accès réservé' }).waitFor();
    assert.equal(etat.appels.length, 0);
    noter('supervision ouverte par un agent : « Accès réservé », aucun appel serveur', await capture(page, 'supervision-agent-refus'));
    await ctx.close();
  }
  for (const l of LARGEURS) {
    const etat = etatServeur();
    const { ctx, page } = await contexte(navigateur, etat, PROFILS.BM, { largeur: { width: l.width, height: l.height } });
    await page.goto(BASE + '/operations/fom-supervision.html#carte');
    await page.getByRole('heading', { name: 'Dernière position connue de chaque agent' }).waitFor();
    await page.getByText('Collecte DÉSACTIVÉE.').waitFor();
    await page.locator('#fomZone table').waitFor();
    assert.match(await page.locator('#fomZone table').innerText(), /il y a 50 min/);
    if (AVEC_LEAFLET) await page.locator('.leaflet-interactive').first().waitFor();
    await sansDebordement(page, l);
    const pc = await capture(page, l.nom + '-carte');

    await page.getByRole('tab', { name: 'Missions et écarts' }).click();
    await page.getByText('Village prévu non constaté').waitFor();
    assert.equal(await page.getByText('Rien à signaler').count(), 1);
    assert.match(await page.locator('#fomZone table').innerText(), /1 sans position/);
    await sansDebordement(page, l);
    const pm = await capture(page, l.nom + '-missions');

    await page.getByRole('tab', { name: 'Planifier' }).click();
    await page.locator('#fomAgent').selectOption(U.AG);
    assert.equal(await page.locator('.villages input[type=checkbox]').count(), 2, 'Seuls les villages du cluster de l\'agent');
    await page.locator('label', { hasText: 'Village Nord 2' }).click();
    await page.locator('#fomObjet').fill('Achats fictifs');
    await page.getByRole('button', { name: 'Enregistrer la mission' }).click();
    await page.getByText(/Mission enregistrée pour AGENT FICTIF/).waitFor();
    const envoi = etat.appels.find(a => a.nom === 'fom_mission_enregistrer').args.p;
    assert.equal(envoi.agent_id, U.AG); assert.deepEqual(envoi.villages_prevus, ['V-N2']); assert.equal(envoi.date_mission, jour(1));
    await sansDebordement(page, l);
    const pp = await capture(page, l.nom + '-planifier');

    await page.getByRole('tab', { name: 'Historique' }).click();
    await page.locator('#fomHAgent').selectOption(U.AG);
    await page.getByText('Position non disponible').waitFor();
    await sansDebordement(page, l);

    await page.getByRole('tab', { name: 'Rapports' }).click();
    await page.locator('#fomZone table').waitFor();
    assert.match(await page.locator('#fomZone').innerText(), /ne mesure pas l.activité de l.agent/);
    await sansDebordement(page, l);
    const pr = await capture(page, l.nom + '-rapport');

    await page.getByRole('tab', { name: 'Activation et journal' }).click();
    await page.getByText('CONSULTATION_POSITIONS').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Activer la collecte pour ces clusters' }).isEnabled(), true);
    await sansDebordement(page, l);
    const pa = await capture(page, l.nom + '-activation');
    assert.deepEqual(etat.erreurs, [], 'Aucune erreur de page');
    assert.deepEqual(etat.sorties, [], 'Aucune sortie réseau');
    noter('BM ' + l.nom + ' px : carte, missions, planification, historique, rapport, activation — sans débordement ni erreur',
      [pc, pm, pp, pr, pa].join(' | '));
    await ctx.close();
  }
  { // Chef de zone : missions et planification, pas d'onglet d'activation
    const etat = etatServeur();
    const { ctx, page } = await contexte(navigateur, etat, PROFILS.ZH, { largeur: { width: 390, height: 844 } });
    await page.goto(BASE + '/operations/fom-supervision.html#planifier');
    await page.getByText('Vous voyez et planifiez les missions des agents de votre zone uniquement.').waitFor();
    await page.locator('#fomAgent').waitFor();
    assert.equal(await page.getByRole('tab', { name: 'Activation et journal' }).count(), 0);
    assert.equal(await page.getByRole('tab', { name: 'Planifier' }).count(), 1);
    assert.deepEqual(etat.erreurs, []);
    noter('chef de zone : planification ouverte, onglet d\'activation absent', await capture(page, 'zh-planifier'));
    await ctx.close();
  }
  { // ABM : peut désactiver, pas activer
    const etat = etatServeur();
    const { ctx, page } = await contexte(navigateur, etat, PROFILS.ABM);
    await page.goto(BASE + '/operations/fom-supervision.html#parametres');
    await page.getByRole('button', { name: 'Désactiver toute la collecte' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Activer la collecte pour ces clusters' }).isDisabled(), true);
    noter('ABM : bouton d\'activation désactivé, désactivation possible', await capture(page, 'abm-activation'));
    await ctx.close();
  }

  /* ================================================================ MENU MODULES */
  for (const [cle, attendu] of [['BM', 1], ['ABM', 1], ['ZH', 1], ['AG', 0]]) {
    const etat = etatServeur();
    const { ctx, page } = await contexte(navigateur, etat, PROFILS[cle], { largeur: { width: 1440, height: 900 } });
    await page.goto(BASE + '/operations/reports.html');
    await page.waitForFunction(() => document.querySelector('.fbms-v22-main.active'));
    const n = await page.locator('a.fbms-v22-action[href$="fom-supervision.html"]').count();
    assert.equal(n, attendu, cle + ' : entrée « Supervision des missions (GPS) »');
    noter('menu Modules ' + cle + ' : entrée supervision ' + (attendu ? 'visible' : 'absente'), await capture(page, 'menu-' + cle));
    await ctx.close();
  }

  /* ================================================================ INFORMATION */
  for (const l of LARGEURS) {
    const etat = etatServeur();
    const { ctx, page } = await contexte(navigateur, etat, PROFILS.AG, { largeur: { width: l.width, height: l.height } });
    await page.goto(BASE + '/operations/fom-information.html');
    await page.getByText(/Mission du .* Achats fictifs/).waitFor();
    await page.locator('#fomMesPoints table').waitFor();
    assert.match(await page.locator('body').innerText(), /n'est jamais considérée comme une preuve d'inactivité/);
    await sansDebordement(page, l);
    assert.deepEqual(etat.erreurs, []);
    noter('information agent ' + l.nom + ' px : situation, règles, ses propres points', await capture(page, l.nom + '-information'));
    await ctx.close();
  }
} finally {
  await navigateur.close();
  serveur.close();
}
console.log('\n' + reussis + ' cas réussis · captures : ' + SORTIE);
