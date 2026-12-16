import fs from 'node:fs';
import assert from 'node:assert/strict';

const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const portal = read('index.html');

/* V2.6 : the uploaded screenshot shows an unwanted full-height green sidebar.
 * It must never occupy layout width, on desktop or mobile. The six-space navigation
 * remains available only from the single Modules toggle.
 */
const noSidebarStyle=read('operations/fbms-unified-nav-v22.css');
const noSidebarScript=read('operations/fbms-unified-nav-v22.js');
assert.ok(noSidebarStyle.includes('FBMS V2.6'), 'No-sidebar design rules missing');
assert.ok(noSidebarStyle.includes('display:block!important'), 'Full-width shell required');
assert.ok(noSidebarStyle.includes('transform:translateX(-110%)!important'), 'Closed sidebar must be fully offscreen');
assert.ok(noSidebarStyle.includes('visibility:hidden!important'), 'Invisible sidebar must not be focusable or clickable');
assert.ok(noSidebarStyle.includes('body.fbms-v22-open #opsSidebar.fbms-v22-side'), 'Temporary Modules panel must open on demand');
assert.ok(noSidebarScript.includes("btn.textContent='☰  Modules'"), 'A single Modules button must replace the left band');
assert.ok(noSidebarScript.includes("side.setAttribute('inert','')"), 'Closed Modules drawer must be inert');
assert.ok(noSidebarScript.includes("side.removeAttribute('inert')"), 'Open Modules drawer must be accessible');
assert.ok(noSidebarScript.includes("btn.setAttribute('aria-controls','opsSidebar')"), 'Modules toggle must control the single menu');
const menuItemCount=(noSidebarScript.match(/id:'E[0-5]'/g)||[]).length;
assert.equal(menuItemCount,6,'Six spaces must remain');
const swV30=read('sw.js');
assert.ok(swV30.includes('ops-offline-v33-codes-a001'), 'Service worker must invalidate stale offline shell');
for(const file of ['index.html','operations/field-buying.html','operations/procurement.html',
                   'operations/reports.html','operations/aflp-data.html','operations/campaigns.html',
                   'operations/traceability.html','moto/index.html','fieldproof/index.html']){
 const html=read(file);
 assert.ok(html.includes('fbms-unified-nav-v22.css?v=20261118-sync-journal-1'), file+' must reload new menu style');
 assert.ok(html.includes('fbms-unified-nav-v22.js?v=20261216-libelle-menu-1'), file+' must reload new menu controller');
}
/* Une seule version du contrôleur de menu sur toutes les pages : une page restée sur l'ancienne version
   servirait un menu périmé (constaté sur la PR n° 360 : index, moto et fieldproof en retard). */
{
 const versions=new Set();
 for(const file of ['index.html','operations/field-buying.html','operations/procurement.html','operations/reports.html','operations/aflp-data.html',
                    'operations/campaigns.html','operations/traceability.html','moto/index.html','fieldproof/index.html']){
   const m=read(file).match(/fbms-unified-nav-v22\.js\?v=([^"']+)/); assert.ok(m, file+' must load the menu controller'); versions.add(m[1]);
 }
 assert.equal(versions.size,1,'every page must load the same menu controller version: '+[...versions].join(', '));
}
/* Le menu porte l'entrée du suivi des mises à jour (Pilotage, E5). */
assert.ok(read('operations/fbms-unified-nav-v22.js').includes("'field-buying.html#mises-a-jour'"), 'menu must expose phone update tracking');




/* AFLP FLEET is the first of exactly six spaces; the homepage is a neutral landing screen. */
const fleetNav=read('operations/fbms-unified-nav-v22.js');
assert.ok(fleetNav.includes("{id:'E0',fr:'AFLP FLEET'"), 'AFLP FLEET must replace Ma journée as first space');
assert.ok(fleetNav.includes("['Parc motos & carburant','Motorcycles & fuel','../moto/index.html'"), 'AFLP FLEET must open its existing moto app');
assert.ok(fleetNav.includes("BM:['E0'"), 'AFLP FLEET must be accessible to BM and authorized field roles');

/* Ma journée: hard guarantee of no legacy sublinks even with cached JS. */
assert.ok(portal.includes('id="fbms-home-clean-navigation"'),'Home must have CSS backup hiding subordinate sidebar links');
assert.ok(portal.includes('body[data-workspace="aflp-day"] #opsSidebar .fbms-v22-context'),'Only homepage should suppress submenu with scoped selector');
assert.ok(portal.includes('id="fbms-home-prune-submenu"'),'Home must remove cached-js legacy submenu nodes');
assert.ok(portal.includes('new MutationObserver(removeLegacyHomeSubmenu)'),'Home must protect against stale render redraw');
assert.ok(portal.includes('href="moto/index.html"'),'Fleet must remain directly accessible');
assert.ok(portal.includes('href="fieldproof/index.html"'),'Field Proof must remain directly accessible');
assert.ok(portal.includes('fbms-unified-nav-v22.js?v=20261216-libelle-menu-1'),'Home must load the refreshed navigation JS');

const workspaces = ['field-buying.html','procurement.html','lba-purchase.html','warehouse.html','stock-transfer.html','factory.html'];

/* FBMS V2.4 – photo provenance and single clean sidebar. */
assert.ok(portal.includes('aflp-reseau-terrain-v24-800.webp'), 'Réseau must use the higher-resolution original field photograph');
assert.ok(portal.includes('width="800" height="360"'), 'Réseau dimensions must describe the actual image');
assert.ok(portal.includes('aflp-achats-rt-adultes-v24.webp'), 'RCN purchasing photo must be replaced with adult-only professional illustration');
assert.ok(!portal.includes('src="assets/operations/modules/field-buying.webp"'), 'Unsuitable historical buying illustration must not be used on the home page');
for (const p of ['assets/operations/modules/aflp-reseau-terrain-v24-800.webp','assets/operations/modules/aflp-achats-rt-adultes-v24.webp']) {
 const img=fs.readFileSync(new URL('../'+p,import.meta.url));
 assert.ok(img.length>40000&&img.length<160000,'Image size not optimized: '+p);
 assert.equal(img.subarray(0,4).toString('ascii'),'RIFF','WebP header missing: '+p);
}
const v24Nav=read('operations/fbms-unified-nav-v22.js');
assert.ok(v24Nav.includes("if(file==='espaces.html'||file==='index.html')return 'HOME';"), 'Landing page must not activate Fleet submenu');
assert.ok(v24Nav.includes("moto") && v24Nav.includes("global.location.pathname"), 'Fleet must retain contextual routes');
assert.ok(portal.includes('href="moto/index.html"'), 'Missions and fuel still need to be directly accessible');
assert.ok(portal.includes('href="operations/field-buying.html#sync"'), 'Synchronisation must remain directly accessible');

/* FBMS V2.3 – visual shortcuts without a second shell or a portal gallery. */
assert.ok(portal.includes('fbms-v23-visual.css'), 'photographic design CSS missing');
assert.ok(portal.includes('data-space="E0" href="moto/index.html"'), 'First photo card must open AFLP FLEET');
assert.ok(!portal.includes('fbms-v23-card-title">Ma journée'), 'No Ma journée module should remain');
assert.ok(portal.includes('class="fbms-v23-grid"'), 'illustrated spaces grid missing');
assert.ok(portal.includes('data-observatoire="true" href="operations/field-buying.html#observatoire"'), 'Agronomic Observatory must have its own home card opening the existing route');
assert.ok(portal.includes('fbms-v23-card-title">Observatoire agronomique AFLP'), 'Observatoire card must show its name');
assert.ok(portal.includes("item.hasAttribute('data-observatoire')"), 'Observatoire shortcut must respect field and management roles');
assert.ok(portal.includes('href="fieldproof/index.html"'), 'AFLP FIELD PROOF entry must remain visible');
const obsIllustration=fs.readFileSync(new URL('../assets/operations/modules/observatoire-agronomique-terrain.webp',import.meta.url));
assert.ok(obsIllustration.subarray(0,4).toString()==='RIFF' && obsIllustration.subarray(8,12).toString()==='WEBP' && obsIllustration.length<400000, 'Observatoire photo missing, malformed or too heavy');

assert.ok(portal.includes('class="fbms-v23-card" data-space="E2" href="fieldproof/index.html"'), 'Espace 03 must open AFLP FIELD PROOF directly');
assert.ok(portal.includes('<span class="fbms-v23-card-title">AFLP FIELD PROOF</span>'), 'Espace 03 must visibly identify AFLP FIELD PROOF');
for (const id of ['E0','E1','E2','E3','E4','E5']) {
 assert.ok(portal.includes('class="fbms-v23-card" data-space="'+id+'"'), 'illustrated space missing: '+id);
}
const v23Cards=(portal.match(/class="fbms-v23-card" data-space=/g)||[]).length;
assert.equal(v23Cards,7,'six primary space cards and one Observatoire pilot card; no extra navigation shell');
assert.ok(portal.includes('assets/operations/modules/aflp-reseau-terrain-v24-800.webp'), 'user supplied Réseau photo is required');
const reseauImage=fs.readFileSync(new URL('../assets/operations/modules/aflp-reseau-terrain-v24-800.webp',import.meta.url));
assert.ok(reseauImage.length>40000&&reseauImage.length<160000,'Réseau photo should be present and compressed');
assert.equal(reseauImage.subarray(0,4).toString('ascii'),'RIFF','Réseau image must be a RIFF WebP');
for (const href of [
 'operations/field-buying.html#farmers',
 'fieldproof/index.html',
 'operations/field-buying.html#purchases',
 'operations/procurement.html#evacuations',
 'operations/field-buying.html#overview'
]) assert.ok(portal.includes('href="'+href+'"'), 'space must directly open an existing function: '+href);
assert.ok(portal.includes('fbms-unified-nav-v22.js'),'V2.3 must preserve the one menu shared with operations');
assert.ok(read('operations/fbms-unified-nav-v22.js').includes('sustainability|observatoire'), 'Observatoire routes must activate Terrain navigation');
assert.ok(!portal.includes('operations/espaces.html#'),'V2.3 must not recreate an intermediate portal');
for(const visual of ['moto-manager.webp','field-proof.webp','field-buying.webp','stock-transfer.webp','reports.webp']) {
 assert.ok(fs.existsSync(new URL('../assets/operations/modules/'+visual,import.meta.url)),'image missing: '+visual);
}

/* FBMS V2.5 – single navigation: neutral accueil is the root, FLEET is the first module.
   All existing routes remain reachable through a canonical shared sidebar. */
assert.ok(portal.includes('Bienvenue sur FBMS'), 'FBMS landing page must remain a neutral home');
assert.ok(portal.includes('id="opsSidebar"'), 'single navigation sidebar must exist in the root');
assert.ok(portal.includes('fbms-unified-nav-v22.js'), 'root must load the unified navigation');
assert.ok(!portal.includes('href="operations/espaces.html#'), 'root may not open an intermediate six-space gallery');
for (const href of ['operations/field-buying.html#farmers','operations/field-buying.html#purchases',
                    'operations/field-buying.html#cash','operations/procurement.html#evacuations','moto/index.html']) {
  assert.ok(portal.includes('href="'+href+'"'), 'FBMS home direct task missing: '+href);
}
assert.ok(!portal.includes('href="operations/factory.html"'), 'Factory must not appear in the AFLP navigation');
const v22Nav = read('operations/fbms-unified-nav-v22.js');
for (const space of ['AFLP FLEET','Réseau','Terrain','Achats & comptes RT','Expédition','Pilotage & administration']) {
  assert.ok(v22Nav.includes(space), 'Six-space navigation missing '+space);
}
for(const specialized of ['moto/index.html','fieldproof/index.html']) {
  const html=read(specialized);
  assert.ok(html.includes('fbms-unified-nav-v22.js'), specialized+' must share the FBMS navigation');
  assert.ok(html.includes('fbms-unified-nav-v22.css'), specialized+' must share the FBMS design system');
}
const v22CSS=read('operations/fbms-unified-nav-v22.css');
assert.ok(v22CSS.includes('.fbms-v22-specialized #motoNav'), 'Fleet second navigation must be hidden');
assert.ok(v22CSS.includes('nav.fp-nav'), 'Field Proof second navigation must be hidden');
assert.ok(v22Nav.includes('querySelectorAll(\'a[href^="#"]\')'), 'Specialized internal routes must remain reachable');
const v22Legacy = read('operations/espaces.html');
assert.ok(v22Legacy.includes('location.replace'), 'Old six-space bookmarks must redirect without a second navigation');
assert.ok(!v22Legacy.includes('id="espView"'), 'Old intermediate gallery still visible');
for (const f of ['field-buying.html','procurement.html','reports.html','aflp-data.html','campaigns.html','traceability.html']) {
  const html = read('operations/'+f);
  assert.ok(html.includes('fbms-unified-nav-v22.js'), f+' must share the same nav controller');
  assert.ok(html.includes('fbms-unified-nav-v22.css'), f+' must share the same design system');
}
for (const file of workspaces) {
  const html = read('operations/' + file);
  assert.ok(html.includes('operations.css'), `${file}: shared design system missing`);
  assert.ok(html.includes('operations-v2.css'), `${file}: responsive v2 design missing`);
  assert.ok(html.includes('workspace.js'), `${file}: workspace shell missing`);
  assert.ok(html.includes('navigation-v2.js'), `${file}: unified navigation missing`);
  assert.ok(html.includes('auth-gate.js'), `${file}: auth gate missing`);
  assert.ok(!html.includes('href="../rcntrace/index.html'), `${file}: legacy RCN shell link must not be exposed`);
}
const nav = read('operations/navigation-v2.js');
for (const route of ['#registry','#limits','#financing','#cycles','#deliveries','#bags','#balances','#aging','#performance']) {
  assert.ok(nav.includes(route.slice(1)), `LBA route missing ${route}`);
}
assert.ok(nav.includes('Achat Bord Champ'), 'FR terminology missing');
assert.ok(nav.includes('Arrivages prévus'), 'Procurement planned arrivals route missing');
assert.ok(nav.includes('Achat RCN'), 'Procurement Achat RCN route missing');

const procurement = read('operations/procurement.js');
assert.ok(procurement.includes('procurement_v_supplier_purchase_register'), 'Achat RCN must use canonical supplier purchase register');
assert.ok(procurement.includes('procurement_v_purchase_action_queue'), 'Achat RCN action queue missing');
assert.ok(procurement.includes('procurement_v_purchase_kpis'), 'Achat RCN KPI projection missing');
assert.ok(procurement.includes('procurement_save_purchase_draft'), 'canonical Purchase draft RPC missing');
assert.ok(procurement.includes('procurement_submit_purchase'), 'Purchase submit RPC missing');
assert.ok(procurement.includes('procurement_approve_purchase'), 'Purchase approval RPC missing');
assert.ok(procurement.includes('procurement_submit_bap'), 'BAP submit RPC missing');
assert.ok(procurement.includes('procurement_record_payment'), 'Finance payment RPC missing');
assert.ok(procurement.includes('PURCHASE PASSPORT'), 'Purchase Passport missing');
assert.ok(procurement.includes('procurement_create_lba_profile'), 'Enriched LBA creation RPC missing');
assert.ok(procurement.includes('Code CCAK'), 'LBA CCAK field missing');
assert.ok(procurement.includes('Téléphone'), 'LBA phone field missing');
assert.ok(procurement.includes('procurement_save_supplier_bank_account'), 'LBA bank/RIB workflow missing');
assert.ok(procurement.includes('procurement-supplier-docs'), 'Private LBA document vault missing');
assert.ok(procurement.includes('DELEGATION_POUVOIR'), 'Delegation de pouvoir document type missing');
assert.ok(procurement.includes('AUTORISATION_SIGNATURE'), 'Signature authorization document type missing');
assert.ok(procurement.includes('DFE'), 'DFE document type missing');
assert.ok(procurement.includes('createSignedUrl'), 'Private documents must be opened with signed URLs');
assert.ok(procurement.includes('#lba/'), 'LBA registry must link to digital profile');
assert.ok(procurement.includes('procurement_create_direct_supplier_profile'), 'Enriched Direct Supplier creation RPC missing');
assert.ok(procurement.includes('suggest-supplier-code'), 'DIS code suggestion action missing');
assert.ok(procurement.includes("p_mode:'DIRECT'"), 'Supplier code suggestion must request DIRECT/DIS mode');
assert.ok(procurement.includes('SUPPLIER DIGITAL PROFILE'), 'Supplier digital profile missing');
assert.ok(procurement.includes('#suppliers/'), 'Supplier registry must link to digital profile');
assert.ok(procurement.includes('supplierAdminForm'), 'Supplier edit form missing');
assert.ok(procurement.includes('supplierBankForm'), 'Supplier RIB form missing');
assert.ok(procurement.includes('supplierDocForm'), 'Supplier private document form missing');
assert.ok(procurement.includes('view-supplier-doc'), 'Supplier signed document viewing action missing');
assert.ok(procurement.includes('void-supplier-doc'), 'Supplier document invalidation action missing');


assert.ok(/function arrivals\(\)[\s\S]*Planned Supplier Arrival/.test(procurement), 'Planned Supplier Arrival must live under Arrivals');
assert.ok(/async function purchases\(\)\{[^}]*purchasePassport/.test(procurement), 'Purchases route must open canonical register/passport, not planning');

const warehouseOps = read('operations/warehouse.js');
assert.ok(!warehouseOps.includes('data-action="procurement-settlement"'), 'Warehouse must not edit commercial settlements');
assert.ok(warehouseOps.includes('Procurement > Achat RCN'), 'Warehouse must point commercial actions to Procurement');
assert.ok(warehouseOps.includes('Nouvelle réception'), 'Warehouse New Reception must be French');
assert.ok(warehouseOps.includes('Référence d’approvisionnement'), 'French procurement reference label missing');
assert.ok(warehouseOps.includes('Réception planifiée ?'), 'Planned reception question missing');
assert.ok(warehouseOps.includes('Motif de la réception non planifiée'), 'Unplanned reception reason missing');
assert.ok(warehouseOps.includes("['FIELD_BUYING','Achat Bord Champ']"), 'Achat Bord Champ option missing');
assert.ok(warehouseOps.includes("['LBA','Achat LBA']"), 'Achat LBA option missing');
assert.ok(warehouseOps.includes("['DIRECT','Achat Direct']"), 'Achat Direct option missing');
assert.ok(!warehouseOps.includes("select('Ad-Hoc Reception'"), 'Ad-Hoc jargon must not be visible in reception UI');
assert.ok(!warehouseOps.includes("select('Procurement Reference'"), 'Procurement Reference English label must not be visible');
assert.ok(!warehouseOps.includes('<h2>Document Check</h2>'), 'Document Check English section must be removed');
assert.ok(warehouseOps.includes('Transport et prévisions'), 'Transport/forecast section missing');
assert.ok(warehouseOps.includes('Documents à l’arrivée'), 'Arrival documents section missing');
assert.ok(warehouseOps.includes('Ticket pont-bascule ANAGROCI'), 'ANAGROCI weighbridge ticket must live in weighing/offload');
assert.ok(warehouseOps.includes('delivery_note_present'), 'Delivery note presence control missing');
assert.ok(warehouseOps.includes('Fiche de déchargement présente ?'), 'Fiche de déchargement presence label missing');
assert.ok(warehouseOps.includes('Numéro de la fiche de déchargement'), 'Fiche de déchargement number label missing');
assert.ok(!warehouseOps.includes('Bon de livraison'), 'Legacy Bon de livraison wording must not remain in Warehouse UI');
const warehouseInboundNew = (warehouseOps.match(/function inboundNew\(\)\{[\s\S]*?\n\}/)||[''])[0];
assert.ok(!warehouseInboundNew.includes("field('Reference','reference'"), 'Generic Reference field must be removed from New Reception');


const field = read('operations/field-buying.html');
assert.ok(/parcelle\/GPS ne bloque jamais/i.test(field), '2027 parcel non-blocking rule missing');
assert.ok(field.includes('Achat Bord Champ'), 'Field Buying page must expose Achat Bord Champ');

// --- FIELD BUYING : un seul moteur, capacites metier reintegrees -----------------
const fbEngines = ['field-buying.js', 'field-buying-v2.js']
  .filter(name => new RegExp(`src="\\./${name.replace('.', '\\.')}\\?`).test(field));
assert.deepEqual(fbEngines, ['field-buying.js'],
  `Field Buying must load exactly one rendering engine, found: ${fbEngines.join(', ') || 'none'}`);
assert.ok(/leaflet@1\.9\.4/.test(field), 'Field Buying must load Leaflet for the operational map');

const fb = read('operations/field-buying.js');
// Routeur publie avant le demarrage — la lecon du defaut LBA.
const fbPublish = fb.indexOf('global.ANAGROCI_OPS_ROUTE = render;');
const fbBoot = fb.indexOf("document.readyState === 'loading'");
assert.ok(fbPublish > 0 && fbPublish < fbBoot, 'FB router must be published before boot');

// Les 11 rubriques cibles existent dans le routeur.
for (const r of ['overview', 'purchases', 'census', 'farmers', 'rt', 'hubs', 'bags',
                 'cash', 'command', 'sustainability', 'traceability']) {
  assert.ok(new RegExp(`\\b${r}: function`).test(fb), `FB route missing: ${r}`);
}
const nav2 = read('operations/navigation-v2.js');
for (const label of ['Recensement', 'Producteurs', 'Hubs & Cartographie', 'Sacherie AFLP',
                     'Caisse & Avances', 'Command Center']) {
  assert.ok(nav2.includes(label), `FB sidebar missing: ${label}`);
}

// Reutilisation des moteurs existants — jamais de deuxieme base.
for (const t of ["q('villages_light_v'", "q('rt_light_v'", "from('villages')", "from('rt')", "from('producteurs')", "from('achats')",
                 "q('avances'", "q('reconciliations'", "from('ops_bag_requests')",
                 "rpc('farmer_possible_duplicates'", "rpc('field_traceability_search'",
                 'farmer_passport_summary_v', 'sacherie_ct_rt_stock', 'sacherie_ct_cluster_stock',
                 'aflp_zones', 'aflp_clusters', 'hubs_clusters', 'log_hubs']) {
  assert.ok(fb.includes(t), `FB must reuse existing engine: ${t}`);
}
// Le barème n'est plus hardcodé dans le frontend : il vient du Master Procurement versionné.
assert.ok(fb.includes('procurement_active_rule'), 'Field Buying must load the active Procurement rule');
assert.ok(!fb.includes('PRIX_CAMPAGNE = 400'), 'legacy hardcoded campaign price must not return');
assert.ok(fb.includes("'Validation BM requise'"), 'off-scale price BM validation missing');
assert.ok(fb.includes("'Entrée RT'"), 'stock release rule missing');
// Regle 2027 : parcelle jamais bloquante — le formulaire d'achat n'exige aucune parcelle.
assert.ok(/parcelle à compléter après campagne/i.test(fb), '2027 parcel-optional wording missing');
assert.ok(!/gps_mapped_count[^\n]*required/.test(fb), 'parcel must never be required');
// Actions critiques rendues dans l'en-tete, jamais injectees apres coup.
for (const label of ['+ Nouveau village', '+ Nouveau producteur', '+ Nouveau RT',
                     '+ Nouvel achat', '+ Nouvelle demande']) {
  assert.ok(fb.includes(label), `FB critical action missing: ${label}`);
}
// Performance : chargement groupe, cache partage, prechargement.
assert.ok(fb.includes('FBStore'), 'FB shared store missing');
assert.ok(fb.includes('Promise.all'), 'FB parallel base load missing');
assert.ok(fb.includes('requestIdleCallback'), 'FB idle preload missing');
// Terminologie officielle.
assert.ok(!/Achat Direct|Direct Purchase|Direct Buying|Farmgate/i.test(fb), 'forbidden terminology in FB engine');
// Aucun saut vers l'ancien shell.
assert.ok(!/fbms\/index\.html|terrain\/achats\.html|terrain\/cash\.html|rcntrace\/index\.html/.test(fb),
  'FB engine must not link back to legacy shells');
// --- LBA Purchase : un seul moteur, un bouton qui ne peut pas disparaitre -------
// Ces assertions datent d'un defaut reel : lba-purchase-v2.js publiait
// ANAGROCI_OPS_ROUTE a la fin de son init() asynchrone et ecrasait le routeur du
// patch UX charge apres lui. Le bouton « + Nouveau LBA » et la rubrique Achats RCN
// disparaissaient des le premier changement de rubrique.
const lbaHtml = read('operations/lba-purchase.html');
const engines = ['lba-purchase.js', 'lba-purchase-v2.js', 'lba-purchase-v3.js', 'lba-purchase-ux-fix.js']
  .filter(name => new RegExp(`src="\\./${name.replace('.', '\\.')}\\?`).test(lbaHtml));
assert.deepEqual(engines, ['lba-purchase.js'],
  `LBA Purchase must load exactly one rendering engine, found: ${engines.join(', ') || 'none'}`);
assert.ok(/lba-purchase\.js\?v=[0-9A-Za-z-]+/.test(lbaHtml), 'LBA engine must be cache-busted');

const lba = read('operations/lba-purchase.js');
assert.ok(lba.includes('lba_create_funding_limit'), 'funding-limit RPC missing from LBA UI');
assert.ok(lba.includes("statut: 'À_APPROUVER'"), 'draft financing creation missing');
assert.ok(lba.includes("statut: ok ? 'APPROUVÉ' : 'REFUSÉ'"), 'financing approval flow missing');

// Le routeur doit etre publie AVANT que boot() ne soit planifie, sinon un autre
// script peut s'installer entre-temps et etre ecrase.
const publishAt = lba.indexOf('global.ANAGROCI_OPS_ROUTE = render;');
const bootAt = lba.indexOf("document.readyState === 'loading'");
assert.ok(publishAt > 0, 'LBA engine must publish ANAGROCI_OPS_ROUTE');
assert.equal(lba.split('global.ANAGROCI_OPS_ROUTE = render;').length - 1, 1,
  'ANAGROCI_OPS_ROUTE must be published exactly once');
assert.ok(publishAt < bootAt, 'ANAGROCI_OPS_ROUTE must be published before boot is scheduled');

// Le bouton fait partie du rendu de l'en-tete : il n'est jamais injecte apres coup.
assert.ok(lba.includes('+ Nouveau LBA'), 'create button label missing');
assert.ok(/function renderOverview[\s\S]{0,900}createButton\(\)/.test(lba),
  '+ Nouveau LBA must be part of the Overview header render');
assert.ok(/function renderRegistry[\s\S]{0,900}createButton\(\)/.test(lba),
  '+ Nouveau LBA must be part of the Registry header render');

// Achats RCN est une vraie rubrique du routeur, pas un repli sur la vue d'ensemble.
assert.ok(/purchases:\s*function/.test(lba), 'Achats RCN route missing from LBA router');
assert.ok(lba.includes('rcn_proc_validations_achat'), 'Achats RCN must read purchase validations');
assert.ok(lba.includes('rcn_receptions'), 'Achats RCN must resolve the delivery site');

// Creation LBA : on reutilise la fonction serveur, on ne reinvente pas la sequence.
assert.ok(lba.includes("rpc('lba_create'"), 'LBA creation must reuse the lba_create routine');
assert.ok(!/from\('rcn_fournisseurs'\)[\s\S]{0,80}\.insert\(/.test(lba),
  'LBA creation must not insert straight into the supplier registry');

// Performance : chargement de base groupe et cache partage entre rubriques.
assert.ok(lba.includes('Promise.all'), 'base data must load in parallel');
assert.ok(lba.includes('LBAStore'), 'shared client-side store missing');
assert.ok(lba.includes('requestIdleCallback'), 'idle preloading missing');

// Le bouton principal ne doit jamais finir dans « Plus d'actions ».
assert.ok(!nav.includes('.ops-route-actions') || /ops-pagehead \.ops-actions/.test(nav),
  'action overflow must not collapse route-level actions');

// Fiches 360° : securite des documents et regles d'edition.
assert.ok(/villages:\s*function/.test(fb), 'village fiche route missing');
assert.ok(fb.includes('renderRtFiche') && fb.includes('renderVillageFiche'), 'fiche 360 renderers missing');
// Pieces d'identite : bucket prive + URL signee, JAMAIS d'URL publique ni de base64 en table.
assert.ok(fb.includes("BUCKET_PRIVE = 'terrain-preuves'"), 'private bucket missing');
assert.ok(fb.includes('createSignedUrl'), 'signed URL access missing');
assert.ok(!/getPublicUrl[\s\S]{0,40}BUCKET_PRIVE|BUCKET_PRIVE[\s\S]{0,120}getPublicUrl/.test(fb),
  'private bucket must never expose a public URL');
assert.ok(!/toDataURL|readAsDataURL/.test(fb), 'images must never be stored as base64');
assert.ok(fb.includes("from('preuves')"), 'documents must reuse the preuves engine');
assert.ok(fb.includes("from('audit_log')"), 'changes must reuse the central audit log');
// Edition : jamais de re-creation.
assert.ok(/update\(row\)\.eq\('id', editRow\.id\)/.test(fb), 'edits must update the same row by id');
assert.ok(fb.includes('p_exclude_id: editRow ? editRow.id : null'), 'duplicate check must exclude self on edit');
// Camera mobile.
assert.ok(fb.includes("setAttribute('capture', 'environment')"), 'mobile camera capture missing');

// Aucun vocabulaire technique dans l'interface visible du module Operations.
for (const file of ['lba-purchase.html', 'reports.html', 'traceability.html',
                    'lba-purchase.js', 'workspace.js', 'traceability-search.js']) {
  const src = read('operations/' + file);
  const visible = src
    .replace(/https?:\/\/[^"'\s)]+/g, '')          // URLs de CDN et de projet
    .replace(/\/\*[\s\S]*?\*\//g, '')               // commentaires de code
    .replace(/ANAGROCI_SUPABASE_[A-Z]+/g, '')
    .replace(/global\.supabase|window\.supabase/g, '');
  for (const word of ['Supabase', 'PostgreSQL', 'RLS', 'RPC', 'serveur autoritaire']) {
    assert.ok(!visible.includes(word),
      `${file}: technical wording "${word}" must not reach the user interface`);
  }
}
const whHtml = read('operations/warehouse.html');
const wh = read('operations/warehouse.js');
assert.ok(/LOT = identité/i.test(whHtml) && /BIN = localisation/i.test(whHtml), 'LOT/BIN rule missing');
assert.ok(/warehouse\.js\?v=/.test(whHtml), 'Warehouse dedicated controller must be loaded');
assert.ok(!/module-router-v2\.js/.test(whHtml), 'Warehouse must not fall back to the generic router');
assert.ok(/wms_overview/.test(wh) && /wms_create_reception/.test(wh) && /wms_save_quality/.test(wh), 'Warehouse WMS RPC wiring missing');
for (const feature of ['wms_bin_transfer','wms_set_bin_status','wms_correct_reception','wms_save_post_dry_quality','wms_daily_closing']) {
  assert.ok(wh.includes(feature), `Warehouse go-live feature missing: ${feature}`);
}
for (const label of ['Staging non affecté','BIN proche de la capacité','BIN bloqué','Exceptions de séchage','Prêt pour transfert','File des exceptions Warehouse']) {
  assert.ok(wh.includes(label), `Warehouse Control Tower missing: ${label}`);
}
assert.ok(wh.includes('Valeur actuelle') && wh.includes("'current_value'") && wh.includes('data-current='), 'Correction contrôlée must show the current value before change');
assert.ok(wh.includes('Préparer le transfert') && wh.includes('wms_transfer_prefill'), 'Warehouse → Stock Transfer handoff missing');
assert.ok(/Poids net = Brut/.test(wh) && /readonly/.test(wh), 'Warehouse Net Weight must remain calculated/read-only in French UI');
assert.ok(wh.includes('function nextActionForReception'), 'Warehouse Next Action engine missing');
assert.ok(wh.includes('function workflowStepper'), 'Warehouse workflow stepper missing');
assert.ok(wh.includes('#inbound/') && wh.includes('/offload'), 'Warehouse deep link to Pesée / Déchargement missing');
assert.ok(wh.includes('/final') && wh.includes('/release') && wh.includes('/allocate'), 'Warehouse guided deep links Final/Release/Allocate missing');
assert.ok(wh.includes('Étape non encore disponible') && wh.includes('qualité finale sera disponible après la pesée et le déchargement'), 'Final Quality locked-state guidance missing');
assert.ok(wh.includes('Aucun LOT n’a encore été créé'), 'Contextual empty LOT state missing');
assert.ok(wh.includes('Aucun BIN disponible') && wh.includes('Créer un BIN puis affecter ce LOT'), 'Contextual empty BIN state / return flow missing');
const whBinCreate = (wh.match(/function binNew\(\)\{[\s\S]*?\n\}/)||[''])[0];
assert.ok(!whBinCreate.includes('Capacité (kg)'), 'BIN creation must not ask for a capacity that is unknown at creation time');
assert.ok(!/stock_type:d\.stock_type,capacity_kg:d\.capacity_kg/.test(wh), 'BIN creation payload must not send a user-entered capacity');
assert.ok(!/name="'\+esc\('capacity_kg'\)|field\([^)]*'capacity_kg'/.test(whBinCreate), 'BIN creation form must not contain any capacity_kg input');
assert.ok(whBinCreate.includes('reprise automatiquement (lecture seule)'), 'BIN creation must explain that area capacity is read-only');
assert.ok(!wh.includes('esc(r.next_action'), 'Reception lists must show the French, stock-aware next step, not the raw next_action code');
assert.ok(wh.includes('Aucune (LOT stocké en BIN)'), 'A released LOT already stored in BIN must not be shown as waiting for BIN allocation');
assert.ok(wh.includes('wms_bin_prefill') && wh.includes('lot-allocation-section'), 'Create-BIN then return-to-LOT allocation context missing');
for (const forbidden of ['Inbound dossier','Place on Hold','Release Hold','Prepare Stock Transfer','Start Drying','New Reception','Accepted Waiting Offload','Ready for Transfer','Drying / Sorting','Create BIN','Allocate Lot']) {
  assert.ok(!wh.includes(forbidden), `Warehouse French UI still exposes English wording: ${forbidden}`);
}
const whWorkspace = read('operations/workspace.js');
for (const label of ['ENTREPÔTS RELAIS AFLP','Vue d’ensemble','Réceptions','Qualité','Lots RCN','Séchage / Tri','Sacherie','Inventaire']) {
  assert.ok(whWorkspace.includes(label), `Warehouse French navigation missing: ${label}`);
}
const transfer = read('operations/stock-transfer.html');
assert.ok(/LBA direct Factory/i.test(transfer), 'direct LBA factory transfer boundary missing');
assert.ok(/stock-transfer\.js\?v=/.test(transfer), 'Stock Transfer dedicated controller must be loaded');
assert.ok(!/module-router-v2\.js/.test(transfer), 'Stock Transfer must not fall back to the generic read-only router');
const trf = read('operations/stock-transfer.js');
for (const rpc of ['wms_trf_create_request','wms_trf_approve','wms_trf_save_load','wms_trf_confirm_dispatch',
                   'wms_trf_register_arrival','wms_trf_confirm_receipt','wms_trf_resolve_discrepancy',
                   'wms_trf_decide_resolution','wms_trf_close','wms_trf_resolve_bag_gap']) {
  assert.ok(trf.includes(rpc), `Stock Transfer RPC missing: ${rpc}`);
}
for (const route of ['overview','requests','ready','transit','arrivals','reconciliation','audit']) {
  assert.ok(trf.includes(route), `Stock Transfer route missing: ${route}`);
}
assert.ok(trf.includes('Écart de sacs à régulariser') && trf.includes('bagGapOpen(t)'), 'Transfer bag gap must be visible and block closure until regularised');
assert.ok(!trf.includes("from('rcn_state')") && !trf.includes('from("rcn_state")'),
  'Stock Transfer must use the WMS ledger, not rcn_state as a second stock source');
assert.ok(trf.includes('Reservation != mouvement physique') && trf.includes('Arrival != Receipt'),
  'Stock Transfer critical stock boundaries must stay visible');
const legacyRcn = read('rcntrace/rcntrace.js');
assert.ok(legacyRcn.includes('reservationOnly: true') && legacyRcn.includes('stockDebited: false'),
  'Legacy RCN prepareTransfer must reserve without physical debit');
assert.ok(/function shipTransfer[\s\S]{0,3000}stockDebited = true/.test(legacyRcn),
  'Legacy RCN physical debit must occur at shipTransfer');
const factory = read('operations/factory.html');
assert.ok(/Arrival ≠ Process/i.test(factory), 'factory warehouse/process boundary missing');
const reports = read('operations/reports-export.js');
assert.ok(reports.includes("'Metadata'"), 'Excel Metadata sheet missing');
assert.ok(!reports.includes('HYPERLINK('), 'external hyperlink formula found');
const reportsHtml = read('operations/reports.html');
assert.ok(!reportsHtml.includes('../rcntrace/index.html'), 'Reports must not jump to legacy RCN shell');
const trace = read('operations/traceability-search.js');
assert.ok(trace.includes('operations_traceability_search_v'), 'cross-domain traceability view not used');
console.log('Operations Suite static assertions: PASS');

// Rapports d'activité (Warehouse / Procurement) : écran, onglets du modèle et garde-fous
const rapHtml = read('operations/activity-report.html');
const rapJs = read('operations/activity-report.js');
assert.ok(/activity-report\.js\?v=/.test(rapHtml) && rapHtml.includes('data-workspace="reports"'), 'Activity report page must load its controller in the reports workspace');
const rapOrder = ['Suppliers', 'Delivery Plan', 'Truck Reception', 'Warehouse Receiving', 'Quality Inspection', 'Drying Batch', 'Warehouse Activity Ledger', 'Jute Bags Movement'];
let rapPos = -1;
for (const name of rapOrder) {
  const i = rapJs.indexOf("name: '" + name + "'");
  assert.ok(i > rapPos, `Activity report sheet missing or out of model order: ${name}`);
  rapPos = i;
}
for (const view of ['reports_v_suppliers', 'reports_v_delivery_plan', 'reports_v_truck_reception', 'reports_v_warehouse_receiving', 'reports_v_quality_inspection',
  'reports_v_drying_batch', 'reports_v_warehouse_activity_ledger', 'reports_v_jute_bags_movement', 'reports_v_activity_summary', 'reports_activity_summary']) {
  assert.ok(rapJs.includes(view), `Activity report must read ${view}`);
}
assert.ok(rapJs.includes("'C' + n + '+D' + n + '+E' + n + '-F' + n + '-G' + n + '-H' + n"), 'Jute closing must be an Excel formula Opening + Receipts + Transfers In - Issues - Damaged - Transfers Out');
assert.ok(rapJs.includes('.range(from, from + PAGE - 1)') && !/limit\(500\)/.test(rapJs), 'Activity report must paginate server-side without a blocking limit');
assert.ok(rapJs.includes('ANAGROCI_Activity_Report_'), 'Activity report file name must follow ANAGROCI_Activity_Report_YYYYMMDD_warehouse');
assert.ok(!/\.(insert|update|upsert|delete)\(/.test(rapJs), 'Activity report must stay read-only');
for (const label of ['Prévisualiser', 'Exporter Excel', 'Exporter CSV', 'Exporter résumé PDF', 'Réinitialiser']) {
  assert.ok(rapJs.includes(label), `Activity report button missing: ${label}`);
}
assert.ok((nav.match(/'activity-report','Rapports d’activité','activity-report\.html'/g) || []).length >= 3, 'Activity report must be reachable from Warehouse, Procurement and Reports navigation');

// AFLP DATA (programme AFLP 2027) : écran, 16 onglets, vues aflp_v_* et contrôles
const afHtml = read('operations/aflp-data.html');
const afJs = read('operations/aflp-data.js');
assert.ok(/aflp-data\.js\?v=/.test(afHtml) && afHtml.includes('auth-gate.js'), 'AFLP DATA page must load its controller behind the auth gate');
const afOrder = ['AFLP Overview', 'Zones & Clusters', 'Villages Master Data', 'Producers Registry', 'RT & Field Teams', 'Field Missions & Village Visits',
  'AFLP Daily Purchases', 'Cash Advances & Payments', 'AFLP Jute Bags Ledger', 'Field Stock - Village Stock', 'Evacuations & Transport',
  'Warehouse Relay AFLP', 'Quality & Traceability', 'Incidents, Risks & Compliance', 'AFLP Performance Dashboard', 'AFLP Audit Log'];
let afPos = -1;
for (const name of afOrder) {
  const i = afJs.indexOf("name: '" + name + "'");
  assert.ok(i > afPos, `AFLP DATA sheet missing or out of order: ${name}`);
  assert.ok(name.length <= 31 && !/[\\/?*\[\]:]/.test(name), `AFLP DATA sheet name invalid for Excel: ${name}`);
  afPos = i;
}
for (const src of ['aflp_rpt_overview', 'aflp_rpt_zones_clusters', 'aflp_v_villages', 'aflp_rpt_producers', 'aflp_rpt_field_teams', 'aflp_v_missions',
  'aflp_v_daily_purchases', 'aflp_v_cash_advances', 'aflp_v_jute_bags_ledger', 'aflp_v_field_stock', 'aflp_v_evacuations', 'aflp_rpt_warehouse_relay',
  'aflp_v_quality_traceability', 'aflp_v_incidents', 'aflp_rpt_performance', 'aflp_v_audit_log', 'aflp_rpt_controls']) {
  assert.ok(afJs.includes("'" + src + "'"), `AFLP DATA must read ${src}`);
}
assert.ok(afJs.includes("'ANAGROCI_AFLP_DATA_'"), 'AFLP DATA file name must be ANAGROCI_AFLP_DATA_<campagne>_YYYYMMDD.xlsx');
assert.ok(afJs.includes('.range(from, from + PAGE - 1)'), 'AFLP DATA must paginate server-side');
assert.ok(!/\.(insert|update|upsert|delete)\(/.test(afJs), 'AFLP DATA must not write tables directly (incidents go through RPC)');
assert.ok(afJs.includes("'aflp_declare_incident'") && afJs.includes("'aflp_update_incident'"), 'AFLP incidents must use the guarded RPC');
for (const label of ['Prévisualiser', 'Exporter Excel', 'Exporter CSV', 'Exporter résumé PDF', 'Réinitialiser']) {
  assert.ok(afJs.includes(label), `AFLP DATA button missing: ${label}`);
}
for (const k of ["name: 'campaign'", "'zone'", "'cluster'", "'village'", "'rt'", "'unit_head'", "'zone_head'", "'producer'", "'payment'", "'stock'", "'evac'", "'incident'"]) {
  assert.ok(afJs.includes(k.startsWith('name:') ? "'campaign'" : k), `AFLP DATA filter missing: ${k}`);
}
assert.ok((nav.match(/'aflp-data','AFLP DATA','aflp-data\.html'/g) || []).length >= 2, 'AFLP DATA must be reachable from Field Buying and Reports navigation');
console.log('AFLP DATA static assertions: PASS');

// SOP RT 2027: read-only ledger evidence and UI regression checks.
await import('./rt-sop-ledger.mjs');
await import('./rt-sop-integration-static.mjs');

// Rainforest Alliance plot mapping and document regression checks.
await import('./cartographie/carte-plantation-ra-static.mjs');

await import('./cartographie/ra-field-proof-lot2-static.mjs');

await import('./cartographie/ra-lot3-export-archive.mjs');

// Verification metier du choix 01..12 et des capacites des blocs
import './observatoire/selection-12-static.mjs';
// Codes de suivi A001..A012 (mandat du 22/11/2026)
import './observatoire/codes-suivi-a001-a012.mjs';
