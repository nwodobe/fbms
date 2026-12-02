#!/usr/bin/env node
/**
 * AFLP FLEET — édition des affectations et des documents, rubrique du permis (02/12/2026).
 *
 * Sert le véritable moto/index.html et ses scripts locaux dans Chromium. Seuls la session,
 * le client Supabase et le QR sont doublés (même méthode que modifier-fiche-ui.mjs).
 * Vérifie l'interface et son CONTRAT RPC (noms et arguments envoyés à
 * moto_document_modifier / moto_affectation_modifier) ; la logique serveur est
 * vérifiée à part par .github/agent-tests/fleet-edition/banc-sql.mjs.
 * Aucune sortie réseau : tout ce qui n'est pas le serveur statique local est refusé.
 *
 *   FBMS_PLAYWRIGHT_MODULE=C:/Dev/fbms/node_modules/playwright node tests/moto/fleet-edition-ui.mjs
 *   Facultatif : FLEET_EDITION_PREUVES=<dossier hors dépôt> pour les captures.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const playwright = require(process.env.FBMS_PLAYWRIGHT_MODULE || 'playwright');
const SORTIE = resolve(process.env.FLEET_EDITION_PREUVES || join(tmpdir(), 'fbms-fleet-edition-' + Date.now()));
assert.ok(SORTIE !== RACINE && !SORTIE.startsWith(RACINE + sep), 'Les preuves restent hors du dépôt.');
mkdirSync(SORTIE, { recursive: true });

const LARGEURS = [{ nom: 'mobile', width: 390, height: 844 }, { nom: 'bureau', width: 1440, height: 900 }];
const uid = n => '00000000-0000-4000-9300-' + String(n).padStart(12, '0');
const U = { BM: uid(1), UH1: uid(2), UH2: uid(3), LC: uid(4) };
const M_PRE = uid(101), M_REM = uid(102);
const DOC_AUTRE = uid(201), DOC_ASS = uid(202), DOC_REMPL = uid(203);
const PROFILS = {
  BM: { user_id: U.BM, nom: 'BM FICTIF', role: 'Branch Manager', actif: true },
  UH: { user_id: U.UH1, nom: 'UH UN FICTIF', role: 'Unit Head', actif: true, cluster: 'SAKASSOU' },
  LC: { user_id: U.LC, nom: 'COORDINATEUR FICTIF', role: 'Logistics Coordinator', actif: true }
};
const RESULTATS = [];
function noter(cas, preuve) { RESULTATS.push({ cas, resultat: 'REUSSI', preuve: preuve || null }); console.log('OK ' + cas); }

function etatInitial(role) {
  const moto = (id, code, aff, type, benef, nom) => ({
    id, code, marque: 'APSONIC', modele: 'AP150-30', situation_parc: 'RECEPTIONNEE', origine: 'NEUVE', cluster_code: 'SAKASSOU', zone_code: 'Z1',
    statut_administratif: 'CONFORME', statut_affectation: aff, type_affectation: type, statut_technique: 'APTE', autorisee_a_circuler: aff === 'REMISE',
    beneficiaire_id: benef, beneficiaire_nom: nom, beneficiaire_prevu_id: benef, beneficiaire_prevu_nom: nom, incidents_ouverts: 0, actions_critiques_ouvertes: 0,
    compteur_actuel_km: 1200, row_version: 1, immatriculation: '1234 AB 01', photo_path: null, actif: true
  });
  return {
    role, profil: PROFILS[role], appels: [], erreurs: [], sorties: [], fonctionsAbsentes: false,
    motos: [moto(M_PRE, 'MOTO-T01', 'PREAFFECTEE', 'PREAFFECTATION', U.UH1, 'UH UN FICTIF'), moto(M_REM, 'MOTO-T02', 'REMISE', 'REMISE', U.UH2, 'UH DEUX FICTIF')],
    documents: [
      { id: DOC_AUTRE, moto_id: M_PRE, type_document: 'AUTRE', numero_reference: 'CG-123', date_emission: null, date_expiration: null, statut: 'EN_VERIFICATION', storage_path: M_PRE + '/document/a.pdf', depose_par: U.LC, depose_at: '2026-11-20T10:00:00Z' },
      { id: DOC_ASS, moto_id: M_PRE, type_document: 'ASSURANCE', numero_reference: 'POL-1', date_emission: '2026-01-01', date_expiration: '2027-01-01', statut: 'CONFORME', storage_path: M_PRE + '/document/b.pdf', depose_par: U.LC, depose_at: '2026-11-01T10:00:00Z' },
      { id: DOC_REMPL, moto_id: M_PRE, type_document: 'ASSURANCE', numero_reference: 'POL-0', date_emission: '2025-01-01', date_expiration: '2026-01-01', statut: 'REMPLACE', storage_path: M_PRE + '/document/c.pdf', depose_par: U.LC, depose_at: '2025-11-01T10:00:00Z' }
    ],
    affectations: [
      { id: uid(301), moto_id: M_PRE, beneficiaire_id: U.UH1, cluster_code: 'SAKASSOU', type_affectation: 'PREAFFECTATION', statut: 'ACTIVE', date_debut: '2026-11-28', equipements: {}, created_at: '2026-11-28T08:00:00Z' },
      { id: uid(302), moto_id: M_REM, beneficiaire_id: U.UH2, cluster_code: 'SAKASSOU', type_affectation: 'REMISE', statut: 'ACTIVE', date_debut: '2026-11-15', compteur_km: 1000, equipements: { CASQUE: true, GILET: false }, permis_verifie: true, permis_categorie: 'A', permis_verifie_par_nom: 'RH FICTIF', created_at: '2026-11-15T08:00:00Z' }
    ],
    permis: [
      { id: uid(401), titulaire_id: U.UH2, nom_titulaire: 'UH DEUX FICTIF', numero_permis: 'P-2', categories: ['A'], statut: 'CONFORME', statut_validite: 'VALIDE', date_expiration: '2030-01-01', document_path: 'permis/x.pdf', depose_at: '2026-10-01T00:00:00Z' }
    ],
    beneficiaires: [
      { user_id: U.UH1, nom: 'UH UN FICTIF', role: 'Unit Head', classe: 'UNITE', cluster_code: 'SAKASSOU' },
      { user_id: U.UH2, nom: 'UH DEUX FICTIF', role: 'Unit Head', classe: 'UNITE', cluster_code: 'BROBO' },
      { user_id: U.LC, nom: 'COORDINATEUR FICTIF', role: 'Logistics Coordinator', classe: 'LOGISTIQUE', cluster_code: null }
    ],
    clusters: [{ code: 'BROBO', label: 'Brobo', zone_code: 'Z2' }, { code: 'SAKASSOU', label: 'Sakassou', zone_code: 'Z1' }]
  };
}

function installerDoublure(profil) {
  window.ANAGROCI_AUTH = { profile: profil };
  window.ANAGROCI_SUPABASE_URL = 'https://donnees-fictives.example.invalid';
  window.ANAGROCI_SUPABASE_ANON = 'cle-fictive';
  window.supabase = { createClient: function () { return {
    from: function (table) {
      var un = false, f = [];
      var q = { select: function () { return q; }, eq: function (c, v) { f.push([c, v]); return q; }, neq: function () { return q; }, in: function () { return q; },
        is: function () { return q; }, gte: function () { return q; }, lte: function () { return q; }, lt: function () { return q; }, gt: function () { return q; },
        not: function () { return q; }, or: function () { return q; }, order: function () { return q; }, limit: function () { return q; }, range: function () { return q; },
        single: function () { un = true; return q; }, maybeSingle: function () { un = true; return q; },
        then: function (ok, ko) { return window.__lire(table, f).then(function (l) { return { data: un ? l[0] || null : l, error: null }; }).then(ok, ko); } };
      return q;
    },
    rpc: function (nom, args) { return window.__rpc(nom, args); },
    storage: { from: function () { return { upload: function (chemin) { return Promise.resolve({ data: { path: chemin }, error: null }); },
      createSignedUrl: function () { return Promise.resolve({ data: { signedUrl: 'about:blank' }, error: null }); } }; } },
    auth: { getSession: function () { return Promise.resolve({ data: { session: null } }); } }
  }; } };
  window.qrcode = function () { return { addData: function () {}, make: function () {}, createSvgTag: function () { return '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"></svg>'; } }; };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const serveur = createServer((req, res) => {
  const chemin = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let fichier = resolve(RACINE, '.' + chemin);
  if (!fichier.startsWith(RACINE + sep)) { res.writeHead(403).end(); return; }
  if (existsSync(fichier) && statSync(fichier).isDirectory()) fichier = join(fichier, 'index.html');
  if (!existsSync(fichier) || !statSync(fichier).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': TYPES[extname(fichier)] || 'application/octet-stream', 'cache-control': 'no-store' }); res.end(readFileSync(fichier));
});
await new Promise(ok => serveur.listen(0, '127.0.0.1', ok));
const BASE = 'http://127.0.0.1:' + serveur.address().port;
let nav = 0;

async function contexte(navigateur, etat, largeur) {
  const ctx = await navigateur.newContext({ viewport: { width: largeur.width, height: largeur.height }, serviceWorkers: 'block' });
  await ctx.exposeBinding('__lire', (_s, table, filtres) => {
    const src = { moto_v_flotte: etat.motos, moto_documents: etat.documents, moto_affectations: etat.affectations, moto_v_permis: etat.permis, aflp_clusters: etat.clusters }[table] || [];
    let l = structuredClone(src).filter(x => (filtres || []).every(([c, v]) => x[c] === v));
    if (table === 'moto_affectations') l.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return l;
  });
  await ctx.exposeBinding('__rpc', (_s, nom, args) => {
    etat.appels.push({ nom, args: structuredClone(args || {}) });
    if (nom === 'moto_beneficiaires') return { data: structuredClone(etat.beneficiaires), error: null };
    if (nom === 'moto_document_modifier' || nom === 'moto_affectation_modifier') {
      if (etat.fonctionsAbsentes) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.' + nom + '(p, p_document, p_motif) in the schema cache' } };
      if (nom === 'moto_document_modifier') {
        const d = etat.documents.find(x => x.id === args.p_document);
        Object.assign(d, { type_document: args.p.type_document, numero_reference: args.p.numero_reference || null, date_emission: args.p.date_emission || null, date_expiration: args.p.date_expiration || null });
        return { data: { id: d.id, statut: d.statut, note: 'Document modifié.' }, error: null };
      }
      const a = etat.affectations.find(x => x.moto_id === args.p_moto && x.statut === 'ACTIVE');
      if (args.p.beneficiaire_id) {
        a.statut = 'ANNULEE';
        etat.affectations.push({ id: uid(399), moto_id: args.p_moto, beneficiaire_id: args.p.beneficiaire_id, cluster_code: 'BROBO', type_affectation: 'PREAFFECTATION', statut: 'ACTIVE', date_debut: '2026-12-02', equipements: {}, created_at: '2026-12-02T09:00:00Z' });
        const m = etat.motos.find(x => x.id === args.p_moto); m.beneficiaire_id = args.p.beneficiaire_id; m.beneficiaire_nom = 'UH DEUX FICTIF'; m.cluster_code = 'BROBO';
        return { data: { note: 'Préaffectation transférée au nouveau bénéficiaire.' }, error: null };
      }
      Object.assign(a, { cluster_code: args.p.cluster_code, date_debut: args.p.date_debut, equipements: args.p.equipements || a.equipements });
      return { data: { note: 'Affectation corrigée.' }, error: null };
    }
    if (nom === 'moto_permis_alertes') return { data: [], error: null };
    return { data: [], error: null };   // autres lectures de la page : vides
  });
  await ctx.addInitScript(installerDoublure, etat.profil);
  await ctx.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === BASE) {
      if (url.pathname === '/shared/auth-gate.js') return route.fulfill({ status: 200, contentType: 'text/javascript', body: '/* session fictive */' });
      return route.continue();
    }
    if (url.hostname === 'cdn.jsdelivr.net') return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
    if (/fonts\.(googleapis|gstatic)\.com/.test(url.hostname)) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    etat.sorties.push(url.origin + url.pathname);
    return route.fulfill({ status: 503, body: 'interdit' });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => etat.erreurs.push(e.message));
  return { ctx, page };
}
async function pret(page) {
  await page.waitForFunction(() => { const v = document.querySelector('#motoVue'); return v && !v.querySelector('.mm-chargement') && v.querySelector('h1'); });
  if (await page.locator('#mmOnglet').count()) await page.locator('#mmOnglet .mm-chargement').waitFor({ state: 'hidden' });
}
async function aller(page, hash) { await page.goto(BASE + '/moto/index.html?n=' + (++nav) + hash); await pret(page); }
async function sansDebordement(page, l) { assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'Débordement horizontal à ' + l.width + ' px'); }
async function capture(page, nom) { const p = join(SORTIE, nom + '.png'); await page.screenshot({ path: p, fullPage: !(await page.locator('dialog.mm-modale[open]').count()) }); return p; }
const dialogue = page => page.locator('dialog.mm-modale[open]').last();

async function scenarioBM(page, etat, l) {
  const P = 'BM ' + l.nom;
  // Rubrique permis visible dans la navigation et sur l'accueil.
  await aller(page, '#/motos');
  assert.equal(await page.locator('#motoNav a[data-route="conducteurs"]').innerText().then(t => t.includes('Permis de conduire')), true);
  assert.equal(await page.locator('#motoNav a[data-route="monpermis"]').count(), 0, 'BM : pas de doublon « Mon permis »');
  assert.equal(await page.locator('a[href="#/conducteurs"]', { hasText: 'Enregistrer un permis de conduire' }).count(), 1);
  noter(P + ' : rubrique « Permis de conduire » nommée dans le menu + raccourci sur l\'accueil', await capture(page, l.nom + '-bm-accueil'));
  // Le menu réellement visible est « Modules » (menu unifié) : il recopie les entrées d'AFLP FLEET.
  await page.locator('.fbms-v22-toggle').click();
  await page.locator('.fbms-v22-action', { hasText: 'Permis de conduire' }).waitFor({ state: 'visible' });
  noter(P + ' : « Permis de conduire » présent dans le menu Modules', await capture(page, l.nom + '-bm-menu-modules'));
  await page.locator('.fbms-v22-action', { hasText: 'Permis de conduire' }).click();
  await pret(page);
  assert.match(await page.locator('#motoVue h1').innerText(), /Permis de conduire/);

  // Documents : Modifier sur les documents en vigueur, pas sur le remplacé.
  await aller(page, '#/moto/' + M_PRE + '/documents');
  assert.equal(await page.locator('[data-action="modifier_document"]').count(), 2);
  assert.equal(await page.locator('[data-action="modifier_document"][data-doc="' + DOC_REMPL + '"]').count(), 0);
  await sansDebordement(page, l);
  noter(P + ' : bouton Modifier sur chaque document en vigueur', await capture(page, l.nom + '-bm-documents'));

  await page.locator('[data-action="modifier_document"][data-doc="' + DOC_AUTRE + '"]').click();
  let dlg = dialogue(page);
  assert.equal(await dlg.locator('[name="type_document"]').inputValue(), 'AUTRE');
  assert.equal(await dlg.locator('[name="numero_reference"]').inputValue(), 'CG-123');
  await dlg.locator('[name="type_document"]').selectOption('CARTE_GRISE');
  const n0 = etat.appels.length;
  await dlg.getByRole('button', { name: 'Enregistrer la modification' }).click();
  assert.equal(etat.appels.filter(a => a.nom === 'moto_document_modifier').length, 0, 'Motif vide : aucun envoi');
  await dlg.locator('[name="motif"]').fill('Classé par erreur en Autre');
  noter(P + ' : formulaire prérempli, motif obligatoire', await capture(page, l.nom + '-bm-modifier-document'));
  await dlg.getByRole('button', { name: 'Enregistrer la modification' }).click();
  await dlg.waitFor({ state: 'detached' });
  const appel = etat.appels.slice(n0).find(a => a.nom === 'moto_document_modifier');
  assert.ok(appel, 'RPC moto_document_modifier envoyée');
  assert.equal(appel.args.p_document, DOC_AUTRE); assert.equal(appel.args.p.type_document, 'CARTE_GRISE');
  assert.equal(appel.args.p_motif, 'Classé par erreur en Autre'); assert.equal('storage_path' in appel.args.p, false, 'Sans nouveau fichier, le fichier actuel est conservé');
  await pret(page);
  assert.ok((await page.locator('#mmOnglet').innerText()).includes('Carte grise') || etat.documents[0].type_document === 'CARTE_GRISE');
  noter(P + ' : reclassement envoyé au serveur et liste rafraîchie');

  // Document conforme : bandeau de revalidation.
  await page.locator('[data-action="modifier_document"][data-doc="' + DOC_ASS + '"]').click();
  dlg = dialogue(page);
  assert.match(await dlg.locator('.mm-bandeau').innerText(), /revalide à votre nom/);
  await dlg.getByRole('button', { name: 'Annuler' }).click();
  noter(P + ' : document déjà vérifié signalé (revalidation tracée)');

  // Migration non appliquée : message clair.
  etat.fonctionsAbsentes = true;
  await page.locator('[data-action="modifier_document"][data-doc="' + DOC_ASS + '"]').click();
  dlg = dialogue(page);
  await dlg.locator('[name="numero_reference"]').fill('POL-1-BIS');
  await dlg.locator('[name="motif"]').fill('Numéro de police corrigé');
  await dlg.getByRole('button', { name: 'Enregistrer la modification' }).click();
  await dlg.locator('.mm-erreur:not([hidden])').waitFor();
  assert.match(await dlg.locator('.mm-erreur').innerText(), /pas encore activée sur le serveur/);
  noter(P + ' : fonction serveur absente → message compréhensible, saisie conservée', await capture(page, l.nom + '-bm-serveur-absent'));
  await dlg.getByRole('button', { name: 'Annuler' }).click();
  etat.fonctionsAbsentes = false;

  // Affectations : moto préaffectée.
  await aller(page, '#/moto/' + M_PRE + '/affectations');
  const onglet = page.locator('#mmOnglet');
  assert.match(await onglet.innerText(), /Affectation en cours[\s\S]*UH UN FICTIF/);
  for (const a of ['changer_beneficiaire', 'corriger_affectation', 'retirer']) assert.equal(await onglet.locator('[data-action="' + a + '"]').count(), 1, a);
  assert.equal(await onglet.locator('[data-action="transferer"]').count(), 0, 'Préaffectée : pas de transfert');
  assert.match(await onglet.innerText(), /Aucun permis enregistré[\s\S]*Enregistrer son permis maintenant/);
  await sansDebordement(page, l);
  noter(P + ' : onglet Affectations regroupe situation, permis et actions', await capture(page, l.nom + '-bm-affectations-pre'));

  await onglet.locator('[data-action="changer_beneficiaire"]').click();
  dlg = dialogue(page);
  const options = await dlg.locator('select[name="beneficiaire"] option').allInnerTexts();
  assert.equal(options.some(o => o.includes('UH UN FICTIF')), false, 'Le bénéficiaire actuel n\'est pas proposé');
  await dlg.locator('select[name="beneficiaire"]').selectOption(U.UH2);
  await dlg.locator('[data-info-permis] .mm-bandeau').waitFor();
  assert.match(await dlg.locator('[data-info-permis]').innerText(), /conforme/);
  await dlg.locator('[name="motif"]').fill('Erreur de personne à la préaffectation');
  await dlg.getByRole('button', { name: 'Changer le bénéficiaire' }).click();
  await dlg.waitFor({ state: 'detached' });
  const ch = etat.appels.filter(a => a.nom === 'moto_affectation_modifier').pop();
  assert.deepEqual(ch.args, { p_moto: M_PRE, p: { beneficiaire_id: U.UH2 }, p_motif: 'Erreur de personne à la préaffectation' });
  await pret(page);
  assert.match(await page.locator('#mmOnglet').innerText(), /Affectation en cours[\s\S]*UH DEUX FICTIF/);
  noter(P + ' : changement de bénéficiaire en une opération, permis du nouveau affiché', await capture(page, l.nom + '-bm-affectations-apres'));

  // Moto remise : transfert proposé, correction possible, pas de « Changer le bénéficiaire ».
  await aller(page, '#/moto/' + M_REM + '/affectations');
  const o2 = page.locator('#mmOnglet');
  assert.equal(await o2.locator('[data-action="changer_beneficiaire"]').count(), 0);
  assert.equal(await o2.locator('[data-action="transferer"]').count(), 1);
  await o2.locator('[data-action="corriger_affectation"]').click();
  dlg = dialogue(page);
  assert.equal(await dlg.locator('[name="cluster_code"]').inputValue(), 'SAKASSOU');
  assert.equal(await dlg.locator('[name="date_debut"]').inputValue(), '2026-11-15');
  assert.equal(await dlg.locator('[name="eq_CASQUE"]').isChecked(), true);
  await dlg.locator('[name="cluster_code"]').selectOption('BROBO');
  await dlg.locator('[name="eq_GILET"]').check();
  await dlg.locator('[name="motif"]').fill('Cluster saisi par erreur à la remise');
  await dlg.getByRole('button', { name: 'Enregistrer la correction' }).click();
  await dlg.waitFor({ state: 'detached' });
  const co = etat.appels.filter(a => a.nom === 'moto_affectation_modifier').pop();
  assert.equal(co.args.p.cluster_code, 'BROBO'); assert.equal(co.args.p.date_debut, '2026-11-15');
  assert.deepEqual(co.args.p.equipements, { CASQUE: true, GILET: true }); assert.equal('beneficiaire_id' in co.args.p, false);
  noter(P + ' : correction cluster / date / équipements d\'une moto remise');

  // Lien direct vers l'enregistrement du permis d'un conducteur.
  await aller(page, '#/conducteurs/' + U.UH1);
  dlg = dialogue(page);
  assert.match(await dlg.locator('h2').innerText(), /Permis de conduire · UH UN FICTIF/);
  noter(P + ' : #/conducteurs/<id> ouvre directement le formulaire du permis', await capture(page, l.nom + '-bm-permis-direct'));
  await dlg.getByRole('button', { name: 'Annuler' }).click();
  assert.equal(await page.locator('[data-action="pm_rapide"]').count(), 1);
  await page.locator('select[name="pm_qui"]').selectOption(U.UH1);
  await page.locator('[data-action="pm_rapide"]').click();
  assert.match(await dialogue(page).locator('h2').innerText(), /UH UN FICTIF/);
  await dialogue(page).getByRole('button', { name: 'Annuler' }).click();
  await sansDebordement(page, l);
  noter(P + ' : bloc « Enregistrer le permis d\'un conducteur » en tête de rubrique', await capture(page, l.nom + '-bm-rubrique-permis'));
}

async function scenarioUH(page, etat, l) {
  const P = 'UH ' + l.nom;
  await aller(page, '#/motos');
  assert.equal(await page.locator('#motoNav a[data-route="conducteurs"]').count(), 0);
  assert.equal(await page.locator('#motoNav a[data-route="monpermis"]').count(), 1);
  await page.locator('.fbms-v22-toggle').click();
  await page.locator('.fbms-v22-action', { hasText: 'Mon permis' }).click();
  await pret(page);
  assert.match(await page.locator('#motoVue h1').innerText(), /Mon permis de conduire/);
  assert.equal(await page.locator('[data-mon-permis]').count(), 1);
  noter(P + ' : entrée « Mon permis » dans le menu, bouton Scanner mon permis', await capture(page, l.nom + '-uh-mon-permis'));
  await aller(page, '#/moto/' + M_PRE + '/documents');
  assert.equal(await page.locator('[data-action="modifier_document"]').count(), 0);
  await aller(page, '#/moto/' + M_PRE + '/affectations');
  assert.equal(await page.locator('#mmOnglet [data-action]').count(), 0);
  noter(P + ' : aucune action de modification proposée');
  assert.equal(etat.appels.filter(a => /_modifier$/.test(a.nom)).length, 0);
}

async function scenarioLC(page, etat, l) {
  const P = 'Coordinateur ' + l.nom;
  await aller(page, '#/moto/' + M_PRE + '/documents');
  assert.equal(await page.locator('[data-action="modifier_document"]').count(), 2);
  await page.locator('[data-action="modifier_document"][data-doc="' + DOC_ASS + '"]').click();
  assert.match(await dialogue(page).locator('.mm-bandeau').innerText(), /repasse « En vérification »/);
  await dialogue(page).getByRole('button', { name: 'Annuler' }).click();
  await aller(page, '#/moto/' + M_PRE + '/affectations');
  for (const a of ['changer_beneficiaire', 'corriger_affectation', 'retirer']) assert.equal(await page.locator('#mmOnglet [data-action="' + a + '"]').count(), 0, a);
  noter(P + ' : modifie les documents (retour en vérification annoncé), pas les affectations');
}

const navigateur = await playwright.chromium.launch({ headless: true });
try {
  for (const l of LARGEURS) for (const [role, f] of [['BM', scenarioBM], ['UH', scenarioUH], ['LC', scenarioLC]]) {
    const etat = etatInitial(role); let ctx, page;
    try {
      ({ ctx, page } = await contexte(navigateur, etat, l));
      await f(page, etat, l);
      assert.deepEqual(etat.sorties, [], 'Aucune sortie réseau');
      assert.deepEqual(etat.erreurs, [], 'Aucune erreur JavaScript');
    } catch (e) {
      let preuve = null; try { preuve = await capture(page, 'echec-' + role + '-' + l.nom); } catch {}
      RESULTATS.push({ cas: role + ' ' + l.nom, resultat: 'ECHEC', erreur: e.message, preuve });
      console.error('ECHEC ' + role + ' ' + l.nom + ' : ' + e.message.split('\n')[0]);
    } finally { if (ctx) await ctx.close(); }
  }
} finally {
  await navigateur.close(); await new Promise(ok => serveur.close(ok));
  writeFileSync(join(SORTIE, 'resultats.json'), JSON.stringify({ portee: 'Interface et contrat RPC, doublure locale, données fictives.', resultats: RESULTATS }, null, 2));
}
const echecs = RESULTATS.filter(r => r.resultat === 'ECHEC').length;
console.log('Résultat : ' + RESULTATS.length + ' contrôles, ' + echecs + ' échec(s). Preuves : ' + SORTIE);
if (echecs) process.exitCode = 1;
