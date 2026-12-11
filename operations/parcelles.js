/* FIELD BUYING · Parcelles & cartographie (AFLP 2027)
   --------------------------------------------------------------------------------
   Rubrique de l'espace Réseau (E1) ; pilotage dans l'espace E5.
     · terrain (Unit Head, Assistant Unit Head) : choisir un producteur et sa parcelle,
       localiser le champ (point GPS), tracer le contour sur l'image ou au GPS, envoyer ;
     · validation (Branch Manager, ou son suppléant Assistant Branch Manager désigné ; circuit du 11/12/2026) ;
     · pilotage (Branch Manager, Assistant BM, Chef de Zone limité à sa zone).
   Règles d'écran :
     · « Enregistré sur ce téléphone » ≠ « Reçu par le serveur » (reçu = réponse serveur) ;
     · superficies distinctes : déclarée, cartographique estimée, mesurée GPS, validée ;
       aucune n'en écrase une autre ; aucune n'est présentée comme cadastrale ;
     · imagerie en ligne sous licence confirmée ; cartes locales sous licence de redistribution vérifiée ;
     · les droits affichés sont indicatifs : le serveur décide (RLS + RPC plot_map_*).
   Parcours intégré (21/11/2026) : accord GPS du producteur → capture de la position → carte avec un carré
     P1-P4 déjà posé autour du point → ajustement au doigt → superficie → enregistrement.
   Routes : #parcelles · /p/<plot> · /parcours/<plot> · /tracer/<plot>/<sat|gps|import> ·
            /ajouter/<producteur> · /validation · /valider/<contour> · /pilotage · /journal · /cartes-hors-ligne · /mission
   Écritures : uniquement par la file locale (plot_map_sync_batch) ou par les RPC de décision. */
(function (global) {
'use strict';
var C = global.ANAGROCI_PARCELLES_COEUR, L = global.ANAGROCI_PARCELLES_LOCAL;
var sb = null, clientPromise = null, carte = null, ed = null, minuterie = null, gpsVeille = null;
var etat = { filtre: null, recherche: '', village: '', params: null, liste: null, listeLe: null, message: null, documentFiche: null };

/* ------------------------------------------------------------------ utilitaires */
function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function root() { return document.getElementById('opsRouteView'); }
function parts() { return (location.hash || '#parcelles').slice(1).split('/').map(decodeURIComponent); }
function aller(h) { if (location.hash === '#' + h) rendre(); else location.hash = h; }
function enLigne() { return navigator.onLine !== false; }
function imageLocaleDisponible(point) {
  var M = global.ANAGROCI_CARTES_HORS_LIGNE;
  return point && M && M.disponible ? M.disponible(point).catch(function () { return false; }) : Promise.resolve(false);
}
function cartesHorsLigne() {
  var M = global.ANAGROCI_CARTES_HORS_LIGNE;
  if (M && M.render) return M.render(root(), { retour: '#parcelles' });
  peindre(tete('Cartes hors ligne', '', lien('Retour aux parcelles', 'parcelles', 'secondary')) + avis('info', 'Le gestionnaire de cartes n\'est pas chargé. Rouvrez FBMS après sa mise à jour. Vos données de terrain sont conservées.'));
  return Promise.resolve();
}
function dateFr(d) { if (!d) return '—'; var x = String(d).slice(0, 10).split('-'); return x.length === 3 ? x[2] + '/' + x[1] + '/' + x[0] : d; }
function heureFr(d) { if (!d) return '—'; try { var t = new Date(d); return ('0' + t.getDate()).slice(-2) + '/' + ('0' + (t.getMonth() + 1)).slice(-2) + ' ' + ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2); } catch (e) { return d; } }
function ha(m2) { return m2 == null ? '—' : C.hectares(m2) + ' ha'; }
function haDirect(v) { return v == null ? '—' : String(Number(v).toFixed(2)).replace('.', ',') + ' ha'; }
function peindre(h) { var r = root(); if (r) r.innerHTML = h; }
function tete(titre, sous, actions) { return '<div class="ops-route-head"><div><h1>' + esc(titre) + '</h1><p>' + esc(sous || '') + '</p></div><div class="ops-route-actions">' + (actions || '') + '</div></div>'; }
function avis(type, html) { return '<div class="pc-avis pc-avis-' + type + '" role="' + (type === 'erreur' ? 'alert' : 'status') + '">' + html + '</div>'; }
function bouton(libelle, action, cls, attrs) { return '<button type="button" class="btn ' + (cls || '') + '" data-pc="' + esc(action) + '"' + (attrs || '') + '>' + esc(libelle) + '</button>'; }
function lien(libelle, h, cls) { return '<a class="btn ' + (cls || '') + '" href="#' + esc(h) + '">' + esc(libelle) + '</a>'; }
function fetchBorne(url, opts) {
  opts = opts || {}; if (typeof AbortController === 'undefined') return fetch(url, opts);
  var ac = new AbortController(), t = setTimeout(function () { ac.abort(); }, 25000), o = {};
  for (var k in opts) o[k] = opts[k]; o.signal = ac.signal;
  return fetch(url, o).then(function (r) { clearTimeout(t); return r; }, function (e) { clearTimeout(t); throw new Error('réseau indisponible (' + (e && e.message || 'fetch') + ')'); });
}
function client() {
  if (sb) return Promise.resolve(sb);
  if (clientPromise) return clientPromise;
  clientPromise = new Promise(function (ok) {
    var k = 0, t = setInterval(function () {
      k++;
      if (global.supabase && global.ANAGROCI_SUPABASE_URL && global.ANAGROCI_SUPABASE_ANON) { clearInterval(t); sb = global.supabase.createClient(global.ANAGROCI_SUPABASE_URL, global.ANAGROCI_SUPABASE_ANON, { global: { fetch: fetchBorne } }); ok(sb); }
      else if (k > 60) { clearInterval(t); clientPromise = null; ok(null); }
    }, 80);
  });
  return clientPromise;
}
function rpcBrut(nom, args) { return client().then(function (c) { if (!c) return { data: null, error: { message: 'Connexion aux données indisponible.' } }; return c.rpc(nom, args || {}); }); }
function rpc(nom, args) { return rpcBrut(nom, args).then(function (x) { if (x.error) throw new Error(x.error.message || 'Erreur serveur'); return x.data; }); }
function lire(nom, cols, mod) {
  return client().then(function (c) { if (!c) throw new Error('Connexion aux données indisponible.'); var r = c.from(nom).select(cols || '*'); if (mod) r = mod(r); return r; })
    .then(function (x) { if (x.error) throw new Error(x.error.message); return x.data || []; });
}
function profil() { return (global.ANAGROCI_AUTH && global.ANAGROCI_AUTH.profile) || {}; }
function classe() { return { 'Branch Manager': 'BM', 'Branch Manager / Head of Programme': 'BM', 'Assistant Branch Manager': 'ABM', 'Zonal Head': 'ZH', 'Unit Head': 'UH', 'Assistant Unit Head': 'AUH' }[profil().role] || null; }
function peutSaisir() { return ['BM', 'UH', 'AUH'].indexOf(classe()) >= 0; }
function peutValider() { return ['BM', 'ZH'].indexOf(classe()) >= 0; }
/* Circuit de validation des contours du 11/12/2026 : plus de pré-vérification (Chef d'Unité) ni de décision du
   Chef de Zone. Tout contour soumis va directement au Branch Manager ; un Assistant Branch Manager désigné
   nommément comme suppléant (paramètre « validation ») a exactement les mêmes droits. Le serveur applique la
   même règle (plot_map_peut_valider_contour). peutValider() reste utilisé pour la revue des repères RA. */
function peutPreverifier() { return false; }
function suppleants() { return (((etat.params || {}).validation || {}).suppleants || []).map(String); }
function moiId() { var p = profil(); return String(p.user_id || p.id || L.compte() || ''); }
function peutValiderContours() { var c = classe(); return c === 'BM' || (c === 'ABM' && suppleants().indexOf(moiId()) >= 0); }
function peutPiloter() { return ['BM', 'ABM', 'ZH'].indexOf(classe()) >= 0; }

/* ------------------------------------------------------------------ données */
function parametres() {
  if (etat.params) return Promise.resolve(etat.params);
  return lire('plot_map_parametres', 'cle,valeur').then(function (l) {
    var p = {}; l.forEach(function (x) { p[x.cle] = x.valeur || {}; }); etat.params = p; L.cache.ecrire('parametres', p); return p;
  }).catch(function () { return L.cache.lire('parametres').then(function (p) { etat.params = p || {}; return etat.params; }); });
}
function actif(quoi, cluster) {
  var a = (etat.params || {}).activation || {};
  /* Même règle que le serveur (correctif 11.2) : les deux fonctions sont limitées aux clusters pilotes. */
  return !!a[quoi === 'localisation' ? 'localisation' : 'contours'] && (a.clusters_pilotes || []).some(function (x) { return String(x).toUpperCase() === String(cluster || '').toUpperCase(); });
}
function seuil(nom, d) { var s = (etat.params || {}).seuils || {}; return s[nom] != null ? Number(s[nom]) : d; }
var COLS = 'plot_id,plot_code,producteur_id,producteur_code,producteur_nom,producteur_prenoms,village_id,village_nom,cluster_code,zone_code,local_name,declared_area,area_unit,tree_count,latitude,longitude,gps_accuracy_m,gps_captured_at,gps_status,mapping_status,mapped_area_ha,mapped_area_method,current_geometry_id,split_from_plot_id,consentement_gps,derniere_geometry_id,derniere_status,derniere_version,derniere_area_m2,derniere_method,derniere_le,anomalies_ouvertes,village_latitude,village_longitude';
function chargerListe(forcer) {
  if (etat.liste && !forcer) return Promise.resolve(etat.liste);
  if (!enLigne()) return L.cache.lire('parcelles').then(function (l) { etat.liste = l || []; etat.listeHorsLigne = true; return etat.liste; });
  var tout = [], pas = 1000;
  function page(i) {
    return lire('plot_map_parcelles_v', COLS, function (r) { return r.order('village_nom').order('producteur_nom').range(i, i + pas - 1); }).then(function (l) {
      tout = tout.concat(l); return l.length === pas ? page(i + pas) : tout;
    });
  }
  return page(0).then(function (l) { etat.liste = l; etat.listeLe = new Date().toISOString(); etat.listeHorsLigne = false; L.cache.ecrire('parcelles', l); return l; })
    .catch(function (e) { return L.cache.lire('parcelles').then(function (l) { if (!l) throw e; etat.liste = l; etat.listeHorsLigne = true; return l; }); });
}
function parcelle(id) { return chargerListe().then(function (l) { return l.filter(function (x) { return x.plot_id === id; })[0] || null; }); }
function statutParcelle(x) { return x.mapping_status || (x.latitude != null ? 'LOCALISEE' : 'NON_LOCALISEE'); }
function badge(st) { return '<span class="pc-badge pc-st-' + esc(String(st).toLowerCase()) + '">' + esc(C.STATUTS[st] || st) + '</span>'; }
function badgeEtat(e) { return '<span class="pc-badge pc-et-' + esc(String(e).toLowerCase()) + '">' + esc(C.ETATS[e] || e) + '</span>'; }

/* ------------------------------------------------------------------ synchronisation */
function synchroniser(silencieux) {
  return L.synchroniser(rpcBrut).then(function (b) {
    if (b && b.recues) { etat.liste = null; L.file.toutes().then(function (l) { l.forEach(function (o) { if (o.etat === 'RECU' && o.type === 'SOUMETTRE_CONTOUR' && o.payload) L.brouillon.lire(o.payload.plot_id).then(function (br) { if (br && br.op_cle === o.idempotency_key) L.brouillon.effacer(o.payload.plot_id); }); }); }); }
    if (!silencieux) { etat.message = b.horsLigne ? 'Pas de réseau : les envois partiront au retour du réseau.' : b.erreurReseau ? 'Synchronisation interrompue : ' + b.erreurReseau : (b.envoyees ? (b.recues + ' reçue(s) par le serveur' + (b.refusees ? ', ' + b.refusees + ' refusée(s)' : '') + (b.conflits ? ', ' + b.conflits + ' conflit(s)' : '')) : 'Rien à envoyer.'); }
    return b;
  });
}
function barreSync() {
  return L.compter().then(function (n) {
    var att = (n.ATTENTE || 0) + (n.ENVOI || 0), pb = (n.REJETE || 0) + (n.CONFLIT || 0);
    return '<div class="pc-sync' + (pb ? ' pc-sync-alerte' : att ? ' pc-sync-attente' : '') + '">' +
      '<span><b>' + (att ? att + ' ' + esc(C.ETATS.ATTENTE).toLowerCase() : 'Tout est reçu par le serveur') + '</b>' +
      (pb ? ' · ' + pb + ' à traiter (refus ou conflit)' : '') + (enLigne() ? '' : ' · hors ligne') + '</span>' +
      '<span class="pc-sync-act">' + bouton('Synchroniser', 'sync', 'secondary') + lien('Journal', 'parcelles/journal', 'secondary') + '</span></div>';
  });
}

/* ------------------------------------------------------------------ 1. accueil */
function accueil() {
  peindre(tete('Parcelles & cartographie', 'Localiser les champs, tracer leurs contours, suivre leur validation.') + '<div class="ops-empty">Chargement des parcelles…</div>');
  return Promise.all([parametres(), chargerListe(), barreSync(), L.brouillon.tous()]).then(function (r) {
    var liste = r[1], sync = r[2], brouillons = r[3], parBr = {};
    brouillons.forEach(function (b) { if (b.sommets && b.sommets.length) parBr[b.plot_id] = b; });
    var c = { NON_LOCALISEE: 0, A_CORRIGER: 0, SOUMIS: 0, VALIDE: 0 };
    liste.forEach(function (x) { var s = statutParcelle(x); if (c[s] != null) c[s]++; });
    var q = etat.recherche.toLowerCase(), villages = {};
    liste.forEach(function (x) { villages[x.village_id] = x.village_nom; });
    var vue = liste.filter(function (x) {
      if (etat.village && x.village_id !== etat.village) return false;
      if (etat.filtre === 'brouillons' && !parBr[x.plot_id]) return false;
      if (etat.filtre && etat.filtre !== 'brouillons' && statutParcelle(x) !== etat.filtre) return false;
      if (q && (x.producteur_code + ' ' + x.producteur_nom + ' ' + (x.producteur_prenoms || '') + ' ' + (x.local_name || '') + ' ' + (x.plot_code || '')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var a = (etat.params || {}).activation || {};
    var bandeau = !a.localisation && !a.contours ? avis('info', '<b>Fonction en préparation.</b> La localisation et le tracé ne sont pas encore activés par le Branch Manager. Vous pouvez consulter les parcelles.')
      : !a.contours ? avis('info', 'La localisation des champs est ouverte. Le tracé des contours n\'est pas encore activé.')
      : avis('info', 'Tracé des contours ouvert en pilote pour : <b>' + esc((a.clusters_pilotes || []).join(', ') || 'aucun cluster') + '</b>.');
    var tuiles = [['NON_LOCALISEE', 'Cartographie à compléter', c.NON_LOCALISEE], ['brouillons', 'Brouillons sur ce téléphone', Object.keys(parBr).length], ['A_CORRIGER', 'À corriger', c.A_CORRIGER], ['SOUMIS', 'Soumises pour validation', c.SOUMIS], ['VALIDE', 'Validées', c.VALIDE]];
    var h = tete('Parcelles & cartographie', 'Localiser les champs, tracer leurs contours, suivre leur validation.',
      (peutSaisir() ? lien('Préparer ma mission', 'parcelles/mission', 'pc-cmd-principal') : '') +
      lien('Cartes hors ligne', 'parcelles/cartes-hors-ligne', 'secondary') + (peutValiderContours() ? lien('À valider' + (c.SOUMIS ? ' (' + c.SOUMIS + ')' : ''), 'parcelles/validation', 'secondary') : '') + (peutPiloter() ? lien('Carte des parcelles', 'parcelles/pilotage', 'secondary') : '')) +
      (etat.message ? avis('ok', esc(etat.message)) : '') +
      (peutValiderContours() && c.SOUMIS ? '<div class="pc-a-valider">' + avis('alerte', '<b>' + c.SOUMIS + ' contour(s) attendent votre validation.</b> ' + (classe() === 'ABM' ? 'Vous êtes suppléant du Branch Manager.' : 'Un contour que vous avez tracé vous-même est validé par votre suppléant.')) + '<div class="pc-actions">' + lien('Ouvrir la liste à valider', 'parcelles/validation', 'pc-cmd-principal') + '</div></div>' : '') +
      bandeau + sync +
      (etat.listeHorsLigne ? avis('info', 'Hors ligne : liste enregistrée sur ce téléphone' + (etat.listeLe ? ' le ' + heureFr(etat.listeLe) : '') + '.') : '') +
      '<div class="pc-tuiles">' + tuiles.map(function (t) {
        return '<button type="button" class="pc-tuile' + (etat.filtre === t[0] ? ' actif' : '') + '" data-pc="filtre" data-v="' + t[0] + '"><b>' + t[2] + '</b><span>' + esc(t[1]) + '</span></button>';
      }).join('') + '</div>' +
      '<div class="pc-filtres"><label class="pc-champ"><span>Rechercher (code producteur, nom, parcelle)</span><input id="pcRecherche" type="search" value="' + esc(etat.recherche) + '" placeholder="Ex. code producteur"></label>' +
      '<label class="pc-champ"><span>Village</span><select id="pcVillage"><option value="">Tous les villages</option>' +
      Object.keys(villages).sort(function (x, y) { return String(villages[x]).localeCompare(villages[y]); }).map(function (v) { return '<option value="' + esc(v) + '"' + (etat.village === v ? ' selected' : '') + '>' + esc(villages[v]) + '</option>'; }).join('') +
      '</select></label></div>' +
      '<p class="pc-compte">' + vue.length + ' parcelle(s)' + (etat.filtre ? ' · filtre actif ' + bouton('Retirer le filtre', 'filtre', 'secondary pc-mini', ' data-v=""') : '') + '</p>' +
      (vue.length ? '<div class="pc-liste">' + vue.slice(0, 200).map(function (x) {
        var br = parBr[x.plot_id];
        return '<a class="pc-ligne" href="#parcelles/p/' + esc(x.plot_id) + '"><div><b class="mono">' + esc(x.producteur_code || x.producteur_id) + '</b> · ' + esc(x.producteur_nom || '') + ' ' + esc(x.producteur_prenoms || '') +
          '<small>' + esc(x.village_nom || '') + ' · ' + esc(x.cluster_code || 'sans cluster') + ' · ' + esc(x.local_name || 'Parcelle sans nom') + '</small></div>' +
          '<div class="pc-ligne-d">' + badge(statutParcelle(x)) + (br ? '<span class="pc-badge pc-et-local">Brouillon</span>' : '') +
          '<small>Déclarée ' + (x.declared_area != null ? esc(String(x.declared_area).replace('.', ',')) + ' ' + esc((x.area_unit || 'HA').toLowerCase()) : '—') +
          (x.derniere_area_m2 ? ' · Tracée ' + ha(x.derniere_area_m2) : '') + '</small></div></a>';
      }).join('') + (vue.length > 200 ? '<p class="pc-compte">Affinez la recherche : 200 premières parcelles affichées.</p>' : '') + '</div>' : '<div class="ops-empty">Aucune parcelle pour ce filtre dans votre périmètre.</div>');
    etat.message = null; peindre(h);
    var champ = document.getElementById('pcRecherche');
    if (champ) champ.addEventListener('input', function () { etat.recherche = champ.value; clearTimeout(champ._t); champ._t = setTimeout(function () { accueil().then(function () { var c2 = document.getElementById('pcRecherche'); if (c2) { c2.focus(); c2.setSelectionRange(c2.value.length, c2.value.length); } }); }, 350); });
    var vs = document.getElementById('pcVillage'); if (vs) vs.addEventListener('change', function () { etat.village = vs.value; accueil(); });
  });
}

/* ------------------------------------------------------------------ 2. fiche parcelle */
function fiche(id) {
  peindre(tete('Parcelle', '') + '<div class="ops-empty">Chargement…</div>');
  return Promise.all([parametres(), parcelle(id), L.file.pourParcelle(id), L.brouillon.lire(id),
    enLigne() ? lire('plot_map_geometries_v', 'id,plot_id,version_no,status,method,area_m2,perimeter_m,boundary_confidence,producer_confirmation,producer_confirmation_note,auteur_nom,created_by_role,created_at,preverifie_par_nom,decide_par_nom,decided_at,decision_comment,decision_exception,geojson,imagery_source,imagery_date,gps_points,gps_accuracy_max_m,localisation_source', function (r) { return r.eq('plot_id', id).order('version_no', { ascending: false }); }).catch(function () { return null; }) : Promise.resolve(null),
    enLigne() ? lire('farmer_plot_anomalies', 'id,type,statut,bloquante,overlap_m2,detail,classification,justification,geometry_id', function (r) { return r.eq('plot_id', id); }).catch(function () { return []; }) : Promise.resolve([]),
    enLigne() ? lire('farmer_plot_ra_field_references', 'id,geometry_id,plot_id,status,accuracy_m,captured_at_client,recorded_at,created_by,note,reviewed_at,review_comment', function (r) { return r.eq('plot_id', id).order('recorded_at', { ascending: false }); }).catch(function () { return null; }) : Promise.resolve(null),
    enLigne() ? lire('plot_map_ra_preparation_v', 'geometry_id,plot_id,contour_status,references_en_attente,references_confirmees,references_rejetees,statut_preparation', function (r) { return r.eq('plot_id', id); }).catch(function () { return null; }) : Promise.resolve(null),
    enLigne() ? lire('farmer_plot_ra_units', 'plot_id,farm_id,farm_unit_id,source_reference,status,created_by,verified_at,review_comment', function (r) { return r.eq('plot_id', id).maybeSingle(); }).catch(function () { return null; }) : Promise.resolve(null),
    enLigne() ? lire('farmer_plot_ra_documents', 'id,plot_id,geometry_id,storage_path,claimed_sha256,created_at,geometry_version,farm_unit_id', function (r) { return r.eq('plot_id', id).order('created_at', { ascending: false }).limit(20); }).catch(function () { return null; }) : Promise.resolve(null)
  ]).then(function (r) {
    var x = r[1], ops = r[2], br = r[3], versions = r[4], anomalies = r[5] || [], referencesTerrain = r[6], preparations = r[7], raUnit = r[8], raDocuments = r[9];
    if (!x) {
      var ajout = ops.filter(function (o) { return o.type === 'AJOUTER_PARCELLE' && o.payload.id === id; })[0];
      if (!ajout) { peindre(tete('Parcelle introuvable', '') + avis('erreur', 'Cette parcelle n\'est pas dans votre périmètre ou n\'existe plus.') + lien('Retour aux parcelles', 'parcelles', 'secondary')); return; }
      peindre(tete(ajout.payload.local_name || 'Nouvelle parcelle', 'Parcelle créée sur ce téléphone') + avis('info', badgeEtat(ajout.etat) + ' Elle apparaîtra dans la liste après réception par le serveur.' + (ajout.message ? '<br>' + esc(ajout.message) : '')) + lien('Retour aux parcelles', 'parcelles', 'secondary'));
      return;
    }
    var st = statutParcelle(x), consent = x.consentement_gps === true, consentSaisie = consent || accordLocalValide(accordDansFile(ops)), active = (versions || []).filter(function (v) { return ['SOUMIS', 'A_CORRIGER', 'VALIDE'].indexOf(v.status) >= 0; })[0];
    var geomDoc = (versions || []).filter(function (v) { return v.status === 'VALIDE' && v.geojson; })[0]
      || (versions || []).filter(function (v) { return ['SOUMIS','A_CORRIGER'].indexOf(v.status) >= 0 && v.geojson; })[0] || null;
    var preparationDoc = geomDoc && (preparations || []).filter(function(v){return v.geometry_id === geomDoc.id;})[0];
    if (geomDoc) {
      geomDoc.ra_statut_preparation = preparationDoc ? preparationDoc.statut_preparation : 'NON_VERIFIE';
      geomDoc.ra_references_confirmees = preparationDoc ? preparationDoc.references_confirmees : 0;
    }
    etat.raUnit = raUnit || null;
    etat.raDocuments = raDocuments || [];
    var documentApi = global.ANAGROCI_CARTE_PLANTATION;
    etat.documentFiche = (peutPiloter() && consent && geomDoc && documentApi
      && documentApi.eligible(x, geomDoc))
      ? { x: x, geometry: geomDoc } : null;
    var validee = (versions || []).filter(function (v) { return v.status === 'VALIDE'; })[0];
    var actions = '';
    if (peutSaisir()) {
      if (actif('localisation', x.cluster_code)) {
        var nbBr = br && br.sommets && !br.gabarit ? br.sommets.length : 0;
        actions += lien(nbBr ? 'Reprendre le tracé (' + nbBr + ' points)' : x.latitude != null ? 'Poursuivre la cartographie' : 'Cartographier ce champ', 'parcelles/parcours/' + id, 'pc-cmd-principal');
        if (consentSaisie && actif('contours', x.cluster_code)) actions += '<details class="pc-plus"><summary>Autres méthodes</summary><div class="pc-actions">' + lien('Mesurer en marchant (GPS)', 'parcelles/tracer/' + id + '/gps', 'secondary') + lien('Importer un fichier', 'parcelles/tracer/' + id + '/import', 'secondary') + '</div></details>';
      } else actions += '<p class="pc-note">Cartographie non activée pour le cluster ' + esc(x.cluster_code || '—') + '.</p>';
      if (actif('contours', x.cluster_code)) actions += lien('Ajouter une parcelle à ce producteur', 'parcelles/ajouter/' + encodeURIComponent(x.producteur_id) + '/' + id, 'secondary');
    }
    if (etat.documentFiche) {
      actions += '<div class="pc-actions" role="group" aria-label="Documents de plantation">'
        + bouton('Carte de plantation · Imprimer / PDF', 'carte-pdf', 'secondary')
        + bouton('GeoJSON de la parcelle', 'carte-geojson', 'secondary')
        + '</div>'
        + avis('info', '<b>Documents internes Rainforest Alliance :</b> seuls les contours reçus par le serveur sont exportés. La carte est vectorielle, sans copie des tuiles Esri. Le statut de validation FBMS ne vaut pas acceptation Rainforest Alliance.');
    } else if (peutPiloter() && !consent) {
      actions += avis('info', 'Carte PDF et GeoJSON indisponibles sans consentement GPS actif.');
    }
    var raActive = (versions || []).filter(function (v) { return ['SOUMIS','VALIDE'].indexOf(v.status) >= 0; })[0] || null;
    var raPreparation = raActive && (preparations || []).find(function (v) { return v.geometry_id === raActive.id; });
    var raReferences = (referencesTerrain || []).filter(function (v) { return raActive && v.geometry_id === raActive.id; });
    etat.raGeometry = raActive && consent ? { geometry_id: raActive.id, plot_id:x.plot_id } : null;
    var raInfo = '';
    if (raActive) {
      raInfo = '<section class="card"><div class="card-head"><div><h2>Preuves terrain · Rainforest Alliance</h2>'
        + '<p>Relevés GPS proches des limites du champ, soumis puis vérifiés par la supervision. Le compteur de points déclaré dans le tracé ne constitue pas une preuve validée.</p></div></div>'
        + (raPreparation
          ? avis('info', '<b>État de préparation interne :</b> ' + esc(raPreparation.statut_preparation)
            + ' · Confirmés : ' + Number(raPreparation.references_confirmees || 0)
            + ' · En attente : ' + Number(raPreparation.references_en_attente || 0))
          : avis('alerte','Contrôle RA non disponible ou non synchronisé. Aucune conformité présumée.'))
        + (consent && peutSaisir() && enLigne()
          ? '<div class="pc-actions">' + bouton('Relever un repère GPS sur le terrain', 'ra-relever', 'secondary') + '</div>' : '')
        + (raReferences.length ? raReferences.map(function (ref) {
            var info = '<div class="pc-version"><b>Repère ' + esc(ref.id.slice(0, 8)) + '</b> · ' + esc(ref.status)
              + ' · précision ' + Number(ref.accuracy_m).toFixed(1) + ' m'
              + '<small>Capturé le ' + esc(heureFr(ref.captured_at_client))
              + (ref.note ? ' · ' + esc(ref.note) : '') + '</small>'
              + (ref.review_comment ? '<small>Observation supervision : ' + esc(ref.review_comment) + '</small>' : '');
            if (consent && peutValider() && ref.status === 'A_VERIFIER' && enLigne()) {
              info += '<div class="pc-actions"><input type="text" id="pcRaMotif_' + esc(ref.id)
                + '" maxlength="500" placeholder="Motif de contrôle / exception BM" aria-label="Motif de décision GPS">'
                + bouton('Confirmer', 'ra-decider', 'secondary',' data-v="' + esc(ref.id) + '" data-decision="CONFIRMER"')
                + bouton('Rejeter', 'ra-decider', 'secondary',' data-v="' + esc(ref.id) + '" data-decision="REJETER"')
                + '</div>';
            }
            return info + '</div>';
          }).join('') : '<p class="pc-note">Aucune référence terrain indépendante reçue par le serveur pour cette géométrie.</p>')
        + '<p class="pc-note">Deux références indépendantes confirmées sont une règle de préparation ANAGROCI, pas une certification Rainforest Alliance.</p></section>';
    }
    var raCanPrepare = enLigne() && consent && peutPiloter();
    var raReady = !!(raCanPrepare && raUnit && raUnit.status === 'VERIFIE' && etat.documentFiche
      && etat.documentFiche.geometry.status === 'VALIDE'
      && etat.documentFiche.geometry.ra_statut_preparation === 'REVUE_DOCUMENTAIRE_RA_REQUISE');
    var raDocsHTML = '<section class="card"><div class="card-head"><div><h2>Registre Rainforest Alliance · Cartes archivées</h2>'
       + '<p>Farm ID et Farm Unit ID exacts du registre officiel. Aucune création automatique d’identifiant ni transmission automatique à la plateforme RA.</p></div></div>';
    if (!consent) raDocsHTML += avis('alerte','Consentement GPS non actif : saisie et export RA suspendus.');
    else if (!enLigne()) raDocsHTML += avis('info','Connexion requise pour consulter ou actualiser le registre RA.');
    else if (!raUnit) raDocsHTML += avis('info','Aucun identifiant Rainforest Alliance saisi pour cette parcelle.');
    else raDocsHTML += avis(raUnit.status === 'VERIFIE' ? 'ok':'info',
       'Farm ID : <b>' + esc(raUnit.farm_id) + '</b> · Farm Unit ID : <b>' + esc(raUnit.farm_unit_id)
       + '</b> · Statut : <b>' + esc(raUnit.status) + '</b> · Référence : ' + esc(raUnit.source_reference));
    if (raCanPrepare && (!raUnit || raUnit.status !== 'VERIFIE')) {
       raDocsHTML += '<div class="ops-form-grid">'
         + '<label>Farm ID exact<input type="text" id="pcRaFarmId" maxlength="128" autocomplete="off" value="' + esc(raUnit&&raUnit.farm_id||'') + '"></label>'
         + '<label>Farm Unit ID exact<input type="text" id="pcRaFarmUnitId" maxlength="128" autocomplete="off" value="' + esc(raUnit&&raUnit.farm_unit_id||'') + '"></label>'
         + '<label>Référence du registre officiel<input type="text" id="pcRaSource" maxlength="300" autocomplete="off" value="' + esc(raUnit&&raUnit.source_reference||'') + '"></label>'
         + '</div><div class="pc-actions">' + bouton('Soumettre les identifiants à vérification','ra-unit-saisir','secondary') + '</div>';
       if (raUnit && raUnit.status === 'A_VERIFIER' && peutValider()) {
          raDocsHTML += '<label>Commentaire de rapprochement (12 caractères minimum)<input type="text" id="pcRaUnitComment" maxlength="500" placeholder="Référence et vérification indépendante"></label>'
           + '<div class="pc-actions">' + bouton('Vérifier les identifiants','ra-unit-verifier','secondary')
           + bouton('Rejeter les identifiants','ra-unit-rejeter','secondary') + '</div>';
       }
    }
    if (raReady) {
      raDocsHTML += '<div class="pc-actions">'
        + bouton('Export GeoJSON RA','ra-export-geojson','secondary')
        + bouton('Export KML RA','ra-export-kml','secondary')
        + (['BM','ZH'].includes(classe()) ? bouton('Archiver une carte PDF privée','ra-pdf-archiver','primary') : '')
        + '</div>' + avis('info','Préparation documentaire interne seulement. L’import réel et l’acceptation sur la plateforme Rainforest Alliance restent à confirmer.');
    } else if (consent) {
      raDocsHTML += avis('info','Export officiel bloqué tant que le Farm Unit ID, le contour validé et les preuves terrain confirmées ne sont pas réunis.');
    }
    if (raDocuments && raDocuments.length) {
      raDocsHTML += '<h3>Historique des cartes PDF archivées</h3>' + raDocuments.map(function (d) {
        return '<div class="pc-version"><b>' + esc(d.farm_unit_id) + '</b> · version géométrie ' + esc(d.geometry_version)
          + ' · ' + esc(dateFr(d.created_at)) + ' · Empreinte SHA-256 déclarée : <span class="mono">' + esc(d.claimed_sha256.slice(0,16)) + '…</span>'
          + (raCanPrepare ? '<div class="pc-actions">' + bouton('Ouvrir le PDF privé','ra-pdf-lire','secondary',' data-v="'+esc(d.id)+'"') + '</div>' : '')
          + '</div>';
      }).join('');
    }
    raDocsHTML += '</section>';
    var decl = x.declared_area != null ? String(x.declared_area).replace('.', ',') + ' ' + (x.area_unit || 'HA').toLowerCase() : 'non déclarée';
    var supers = '<div class="pc-superficies">' +
      '<div><span>Superficie déclarée par le producteur</span><b>' + esc(decl) + '</b></div>' +
      '<div><span>' + esc(active && active.method === 'GPS_POINTS' ? 'Superficie mesurée par GPS (en cours)' : 'Superficie cartographique estimée (en cours)') + '</span><b>' + (active ? ha(active.area_m2) : '—') + '</b>' + (active ? '<small>' + esc(C.STATUTS[active.status]) + ' · v' + active.version_no + '</small>' : '') + '</div>' +
      '<div><span>Superficie validée</span><b>' + (x.mapped_area_ha != null ? haDirect(x.mapped_area_ha) : '—') + '</b>' + (x.mapped_area_method ? '<small>' + esc(C.SUPERFICIES[x.mapped_area_method] || x.mapped_area_method) + '</small>' : '') + '</div>' +
      '<div><span>Superficie productive en anacardiers</span><b>non vérifiée</b><small>Le contour ne mesure pas la surface plantée.</small></div></div>' +
      '<p class="pc-note">Superficie cartographique : estimation pour le suivi AFLP, <b>pas un bornage ni une limite cadastrale</b>.</p>';
    var point = x.latitude != null ? '<div class="pc-point"><b>Point GPS de référence</b><span class="mono">' + Number(x.latitude).toFixed(6) + ' ; ' + Number(x.longitude).toFixed(6) + '</span><small>Précision ' + (x.gps_accuracy_m != null ? Math.round(x.gps_accuracy_m) + ' m' : 'inconnue') + ' · ' + heureFr(x.gps_captured_at) + (x.gps_status === 'GPS_VERIFIED' ? ' · vérifié par la supervision' : '') + '</small><small>Un point localise le champ ; il ne mesure pas sa superficie.</small></div>'
      : '<div class="pc-point pc-point-vide"><b>Champ non localisé</b><small>Cartographie à compléter : rendez-vous dans la plantation et appuyez sur « Cartographier ce champ ».</small></div>';
    var envois = ops.length ? '<section class="card"><div class="card-head"><div><h2>Envois depuis ce téléphone</h2></div></div>' + ops.slice().reverse().slice(0, 8).map(function (o) {
      return '<div class="pc-envoi">' + badgeEtat(o.etat) + ' <span>' + esc(o.resume) + ' · ' + heureFr(o.cree_le) + '</span>' + (o.message ? '<small>' + esc(o.message) + '</small>' : '') +
        (o.etat === 'REJETE' && o.code === 'TECHNIQUE' ? bouton('Réessayer', 'reessayer', 'secondary pc-mini', ' data-v="' + esc(o.idempotency_key) + '"') : '') + '</div>';
    }).join('') + '</section>' : '';
    var hist = versions === null ? avis('info', 'Hors ligne : l\'historique des contours sera affiché au retour du réseau.') : versions.length ? '<section class="card"><div class="card-head"><div><h2>Historique des contours</h2></div></div>' + versions.map(function (v) {
      return '<div class="pc-version"><div>' + badge(v.status) + ' <b>v' + v.version_no + '</b> · ' + esc(C.METHODES[v.method] || v.method) + ' · ' + ha(v.area_m2) + ' · périmètre ' + C.metres(v.perimeter_m) + ' m</div>' +
        '<small>' + esc(C.CONFIANCE[v.boundary_confidence] || '') + ' · par ' + esc(v.auteur_nom || '—') + ' le ' + heureFr(v.created_at) + (v.preverifie_par_nom ? ' · pré-vérifié par ' + esc(v.preverifie_par_nom) : '') + '</small>' +
        (v.decision_comment ? '<small><b>' + (v.status === 'A_CORRIGER' ? 'À corriger' : 'Décision') + ' (' + esc(v.decide_par_nom || '') + (v.decision_exception ? ', exception Branch Manager' : '') + ') :</b> ' + esc(v.decision_comment) + '</small>' : '') + '</div>';
    }).join('') + '</section>' : '';
    var anos = anomalies.filter(function (a) { return a.statut === 'OUVERTE'; });
    var anoH = anos.length ? avis('alerte', '<b>' + anos.length + ' anomalie(s) ouverte(s)</b> : ' + anos.map(function (a) { return esc(libAnomalie(a)); }).join(' ; ')) : '';
    peindre(tete(x.local_name || 'Parcelle sans nom', (x.producteur_code || '') + ' · ' + (x.producteur_nom || '') + ' ' + (x.producteur_prenoms || '') + ' · ' + (x.village_nom || '') + ' · ' + (x.cluster_code || ''), lien('Repères GPS', 'reperes/champ/' + id, 'secondary') + lien('Retour', 'parcelles', 'secondary')) +
      '<div class="pc-fiche-tete">' + badge(st) + (x.plot_code ? '<span class="mono">' + esc(x.plot_code) + '</span>' : '') + '</div>' + anoH +
      '<div class="pc-grille"><div>' + point + supers + '<div class="pc-actions">' + actions + '</div></div><div id="pcMiniCarte" class="pc-carte pc-carte-mini" aria-label="Carte de la parcelle"></div></div>' + raInfo + raDocsHTML + envois + hist);
    miniCarte('pcMiniCarte', x, active || validee);
  });
}
function libAnomalie(a) {
  if (a.type === 'CHEVAUCHEMENT') return 'chevauchement de ' + C.hectares(a.overlap_m2, 2) + ' ha avec une parcelle voisine';
  if (a.type === 'ECART_SUPERFICIE') return 'écart de ' + (a.detail && a.detail.ecart_pct) + ' % avec la superficie déclarée';
  if (a.type === 'CONFLIT_VERSION') return 'deux tracés concurrents de cette parcelle';
  if (a.type === 'PRECISION_GPS') return 'précision GPS faible (' + (a.detail && a.detail.precision_max_m) + ' m)';
  return a.type;
}

/* ------------------------------------------------------------------ cartes (Leaflet) */
/* Imagerie : uniquement ce que la licence permet, configurée par le Branch Manager (plot_map_parametres.imagerie).
   - « esri » : ArcGIS Location Platform, tuiles World Imagery du Basemap Styles service, clé d'API à portée
     « basemaps » restreinte au site FBMS. Esri autorise la collecte et l'édition de données sur World Imagery.
   - « tms » : orthophoto dont ANAGROCI détient les droits, ou sous licence libre (attribution obligatoire).
   - « osm » : plan seulement (jamais présenté comme une image satellite).
   Ces fonds en ligne ne sont pas préchargés pour un usage hors ligne. Les paquets ouverts
   et vérifiés sont gérés séparément par ANAGROCI_CARTES_HORS_LIGNE. */
var ESRI_STATIQUE = 'https://static-map-tiles-api.arcgis.com/arcgis/rest/services/static-basemap-tiles-service/v1/';
var ESRI_IMAGERIE = 'https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer';
var ESRI_ATTRIBUTION = 'Powered by <a href="https://www.esri.com" target="_blank" rel="noopener">Esri</a> | Esri, Vantor, Earthstar Geographics, and the GIS User Community';
function couchesImagerie() {
  var im = (etat.params || {}).imagerie || {}, f = im.fournisseur || 'aucun', c = { satellite: null, plan: null, nom: null, licence: null };
  if (!global.L) return c;
  if (f === 'esri' && im.licence_confirmee && im.cle) {
    var jeton = '?token=' + encodeURIComponent(im.cle);
    /* Image : service de tuiles World Imagery du Basemap Styles service (le service « static » ne propose pas
       d'imagerie, seulement ses étiquettes : vérifié avec une vraie clé le 20/11/2026). Plan : tuiles statiques 512 px. */
    /* Niveau natif 18 : l'image Vantor 0,6 m des clusters s'arrête au niveau 18 (le 19 répond 404, vérifié à Diabo) ;
       au-delà, Leaflet agrandit la tuile du niveau 18 au lieu d'afficher du gris. */
    c.satellite = global.L.tileLayer(ESRI_IMAGERIE + '/tile/{z}/{y}/{x}' + jeton, { maxNativeZoom: 18, maxZoom: 21, attribution: ESRI_ATTRIBUTION });
    c.plan = global.L.tileLayer(ESRI_STATIQUE + 'arcgis/navigation/static/tile/{z}/{y}/{x}' + jeton, { tileSize: 512, zoomOffset: -1, maxNativeZoom: 19, maxZoom: 21, attribution: 'Powered by <a href="https://www.esri.com" target="_blank" rel="noopener">Esri</a> | Esri, TomTom, Garmin, FAO, NOAA, USGS, © OpenStreetMap contributors, and the GIS User Community' });
    c.nom = 'Esri World Imagery (ArcGIS Location Platform)'; c.licence = 'Conditions Esri · ArcGIS Location Platform';
  } else if (f === 'tms' && im.licence_confirmee && im.url) {
    c.satellite = global.L.tileLayer(im.url, { maxNativeZoom: Number(im.zoom_max) || 20, maxZoom: 22, attribution: esc(im.attribution || '') + (im.licence ? ' · ' + esc(im.licence) : '') });
    c.nom = im.nom || 'Orthophoto sous licence'; c.licence = im.licence || null;
  }
  if (f === 'osm' || (f === 'tms' && im.plan_osm)) c.plan = global.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxNativeZoom: 19, maxZoom: 21, attribution: '© contributeurs OpenStreetMap' });
  return c;
}
/* Ajoute le fond à la carte et surveille son chargement. Si l'image n'arrive pas (coupure réseau, quota, clé
   refusée), le contour reste visible et modifiable sur fond neutre : rien n'est perdu. */
function fond(map, surEtat) {
  var M = global.ANAGROCI_CARTES_HORS_LIGNE, vue = map.getCenter(), point = [vue.lat, vue.lng];
  var ferme = false, lectureImpossible = false;
  map.once('unload', function () { ferme = true; });
  function present() { return !ferme && document.documentElement.contains(map.getContainer()); }
  function signaler(etatFond, message) { if (present() && surEtat) surEtat(etatFond, message); }
  var local = Promise.resolve().then(function () { return M && M.fond ? M.fond(map, { centre: point, surEtat: signaler }) : null; });
  return local.catch(function () { lectureImpossible = true; return null; }).then(function (f) {
    if (!present()) return null;
    if (f) return { nom: f.nom, satellite: true, locale: true, source: f.source || f.nom, date_image: f.date_image || null,
      resolution_m: f.resolution_m, paquet: f.paquet, couches: { satellite: f.couche, plan: null }, actuelle: 'satellite', message: f.message };
    var c = couchesImagerie();
    if (!enLigne()) return { nom: 'aucun', satellite: false, couches: c, message: (lectureImpossible ? 'La lecture des cartes téléchargées a échoué. Vérifiez leur état dans « Cartes hors ligne ». ' : 'Aucune carte téléchargée utilisable ne couvre ce point. ') + 'Le contour reste modifiable sur fond neutre et sera envoyé au retour du réseau.' };
    var couche = c.satellite || c.plan;
    if (!couche) return { nom: 'aucun', satellite: false, couches: c, message: 'Aucun fond disponible ici. Téléchargez une zone dans « Cartes hors ligne », ou utilisez « Mesurer avec GPS ».' };
    couche.addTo(map); veillerTuiles(couche, signaler);
    return { nom: c.satellite ? c.nom : 'Plan', source: c.nom, satellite: !!c.satellite, couches: c, actuelle: c.satellite ? 'satellite' : 'plan',
      message: c.satellite ? 'Fournisseur : ' + c.nom : 'Plan, pas une image satellite : les limites des champs n\'y figurent pas.' };
  });
}
function fondConsultation(map, el) {
  var infos = document.createElement('div'), description = document.createElement('p'), alerte = document.createElement('p');
  infos.className = 'pc-note'; alerte.setAttribute('aria-live', 'polite'); infos.appendChild(description); infos.appendChild(alerte);
  el.insertAdjacentElement('afterend', infos);
  return fond(map, function (etatFond, texte) {
    if (document.documentElement.contains(infos)) alerte.textContent = etatFond === 'indisponible' || etatFond === 'partiel' ? (texte || 'Image indisponible dans une partie de cette vue ou à ce niveau de zoom.') : '';
  }).then(function (f) {
    if (!f || !document.documentElement.contains(infos)) return;
    description.textContent = f.locale ? 'Carte téléchargée : ' + f.nom + ' · Source : ' + f.source +
      (f.date_image ? ' · Image du ' + dateFr(f.date_image) : '') + (f.resolution_m ? ' · Résolution native : ' + f.resolution_m + ' m' : '') +
      '. Agrandir l\'image n\'ajoute pas de détails.' : f.message;
  });
}
function veillerTuiles(couche, surEtat) {
  /* Compteurs remis à zéro à chaque nouvelle vue (« loading ») : une zone ou un niveau de zoom sans image est
     signalé même si les vues précédentes s'étaient bien chargées (constaté dans Chrome réel le 20/11/2026). */
  var ok = 0, ko = 0, signale = false;
  couche.on('loading', function () { ok = 0; ko = 0; });
  couche.on('tileload', function () { ok++; if (signale && surEtat) { signale = false; surEtat('ok'); } });
  couche.on('tileerror', function () { ko++; if (!signale && ko >= 3 && ko > ok && surEtat) { signale = true; surEtat('indisponible'); } });
}
function centre(x) { return x && x.latitude != null ? [Number(x.latitude), Number(x.longitude)] : [7.69, -5.03]; }
function miniCarte(idEl, x, version) {
  var el = document.getElementById(idEl); if (!el || !global.L) { if (el) el.innerHTML = '<div class="ops-empty">Carte indisponible.</div>'; return; }
  /* La vue doit être fixée AVANT d'ajouter un contour : Leaflet ne sait pas dessiner un polygone
     sur une carte sans centre (erreur _clipPoints constatée au test navigateur du 20/11/2026). */
  var m = global.L.map(el, { zoomControl: true, attributionControl: true }); carte = m;
  var contour = version && version.geojson ? global.L.geoJSON(version.geojson, { style: { color: '#053B23', weight: 2, fillColor: '#8DC556', fillOpacity: 0.3 } }) : null;
  var b = contour ? contour.getBounds() : null;
  if (x.latitude != null) { if (b) b.extend(centre(x)); else b = global.L.latLngBounds([centre(x), centre(x)]); }
  if (b && b.isValid()) m.fitBounds(b.pad(0.4), { maxZoom: 18 }); else { m.setView(centre(x), 13); el.insertAdjacentHTML('beforeend', '<div class="pc-carte-voile">Champ non localisé</div>'); }
  fondConsultation(m, el);
  if (contour) contour.addTo(m);
  if (x.latitude != null) global.L.circleMarker(centre(x), { radius: 7, color: '#fff', weight: 2, fillColor: '#1E6FD9', fillOpacity: 1 }).addTo(m).bindTooltip('Point de référence');
  setTimeout(function () { if (carte === m && document.documentElement.contains(el)) m.invalidateSize(); }, 150);
  /* Arbres suivis de l'Observatoire, quand ils ont une position : ils situent les observations,
     ils ne représentent pas toute la parcelle (aucune extrapolation). */
  if (enLigne()) lire('pheno_panels', 'id', function (r) { return r.eq('plot_id', x.plot_id); }).then(function (pa) {
    if (!pa.length) return;
    return lire('pheno_arbres', '*', function (r) { return r.in('panel_id', pa.map(function (z) { return z.id; })); }).then(function (ar) {
      var n = 0;
      ar.forEach(function (a) { if (a.latitude == null || a.statut === 'REMPLACE') return; n++; global.L.circleMarker([Number(a.latitude), Number(a.longitude)], { radius: 4, color: '#7C2D12', weight: 1, fillColor: '#EE9E00', fillOpacity: 0.9 }).addTo(m).bindTooltip('Arbre suivi ' + (a.code_suivi ? a.code_suivi + ' (' + a.code + ')' : a.code)); });
      if (n) el.insertAdjacentHTML('beforeend', '<div class="pc-carte-voile">' + n + ' arbre(s) suivi(s) par l\'Observatoire (points orange)</div>');
    });
  }).catch(function () {});
}

/* ------------------------------------------------------------------ GPS (aucune position simulée) */
function lecturesGps(maxMs, maxLectures, rappel) {
  return new Promise(function (ok, ko) {
    if (!navigator.geolocation) { ko(new Error('Ce téléphone ne fournit pas de position GPS à l\'application.')); return; }
    var l = [], fini = false, t;
    function terminer() { if (fini) return; fini = true; clearTimeout(t); try { navigator.geolocation.clearWatch(gpsVeille); } catch (e) {} gpsVeille = null; ok(l); }
    gpsVeille = navigator.geolocation.watchPosition(function (p) {
      l.push({ lat: p.coords.latitude, lng: p.coords.longitude, precision: p.coords.accuracy, le: new Date(p.timestamp || Date.now()).toISOString() });
      if (rappel && rappel(l) === true) return terminer();   // le rappel peut arrêter la lecture (sommet moyenné atteint)
      if (l.length >= maxLectures) terminer();
    }, function (e) {
      if (fini) return; fini = true; clearTimeout(t); try { navigator.geolocation.clearWatch(gpsVeille); } catch (x) {}
      ko(new Error(e.code === 1 ? 'Localisation refusée : autorisez la localisation pour FBMS dans les réglages du téléphone.' : e.code === 2 ? 'Position introuvable : activez le GPS et placez-vous à découvert.' : 'Le GPS ne répond pas : réessayez à découvert.'));
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: maxMs });
    t = setTimeout(terminer, maxMs);
  });
}
/* ------------------------------------------------------------------ parcours intégré (21/11/2026) */
/* Une seule suite d'écrans dans la rubrique Parcelles : accord GPS du producteur → capture de la position → carte.
   · Le registre des consentements reste farmer_consents (aucune seconde base) : chaque décision y est AJOUTÉE,
     jamais réécrite ; le serveur relit la dernière décision à chaque envoi (plot_map_consentement_gps).
   · Aucun accord n'est présélectionné ni présumé. Hors ligne, aucune décision n'est recueillie : un accord non
     reçu par le serveur ne doit jamais s'afficher comme confirmé. Un accord déjà connu du serveur (liste
     enregistrée sur le téléphone) permet la capture hors ligne ; le serveur le revérifie à la synchronisation.
   · Un refus ou un retrait bloque la localisation et la carte ; la parcelle reste enregistrée. */
var TEXTE_ACCORD_GPS = 'Pour localiser votre plantation et établir sa carte, nous avons besoin de votre accord pour enregistrer ses coordonnées géographiques.';
var VERSION_TEXTE_GPS = 'AFLP-GPS-CONSENT-2026.2';
var PORTEES_CONSENTEMENT = ['identity', 'agriculture', 'gps', 'photos', 'training', 'inspections', 'transactions'];
var METHODES_ACCORD = [['VERBAL', 'Accord dit de vive voix'], ['WRITTEN', 'Écrit (formulaire signé)'], ['DIGITAL', 'Numérique'], ['WITNESSED', 'Devant témoin']];

function pointLocal(id) { return L.cache.lire('point:' + id).catch(function () { return null; }); }
/* Point capturé sur ce téléphone et pas encore visible dans la liste du serveur : il sert à centrer la carte. */
function avecPointLocal(x, pl) {
  if (!x || x.latitude != null || !pl || pl.latitude == null) return x;
  var y = {}; for (var k in x) y[k] = x[k];
  y.latitude = pl.latitude; y.longitude = pl.longitude; y.gps_accuracy_m = pl.precision_m; y.gps_captured_at = pl.capture_le; y._pointLocal = true;
  return y;
}
/* Lot 1 « Mapping sans réseau » (décision du Branch Manager du 11/12/2026). Sans réseau, l'accord du producteur
   ne peut pas être lu sur le serveur. L'agent coche « Accord recueilli » (accord recueilli en amont : ni photo ni
   signature) et continue. Le téléphone met dans la file une opération ACCORD_GPS, AVANT la position, avec la date,
   l'heure, le compte de l'agent et sa position. Le serveur la revérifie au retour du réseau et l'ajoute au registre
   farmer_consents ; il la refuse si le producteur avait refusé ou retiré son accord, et la position avec elle. */
function accordLocal(plotId) {
  return L.file.pourParcelle(plotId).then(function (ops) { return accordDansFile(ops); }).catch(function () { return null; });
}
function accordDansFile(ops) {
  return (ops || []).filter(function (o) { return o.type === 'ACCORD_GPS'; })
    .sort(function (a, b) { return String(a.created_at_client || '').localeCompare(String(b.created_at_client || '')); }).pop() || null;
}
function accordLocalValide(a) { return !!a && a.etat !== 'REJETE' && a.etat !== 'CONFLIT'; }
/* Dernière décision GPS du producteur. « confirme » = lue sur le serveur à l'instant. Une case « Accord recueilli »
   en attente sur ce téléphone vaut accord provisoire, sauf si le serveur montre déjà un refus ou un retrait. */
function etatAccord(x) {
  return Promise.all([etatAccordServeur(x), accordLocal(x.plot_id)]).then(function (r) {
    var acc = r[0], a = r[1];
    if (!a || (acc.confirme && acc.etat !== 'AUCUN')) return acc;
    if (a.etat === 'REJETE' || a.etat === 'CONFLIT') return acc.etat === 'ACCORDE' ? acc : { etat: acc.confirme ? acc.etat : 'INCONNU', confirme: acc.confirme, motif: 'case-refusee', message: a.message, ligne: acc.ligne };
    return { etat: 'ACCORDE', confirme: false, local: a, motif: acc.motif, ligne: null };
  });
}
function etatAccordServeur(x) {
  function depuisListe(motif) { return { etat: x.consentement_gps === true ? 'ACCORDE' : 'INCONNU', confirme: false, motif: motif, ligne: null }; }
  if (!enLigne()) return Promise.resolve(depuisListe('hors-ligne'));
  return client().then(function (c) {
    if (!c) return depuisListe('indisponible');
    return c.from('farmer_consents').select('status,scopes,consent_at,method,event_order,created_at').eq('producteur_id', x.producteur_id)
      .order('event_order', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }).limit(1).maybeSingle().then(function (rep) {
        if (rep.error) return depuisListe('indisponible');
        var d = rep.data; if (!d) return { etat: 'AUCUN', confirme: true, ligne: null };
        var gps = d.scopes ? d.scopes.gps : undefined;
        var e = (d.status === 'GRANTED' || d.status === 'PARTIAL') && gps === true ? 'ACCORDE' : d.status === 'WITHDRAWN' ? 'RETIRE' : (d.status === 'REFUSED' || gps === false) ? 'REFUSE' : 'AUCUN';
        return { etat: e, confirme: true, ligne: d };
      });
  }).catch(function () { return depuisListe('indisponible'); });
}
function formulaireAccord(retraitPossible) {
  return '<section class="card pc-accord" id="pcAccord"><p class="pc-accord-texte">« ' + esc(TEXTE_ACCORD_GPS) + ' »</p>' +
    '<p class="pc-note">Lisez cette phrase au producteur, puis touchez sa réponse. Rien n\'est choisi à l\'avance.</p>' +
    '<div class="pc-accord-choix" role="group" aria-label="Réponse du producteur">' +
    bouton('J\'accepte', 'accord-choix', 'secondary pc-accord-oui', ' data-v="ACCORDE" aria-pressed="false"') +
    bouton('Je refuse', 'accord-choix', 'secondary pc-accord-non', ' data-v="REFUSE" aria-pressed="false"') +
    (retraitPossible ? bouton('Je retire mon accord', 'accord-choix', 'secondary pc-accord-non', ' data-v="RETIRE" aria-pressed="false"') : '') + '</div>' +
    '<label class="pc-champ"><span>Comment la réponse a-t-elle été donnée ?</span><select id="pcAccordMethode"><option value="">Choisir…</option>' +
    METHODES_ACCORD.map(function (m) { return '<option value="' + m[0] + '">' + esc(m[1]) + '</option>'; }).join('') + '</select></label>' +
    '<label class="pc-champ"><span>Référence de preuve ou observation (facultatif)</span><input id="pcAccordNote" type="text" maxlength="300" placeholder="Ex. formulaire papier conservé au bureau"></label>' +
    '<label class="pc-case"><input type="checkbox" id="pcAccordAtteste"> Je certifie avoir recueilli moi-même cette réponse auprès du producteur, aujourd\'hui.</label>' +
    '<div id="pcAccordMsg"></div><div class="pc-actions">' + bouton('Enregistrer la décision', 'accord-enregistrer', 'pc-cmd-principal', ' disabled') + '</div>' +
    '<p class="pc-note">La décision est datée, rattachée à votre compte et conservée dans l\'historique du producteur. Elle peut être changée à tout moment par une nouvelle décision.</p></section>';
}
function formulaireAccordHorsLigne() {
  return '<section class="card pc-accord" id="pcAccordHorsLigne"><p class="pc-accord-texte">« ' + esc(TEXTE_ACCORD_GPS) + ' »</p>' +
    '<p class="pc-note">Pas de réseau : l\'accord du producteur ne peut pas être lu sur le serveur. S\'il a donné son accord, cochez la case et continuez.</p>' +
    '<label class="pc-case pc-case-accord"><input type="checkbox" id="pcAccordRecueilli"> <b>Accord recueilli</b></label>' +
    '<div id="pcAccordMsg"></div><div class="pc-actions">' + bouton('Continuer', 'accord-hors-ligne', 'pc-cmd-principal', ' disabled') + '</div>' +
    '<p class="pc-note">Le téléphone enregistre la date, l\'heure, votre compte et votre position. Le serveur vérifie l\'accord au retour du réseau : il refuse la case si le producteur avait refusé ou retiré son accord.</p></section>';
}
function enregistrerAccordHorsLigne(b) {
  var p = ed && ed.parcours, msg = document.getElementById('pcAccordMsg'); if (!p) return;
  function dire(t) { if (msg) msg.innerHTML = avis('erreur', esc(t)); }
  if (!(document.getElementById('pcAccordRecueilli') || {}).checked) return dire('Cochez « Accord recueilli » pour continuer.');
  var moi = L.compte(); if (!moi || moi === 'inconnu') return dire('Session agent non disponible sur ce téléphone. Reconnectez-vous avec du réseau.');
  var id = p.plot_id, le = new Date().toISOString();
  b.disabled = true; if (msg) msg.innerHTML = '<p class="pc-note">Enregistrement… lecture rapide de votre position.</p>';
  return lecturesGps(8000, 3).catch(function () { return []; }).then(function (l) {
    var g = C.combinerLectures(l || []);
    var payload = { plot_id: id, producteur_id: p.x.producteur_id, accord_recueilli: true, recueilli_le: le, text_version: VERSION_TEXTE_GPS,
      latitude: g ? g.lat : null, longitude: g ? g.lng : null, precision_m: g ? Math.round(g.precision * 100) / 100 : null };
    return L.file.ajouter(C.operation('ACCORD_GPS', payload, L.appareil()), 'Accord GPS recueilli (case cochée)');
  }).then(function () {
    if (enLigne()) synchroniser(true).catch(function () { return null; });
    etat.message = 'Accord recueilli enregistré sur ce téléphone. Capturez maintenant la position.';
    return parcours(id);
  }).catch(function (e) { b.disabled = false; dire(e && e.message ? e.message : 'Enregistrement impossible sur ce téléphone.'); });
}
function parcours(id) {
  peindre(tete('Cartographier le champ', '') + '<div class="ops-empty">Chargement…</div>');
  return Promise.all([parametres(), parcelle(id), pointLocal(id), L.brouillon.lire(id)]).then(function (r) {
    var x = r[1]; if (!x) return aller('parcelles/p/' + id);
    x = avecPointLocal(x, r[2]);
    var br = r[3], sous = (x.producteur_code || '') + ' · ' + (x.producteur_nom || '') + ' ' + (x.producteur_prenoms || '') + ' · ' + (x.local_name || 'Parcelle sans nom');
    var entete = tete('Cartographier le champ', sous, lien('Fermer', 'parcelles/p/' + id, 'secondary'));
    if (!peutSaisir()) { peindre(entete + avis('erreur', 'La cartographie est réservée au Chef d\'Unité, à son assistant et au Branch Manager.')); return; }
    if (!actif('localisation', x.cluster_code)) { peindre(entete + avis('info', 'La cartographie n\'est pas encore activée pour le cluster ' + esc(x.cluster_code || '—') + '. La parcelle reste enregistrée.')); return; }
    return Promise.all([etatAccord(x), imageLocaleDisponible(!enLigne() && x.latitude != null ? centre(x) : null)]).then(function (accordEtCarte) {
      if (parts()[1] !== 'parcours' && parts()[1] !== 'localiser') return;
      if (parts()[2] !== id) return;
      var acc = accordEtCarte[0], carteLocale = accordEtCarte[1];
      ed = { parcours: { plot_id: id, x: x, accord: acc, choix: null } };
      var etapes = '<ol class="pc-etapes"><li class="' + (acc.etat === 'ACCORDE' ? 'fait' : 'actif') + '">Accord</li><li class="' + (acc.etat !== 'ACCORDE' ? '' : x.latitude != null ? 'fait' : 'actif') + '">Position</li><li class="' + (acc.etat === 'ACCORDE' && x.latitude != null ? 'actif' : '') + '">Carte</li></ol>';
      var h = entete + (etat.message ? avis('ok', esc(etat.message)) : '') + etapes; etat.message = null;
      if (acc.etat === 'ACCORDE') {
        h += acc.local ? '<p class="pc-accord-ok">✓ Accord recueilli (case cochée le ' + esc(heureFr(acc.local.payload && acc.local.payload.recueilli_le)) + ') <small>' + (acc.local.etat === 'RECU' ? 'reçu par le serveur' : 'enregistré sur ce téléphone, vérifié par le serveur au retour du réseau') + '</small></p>' : '<p class="pc-accord-ok">✓ Consentement GPS accordé' + (acc.confirme ? '' : ' <small>(dernière liste reçue du serveur' + (etat.listeLe ? ' le ' + esc(heureFr(etat.listeLe)) : '') + ' ; revérifié à la synchronisation)</small>') + '</p>';
        if (x.latitude != null) {
          var carteOk = actif('contours', x.cluster_code), nb = br && br.sommets && !br.gabarit ? br.sommets.length : 0;
          h += '<div class="pc-point"><b>Point GPS capturé</b><span class="mono">' + Number(x.latitude).toFixed(6) + ' ; ' + Number(x.longitude).toFixed(6) + '</span><small>Précision ' + (x.gps_accuracy_m != null ? Math.round(x.gps_accuracy_m) + ' m' : 'inconnue') + ' · ' + esc(heureFr(x.gps_captured_at)) + (x._pointLocal ? ' · enregistré sur ce téléphone, en attente du serveur' : '') + '</small></div>' +
            (carteOk ? (enLigne() ? '' : avis('info', carteLocale ? 'Une carte téléchargée couvre ce point. Elle peut être ouverte sans réseau.' : 'Position GPS enregistrée. Téléchargez une carte de cette zone avec une connexion pour la retrouver hors réseau.')) : avis('info', 'Le tracé des contours n\'est pas encore activé pour ce cluster.')) +
            '<div class="pc-actions pc-actions-fin">' + (carteOk && (enLigne() || carteLocale) ? lien(nb ? 'Reprendre le tracé (' + nb + ' points)' : 'Ouvrir la carte', 'parcelles/tracer/' + id + '/sat', 'pc-cmd-principal') : '') + lien('Cartes hors ligne', 'parcelles/cartes-hors-ligne', 'secondary') + '</div>' +
            '<div class="pc-actions">' + bouton('Capturer de nouveau ma position', 'capturer', 'secondary') + '</div>';
        } else {
          h += '<div class="pc-actions pc-actions-fin">' + bouton('CAPTURER MA POSITION GPS', 'capturer', 'pc-cmd-principal pc-capture') + '</div>' +
            '<p class="pc-note">Placez-vous <b>dans la plantation</b>, à découvert si possible. Le GPS du téléphone fonctionne sans réseau mobile.</p>' +
            '<div class="pc-actions">' + lien('Saisir les coordonnées GPS', 'reperes/objet/PARCELLE/' + id, 'secondary') + '</div>' +
            '<p class="pc-note">GPS indisponible, ou coordonnées relevées avec un autre appareil : saisissez-les à la main. Elles sont enregistrées comme <b>repère saisi</b>, pas comme une capture sur le champ.</p>';
        }
        h += '<details class="pc-plus"><summary>Le producteur change d\'avis</summary>' + (enLigne() ? formulaireAccord(true) : avis('info', 'Connexion nécessaire pour enregistrer une nouvelle décision du producteur.')) + '</details>';
      } else if (acc.etat === 'INCONNU') {
        h += acc.motif === 'case-refusee'
          ? avis('erreur', '<b>Le serveur a refusé la case « Accord recueilli ».</b> ' + esc(acc.message || '') + ' La position n\'est pas capturée. Revenez avec du réseau pour enregistrer la décision du producteur.')
          : formulaireAccordHorsLigne();
      } else {
        if (acc.etat !== 'AUCUN') h += avis('alerte', '<b>Consentement GPS ' + (acc.etat === 'RETIRE' ? 'retiré' : 'refusé') + (acc.ligne && acc.ligne.consent_at ? ' le ' + esc(heureFr(acc.ligne.consent_at)) : '') + '.</b> La localisation et la carte de ce champ sont bloquées. La parcelle reste enregistrée. Une nouvelle décision ne s\'enregistre que si le producteur la donne lui-même.');
        h += acc.etat === 'AUCUN' ? formulaireAccord(false) : '<details class="pc-plus"><summary>Enregistrer une nouvelle décision du producteur</summary>' + formulaireAccord(false) + '</details>';
      }
      peindre(h);
    });
  });
}
function majAccord() {
  var b = document.querySelector('[data-pc="accord-enregistrer"]'), p = ed && ed.parcours; if (!b || !p) return;
  var m = (document.getElementById('pcAccordMethode') || {}).value, a = (document.getElementById('pcAccordAtteste') || {}).checked;
  b.disabled = !(p.choix && m && a);
}
document.addEventListener('change', function (ev) {
  if (ev.target && (ev.target.id === 'pcAccordMethode' || ev.target.id === 'pcAccordAtteste')) majAccord();
  if (ev.target && ev.target.id === 'pcAccordRecueilli') { var b = document.querySelector('[data-pc="accord-hors-ligne"]'); if (b) b.disabled = !ev.target.checked; }
});
function enregistrerAccord(b) {
  var p = ed && ed.parcours, msg = document.getElementById('pcAccordMsg'); if (!p) return;
  var methode = (document.getElementById('pcAccordMethode') || {}).value, atteste = (document.getElementById('pcAccordAtteste') || {}).checked, note = ((document.getElementById('pcAccordNote') || {}).value || '').trim();
  function dire(t) { if (msg) msg.innerHTML = avis('erreur', esc(t)); }
  if (['ACCORDE', 'REFUSE', 'RETIRE'].indexOf(p.choix) < 0 || !methode || !atteste) return dire('Touchez la réponse du producteur, indiquez comment elle a été donnée et cochez l\'attestation.');
  if (!enLigne()) return dire('Connexion nécessaire : aucune décision GPS n\'est enregistrée ni présumée hors ligne.');
  var moi = L.compte(); if (!moi || moi === 'inconnu') return dire('Session agent non disponible. Reconnectez-vous.');
  b.disabled = true;
  return client().then(function (c) {
    if (!c) throw new Error('Connexion aux données indisponible.');
    return c.from('farmer_consents').select('status,scopes').eq('producteur_id', p.x.producteur_id).order('event_order', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }).limit(1).maybeSingle().then(function (rep) {
      if (rep.error) throw new Error(rep.error.message);
      /* Les autres portées déjà accordées (identité, photos…) sont conservées : seule la portée GPS change. */
      var prec = rep.data, scopes = {};
      if (prec && (prec.status === 'GRANTED' || prec.status === 'PARTIAL')) for (var k in (prec.scopes || {})) scopes[k] = prec.scopes[k];
      scopes.gps = p.choix === 'ACCORDE';
      var unAuMoins = PORTEES_CONSENTEMENT.some(function (k) { return scopes[k] === true; }), tous = PORTEES_CONSENTEMENT.every(function (k) { return scopes[k] === true; });
      var statut = p.choix === 'ACCORDE' ? (tous ? 'GRANTED' : 'PARTIAL') : unAuMoins ? 'PARTIAL' : p.choix === 'RETIRE' ? 'WITHDRAWN' : 'REFUSED';
      return c.from('farmer_consents').insert({ producteur_id: p.x.producteur_id, status: statut, scopes: scopes, consent_at: new Date().toISOString(), method: methode,
        text_version: VERSION_TEXTE_GPS, agent_id: moi, created_by: moi, source: 'FIELD_GPS_DECISION',
        notes: 'Décision GPS recueillie dans la rubrique Parcelles (' + (p.choix === 'ACCORDE' ? 'accord' : p.choix === 'RETIRE' ? 'retrait' : 'refus') + '). Texte lu : « ' + TEXTE_ACCORD_GPS + ' » ' + (note || 'Aucune référence documentaire saisie.') });
    });
  }).then(function (r) {
    if (r.error) throw new Error(r.error.message);
    etat.liste = null;   // la liste porte l'accord calculé par le serveur : on la relit
    etat.message = p.choix === 'ACCORDE' ? 'Accord GPS enregistré.' : 'Décision enregistrée : la localisation de ce champ est bloquée.';
    return parcours(p.plot_id);
  }).catch(function (e) { b.disabled = false; dire('Décision NON enregistrée : ' + (e && e.message || 'erreur')); });
}
/* Capture : un seul appui. La position, la précision et l'heure viennent du téléphone ; rien n'est saisi à la main.
   Le statut posé par le serveur est « Point GPS capturé », jamais « vérifié ». */
function capturer(id) {
  var p = ed && ed.parcours; if (!p || p.plot_id !== id) return parcours(id);
  var x = p.x, max = seuil('precision_localisation_max_m', 50);
  var entete = tete('Capture de la position', (x.producteur_code || '') + ' · ' + (x.local_name || 'Parcelle sans nom'), lien('Annuler', 'parcelles/parcours/' + id, 'secondary'));
  if (p.accord.etat !== 'ACCORDE') return parcours(id);
  peindre(entete + '<div class="pc-gps" id="pcGps"><b>Recherche de la position…</b><span>Restez immobile, à découvert.</span></div>');
  return lecturesGps(25000, 8, function (l) {
    var b = C.combinerLectures(l), el = document.getElementById('pcGps');
    if (el && b) el.innerHTML = '<b>Précision : ' + Math.round(b.precision) + ' m</b><span>' + l.length + ' lecture(s)</span>';
  }).then(function (l) {
    var b = C.combinerLectures(l);
    if (!b) throw new Error('Aucune position reçue : activez la localisation du téléphone, placez-vous à découvert et réessayez.');
    if (b.precision > max) {
      peindre(entete + avis('alerte', 'Précision insuffisante : <b>' + Math.round(b.precision) + ' m</b> (maximum ' + max + ' m). Rien n\'a été enregistré. Avancez à découvert, loin des grands arbres, puis réessayez.') + '<div class="pc-actions">' + bouton('Réessayer', 'capturer', 'pc-cmd-principal') + '</div>');
      return;
    }
    var loc = { plot_id: id, latitude: b.lat, longitude: b.lng, precision_m: Math.round(b.precision * 100) / 100, capture_le: l[l.length - 1].le };
    if (x.gps_status === 'GPS_VERIFIED') {   // un point vérifié n'est jamais remplacé sans confirmation explicite
      ed.parcours.enAttente = loc;
      peindre(entete + avis('alerte', 'Ce champ a déjà un <b>point vérifié</b> par la supervision. Le remplacer annule cette vérification.') +
        '<div class="pc-actions">' + bouton('Remplacer le point vérifié', 'point-remplacer', 'danger') + lien('Garder le point actuel', 'parcelles/parcours/' + id, 'secondary') + '</div>');
      return;
    }
    return enregistrerPoint(loc);
  }).catch(function (e) {
    peindre(entete + avis('erreur', esc(e.message)) + '<div class="pc-actions">' + bouton('Réessayer', 'capturer', 'pc-cmd-principal') + '</div>');
  });
}
function enregistrerPoint(loc) {
  var id = loc.plot_id, x = ed.parcours.x, o = C.operation('LOCALISER', loc, L.appareil());
  var parcoursDemande = ed.parcours, routeDemandee = location.hash;
  function ecranCourant() { return location.hash === routeDemandee && ed && ed.parcours === parcoursDemande; }
  return L.file.ajouter(o, 'Point GPS ' + Math.round(loc.precision_m) + ' m').then(function () { return L.cache.ecrire('point:' + id, loc); })
    .then(function () { return synchroniser(true).catch(function () { return null; }); })
    .then(function () { return L.file.pourParcelle(id); })
    .then(function (ops) {
      var moi = ops.filter(function (z) { return z.idempotency_key === o.idempotency_key; })[0] || o;
      if (moi.etat === 'REJETE' || moi.etat === 'CONFLIT') {
        return L.cache.ecrire('point:' + id, null).then(function () {
          if (!ecranCourant()) return;
          peindre(tete('Capture de la position', '', lien('Retour', 'parcelles/parcours/' + id, 'secondary')) + avis('erreur', '<b>Position refusée par le serveur.</b> ' + esc(moi.message || '')) + '<div class="pc-actions">' + lien('Retour', 'parcelles/parcours/' + id, 'pc-cmd-principal') + '</div>');
        });
      }
      etat.liste = null;
      var recu = moi.etat === 'RECU';
      if (!ecranCourant()) return;   // la position est enregistrée ; une autre fiche peut être ouverte entre-temps
      if (recu && enLigne() && actif('contours', x.cluster_code)) { etat.message = null; return aller('parcelles/tracer/' + id + '/sat'); }
      return imageLocaleDisponible([loc.latitude, loc.longitude]).then(function (locale) {
        if (!ecranCourant()) return;
        if (locale && actif('contours', x.cluster_code)) { etat.message = null; return aller('parcelles/tracer/' + id + '/sat'); }
        etat.message = recu ? 'Point GPS capturé et reçu par le serveur.' : 'Position GPS enregistrée sur ce téléphone. Elle sera envoyée au retour du réseau.';
        return parcours(id);
      });
    });
}

/* ------------------------------------------------------------------ date et source de l'image (Esri World Imagery) */
/* Les métadonnées viennent du service de CITATIONS public d'Esri World Imagery (opération « identify »), au point
   demandé et à l'échelle affichée. Le service de tuiles de l'ArcGIS Location Platform (ibasemaps-api) ne propose pas
   cette opération : il répond 404 (constaté sur l'itel le 21/11/2026, alors que le service de citations donnait la
   date). Aucune clé n'est envoyée au service de citations : il ne reçoit qu'un point et une emprise, et ne renvoie
   que des métadonnées (date de prise de vue, source, résolution), jamais d'image.
   La date lue est la date de PRISE DE VUE déclarée par Esri pour la zone, pas la date de mise à jour du service.
   Sans réponse exploitable : « Date de l'image satellite non disponible ». Aucune date n'est déduite ni inventée. */
var ESRI_CITATIONS = 'https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer';
function metaImage(lat, lng) {
  var im = (etat.params || {}).imagerie || {};
  if (!enLigne() || im.fournisseur !== 'esri' || !im.licence_confirmee) return Promise.resolve(null);
  var d = 360 / (256 * Math.pow(2, 18)) * 200;
  var q = 'f=json&geometryType=esriGeometryPoint&sr=4326&layers=visible&tolerance=1&returnGeometry=false&geometry=' + lng + ',' + lat +
    '&mapExtent=' + [lng - d, lat - d, lng + d, lat + d].join(',') + '&imageDisplay=400,400,96';
  return fetchBorne(ESRI_CITATIONS + '/identify?' + q).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { return C.metaImagerie(j); }).catch(function () { return null; });
}
function peindreMetaImage() {
  var z = document.getElementById('pcFondImage'); if (!z || !ed || !ed.fondSatellite) return;
  var m = ed.image_meta, t = (ed.fondLocal ? 'Carte téléchargée : ' : 'Fournisseur : ') + (ed.fondSource || ed.fond || 'Source non précisée');
  if (ed.metaEnCours && !m) t += ' · recherche de la date de l\'image…';
  else if (m && m.date) t += ' · Image du ' + dateFr(m.date) + (m.source ? ' · Source : ' + m.source : '') + (m.resolution_m ? ' · Résolution : ' + String(m.resolution_m).replace('.', ',') + ' m' : '');
  else t += ' · Date de l\'image satellite non disponible' + (m && m.source ? ' · Source : ' + m.source : '');
  if (ed.fondLocal) t += ' · Agrandir l\'image n\'ajoute pas de détails. Les arbres sont situés par leurs coordonnées GPS.';
  z.innerHTML = '<p class="pc-image-meta">' + esc(t) + '</p>';
}
function chargerMetaImage(auCentreDuContour) {
  if (!ed || !ed.fondSatellite) return;
  if (ed.fondLocal) { peindreMetaImage(); return; }   // date et source viennent du paquet, aucune requête Esri
  var c = auCentreDuContour && ed.sommets.length >= 3 ? C.centroide(ed.sommets) : ed.sommets.length ? C.centroide(ed.sommets) : ed.x.latitude != null ? [Number(ed.x.longitude), Number(ed.x.latitude)] : null;
  if (!c) { peindreMetaImage(); return; }
  var cible = ed, sourceDemandee = ed.fondSource; ed.metaEnCours = true; peindreMetaImage();
  metaImage(c[1], c[0]).then(function (m) {
    if (ed !== cible || ed.fondLocal || ed.fondSource !== sourceDemandee) return;
    ed.metaEnCours = false; ed.image_meta = m || null; ed.date_image = m && m.date ? m.date : null;
    if (ed.fond && m && m.source && ed.fond.indexOf(m.source) < 0) ed.fond = ed.fond.split(' · ')[0] + ' · ' + m.source + (m.resolution_m ? ' · ' + m.resolution_m + ' m' : '');
    peindreMetaImage();
  });
}


/* ------------------------------------------------------------------ 3. éditeur de contour */
/* Principes : le GPS sert à RETROUVER le champ, pas à fixer ses limites ; un sommet ne s'ajoute jamais par
   accident (viseur fixe au centre de la carte, ajout au toucher désactivé par défaut) ; chaque modification est
   enregistrée sur le téléphone ; la superficie vient des coordonnées WGS84 (GeographicLib), jamais des pixels. */
function nouvelEtatEditeur(x, mode, br, active) {
  var pt = x.latitude != null ? [Number(x.longitude), Number(x.latitude)] : null;
  var base = active ? active.id : null;
  var e = br && br.sommets ? br : {
    sommets: active && active.geojson ? C.nettoyer(active.geojson.coordinates[0]) : [], sommets_gps: [],
    methode: mode === 'gps' ? 'GPS_POINTS' : mode === 'import' ? 'IMPORT_FICHIER' : 'SATELLITE', confiance: null, confirmation: 'NON_DEMANDEE', base_geometry_id: base,
    geometry_id: C.uuid(), identite: false,
    source: active ? 'CONTOUR_EXISTANT' : x.latitude != null ? 'POINT_EXISTANT' : null
  };
  if (!br) e.base_geometry_id = base;
  if (br && mode === 'gps' && e.methode === 'SATELLITE' && e.sommets.length) e.methode = 'MIXTE';
  if (br && mode === 'gps' && !e.sommets.length) e.methode = 'GPS_POINTS';
  /* Carte ouverte sans contour : un carré P1-P4 est posé autour du point capturé. C'est un GABARIT : il n'est
     ni mesuré ni envoyable tant qu'aucun point n'a été ajusté, et sa taille ne dépend jamais de la superficie déclarée. */
  if (mode === 'sat' && !e.sommets.length && pt) { e.sommets = C.gabarit(pt); e.gabarit = true; if (!e.source || e.source === 'POINT_EXISTANT') e.source = x._pointLocal ? 'GPS_SUR_PLACE' : 'POINT_EXISTANT'; }
  e.historique = []; e.retablir = []; e.selection = null; e.mode = mode; e.x = x; e.toucher = false; e.reperes = true; e.effacer = false;
  e.viseur = mode === 'sat' && !e.sommets.length;   // sans point capturé : pose des points au viseur, comme avant
  return e;
}
function tracer(id, mode) {
  peindre(tete('Tracé du contour', '') + '<div class="ops-empty">Préparation…</div>');
  return Promise.all([parametres(), parcelle(id), L.brouillon.lire(id),
    enLigne() ? lire('plot_map_geometries_v', 'id,status,version_no,geojson', function (r) { return r.eq('plot_id', id).in('status', ['SOUMIS', 'A_CORRIGER', 'VALIDE']).order('version_no', { ascending: false }).limit(1); }).catch(function () { return []; }) : Promise.resolve([]),
    pointLocal(id), accordLocal(id)
  ]).then(function (r) {
    var x = r[1]; if (!x) return aller('parcelles/p/' + id);
    if (!actif('contours', x.cluster_code) || !peutSaisir()) return aller('parcelles/p/' + id);
    if (!x.consentement_gps && !accordLocalValide(r[5])) return aller('parcelles/parcours/' + id);   // jamais de carte GPS sans accord (serveur ou case « Accord recueilli » en attente)
    x = avecPointLocal(x, r[4]);
    ed = nouvelEtatEditeur(x, mode, r[2], r[3][0]);
    var titre = mode === 'gps' ? 'Mesurer en marchant (GPS)' : mode === 'import' ? 'Importer un contour' : 'Carte du champ';
    peindre('<div class="pc-ed-tete" id="pcEdTete"><div><b>' + esc(titre) + ' · ' + esc(x.local_name || 'Parcelle') + '</b><span><b class="mono">' + esc(x.producteur_code || '') + '</b> ' + esc((x.producteur_nom || '') + ' ' + (x.producteur_prenoms || '')) + '</span>' +
      '<span class="pc-ed-detail">' + esc(x.village_nom || '') + ' · ' + esc(x.cluster_code || '') + ' · déclarée ' + (x.declared_area != null ? String(x.declared_area).replace('.', ',') + ' ha' : '—') + '</span></div>' +
      '<div class="pc-ed-droite"><span id="pcConnexion" class="pc-badge"></span>' + lien('Fermer', 'parcelles/p/' + id, 'secondary pc-mini') + '</div></div>' +
      '<div id="pcFond"><div id="pcFondAlerte"></div><div id="pcFondMsg"></div></div>' +
      '<div class="pc-editeur"><div class="pc-carte-zone"><div id="pcCarte" class="pc-carte pc-carte-ed" aria-label="Carte de tracé"></div><div id="pcFondImage" class="pc-image-bandeau"></div>' +
      (mode === 'sat' ? '<div class="pc-viseur" id="pcViseur" aria-hidden="true"' + (ed.viseur ? '' : ' hidden') + '></div>' : '') + '</div>' +
      '<div class="pc-barre" id="pcBarre"></div><div class="pc-outils" id="pcOutils"></div><div class="pc-panneau" id="pcPanneau"></div></div>');
    connexion(); construireCarte(); peindreBarre(); peindrePanneau();
    var zg = document.getElementById('pcFondMsg');
    if (zg && mode === 'sat' && !ed.sommets.length && ed.x.latitude == null) zg.insertAdjacentHTML('afterbegin', avis('alerte', 'Aucune position GPS capturée pour ce champ : aucun carré n\'est proposé. Placez les points au viseur, ou revenez capturer votre position dans la plantation.'));
    /* La date est chargée après le choix effectif du fond (paquet local ou fournisseur en ligne). */
    /* Téléphone : l'en-tête de la carte vient en haut de l'écran, la carte prend toute la hauteur libre au-dessus de la barre. */
    ajusterCarte(true);
  });
}
function connexion() {
  var el = document.getElementById('pcConnexion'); if (!el) return;
  el.className = 'pc-badge ' + (enLigne() ? 'pc-et-recu' : 'pc-et-attente'); el.textContent = enLigne() ? 'En ligne' : 'Hors ligne';
}
global.addEventListener('online', connexion); global.addEventListener('offline', connexion);
function construireCarte() {
  if (carte) { try { carte.remove(); } catch (e) {} carte = null; }
  var el = document.getElementById('pcCarte'); if (!el) return;
  if (!global.L || !global.L.version) { el.innerHTML = '<div class="ops-empty">Bibliothèque de carte indisponible ou incomplète : vérifiez le réseau puis rouvrez cette page. Votre brouillon est conservé.</div>'; return; }   // L.version absent : bibliothèque partielle ou doublure
  carte = global.L.map(el, { zoomControl: true, maxZoom: 21, tapTolerance: 12, inertia: false });   // sans inertie : l'image s'arrête où le doigt la lâche (précision du viseur, constaté le 20/11/2026)
  var cible = ed, m = carte, dernierFondEtat = null, dernierFondMessage = null;
  ed.fondSatellite = false; ed.fondLocal = false; ed.couches = null; ed.fondActuel = null;
  ed.fond = null; ed.fondSource = null; ed.date_image = null; ed.image_meta = null;
  var zf = document.getElementById('pcFondMsg');
  /* Vue initiale : contour existant > point du champ > village (avec avertissement) > Gbêkê. */
  if (ed.sommets.length >= 2) carte.fitBounds(global.L.latLngBounds(ed.sommets.map(function (s) { return [s[1], s[0]]; })).pad(0.3), { maxZoom: 19 });
  else if (ed.x.latitude != null) carte.setView(centre(ed.x), 18);
  else if (ed.x.village_latitude != null) carte.setView([Number(ed.x.village_latitude), Number(ed.x.village_longitude)], 16);
  else carte.setView(centre(ed.x), 13);
  fond(m, function (etatFond, messageFond) {
    if (ed !== cible || carte !== m) return;
    dernierFondEtat = etatFond; dernierFondMessage = messageFond;
    var za = document.getElementById('pcFondAlerte');
    if (za) za.innerHTML = etatFond === 'indisponible' || etatFond === 'partiel' ? avis('alerte', esc(messageFond || 'Image satellite indisponible dans une partie de cette vue. Vérifiez la zone et le niveau de zoom. Votre contour reste modifiable sur fond neutre.')) : '';
    peindreMetaImage(); ajusterCarte();
  }).then(function (f) {
    if (!f || ed !== cible || carte !== m || document.getElementById('pcCarte') !== el) return;
    ed.fond = f.nom === 'aucun' ? null : f.locale ? f.source + ' · ' + f.nom + (f.resolution_m ? ' · ' + f.resolution_m + ' m' : '') : f.nom;
    ed.fondInfo = f.message; ed.couches = f.couches; ed.fondActuel = f.actuelle || null;
    ed.fondSatellite = !!f.satellite; ed.fondLocal = !!f.locale; ed.fondSource = f.source || f.nom;
    ed.metaEnCours = false;
    if (f.locale) {
      ed.image_meta = { source: f.source || f.nom, date: f.date_image || null, resolution_m: f.resolution_m || null };
      ed.date_image = f.date_image || null;
    } else { ed.image_meta = null; ed.date_image = null; }
    var zi = document.getElementById('pcFondAlerte');
    if (zi) zi.innerHTML = dernierFondEtat === 'indisponible' || dernierFondEtat === 'partiel'
      ? avis('alerte', esc(dernierFondMessage || 'Une partie de la vue ne possède pas de fond satellite utilisable.'))
      : f.satellite ? (f.locale ? avis('info', esc(f.message)) : '') : avis('alerte', esc(f.message));
    if (f.satellite) chargerMetaImage();
    peindreBarre(); ajusterCarte();
  });
  carte._reperes = global.L.layerGroup().addTo(carte);
  if (ed.x.latitude != null) global.L.circleMarker(centre(ed.x), { radius: 6, color: '#fff', weight: 2, fillColor: '#1E6FD9', fillOpacity: 1, interactive: false }).addTo(carte._reperes).bindTooltip('Point GPS enregistré du champ');
  if (ed.x.village_latitude != null) global.L.circleMarker([Number(ed.x.village_latitude), Number(ed.x.village_longitude)], { radius: 6, color: '#fff', weight: 2, fillColor: '#7C3AED', fillOpacity: 1, interactive: false }).addTo(carte._reperes).bindTooltip('Village ' + (ed.x.village_nom || ''));
  carte._couche = global.L.layerGroup().addTo(carte);   // couches ajoutées APRÈS la vue (exigence Leaflet)
  /* Ajout au toucher : seulement si l'agent l'a activé ; Leaflet n'émet pas de « click » après un glissement de carte. */
  carte.on('click', function (ev) { if (ed.mode !== 'sat' || !ed.toucher) return; ajouterSommet([ev.latlng.lng, ev.latlng.lat]); });
  if (ed.x.latitude == null && ed.x.village_latitude != null && !ed.sommets.length) {
    ed.source = ed.source || 'VILLAGE';
    zf && zf.insertAdjacentHTML('beforeend', avis('alerte', 'Carte centrée sur le <b>village ' + esc(ed.x.village_nom || '') + '</b> (point violet). Retrouvez le champ avec le producteur, ou appuyez sur « Je suis dans mon champ » si vous y êtes. <b>La proximité du village ne prouve pas que c\'est le bon champ.</b>'));
  }
  dessiner();
  setTimeout(function () { carte && carte.invalidateSize(); }, 200);
}
function instantane() { return JSON.stringify({ s: ed.sommets, g: !!ed.gabarit }); }
function restaurer(j) { var o = JSON.parse(j); if (Array.isArray(o)) { ed.sommets = o; ed.gabarit = false; } else { ed.sommets = o.s || []; ed.gabarit = !!o.g; } }
function ajouterSommet(c) { modifier(function () { ed.sommets.push(c); ed.selection = ed.sommets.length - 1; }); }
/* Repères tactiles : zone de prise de 44 px (itel S688LN), pastille visible plus petite pour ne pas cacher le coin visé. */
function icone(cls, txt, taille) { var t = taille || 44; return global.L.divIcon({ className: 'pc-sommet ' + cls, html: '<span>' + (txt || '') + '</span>', iconSize: [t, t], iconAnchor: [t / 2, t / 2] }); }
function milieu(ll, i) { var n = ll[(i + 1) % ll.length]; return [(ll[i][0] + n[0]) / 2, (ll[i][1] + n[1]) / 2]; }
function dessiner() {
  if (!carte) return; var g = carte._couche; g.clearLayers(); ed._poly = null; ed._marques = []; ed._milieux = []; ed._poignee = null;
  var ll = ed.sommets.map(function (s) { return [s[1], s[0]]; });
  /* Remplissage léger : le terrain reste visible sous le contour. Pointillés tant que c'est le gabarit provisoire. */
  if (ll.length >= 3) ed._poly = global.L.polygon(ll, { color: '#FACC15', weight: 3, dashArray: ed.gabarit ? '8 7' : null, fillColor: '#8DC556', fillOpacity: 0.16, interactive: false }).addTo(g);
  else if (ll.length === 2) ed._poly = global.L.polyline(ll, { color: '#FACC15', weight: 3, dashArray: '6 6', interactive: false }).addTo(g);
  if (!ed.reperes) return;
  var glisser = ed.mode !== 'gps' || ed.methode === 'MIXTE';
  ll.forEach(function (p, i) {
    /* Leaflet suspend le déplacement de la carte pendant qu'un repère est tiré : la carte ne bouge pas avec le point. */
    var mk = global.L.marker(p, { draggable: glisser, icon: icone(i === ed.selection ? 'pc-sel' : '', 'P' + (i + 1)), keyboard: false, title: 'Point P' + (i + 1), zIndexOffset: i === ed.selection ? 600 : 300 }).addTo(g);
    ed._marques.push(mk);
    mk.on('click', function (ev) { global.L.DomEvent.stopPropagation(ev); ed.selection = i; dessiner(); peindreBarre(); });
    mk.on('dragstart', function () { ed.historique.push(instantane()); if (ed.historique.length > 200) ed.historique.shift(); ed.retablir = []; ed.selection = i; var el = mk.getElement && mk.getElement(); if (el) el.classList.add('pc-sel'); });
    mk.on('drag', function (ev) { var q = ev.target.getLatLng(); ed.sommets[i] = [q.lng, q.lat]; ed.gabarit = false; suivre(); });
    mk.on('dragend', function (ev) { var q = ev.target.getLatLng(); ed.sommets[i] = [q.lng, q.lat]; ed.gabarit = false; ed.selection = i; apresModif(); });
  });
  if (ll.length >= 3 && ed.mode === 'sat') {
    ll.forEach(function (p, i) {          // « + » au milieu de chaque côté : toucher pour insérer un point (champ de forme irrégulière)
      var mid = milieu(ll, i), mk = global.L.marker(mid, { icon: icone('pc-milieu', '+', 34), keyboard: false, title: 'Ajouter un point ici', zIndexOffset: 100 }).addTo(g);
      ed._milieux.push(mk);
      mk.on('click', function (ev) { global.L.DomEvent.stopPropagation(ev); var m2 = mk.getLatLng(); modifier(function () { ed.sommets.splice(i + 1, 0, [m2.lng, m2.lat]); ed.selection = i + 1; }); });
    });
    /* Poignée centrale : déplace TOUT le contour sans changer sa forme ni ses dimensions (calcul géodésique). */
    var c = C.centroide(ed.sommets), origine = null;
    var pg = global.L.marker([c[1], c[0]], { draggable: true, icon: icone('pc-poignee', '✥'), keyboard: false, title: 'Déplacer tout le contour', zIndexOffset: 200 }).addTo(g);
    ed._poignee = pg;
    pg.on('dragstart', function () { ed.historique.push(instantane()); if (ed.historique.length > 200) ed.historique.shift(); ed.retablir = []; origine = ed.sommets.map(function (z) { return z.slice(); }); });
    pg.on('drag', function (ev) { var q = ev.target.getLatLng(); ed.sommets = C.deplacer(origine, [q.lng, q.lat]); suivre(true); });
    pg.on('dragend', function (ev) { var q = ev.target.getLatLng(); ed.sommets = C.deplacer(origine, [q.lng, q.lat]); apresModif(); });
  }
}
/* Pendant un glissement : le contour et les mesures suivent le doigt, sans reconstruire les repères. */
function suivre(ensemble) {
  var ll = ed.sommets.map(function (s) { return [s[1], s[0]]; });
  if (ed._poly) { ed._poly.setLatLngs(ll); if (!ed.gabarit && ed._poly.setStyle) ed._poly.setStyle({ dashArray: null }); }
  if (ensemble) (ed._marques || []).forEach(function (m, i) { if (ll[i]) m.setLatLng(ll[i]); });
  (ed._milieux || []).forEach(function (m, i) { if (ll.length >= 3 && ll[i]) m.setLatLng(milieu(ll, i)); });
  if (!ensemble && ed._poignee && ll.length >= 3) { var c = C.centroide(ed.sommets); ed._poignee.setLatLng([c[1], c[0]]); }
  if (ed.gabarit) return;
  var m = C.mesurer(ed.sommets), a = document.querySelector('#pcBarre .pc-surface'), p = document.querySelector('#pcBarre .pc-perimetre'), n = document.querySelector('#pcBarre .pc-gabarit');
  if (a) a.textContent = m.sommets >= 3 ? C.hectares(m.area_m2) + ' ha' : '—';
  if (p) p.textContent = m.sommets >= 2 ? C.metres(m.perimeter_m) + ' m' : '—';
  if (n) n.hidden = true;
}
/* Modification d'un ou plusieurs points : le contour n'est plus le gabarit. */
function modifier(fn) { ed.historique.push(instantane()); if (ed.historique.length > 200) ed.historique.shift(); ed.retablir = []; ed.effacer = false; ed.gabarit = false; fn(); apresModif(); }
/* Modification d'ensemble (agrandir, réduire, recommencer) : ne transforme pas un gabarit en contour mesuré. */
function modifierEnsemble(fn) { ed.historique.push(instantane()); if (ed.historique.length > 200) ed.historique.shift(); ed.retablir = []; ed.effacer = false; fn(); apresModif(); }
function apresModif() { sauver(); dessiner(); peindreBarre(); peindrePanneau(); }

function sauver() {
  var b = {}; ['sommets', 'sommets_gps', 'methode', 'confiance', 'confirmation', 'confirmation_note', 'base_geometry_id', 'geometry_id', 'fond', 'date_image', 'image_meta', 'gabarit', 'notes', 'op_cle', 'identite', 'source'].forEach(function (k) { b[k] = ed[k]; });
  return L.brouillon.ecrire(ed.x.plot_id, b).then(function () { ed.sauveLe = new Date().toISOString(); var s = document.getElementById('pcSauve'); if (s) s.textContent = C.ETATS.LOCAL + ' · ' + heureFr(ed.sauveLe); })
    .catch(function (e) { var s = document.getElementById('pcSauve'); if (s) s.textContent = 'ATTENTION : brouillon non enregistré (' + e.message + ')'; });
}
/* Barre compacte (mesure + commandes de tracé), fixée en bas de l'écran du téléphone pendant le tracé.
   Grille à positions FIXES : un bouton inutilisable reste à sa place, grisé. Sur l'itel S688LN (20/11/2026), la
   réorganisation des boutons après « Annuler » a fait toucher « Je suis dans mon champ » au lieu de « Rétablir ». */
function peindreBarre() {
  var p = document.getElementById('pcBarre'); if (!p || !ed) return;
  var v = C.verifier(ed.sommets, (etat.params || {}).seuils), sat = ed.mode === 'sat', sel = ed.selection != null, gab = !!ed.gabarit;
  /* Tant que le carré est le gabarit de départ, aucune superficie n'est affichée : un gabarit n'est pas une mesure. */
  var h = '<div class="pc-mesure-barre"><div><span>Superficie cartographique</span><b class="pc-surface">' + (!gab && v.sommets >= 3 ? C.hectares(v.area_m2) + ' ha' : '—') + '</b></div>' +
    '<div><span>Périmètre</span><b class="pc-perimetre">' + (!gab && v.sommets >= 2 ? C.metres(v.perimeter_m) + ' m' : '—') + '</b></div><div><span>Points</span><b>' + v.sommets + '</b></div></div>' +
    (gab ? '<p class="pc-gabarit"><b>Ajustez les points aux limites de votre champ.</b> Gabarit provisoire : faites glisser P1 à P4 ; ✥ déplace tout.</p>' : '') +
    (!gab && v.sommets >= 3 && v.erreurs.length ? '<p class="pc-erreur">' + v.erreurs.map(esc).join('<br>') + '</p>' : '');
  h += '<div class="pc-cmd pc-cmd-grille">';
  if (ed.mode === 'gps') h += bouton('Ajouter ma position comme point', 'gps-sommet', 'pc-cmd-principal pc-cmd-large');
  h += bouton('↶ Annuler', 'annuler', 'secondary', ed.historique.length ? '' : ' disabled') + bouton('↷ Rétablir', 'retablir', 'secondary', ed.retablir.length ? '' : ' disabled') +
    bouton(sel ? 'Supprimer P' + (ed.selection + 1) : 'Supprimer un point', 'supprimer', 'secondary', sel && v.sommets > 3 ? '' : ' disabled') +
    bouton('Terminer le contour', 'terminer', 'pc-cmd-principal', v.ok && !gab ? '' : ' disabled') + '</div>';
  p.innerHTML = h;
  peindreOutils(v, sat);
  ajusterCarte();
}
/* Téléphone (≤ 820 px) : la carte occupe la hauteur d'écran restante entre son en-tête et la barre de mesure, quelle
   que soit la hauteur de cette barre. Au-delà, la mise en page à deux colonnes de la feuille de style s'applique. */
function ajusterCarte(remonter) {
  var el = document.getElementById('pcCarte'), t = document.getElementById('pcEdTete'), b = document.getElementById('pcBarre'), f = document.getElementById('pcFond'); if (!el) return;
  if (global.innerWidth > 820 || global.innerHeight <= 500) { if (el.style.height) { el.style.height = ''; if (carte) carte.invalidateSize(); } return; }
  var h = Math.max(240, Math.round(global.innerHeight - (t ? t.offsetHeight + 8 : 0) - (f ? f.offsetHeight : 0) - (b ? b.offsetHeight : 0) - 14));
  if (Math.abs((parseInt(el.style.height, 10) || 0) - h) > 6) { el.style.height = h + 'px'; if (carte) carte.invalidateSize({ pan: false }); }   // sans recentrage : le terrain ne bouge pas sous le doigt
  if (remonter && t && t.scrollIntoView) setTimeout(function () { try { t.scrollIntoView({ block: 'start' }); } catch (e) { t.scrollIntoView(true); } }, 60);
}
global.addEventListener('resize', function () { if (ed && document.getElementById('pcCarte')) ajusterCarte(); });
/* Outils secondaires, repliés : la carte garde la place. Hors zone de pouce, ils ne se déclenchent pas par erreur. */
function peindreOutils(v, sat) {
  var p = document.getElementById('pcOutils'); if (!p) return;
  var coordOuvert = (function () { var c = document.getElementById('pcCoord'); return c && !c.hidden; })(), coordVal = (document.getElementById('pcCoordVal') || {}).value || '';
  var ouvert = !!(document.getElementById('pcPlus') || {}).open || ed.effacer || coordOuvert, sel = ed.selection != null;
  var h = '<details class="pc-plus" id="pcPlus"' + (ouvert ? ' open' : '') + '><summary>Plus d\'outils</summary><div class="pc-cmd pc-cmd-sec">' +
    (sat ? bouton('Agrandir le contour', 'agrandir', 'secondary', v.sommets >= 3 ? '' : ' disabled') + bouton('Réduire le contour', 'reduire', 'secondary', v.sommets >= 3 ? '' : ' disabled') : '') +
    (ed.effacer ? bouton('Confirmer : recommencer', 'effacer-ok', 'danger') + bouton('Garder le tracé', 'effacer-non', 'secondary') : bouton('Recommencer', 'effacer', 'secondary', v.sommets ? '' : ' disabled')) +
    bouton('Je suis dans mon champ', 'ici', 'secondary') + bouton('Recentrer sur le contour', 'centrer-contour', 'secondary', v.sommets >= 1 ? '' : ' disabled') +
    bouton('Aller à des coordonnées', 'coord-ouvrir', 'secondary') + bouton(ed.reperes ? 'Masquer les repères' : 'Afficher les repères', 'reperes', 'secondary') +
    lien('Cartes hors ligne', 'parcelles/cartes-hors-ligne', 'secondary') +
    (ed.couches && ed.couches.satellite && ed.couches.plan ? bouton(ed.fondActuel === 'plan' ? 'Fond satellite' : 'Fond plan', 'fond', 'secondary') : '') +
    (sat ? bouton(ed.viseur ? 'Viseur : activé' : 'Viseur : désactivé', 'viseur', 'secondary' + (ed.viseur ? ' pc-actif' : ''), ' aria-pressed="' + !!ed.viseur + '"') : '') +
    (sat && ed.viseur ? bouton('Poser un point au viseur', 'viseur-sommet', 'secondary') + bouton(sel ? 'Placer P' + (ed.selection + 1) + ' au viseur' : 'Placer un point au viseur', 'viseur-deplacer', 'secondary', sel ? '' : ' disabled') +
      bouton(ed.toucher ? 'Ajout au toucher : activé' : 'Ajout au toucher : désactivé', 'toucher', 'secondary' + (ed.toucher ? ' pc-actif' : ''), ' aria-pressed="' + ed.toucher + '"') : '') +
    bouton('Enregistrer le brouillon', 'brouillon', 'secondary') + '</div>' +
    '<div id="pcCoord" class="pc-coord"' + (coordOuvert ? '' : ' hidden') + '><label class="pc-champ"><span>Coordonnées GPS en degrés décimaux (latitude, longitude)</span><input id="pcCoordVal" type="text" inputmode="decimal" placeholder="7.79512, -5.18245" value="' + esc(coordVal) + '"></label>' + bouton('Centrer la carte ici', 'coord-aller', 'secondary') + '</div>' +
    (sat ? '<p class="pc-note">Touchez un point puis faites-le glisser sur un coin du champ. « + » ajoute un point sur un côté. La poignée ✥ déplace tout le contour.</p>' : '') + '</details>' +
    (ed.mode === 'gps' ? '<p class="pc-note">Marchez jusqu\'à chaque coin du champ, puis appuyez sur le bouton. Le contour se ferme automatiquement.</p>' : '') +
    (ed.mode === 'import' ? '<label class="pc-champ"><span>Fichier GeoJSON ou KML (un seul contour)</span><input type="file" id="pcFichier" accept=".geojson,.json,.kml,application/geo+json,application/vnd.google-earth.kml+xml"></label>' : '');
  p.innerHTML = h;
  var fi = document.getElementById('pcFichier'); if (fi) fi.addEventListener('change', function () { importer(fi.files && fi.files[0]); });
}

var NIVEAUX = { VISIBLES: 'Niveau 1 · Limites visibles et confirmées par le producteur', PARTIELLES: 'Niveau 2 · Limites partiellement visibles (estimation à vérifier)', INCERTAINES: 'Niveau 3 · Limites incertaines', VERIFICATION_TERRAIN: 'Niveau 3 · Vérification terrain nécessaire' };
/* Finalisation : fiabilité, confirmation du producteur, identité de la parcelle, envoi. */
function peindrePanneau() {
  var p = document.getElementById('pcPanneau'); if (!p || !ed) return;
  var v = C.verifier(ed.sommets, (etat.params || {}).seuils), ecart = v.sommets >= 3 ? C.ecartDeclare(v.area_m2, ed.x.declared_area, ed.x.area_unit) : null;
  var lim = seuil('ecart_superficie_pct', 20), st = C.statsPrecision((ed.sommets_gps || []).map(function (s) { return s.precision; }));
  var conf = ed.confirmation === 'CONFIRMEE_SUR_PLACE';
  if (ed.confiance === 'VISIBLES' && !conf) ed.confiance = null;   // le niveau 1 exige la confirmation du producteur
  var gab = !!ed.gabarit, pret = v.ok && ed.confiance && ed.identite && !gab;
  var h = '<div class="pc-mesure" id="pcFin"><span class="pc-etq">' + (gab ? 'Ajustez les points aux limites de votre champ' : v.sommets >= 3 ? 'Calcul sur ce téléphone, vérifié par le serveur à l\'enregistrement' : 'Placez au moins 3 points') + '</span>' +
    (gab ? '<span class="pc-note">Le carré affiché est un gabarit provisoire : il n\'a pas de superficie.</span>' :
    '<span class="mono"><b>Superficie cartographique : ' + (v.sommets >= 3 ? C.hectares(v.area_m2) + ' ha' : '—') + '</b><br><b>Périmètre : ' + (v.sommets >= 2 ? C.metres(v.perimeter_m) + ' m' : '—') + '</b></span>') +
    (!gab && ecart != null && Math.abs(ecart) > lim ? '<span class="pc-ecart">Écart de ' + (ecart > 0 ? '+' : '') + String(ecart).replace('.', ',') + ' % avec la superficie déclarée : vérifiez les limites avec le producteur.</span>' : '') +
    (st ? '<span class="pc-note">Précision GPS : ' + Math.round(st.min) + ' à ' + Math.round(st.max) + ' m (médiane ' + Math.round(st.mediane) + ' m)</span>' : '') + '</div>';
  h += '<label class="pc-champ"><span>Confirmation des limites par le producteur</span><select id="pcConfirm">' +
    [['NON_DEMANDEE', 'Non demandée'], ['CONFIRMEE_SUR_PLACE', 'Confirmée sur place par le producteur'], ['CONTESTEE', 'Contestée par le producteur'], ['PRODUCTEUR_ABSENT', 'Producteur absent']].map(function (o) {
      return '<option value="' + o[0] + '"' + (ed.confirmation === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') +
    '</select><small>N\'indiquez « confirmée » que si le producteur l\'a réellement dit. Aucune signature n\'est demandée ni simulée.</small></label>';
  h += '<fieldset class="pc-choix pc-niveaux"><legend>Fiabilité des limites tracées</legend>' + Object.keys(NIVEAUX).map(function (k) {
    var off = k === 'VISIBLES' && !conf;
    return '<label class="pc-puce' + (ed.confiance === k ? ' actif' : '') + (off ? ' pc-off' : '') + '"><input type="radio" name="pcConf" value="' + k + '"' + (ed.confiance === k ? ' checked' : '') + (off ? ' disabled' : '') + '> ' + esc(NIVEAUX[k]) + '</label>';
  }).join('') + (!conf ? '<small>Le niveau 1 n\'est possible qu\'après confirmation des limites par le producteur sur place.</small>' : '') + '</fieldset>';
  if (ed.confiance === 'INCERTAINES' || ed.confiance === 'VERIFICATION_TERRAIN') h += avis('alerte', '<b>Limites incertaines.</b> La superficie restera une estimation à vérifier. Si la séparation avec les champs voisins ne se voit pas sur l\'image, complétez par une mesure en marchant sur les côtés douteux (« Mesurer avec GPS »).');
  h += '<label class="pc-case pc-identite"><input type="checkbox" id="pcIdentite"' + (ed.identite ? ' checked' : '') + '> J\'ai vérifié avec le producteur que ce contour est bien celui de la parcelle « ' + esc(ed.x.local_name || 'sans nom') + ' » de <b>' + esc(ed.x.producteur_code || '') + '</b>, et non celle d\'un voisin.</label>';
  h += '<label class="pc-champ"><span>Observation (facultatif)</span><input id="pcNote" type="text" maxlength="300" value="' + esc(ed.notes || '') + '"></label>';
  h += '<p class="pc-sauve" id="pcSauve">' + (ed.sauveLe ? C.ETATS.LOCAL + ' · ' + heureFr(ed.sauveLe) : 'Brouillon enregistré automatiquement à chaque modification') + '</p>';
  h += '<div class="pc-actions pc-actions-fin">' + bouton('Enregistrer', 'envoyer', 'pc-cmd-principal', pret ? '' : ' disabled') + '</div>';
  h += '<p class="pc-note">' + (gab ? 'Pour enregistrer : ajustez d\'abord les points du gabarit.' : v.ok && !pret ? 'Pour enregistrer : indiquez la fiabilité des limites et confirmez l\'identité de la parcelle.' : 'Le contour enregistré est transmis au Branch Manager pour validation. Sans réseau, il part au retour de la connexion.') + '</p>';
  h += '<p class="pc-note">Superficie cartographique : estimation pour le suivi AFLP calculée sur l\'ellipsoïde WGS84, <b>pas une superficie foncière certifiée</b>.</p>';
  p.innerHTML = h;
  Array.prototype.forEach.call(p.querySelectorAll('input[name=pcConf]'), function (r) { r.addEventListener('change', function () { ed.confiance = r.value; sauver(); peindrePanneau(); }); });
  var cf = document.getElementById('pcConfirm'); if (cf) cf.addEventListener('change', function () { ed.confirmation = cf.value; sauver(); peindrePanneau(); });
  var idt = document.getElementById('pcIdentite'); if (idt) idt.addEventListener('change', function () { ed.identite = idt.checked; sauver(); peindrePanneau(); });
  var nt = document.getElementById('pcNote'); if (nt) nt.addEventListener('change', function () { ed.notes = nt.value; sauver(); });
}
/* Méthode 1 : « Je suis dans mon champ ». Le GPS retrouve le champ ; il ne trace aucune limite. */
var marqueurIci = null;
function vousEtesIci() {
  var btn = document.querySelector('[data-pc="ici"]'); if (btn) { btn.disabled = true; btn.textContent = 'Recherche de votre position…'; }
  lecturesGps(10000, 4).then(function (l) {
    var b = C.combinerLectures(l); if (!b) throw new Error('Aucune position reçue : activez le GPS et réessayez à découvert.');
    if (carte) {
      if (marqueurIci) { try { carte._reperes.removeLayer(marqueurIci); } catch (e) {} }
      marqueurIci = global.L.layerGroup([global.L.circle([b.lat, b.lng], { radius: b.precision, color: '#1E6FD9', weight: 1, fillOpacity: 0.08, interactive: false }),
        global.L.circleMarker([b.lat, b.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#1E6FD9', fillOpacity: 1, interactive: false }).bindTooltip('Vous êtes ici', { permanent: true, direction: 'top', className: 'pc-ici' })]).addTo(carte._reperes);
      carte.setView([b.lat, b.lng], Math.max(carte.getZoom(), 18));
    }
    if (!ed.sommets.length) ed.source = 'GPS_SUR_PLACE';
    var z = document.getElementById('pcFondMsg'); if (z) z.innerHTML = avis('ok', '<b>Vous êtes ici</b> (précision ' + Math.round(b.precision) + ' m). Agrandissez l\'image jusqu\'à voir les arbres et les limites, puis placez les sommets. Le point bleu sert à retrouver le champ, pas à fixer ses limites.');
  }).catch(function (e) { var z = document.getElementById('pcFondMsg'); if (z) z.innerHTML = avis('erreur', esc(e.message)); })
    .then(function () { peindreBarre(); });
}
/* Méthode 3 : coordonnées saisies ou collées (degrés décimaux, « lat, lon »). */
function lireCoordonnees(t) {
  var m = String(t || '').replace(/[;]/g, ',').match(/(-?\d+(?:[.,]\d+)?)\s*[, ]\s*(-?\d+(?:[.,]\d+)?)/);
  if (!m) return null;
  var a = Number(m[1].replace(',', '.')), b = Number(m[2].replace(',', '.'));
  if (a >= 4 && a <= 11 && b >= -9 && b <= -2) return [a, b];
  if (b >= 4 && b <= 11 && a >= -9 && a <= -2) return [b, a];   // ordre longitude, latitude collé depuis un SIG
  return null;
}
function importer(f) {
  if (!f) return;
  var r = new FileReader();
  r.onload = function () {
    try {
      var t = String(r.result), s = /<kml/i.test(t) ? C.sommetsDepuisKML(t) : C.sommetsDepuisGeoJSON(JSON.parse(t));
      modifier(function () { ed.sommets = s; ed.methode = 'IMPORT_FICHIER'; ed.selection = null; ed.notes = (ed.notes ? ed.notes + ' · ' : '') + 'Import : ' + f.name; });
      if (carte && s.length >= 2) carte.fitBounds(global.L.latLngBounds(s.map(function (z) { return [z[1], z[0]]; })).pad(0.3), { maxZoom: 18 });
    } catch (e) { var z = document.getElementById('pcFondMsg'); if (z) z.insertAdjacentHTML('beforeend', avis('erreur', 'Fichier non accepté : ' + esc(e.message))); }
  };
  r.readAsText(f);
}
/* Lot 2 : sommet moyenné (cible 3–5 m). Lecture immobile de 20 à 60 s ; arrêt dès 10 lectures à la cible après
   20 s, ou à 30 lectures, ou à 60 s. Le sommet est refusé, et rien n'est ajouté, si la cible n'est pas tenue. */
function sommetGps() {
  var cible = seuil('precision_sommet_cible_m', 5), mini = seuil('lectures_sommet_min', 5), btn = document.querySelector('[data-pc="gps-sommet"]');
  var debut = Date.now(), z = document.getElementById('pcFondMsg');
  if (btn) { btn.disabled = true; btn.textContent = 'Restez immobile… lecture de la position'; }
  if (z) z.innerHTML = '';
  lecturesGps(60000, 30, function (l) {
    var m = C.moyenneSommet(l, cible, mini), s = Math.round((Date.now() - debut) / 1000);
    if (btn) btn.textContent = 'Immobile · ' + m.lectures + ' lecture(s) à ' + cible + ' m ou mieux sur ' + m.total + ' · ' + s + ' s';
    return m.lectures >= Math.max(10, mini) && Date.now() - debut >= 20000;
  }).then(function (l) {
    var m = C.moyenneSommet(l, cible, mini);
    if (!m.total) throw new Error('Aucune position reçue : activez la localisation et réessayez à découvert.');
    if (!m.ok) {
      if (z) z.innerHTML = avis('alerte', '<b>Sommet refusé, rien n\'a été ajouté.</b> ' + (m.motif === 'DISPERSION'
        ? 'Les lectures sont trop dispersées (' + m.dispersion_m + ' m pour une cible de ' + cible + ' m).'
        : 'Seulement ' + m.lectures + ' lecture(s) à ' + cible + ' m ou mieux (il en faut ' + mini + ')' + (m.meilleure_m != null ? ', meilleure lecture ' + m.meilleure_m + ' m' : '') + '.')
        + ' Restez immobile sur le sommet, éloignez-vous un peu des grands arbres et touchez de nouveau le bouton.');
      peindreBarre(); return peindrePanneau();
    }
    modifier(function () { ed.sommets.push([m.lng, m.lat]); ed.sommets_gps.push({ precision: m.precision, lectures: m.lectures, total: m.total, dispersion_m: m.dispersion_m, cible_m: cible }); ed.selection = ed.sommets.length - 1; if (ed.methode === 'SATELLITE' && ed.sommets.length > 1) ed.methode = 'MIXTE'; });
    if (carte) carte.setView([m.lat, m.lng], Math.max(carte.getZoom(), 17));
    var zz = document.getElementById('pcFondMsg'); if (zz) zz.innerHTML = avis('ok', 'Sommet ' + ed.sommets.length + ' ajouté : précision ' + m.precision + ' m, moyenne de ' + m.lectures + ' lectures.');
  }).catch(function (e) { var zz = document.getElementById('pcFondMsg'); if (zz) zz.innerHTML = avis('erreur', esc(e.message)); peindreBarre(); peindrePanneau(); });
}
function envoyer() {
  var v = C.verifier(ed.sommets, (etat.params || {}).seuils);
  if (!v.ok || !ed.confiance || !ed.identite || ed.gabarit) return peindrePanneau();
  var payload = C.soumission(ed.x.plot_id, ed, v, L.appareil());
  var o = C.operation('SOUMETTRE_CONTOUR', payload, L.appareil());
  ed.op_cle = o.idempotency_key;
  return sauver().then(function () { return L.file.ajouter(o, 'Contour ' + C.hectares(v.area_m2) + ' ha · ' + (ed.x.producteur_code || '') + ' · ' + (ed.x.local_name || 'parcelle')); })
    .then(function () { return synchroniser(); })
    .then(function (b) { if (!etat.message || /Rien à envoyer/.test(etat.message)) etat.message = 'Contour enregistré sur ce téléphone.'; return b; })
    .then(function () { aller('parcelles/p/' + ed.x.plot_id); });
}

/* ------------------------------------------------------------------ 4. ajouter une parcelle */
function ajouter(prodId, depuis) {
  return Promise.all([parametres(), chargerListe()]).then(function (r) {
    var mesParcelles = r[1].filter(function (x) { return x.producteur_id === prodId; }), x = mesParcelles[0];
    if (!x) return aller('parcelles');
    peindre(tete('Ajouter une parcelle', (x.producteur_code || '') + ' · ' + (x.producteur_nom || '') + ' ' + (x.producteur_prenoms || ''), lien('Annuler', 'parcelles/p/' + (depuis || x.plot_id), 'secondary')) +
      avis('info', 'À utiliser quand le producteur exploite plusieurs champs séparés. La parcelle déclarée existante est conservée.') +
      '<form id="pcAjout" class="card pc-form"><label class="pc-champ"><span>Nom du champ (repère connu du producteur)</span><input id="pcNom" required maxlength="80"></label>' +
      '<label class="pc-champ"><span>Superficie déclarée par le producteur (ha, facultatif)</span><input id="pcDecl" type="number" min="0.01" step="0.01" inputmode="decimal"></label>' +
      '<label class="pc-champ"><span>Ce champ fait-il partie d\'une parcelle déjà déclarée ?</span><select id="pcParent"><option value="">Non, c\'est un champ distinct</option>' +
      mesParcelles.map(function (p) { return '<option value="' + esc(p.plot_id) + '">Oui, division de « ' + esc(p.local_name || 'parcelle sans nom') + ' »</option>'; }).join('') +
      '</select><small>En cas de division, la superficie déclarée d\'origine n\'est pas comptée deux fois.</small></label>' +
      '<div class="pc-actions">' + bouton('Enregistrer la parcelle', 'ajout-ok') + '</div></form>');
    ed = { ajout: { producteur_id: prodId, cluster: x.cluster_code } };
  });
}
function validerAjout() {
  var nom = (document.getElementById('pcNom') || {}).value, decl = (document.getElementById('pcDecl') || {}).value, parent = (document.getElementById('pcParent') || {}).value;
  if (!nom || !nom.trim()) { var n = document.getElementById('pcNom'); if (n) { n.focus(); n.setCustomValidity('Nom obligatoire'); n.reportValidity(); } return; }
  var id = C.uuid(), o = C.operation('AJOUTER_PARCELLE', { id: id, producteur_id: ed.ajout.producteur_id, local_name: nom.trim(), declared_area: decl ? Number(decl) : null, split_from_plot_id: parent || null }, L.appareil());
  return L.file.ajouter(o, 'Nouvelle parcelle « ' + nom.trim() + ' »').then(function () { return synchroniser(); }).then(function () { etat.liste = null; aller('parcelles/p/' + id); });
}


/* ------------------------------------------------------------------ Lot 5 : préparer ma mission */
/* « Préparer ma mission » (plan « Mapping des champs sans réseau », lot 5). Au bureau, avec du réseau, l'agent
   choisit les villages de sa sortie et touche un seul bouton. Le téléphone : 1) envoie ce qui attend ; 2) charge
   les champs de son périmètre et les réglages ; 3) prépare l'Observatoire ; 4) télécharge les cartes satellite
   gratuites (Sentinel-2) du catalogue qui couvrent ces villages. Puis un contrôle avant départ dit, ligne par
   ligne, ce qui est prêt et ce qui manque. Rien n'est inventé : un village sans carte est signalé comme tel. */
function villagesListe(liste) {
  var v = {};
  (liste || []).forEach(function (x) {
    if (!x.village_id) return;
    var o = v[x.village_id] || (v[x.village_id] = { id: x.village_id, nom: x.village_nom || 'Village', cluster: x.cluster_code || '', lat: null, lng: null, n: 0, sansAccord: 0, sansPoint: 0 });
    o.n++; if (x.consentement_gps !== true) o.sansAccord++; if (x.latitude == null) o.sansPoint++;
    if (o.lat == null && x.village_latitude != null) { o.lat = Number(x.village_latitude); o.lng = Number(x.village_longitude); }
  });
  return Object.keys(v).map(function (k) { return v[k]; }).sort(function (a, b) { return (a.cluster + a.nom).localeCompare(b.cluster + b.nom); });
}
function mission() {
  if (!peutSaisir()) { peindre(tete('Préparer ma mission', '', lien('Retour', 'parcelles', 'secondary')) + avis('erreur', 'Réservé aux agents qui cartographient (Chef d\'Unité, assistant, Branch Manager).')); return Promise.resolve(); }
  peindre(tete('Préparer ma mission', '') + '<div class="ops-empty">Chargement…</div>');
  return Promise.all([parametres(), chargerListe(), L.cache.lire('mission')]).then(function (r) {
    var villages = villagesListe(r[1]), prec = r[2] || {}, choisis = prec.villages || [];
    var h = tete('Préparer ma mission', 'Au bureau, avec du réseau : un seul bouton pour partir sans réseau.', lien('Retour', 'parcelles', 'secondary')) +
      (enLigne() ? '' : avis('alerte', '<b>Pas de réseau.</b> La préparation se fait avec une connexion. Le dernier contrôle enregistré reste affiché ci-dessous.')) +
      '<section class="card"><div class="card-head"><div><h2>1. Villages de la sortie</h2></div></div>' +
      (villages.length ? '<div class="pc-mission-villages">' + villages.map(function (v) {
        return '<label class="pc-case"><input type="checkbox" name="pcMissionV" value="' + esc(v.id) + '"' + (choisis.indexOf(v.id) >= 0 ? ' checked' : '') + '> <b>' + esc(v.nom) + '</b> <small>' + esc(v.cluster || 'sans cluster') + ' · ' + v.n + ' parcelle(s)</small></label>';
      }).join('') + '</div>' : '<div class="ops-empty">Aucune parcelle dans votre périmètre.</div>') + '</section>' +
      '<div class="pc-actions pc-actions-fin">' + bouton('PRÉPARER MA MISSION', 'mission-preparer', 'pc-cmd-principal pc-capture', enLigne() && villages.length ? '' : ' disabled') + '</div>' +
      '<div id="pcMissionEtapes"></div><div id="pcMissionControle">' + (prec.controle ? controleHtml(prec) : '') + '</div>';
    peindre(h);
  });
}
function controleHtml(m) {
  var c = m.controle || [], ok = c.every(function (x) { return x.ok !== false; });
  return '<section class="card"><div class="card-head"><div><h2>2. Contrôle avant départ</h2></div></div>' +
    avis(ok ? 'ok' : 'alerte', ok ? '<b>Téléphone prêt pour la mission</b> (préparé le ' + esc(heureFr(m.le)) + ').' : '<b>À compléter avant de partir</b> (contrôle du ' + esc(heureFr(m.le)) + ').') +
    '<ul class="pc-controle">' + c.map(function (x) { return '<li class="' + (x.ok === false ? 'ko' : x.ok === null ? 'info' : 'ok') + '">' + (x.ok === false ? '✗ ' : x.ok === null ? '• ' : '✓ ') + esc(x.texte) + '</li>'; }).join('') + '</ul></section>';
}
function preparerMission(b) {
  var ids = Array.prototype.map.call(document.querySelectorAll('input[name=pcMissionV]:checked'), function (i) { return i.value; });
  var zone = document.getElementById('pcMissionEtapes');
  function etape(t, ton) { if (zone) zone.insertAdjacentHTML('beforeend', avis(ton || 'info', esc(t))); }
  if (!ids.length) { if (zone) zone.innerHTML = avis('erreur', 'Cochez au moins un village.'); return; }
  if (!enLigne()) { if (zone) zone.innerHTML = avis('erreur', 'Pas de réseau : la préparation se fait avec une connexion.'); return; }
  b.disabled = true; if (zone) zone.innerHTML = '';
  var res = { le: new Date().toISOString(), villages: ids, controle: [] }, M = global.ANAGROCI_CARTES_HORS_LIGNE, O = global.ANAGROCI_OBS_LOCAL;
  function ctl(ok, texte) { res.controle.push({ ok: ok, texte: texte }); }
  etape('Envoi des données qui attendent sur ce téléphone…');
  return synchroniser(true).catch(function () { return null; }).then(function () {
    return O && O.synchroniser ? client().then(function (c) { return c ? O.synchroniser(c) : null; }).catch(function () { return null; }) : null;
  }).then(function () {
    etape('Chargement des champs et des réglages…');
    etat.params = null;
    return Promise.all([parametres(), chargerListe(true)]);
  }).then(function (r) {
    var vs = villagesListe(r[1]).filter(function (v) { return ids.indexOf(v.id) >= 0; }), n = 0, sa = 0, sp = 0;
    vs.forEach(function (v) { n += v.n; sa += v.sansAccord; sp += v.sansPoint; });
    ctl(true, n + ' parcelle(s) enregistrée(s) sur le téléphone pour ' + vs.length + ' village(s).');
    ctl(null, sa ? sa + ' parcelle(s) sans accord GPS connu : sur place, cochez « Accord recueilli » si le producteur a donné son accord.' : 'Accord GPS connu pour toutes les parcelles.');
    ctl(null, sp + ' parcelle(s) encore sans point GPS.');
    var vide = vs.filter(function (v) { return !actif('localisation', v.cluster); });
    if (vide.length) ctl(false, 'Cartographie non activée pour : ' + vide.map(function (v) { return v.nom + ' (' + (v.cluster || 'sans cluster') + ')'; }).join(', ') + '.');
    etape('Préparation de l\'Observatoire…');
    var camp = global.ANAGROCI_CAMPAIGN && global.ANAGROCI_CAMPAIGN.id && global.ANAGROCI_CAMPAIGN.id();
    var obs = O && O.preparer && camp ? client().then(function (c) { return O.preparer(c, camp); }).then(function (x) { ctl(true, 'Observatoire prêt : ' + (x && x.champs != null ? x.champs : 0) + ' champ(s) suivi(s).'); })
      .catch(function (e) { ctl(false, 'Observatoire non préparé : ' + (e && e.message || 'erreur') + '.'); }) : Promise.resolve(ctl(null, 'Observatoire : aucune campagne ouverte sur ce téléphone.'));
    return obs.then(function () { return cartesMission(vs, M, etape, ctl); });
  }).then(function () {
    return L.file.toutes().then(function (l) {
      var att = l.filter(function (o) { return o.etat === 'ATTENTE' || o.etat === 'ENVOI'; }).length, pb = l.filter(function (o) { return o.etat === 'CONFLIT' || o.etat === 'REJETE'; }).length;
      ctl(att ? false : true, att ? att + ' envoi(s) encore en attente : réessayez la préparation avec un meilleur réseau.' : 'Aucun envoi en attente.');
      if (pb) ctl(false, pb + ' envoi(s) refusé(s) ou en conflit à régler (voir le journal).');
    });
  }).then(function () {
    var perm = navigator.permissions && navigator.permissions.query ? navigator.permissions.query({ name: 'geolocation' }).then(function (q) { return q.state; }).catch(function () { return null; }) : Promise.resolve(null);
    var esp = navigator.storage && navigator.storage.estimate ? navigator.storage.estimate().catch(function () { return null; }) : Promise.resolve(null);
    return Promise.all([perm, esp]).then(function (r) {
      if (r[0] === 'denied') ctl(false, 'Localisation refusée pour FBMS : autorisez-la dans les réglages du téléphone.');
      else ctl(r[0] === 'granted' ? true : null, r[0] === 'granted' ? 'Localisation autorisée.' : 'Localisation : le téléphone demandera l\'autorisation au premier usage.');
      if (r[1] && r[1].quota) { var libre = (r[1].quota - (r[1].usage || 0)) / (1024 * 1024); ctl(libre > 50, 'Espace libre pour FBMS : ' + Math.round(libre) + ' Mo' + (libre > 50 ? '.' : ' : libérez de la place sur le téléphone.')); }
      var moi = L.compte(); ctl(!!moi && moi !== 'inconnu', moi && moi !== 'inconnu' ? 'Session ouverte sur ce téléphone.' : 'Session absente : reconnectez-vous avant de partir.');
    });
  }).then(function () {
    return L.cache.ecrire('mission', res);
  }).then(function () {
    if (zone) zone.innerHTML = '';
    var c = document.getElementById('pcMissionControle'); if (c) c.innerHTML = controleHtml(res);
    b.disabled = false;
  }).catch(function (e) { b.disabled = false; etape('Préparation interrompue : ' + (e && e.message || 'erreur') + '. Réessayez avec un meilleur réseau.', 'erreur'); });
}
function cartesMission(vs, M, etape, ctl) {
  if (!M || !M.catalogue) { ctl(false, 'Gestionnaire de cartes non chargé : rouvrez FBMS après sa mise à jour.'); return Promise.resolve(); }
  etape('Recherche des cartes satellite gratuites pour ces villages…');
  function dedans(b, v) { return v.lat != null && b && v.lng >= b[0] && v.lng <= b[2] && v.lat >= b[1] && v.lat <= b[3]; }
  return M.catalogue(true).then(function (cat) {
    var zones = cat.zones || [], aFaire = {}, sans = [];
    vs.forEach(function (v) { var z = zones.filter(function (x) { return dedans(x.bounds, v); }); if (z.length) z.forEach(function (x) { aFaire[x.id] = x; }); else sans.push(v.nom); });
    return M.liste().then(function (l) {
      var dispo = {}; l.forEach(function (p) { if (p.actif && p.etat === 'DISPONIBLE') dispo[p.id] = true; });
      var ids = Object.keys(aFaire).filter(function (id) { return !dispo[id]; });
      return ids.reduce(function (pr, id) {
        return pr.then(function () {
          etape('Téléchargement de la carte « ' + aFaire[id].name + ' »…');
          return M.telecharger(id).then(function () { dispo[id] = true; }).catch(function (e) { ctl(false, 'Carte « ' + aFaire[id].name + ' » non téléchargée : ' + (e && e.message || 'erreur') + '.'); });
        });
      }, Promise.resolve()).then(function () {
        var ok = Object.keys(aFaire).filter(function (id) { return dispo[id]; });
        if (ok.length) ctl(true, ok.length + ' carte(s) satellite sur le téléphone pour ces villages.');
        if (sans.length) ctl(null, 'Pas encore de carte satellite pour : ' + sans.join(', ') + '. Le tracé reste possible au GPS (marcher le contour) ; le bureau peut préparer ces cartes.');
      });
    });
  }).catch(function (e) { ctl(false, 'Catalogue des cartes indisponible : ' + (e && e.message || 'erreur') + '.'); });
}

/* ------------------------------------------------------------------ 5. validation (Branch Manager ou son suppléant désigné) */
function validation() { return parametres().then(validationSuite); }
function validationSuite() {
  if (!peutValiderContours()) { peindre(tete('À valider', '', lien('Retour', 'parcelles', 'secondary')) + avis('erreur', 'La validation des contours est réservée au Branch Manager et à son suppléant désigné.')); return Promise.resolve(); }
  peindre(tete('Contours à valider', '') + '<div class="ops-empty">Chargement…</div>');
  return Promise.all([lire('plot_map_geometries_v', 'id,plot_id,cluster_code,zone_code,version_no,method,area_m2,boundary_confidence,producer_confirmation,auteur_nom,created_by,created_by_role,created_at,row_version', function (r) { return r.eq('status', 'SOUMIS').order('created_at'); }),
    lire('farmer_plot_anomalies', 'geometry_id,type,bloquante', function (r) { return r.eq('statut', 'OUVERTE'); }), chargerListe()]).then(function (r) {
    var anos = {}, parc = {};
    r[1].forEach(function (a) { (anos[a.geometry_id] = anos[a.geometry_id] || []).push(a); });
    r[2].forEach(function (x) { parc[x.plot_id] = x; });
    var p = profil();
    var moi = moiId();
    peindre(tete('Contours à valider', (classe() === 'ABM' ? 'Suppléant du Branch Manager · mêmes droits de validation' : 'Branch Manager · tout contour soumis arrive ici') + ' · ' + r[0].length + ' en attente', lien('Retour', 'parcelles', 'secondary')) +
      (etat.message ? avis('ok', esc(etat.message)) : '') +
      (r[0].length ? '<div class="pc-liste">' + r[0].map(function (g) {
        var x = parc[g.plot_id] || {}, a = anos[g.id] || [], bl = a.filter(function (z) { return z.bloquante; }).length;
        return '<a class="pc-ligne" href="#parcelles/valider/' + esc(g.id) + '"><div><b class="mono">' + esc(x.producteur_code || '') + '</b> · ' + esc(x.local_name || 'Parcelle') + '<small>' + esc(x.village_nom || '') + ' · ' + esc(g.cluster_code) + ' · v' + g.version_no + ' · ' + esc(C.METHODES[g.method]) + ' · par ' + esc(g.auteur_nom || '') + ' le ' + heureFr(g.created_at) + (String(g.created_by) === moi ? ' · <b>votre tracé : validé par l\'autre validateur</b>' : '') + '</small></div>' +
          '<div class="pc-ligne-d"><b>' + ha(g.area_m2) + '</b>' + (bl ? '<span class="pc-badge pc-st-a_corriger">' + bl + ' anomalie(s) bloquante(s)</span>' : a.length ? '<span class="pc-badge pc-st-soumis">' + a.length + ' signalement(s)</span>' : '') + '</div></a>';
      }).join('') + '</div>' : '<div class="ops-empty">Aucun contour en attente de validation.</div>'));
    etat.message = null;
  }).catch(function (e) { peindre(tete('Contours à valider', '') + avis('erreur', esc(e.message))); });
}
function valider(gid) {
  peindre(tete('Vérifier un contour', '') + '<div class="ops-empty">Chargement…</div>');
  return lire('plot_map_geometries_v', '*', function (r) { return r.eq('id', gid); }).then(function (l) {
    var g = l[0]; if (!g) throw new Error('Contour introuvable ou hors de votre zone.');
    var autorisation = classe() === 'BM' && String(g.created_by) === moiId()
      ? rpc('plot_map_peut_valider_son_trace', {}).catch(function () { return false; })
      : Promise.resolve(false);
    return Promise.all([g, parcelle(g.plot_id), lire('farmer_plot_anomalies', '*', function (r) { return r.eq('geometry_id', gid); }), parametres(), autorisation]);
  }).then(function (r) {
    var g = r[0], x = r[1] || {}, anos = r[2], ouvertes = anos.filter(function (a) { return a.statut === 'OUVERTE'; }), bloq = ouvertes.filter(function (a) { return a.bloquante; });
    var ecart = C.ecartDeclare(g.area_m2, x.declared_area, x.area_unit), monTrace = String(g.created_by) === moiId();
    var ids = ouvertes.map(function (a) { return a.other_geometry_id; }).filter(Boolean);
    var h = tete('Vérifier un contour', (x.producteur_code || '') + ' · ' + (x.local_name || '') + ' · ' + (x.village_nom || '') + ' · ' + g.cluster_code, lien('Retour', 'parcelles/validation', 'secondary')) +
      '<div class="pc-grille"><div>' +
      '<div class="pc-superficies"><div><span>Superficie du contour (serveur)</span><b>' + ha(g.area_m2) + '</b><small>' + C.metres(g.area_m2) + ' m² · périmètre ' + C.metres(g.perimeter_m) + ' m · ' + g.vertex_count + ' sommets</small></div>' +
      '<div><span>Superficie déclarée</span><b>' + (x.declared_area != null ? String(x.declared_area).replace('.', ',') + ' ha' : '—') + '</b>' + (ecart != null ? '<small>Écart ' + (ecart > 0 ? '+' : '') + String(ecart).replace('.', ',') + ' %</small>' : '') + '</div>' +
      '<div><span>Méthode</span><b>' + esc(C.METHODES[g.method]) + '</b><small>' + esc(C.CONFIANCE[g.boundary_confidence]) + '</small></div>' +
      '<div><span>Producteur</span><b>' + esc({ NON_DEMANDEE: 'Confirmation non demandée', CONFIRMEE_SUR_PLACE: 'A confirmé sur place', CONTESTEE: 'Conteste les limites', PRODUCTEUR_ABSENT: 'Absent' }[g.producer_confirmation] || '') + '</b>' + (g.producer_confirmation_note ? '<small>' + esc(g.producer_confirmation_note) + '</small>' : '') + '</div></div>' +
      '<p class="pc-note">Auteur : ' + esc(g.auteur_nom || '—') + ' (' + esc(g.created_by_role || '') + ') · ' + heureFr(g.created_at) + (g.preverifie_par_nom ? ' · pré-vérifié par ' + esc(g.preverifie_par_nom) + (g.preverification_note ? ' : ' + esc(g.preverification_note) : '') : '') +
      (g.imagery_source ? ' · fond : ' + esc(g.imagery_source) : '') + (g.gps_accuracy_max_m ? ' · précision GPS max ' + Math.round(g.gps_accuracy_max_m) + ' m' : '') + (g.notes ? ' · ' + esc(g.notes) : '') + '</p>' +
      (anos.length ? '<section class="card"><div class="card-head"><div><h2>Anomalies</h2></div></div>' + anos.map(function (a) {
        return '<div class="pc-ano"><div>' + (a.statut === 'OUVERTE' ? '<span class="pc-badge ' + (a.bloquante ? 'pc-st-a_corriger">Bloquante' : 'pc-st-soumis">À examiner') + '</span>' : '<span class="pc-badge pc-st-valide">Traitée</span>') + ' ' + esc(libAnomalie(a)) + '</div>' +
          (a.statut === 'OUVERTE' ? '<div class="pc-ano-form"><select data-ano="' + esc(a.id) + '">' + optionsClassement(a.type) + '</select><input type="text" placeholder="Justification (obligatoire)" data-ano-j="' + esc(a.id) + '" maxlength="300">' + bouton('Enregistrer le classement', 'classer', 'secondary pc-mini', ' data-v="' + esc(a.id) + '"') + '</div>'
            : '<small>' + esc(a.classification || '') + ' : ' + esc(a.justification || '') + '</small>') + '</div>';
      }).join('') + '</section>' : '') +
      (!peutValiderContours() ? avis('info', 'La décision revient au Branch Manager ou à son suppléant désigné.') :
      (monTrace && r[4] !== true) ? '<section class="card pc-decision"><div class="card-head"><div><h2>Décision</h2></div></div>' + avis('info', 'Vous avez tracé ce contour : il est validé par l\'autre validateur (Branch Manager ou suppléant).') + '</section>' :
      '<section class="card pc-decision"><div class="card-head"><div><h2>Décision</h2></div></div>' +
      (bloq.length ? avis('alerte', 'Validation impossible tant que les anomalies bloquantes ne sont pas classées.') : '') +
      '<label class="pc-champ"><span>Commentaire (obligatoire pour une correction)</span><textarea id="pcComment" rows="3" maxlength="500"></textarea></label>' +
      '<div class="pc-actions">' + bouton('Valider le contour', 'decider', '', (bloq.length ? ' disabled' : '') + ' data-v="VALIDER"') + (monTrace ? '' : bouton('Demander une correction', 'decider', 'secondary', ' data-v="A_CORRIGER"')) + '</div>' +
      '<p class="pc-note">Valider confirme le contour pour le suivi AFLP : ce n\'est pas une certification topographique.</p></section>') +
      '</div><div id="pcCarteVal" class="pc-carte pc-carte-mini" aria-label="Carte du contour et des parcelles voisines"></div></div>';
    peindre(h);
    ed = { validation: g };
    var el = document.getElementById('pcCarteVal');
    if (el && global.L) {
      var m = global.L.map(el); carte = m;
      var p = global.L.geoJSON(g.geojson, { style: { color: '#053B23', weight: 2, fillColor: '#8DC556', fillOpacity: 0.35 } });
      m.fitBounds(p.getBounds().pad(0.4), { maxZoom: 18 }); p.addTo(m);   // vue d'abord, contour ensuite
      fondConsultation(m, el);
      if (ids.length) lire('plot_map_geometries_v', 'id,geojson', function (r) { return r.in('id', ids); }).then(function (v) { v.forEach(function (o) { global.L.geoJSON(o.geojson, { style: { color: '#B45309', weight: 2, dashArray: '5 4', fillColor: '#EE9E00', fillOpacity: 0.25 } }).addTo(m); }); }).catch(function () {});
      setTimeout(function () { if (carte === m && document.documentElement.contains(el)) m.invalidateSize(); }, 150);
    }
  }).catch(function (e) { peindre(tete('Vérifier un contour', '', lien('Retour', 'parcelles/validation', 'secondary')) + avis('erreur', esc(e.message))); });
}
function optionsClassement(t) {
  var o = { CHEVAUCHEMENT: [['LIMITE_PARTAGEE', 'Limite partagée'], ['LEGITIME_FAMILIAL', 'Exploitation familiale'], ['SUPERPOSITION_DECLAREE', 'Superposition déclarée'], ['ERREUR_TRACE', 'Erreur de tracé (renvoi en correction)']],
    CONFLIT_VERSION: [['CONFLIT_TRAITE', 'Conflit examiné : je valide un tracé et renvoie l\'autre']], ECART_SUPERFICIE: [['ECART_CONFIRME', 'Écart confirmé (déclaration inexacte)'], ['ECART_A_CORRIGER', 'Tracé à corriger']],
    PRECISION_GPS: [['PRECISION_ACCEPTEE', 'Précision acceptable pour ce champ'], ['ERREUR_TRACE', 'Mesure à refaire']] }[t] || [];
  return '<option value="">Classer…</option>' + o.map(function (z) { return '<option value="' + z[0] + '">' + esc(z[1]) + '</option>'; }).join('');
}

/* ------------------------------------------------------------------ 6. pilotage (carte des parcelles) */
function pilotage() {
  if (!peutPiloter()) { peindre(tete('Carte des parcelles', '') + avis('erreur', 'Réservé au Branch Manager, à son assistant et aux Chefs de Zone.')); return Promise.resolve(); }
  var f = etat.filtresPilotage || (etat.filtresPilotage = {});
  peindre(tete('Carte des parcelles', 'Pilotage de la cartographie') + '<div class="ops-empty">Calcul des indicateurs…</div>');
  return parametres().then(function () { return rpc('plot_map_tableau', { p: Object.assign({ detail: 'oui' }, f) }); }).then(function (t) {
    etat.tableau = t;
    function k(lib, val, note) { return '<div class="kpi"><span>' + esc(lib) + '</span><b>' + (val == null ? '—' : esc(val)) + '</b>' + (note ? '<small>' + esc(note) + '</small>' : '') + '</div>'; }
    var clusters = (t.par_cluster || []).map(function (c) { return c.cluster_code; });
    var h = tete('Carte des parcelles', 'Périmètre : ' + (t.perimetre === 'TOUTES_ZONES' ? 'toutes les zones' : t.perimetre) + ' · calculé le ' + heureFr(t.genere_le), lien('Retour', 'parcelles', 'secondary')) +
      '<form class="pc-filtres" id="pcFiltresPil"><label class="pc-champ"><span>Cluster</span><select name="cluster"><option value="">Tous</option>' + ['BEOUMI', 'BOTRO', 'BROBO', 'DIABO', 'DJEBONOUA', 'SAKASSOU'].map(function (c) { return '<option' + (f.cluster === c ? ' selected' : '') + '>' + c + '</option>'; }).join('') + '</select></label>' +
      '<label class="pc-champ"><span>Statut</span><select name="statut"><option value="">Tous</option>' + ['NON_LOCALISEE', 'LOCALISEE', 'SOUMIS', 'A_CORRIGER', 'VALIDE'].map(function (s) { return '<option value="' + s + '"' + (f.statut === s ? ' selected' : '') + '>' + esc(C.STATUTS[s]) + '</option>'; }).join('') + '</select></label>' +
      '<label class="pc-champ"><span>Code producteur</span><input name="producteur" value="' + esc(f.producteur || '') + '"></label>' +
      '<label class="pc-champ"><span>Contours du</span><input type="date" name="du" value="' + esc(f.du || '') + '"></label><label class="pc-champ"><span>au</span><input type="date" name="au" value="' + esc(f.au || '') + '"></label>' +
      '<div class="pc-actions">' + bouton('Appliquer', 'filtrer-pilotage', 'secondary') + '</div></form>' +
      '<div class="kpi-grid pc-kpi">' +
      k('Producteurs avec un champ localisé', t.producteurs_localises + ' / ' + t.producteurs) + k('Parcelles localisées', t.parcelles_localisees + ' / ' + t.parcelles, t.parcelles_non_localisees + ' non localisée(s)') +
      k('Parcelles avec contour', t.parcelles_avec_contour) + k('Soumises', t.parcelles_soumises) + k('Validées', t.parcelles_validees) + k('À corriger', t.parcelles_a_corriger) +
      k('Superficie déclarée', t.superficie_declaree_ha == null ? null : haDirect(t.superficie_declaree_ha), 'Déclarations des producteurs') +
      k('Superficie cartographiée', t.superficie_cartographiee_ha == null ? null : haDirect(t.superficie_cartographiee_ha), 'Dernier contour de chaque parcelle') +
      k('Superficie validée (somme)', t.superficie_validee_somme_ha == null ? null : haDirect(t.superficie_validee_somme_ha), 'Somme des contours validés') +
      k('Emprise unique validée', t.emprise_unique_validee_ha == null ? null : haDirect(t.emprise_unique_validee_ha), 'Sans double comptage géographique') +
      k('Chevauchements ouverts', t.chevauchements_ouverts, t.chevauchements_ouverts_ha == null ? '' : String(t.chevauchements_ouverts_ha).replace('.', ',') + ' ha concernés') +
      k('Anomalies ouvertes', Object.keys(t.anomalies_ouvertes || {}).reduce(function (s, x) { return s + t.anomalies_ouvertes[x]; }, 0)) + '</div>' +
      '<p class="pc-note">Superficies cartographiques : estimations pour le suivi AFLP, non cadastrales. Aucune production ni aucun rendement n\'est déduit de la superficie.</p>' +
      '<section class="card"><div class="card-head"><div><h2>Évolution par cluster</h2></div><div class="pc-actions">' + bouton('Export Excel (CSV)', 'export-csv', 'secondary pc-mini') + bouton('Export GeoJSON (contours validés)', 'export-geojson', 'secondary pc-mini') + '</div></div>' +
      '<div class="table-wrap"><table><thead><tr><th>Cluster</th><th>Parcelles</th><th>Localisées</th><th>Avec contour</th><th>Soumises</th><th>Validées</th><th>À corriger</th><th>Déclarée</th><th>Cartographiée</th><th>Validée</th></tr></thead><tbody>' +
      (t.par_cluster || []).map(function (c) { return '<tr><td><b>' + esc(c.cluster_code || 'Sans cluster') + '</b></td><td>' + c.parcelles + '</td><td>' + c.localisees + '</td><td>' + c.avec_contour + '</td><td>' + c.soumises + '</td><td>' + c.validees + '</td><td>' + c.a_corriger + '</td><td>' + haDirect(c.declaree_ha) + '</td><td>' + haDirect(c.cartographiee_ha) + '</td><td>' + haDirect(c.validee_ha) + '</td></tr>'; }).join('') +
      '</tbody></table></div></section>' +
      '<section class="card"><div class="card-head"><div><h2>Travail par agent</h2></div></div><div class="table-wrap"><table><thead><tr><th>Agent</th><th>Rôle</th><th>Contours</th><th>Soumis</th><th>Validés</th><th>À corriger</th></tr></thead><tbody>' +
      ((t.par_agent || []).length ? t.par_agent.map(function (a) { return '<tr><td>' + esc(a.agent) + '</td><td>' + esc(a.role || '') + '</td><td>' + a.contours + '</td><td>' + a.soumis + '</td><td>' + a.valides + '</td><td>' + a.a_corriger + '</td></tr>'; }).join('') : '<tr><td colspan="6">Aucun contour sur la période.</td></tr>') +
      '</tbody></table></div></section>' + panneauActivation();
    peindre(h);
    remplirSuppleants();
  }).catch(function (e) { peindre(tete('Carte des parcelles', '', lien('Retour', 'parcelles', 'secondary')) + avis('erreur', esc(e.message))); });
}
/* Activation progressive (indicateurs de fonctionnalité) : Branch Manager uniquement, contrôlé par le serveur
   (plot_map_parametre_definir). Couper = décocher : les contours reçus restent, le registre n'est pas touché. */
function panneauActivation() {
  if (classe() !== 'BM') return '';
  var a = (etat.params || {}).activation || {}, pil = a.clusters_pilotes || [], im = (etat.params || {}).imagerie || {}, f = im.fournisseur || 'aucun';
  function opt(v, l) { return '<option value="' + v + '"' + (f === v ? ' selected' : '') + '>' + l + '</option>'; }
  return '<section class="card pc-decision" id="pcActivation"><div class="card-head"><div><h2>Activation (Branch Manager)</h2></div></div>' +
    '<label class="pc-case"><input type="checkbox" id="pcActLoc"' + (a.localisation ? ' checked' : '') + '> Localiser mon champ</label>' +
    '<label class="pc-case"><input type="checkbox" id="pcActCont"' + (a.contours ? ' checked' : '') + '> Tracé des contours</label>' +
    '<fieldset class="pc-choix"><legend>Clusters pilotes (les deux fonctions ne s\'ouvrent que dans ces clusters)</legend>' + ['BEOUMI', 'BOTRO', 'BROBO', 'DIABO', 'DJEBONOUA', 'SAKASSOU'].map(function (c) {
      return '<label class="pc-puce' + (pil.indexOf(c) >= 0 ? ' actif' : '') + '"><input type="checkbox" name="pcActCl" value="' + c + '"' + (pil.indexOf(c) >= 0 ? ' checked' : '') + '> ' + c + '</label>'; }).join('') + '</fieldset>' +
    '<div class="pc-actions">' + bouton('Enregistrer l\'activation', 'activer') + '</div>' +
    '<h3>Validation des contours</h3>' +
    '<p class="pc-note">Tout contour soumis arrive directement chez vous. Votre suppléant, un Assistant Branch Manager, a exactement les mêmes droits de validation. Un contour que vous tracez vous-même est validé par lui.</p>' +
    '<label class="pc-champ"><span>Suppléant pour la validation</span><select id="pcSuppleant"><option value="">Chargement…</option></select></label>' +
    '<div class="pc-actions">' + bouton('Enregistrer le suppléant', 'suppleant') + '</div>' +
    '<h3>Image satellite</h3>' +
    '<label class="pc-champ"><span>Fournisseur</span><select id="pcImF">' + opt('aucun', 'Aucune image') + opt('esri', 'Esri World Imagery (ArcGIS Location Platform)') + opt('tms', 'Orthophoto sous licence (adresse TMS)') + opt('osm', 'Plan OpenStreetMap (pas une image)') + '</select></label>' +
    '<label class="pc-champ"><span>Clé d\'API Esri (portée « basemaps », restreinte au site FBMS)</span><input id="pcImCle" type="password" autocomplete="off" placeholder="' + (im.cle ? 'Clé enregistrée (…' + esc(String(im.cle).slice(-4)) + ') : laisser vide pour la garder' : 'AAPT…') + '"></label>' +
    '<label class="pc-champ"><span>Orthophoto : adresse https avec {z}/{x}/{y}</span><input id="pcImUrl" type="url" value="' + esc(im.url || '') + '"></label>' +
    '<label class="pc-champ"><span>Orthophoto : attribution et licence</span><input id="pcImAttr" type="text" value="' + esc(im.attribution || '') + '" placeholder="Attribution"><input id="pcImLic" type="text" value="' + esc(im.licence || '') + '" placeholder="Licence (ex. droits ANAGROCI, CC BY 4.0)"></label>' +
    '<label class="pc-case"><input type="checkbox" id="pcImLicOk"' + (im.licence_confirmee ? ' checked' : '') + '> Je confirme qu\'ANAGROCI dispose des droits d\'utilisation de cette image, y compris le tracé des limites (conditions du fournisseur acceptées).</label>' +
    '<div class="pc-actions">' + bouton('Enregistrer l\'image satellite', 'imagerie') + '</div>' +
    '<p class="pc-note">Actuellement : ' + esc(f === 'aucun' ? 'aucune image' : f) + (im.licence_confirmee ? ' (licence confirmée)' : '') + '. Ces fonds en ligne ne sont pas téléchargés. Les paquets autorisés sont préparés séparément dans « Cartes hors ligne ». Commencez par un seul cluster.</p></section>';
}
/* Liste des Assistant Branch Managers actifs (lecture réservée au Branch Manager par les règles du serveur). */
function remplirSuppleants() {
  var sel = document.getElementById('pcSuppleant'); if (!sel) return;
  var actuel = suppleants()[0] || '';
  lire('profils', 'user_id,nom,role,actif', function (r) { return r.eq('role', 'Assistant Branch Manager').eq('actif', true).order('nom'); }).then(function (l) {
    var s2 = document.getElementById('pcSuppleant'); if (!s2) return;
    s2.innerHTML = '<option value="">Aucun suppléant</option>' + l.map(function (u) { return '<option value="' + esc(u.user_id) + '"' + (String(u.user_id) === actuel ? ' selected' : '') + '>' + esc(u.nom || 'Assistant Branch Manager') + '</option>'; }).join('');
  }).catch(function () { var s2 = document.getElementById('pcSuppleant'); if (s2) s2.innerHTML = '<option value="">Liste indisponible (connexion nécessaire)</option>'; });
}
function telecharger(nom, contenu, type) {
  var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([contenu], { type: type })); a.download = nom;
  document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
function exporterCsv() {
  var t = etat.tableau || {}, d = new Date().toISOString().slice(0, 10);
  telecharger('FBMS_Parcelles_' + d + '.csv', C.csv(t.parcelles_detail || [], [['plot_code', 'Code parcelle'], ['producteur_code', 'Code producteur'], ['village', 'Village'], ['cluster', 'Cluster'], ['parcelle', 'Parcelle'],
    ['statut', 'Statut'], ['declaree_ha', 'Superficie déclarée (ha)'], ['cartographiee_ha', 'Superficie cartographiée (ha)'], ['methode', 'Méthode'], ['confiance', 'Visibilité des limites'], ['validee_ha', 'Superficie validée (ha)'], ['anomalies', 'Anomalies ouvertes']]), 'text/csv;charset=utf-8');
}
function exporterGeojson() {
  return lire('plot_map_geometries_v', 'id,plot_id,cluster_code,version_no,method,area_m2,perimeter_m,boundary_confidence,decided_at,geojson', function (r) { return r.eq('status', 'VALIDE'); }).then(function (l) {
    var parc = {}; (etat.liste || []).forEach(function (x) { parc[x.plot_id] = x; });
    var fc = { type: 'FeatureCollection', name: 'FBMS_contours_valides', features: l.map(function (g) {
      var x = parc[g.plot_id] || {};
      return { type: 'Feature', geometry: g.geojson, properties: { plot_code: x.plot_code || null, producteur_code: x.producteur_code || null, cluster: g.cluster_code, version: g.version_no, methode: g.method, superficie_ha: Math.round(g.area_m2) / 10000, perimetre_m: Math.round(g.perimeter_m), visibilite_limites: g.boundary_confidence, valide_le: g.decided_at, avertissement: 'Superficie cartographique non cadastrale' } };
    }) };
    telecharger('FBMS_Contours_valides_' + new Date().toISOString().slice(0, 10) + '.geojson', JSON.stringify(fc), 'application/geo+json');
  });
}

/* ------------------------------------------------------------------ 7. journal */
function journalVue() {
  return Promise.all([L.file.toutes(), L.journal.derniers(60), barreSync()]).then(function (r) {
    peindre(tete('Journal de la cartographie', 'Opérations de ce compte sur ce téléphone', lien('Retour', 'parcelles', 'secondary')) + r[2] +
      '<section class="card"><div class="card-head"><div><h2>File d\'envoi</h2></div></div>' + (r[0].length ? r[0].slice().reverse().map(function (o) {
        return '<div class="pc-envoi">' + badgeEtat(o.etat) + ' <span>' + esc(o.resume) + ' · créé ' + heureFr(o.cree_le) + (o.recu_le ? ' · reçu ' + heureFr(o.recu_le) : '') + '</span>' + (o.message ? '<small>' + esc(o.message) + '</small>' : '') +
          (o.etat === 'REJETE' && o.code === 'TECHNIQUE' ? bouton('Réessayer', 'reessayer', 'secondary pc-mini', ' data-v="' + esc(o.idempotency_key) + '"') : '') + '</div>';
      }).join('') : '<div class="ops-empty">Aucune opération.</div>') + '</section>' +
      '<section class="card"><div class="card-head"><div><h2>Événements</h2></div></div>' + (r[1].length ? r[1].map(function (j) { return '<div class="pc-envoi"><span>' + heureFr(j.le) + ' · ' + esc(j.message) + '</span>' + (j.detail ? '<small>' + esc(j.detail) + '</small>' : '') + '</div>'; }).join('') : '<div class="ops-empty">Aucun événement.</div>') + '</section>');
  });
}

/* ------------------------------------------------------------------ routage et actions */
function nettoyerCarte() { if (carte) { try { carte.remove(); } catch (e) {} carte = null; } if (gpsVeille != null) { try { navigator.geolocation.clearWatch(gpsVeille); } catch (e) {} gpsVeille = null; } }
global.addEventListener('hashchange', function () { if (!/^#parcelles(\/|$)/.test(location.hash || '')) nettoyerCarte(); });
/* Lien direct ou rechargement sur #parcelles : la rubrique peut s'afficher avant la fin de l'authentification.
   On réaffiche dès que le profil est prêt (constaté en production le 20/11/2026 : écran bloqué sur « Chargement de votre profil »). */
var attenteProfil = null;
function attendreProfil() {
  if (attenteProfil) return;
  var debut = Date.now();
  attenteProfil = setInterval(function () {
    if (global.ANAGROCI_AUTH || Date.now() - debut > 120000) { clearInterval(attenteProfil); attenteProfil = null; if (global.ANAGROCI_AUTH && /^#parcelles/.test(location.hash)) rendre(); }
  }, 500);
}
document.addEventListener('anagroci:authenticated', function () { if (/^#parcelles/.test(location.hash)) rendre(); });
function rendre() {
  nettoyerCarte();
  var p = parts();
  if (!global.ANAGROCI_AUTH) { peindre('<div class="ops-empty">Chargement de votre profil…</div>'); attendreProfil(); return Promise.resolve(); }
  if (!classe() && !(global.ANAGROCI_AUTH && global.ANAGROCI_AUTH.estBM)) { peindre(tete('Parcelles & cartographie', '') + avis('erreur', 'Cette rubrique est réservée aux équipes AFLP (Chefs d\'Unité, assistants, Chefs de Zone, Branch Manager).')); return Promise.resolve(); }
  var r;
  switch (p[1]) {
    case 'cartes-hors-ligne': r = cartesHorsLigne(); break;
    case 'mission': r = mission(); break;
    case 'p': r = fiche(p[2]); break;
    case 'parcours': case 'localiser': r = parcours(p[2]); break;
    case 'tracer': r = tracer(p[2], p[3] || 'sat'); break;
    case 'ajouter': r = ajouter(p[2], p[3]); break;
    case 'validation': r = validation(); break;
    case 'valider': r = valider(p[2]); break;
    case 'pilotage': r = pilotage(); break;
    case 'journal': r = journalVue(); break;
    default: r = accueil();
  }
  return Promise.resolve(r).catch(function (e) { console.error('[PARCELLES]', e); peindre(tete('Parcelles & cartographie', '') + avis('erreur', esc(e && e.message || 'Erreur inconnue')) + lien('Retour', 'parcelles', 'secondary')); });
}
document.addEventListener('click', function (ev) {
  var b = ev.target.closest ? ev.target.closest('[data-pc]') : null;
  if (!b || !document.getElementById('opsRouteView') || !/^#parcelles/.test(location.hash)) return;
  var a = b.getAttribute('data-pc'), v = b.getAttribute('data-v'), p = parts();
  if (b.tagName === 'BUTTON') ev.preventDefault();
  if (['ra-unit-saisir','ra-unit-verifier','ra-unit-rejeter',
    'ra-export-geojson','ra-export-kml','ra-pdf-archiver','ra-pdf-lire'].indexOf(a)>=0) {
    if (!enLigne() || !peutPiloter() || !p[2] || p[2] !== (etat.documentFiche && etat.documentFiche.x.plot_id ||
        (etat.raGeometry && etat.raGeometry.plot_id))) {
      alert('Fiche ou autorisation indisponible. Rechargez la parcelle avec une connexion active.'); return;
    }
    var unit=etat.raUnit;
    var d=etat.documentFiche;
    var engine=global.ANAGROCI_RA_LOT3;
    if (a === 'ra-unit-saisir') {
      var fid=((document.getElementById('pcRaFarmId')||{}).value||'');
      var uid=((document.getElementById('pcRaFarmUnitId')||{}).value||'');
      var src=((document.getElementById('pcRaSource')||{}).value||'');
      if (!fid || !uid || !src) { alert('Tous les identifiants et la référence du registre RA sont obligatoires.');return; }
      b.disabled=true;
      rpc('plot_map_ra_unite_saisir',{
        p_plot:p[2],p_farm_id:fid,p_farm_unit_id:uid,p_source_reference:src
      }).then(function(){return fiche(p[2]);}).catch(function(e){b.disabled=false;alert('Saisie RA refusée : '+e.message);});
      return;
    }
    if (a==='ra-unit-verifier' || a==='ra-unit-rejeter') {
      if (!peutValider() || !unit || unit.status!=='A_VERIFIER') {
        alert('Contrôle indépendant indisponible.');return;
      }
      var comment=((document.getElementById('pcRaUnitComment')||{}).value||'').trim();
      if(comment.length<12){alert('Référence de rapprochement obligatoire (12 caractères minimum).');return;}
      b.disabled=true;
      rpc('plot_map_ra_unite_verifier',{
        p_plot:p[2],p_decision:a==='ra-unit-verifier'?'VERIFIER':'REJETER',p_commentaire:comment
      }).then(function(){return fiche(p[2]);}).catch(function(e){b.disabled=false;alert('Vérification RA refusée : '+e.message);});
      return;
    }
    if (a==='ra-pdf-lire') {
      var item=(etat.raDocuments||[]).find(function(q){return q.id===v;});
      if(!item || !engine){alert('Document privé indisponible.');return;}
      b.disabled=true;
      client().then(function(cl){
        return engine.urlPrivee(cl,item.storage_path);
      }).then(function(url){ global.open(url,'_blank','noopener,noreferrer');b.disabled=false; })
        .catch(function(e){b.disabled=false;alert('Lecture privée refusée : '+e.message);});
      return;
    }
    if(!d || !unit || !engine || !d.x.consentement_gps
       || unit.status!=='VERIFIE' || d.geometry.status!=='VALIDE'
       || d.geometry.ra_statut_preparation!=='REVUE_DOCUMENTAIRE_RA_REQUISE') {
      alert('Dossier RA incomplet. Aucun export RA possible.');return;
    }
    if (a==='ra-export-geojson'||a==='ra-export-kml') {
      try{engine.exporter(d.x,d.geometry,unit,a==='ra-export-kml'?'kml':'geojson');}
      catch(e){alert('Export RA refusé : '+e.message);}return;
    }
    if(a==='ra-pdf-archiver'){
      b.disabled=true;
      client().then(function(cl){return engine.archive(d.x,d.geometry,unit,cl,C.uuid);})
        .then(function(){return fiche(p[2]);})
        .catch(function(e){b.disabled=false;alert('Archivage PDF non confirmé : '+e.message);});
      return;
    }
  }
  if (a === 'ra-relever' || a === 'ra-decider') {
    if (!enLigne() || !etat.raGeometry || p[2] !== etat.raGeometry.plot_id) {
      alert('Fiche ou connexion indisponible : rechargez la parcelle.'); return;
    }
    var raContext = etat.raGeometry;
    if (a === 'ra-relever') {
      if (!peutSaisir() || !navigator.geolocation) { alert('Droit terrain ou GPS indisponible.'); return; }
      b.disabled = true;
      navigator.geolocation.getCurrentPosition(function (position) {
        var gps = position.coords;
        var payload = {
          id:C.uuid(), geometry_id:raContext.geometry_id,
          latitude:gps.latitude, longitude:gps.longitude,
          accuracy_m:gps.accuracy,
          captured_at_client:new Date(position.timestamp).toISOString()
        };
        rpc('plot_map_ra_ref_ajouter', { p:payload })
          .then(function () { etat.liste = null; return fiche(raContext.plot_id); })
          .catch(function(e) { b.disabled = false; alert('Repère GPS NON enregistré : '+e.message); });
      }, function(e) { b.disabled = false; alert('GPS non acquis : '+e.message); },
      {enableHighAccuracy:true, timeout:25000, maximumAge:0});
    } else {
      if (!peutValider()) { alert('Validation réservée au Chef de Zone ou au Branch Manager en exception.'); return; }
      var decision = b.getAttribute('data-decision');
      if (decision !== 'CONFIRMER' && decision !== 'REJETER') return;
      var texte = ((document.getElementById('pcRaMotif_' + v) || {}).value || '').trim();
      var exception = classe() === 'BM';
      if (exception && texte.length < 15) { alert('Exception BM : justifiez en 15 caractères minimum.'); return; }
      if (decision === 'REJETER' && texte.length < 8) { alert('Expliquez le rejet en 8 caractères minimum.'); return; }
      b.disabled = true;
      rpc('plot_map_ra_ref_decider', {
        p_reference:v, p_decision:decision, p_commentaire:texte || null, p_exception:exception
      }).then(function () { etat.liste = null; return fiche(raContext.plot_id); })
        .catch(function(e) { b.disabled = false; alert('Décision non enregistrée : '+e.message); });
    }
    return;
  }
  if (a === 'carte-pdf' || a === 'carte-geojson') {
    try {
      if (!peutPiloter() || !etat.documentFiche || parts()[2] !== etat.documentFiche.x.plot_id)
        throw new Error('Document inaccessible ou fiche de parcelle périmée.');
      var d = etat.documentFiche;
      if (a === 'carte-pdf') global.ANAGROCI_CARTE_PLANTATION.imprimer(d.x, d.geometry);
      else global.ANAGROCI_CARTE_PLANTATION.telechargerGeojson(d.x, d.geometry);
    } catch (e) { alert('Export cartographique refusé : ' + (e.message || e)); }
    return;
  }
  if (a === 'filtre') { etat.filtre = v || null; accueil(); }
  else if (a === 'sync') { synchroniser().then(rendre); }
  else if (a === 'reessayer') { L.file.reessayer(v).then(function () { return synchroniser(); }).then(rendre); }
  else if (a === 'localiser') aller('parcelles/parcours/' + p[2]);
  else if (a === 'capturer' && p[2]) capturer(p[2]);
  else if (a === 'point-remplacer' && ed && ed.parcours && ed.parcours.enAttente) { b.disabled = true; var lr = ed.parcours.enAttente; lr.remplacer_point_verifie = true; enregistrerPoint(lr); }
  else if (a === 'accord-choix' && ed && ed.parcours) {
    ed.parcours.choix = v;
    Array.prototype.forEach.call(document.querySelectorAll('[data-pc="accord-choix"]'), function (z) { var oui = z === b; z.classList.toggle('pc-actif', oui); z.setAttribute('aria-pressed', oui ? 'true' : 'false'); });
    majAccord();
  }
  else if (a === 'accord-enregistrer' && ed && ed.parcours) enregistrerAccord(b);
  else if (a === 'accord-hors-ligne' && ed && ed.parcours) enregistrerAccordHorsLigne(b);
  else if (a === 'gps-sommet') sommetGps();
  else if (a === 'annuler' && ed && ed.historique && ed.historique.length) { ed.retablir.push(instantane()); restaurer(ed.historique.pop()); ed.selection = null; apresModif(); }
  else if (a === 'retablir' && ed && ed.retablir && ed.retablir.length) { ed.historique.push(instantane()); restaurer(ed.retablir.pop()); ed.selection = null; apresModif(); }
  else if (a === 'viseur-sommet' && ed && carte) { var c0 = carte.getCenter(); ajouterSommet([c0.lng, c0.lat]); }
  else if (a === 'viseur-deplacer' && ed && carte && ed.selection != null) { var c1 = carte.getCenter(), i1 = ed.selection; modifier(function () { ed.sommets[i1] = [c1.lng, c1.lat]; ed.selection = i1; }); }
  else if (a === 'ici' && ed) vousEtesIci();
  else if (a === 'centrer-contour' && ed && carte && ed.sommets.length) { if (ed.sommets.length === 1) carte.setView([ed.sommets[0][1], ed.sommets[0][0]], Math.max(carte.getZoom(), 18)); else carte.fitBounds(global.L.latLngBounds(ed.sommets.map(function (z) { return [z[1], z[0]]; })).pad(0.25), { maxZoom: 20 }); }
  else if (a === 'coord-ouvrir') { var zc = document.getElementById('pcCoord'); if (zc) { zc.hidden = !zc.hidden; var iv = document.getElementById('pcCoordVal'); if (iv && !zc.hidden) iv.focus(); } }
  else if (a === 'coord-aller' && ed && carte) {
    var cc = lireCoordonnees((document.getElementById('pcCoordVal') || {}).value), zf = document.getElementById('pcFondMsg');
    if (!cc) { if (zf) zf.innerHTML = avis('erreur', 'Coordonnées illisibles ou hors de Côte d\'Ivoire. Exemple : 7.79512, -5.18245'); }
    else { carte.setView(cc, 18); global.L.circleMarker(cc, { radius: 7, color: '#fff', weight: 2, fillColor: '#DC2626', fillOpacity: 1, interactive: false }).addTo(carte._reperes).bindTooltip('Coordonnées saisies');
      if (!ed.sommets.length) ed.source = 'COORDONNEES';
      if (zf) zf.innerHTML = avis('info', 'Carte centrée sur les coordonnées saisies (point rouge). Vérifiez avec le producteur que c\'est bien son champ avant de tracer.'); }
  }
  else if (a === 'reperes' && ed) { ed.reperes = !ed.reperes; dessiner(); peindreBarre(); }
  else if (a === 'toucher' && ed) { ed.toucher = !ed.toucher; peindreBarre(); }
  else if (a === 'fond' && ed && carte && ed.couches) {
    var vers = ed.fondActuel === 'plan' ? 'satellite' : 'plan', avant = ed.couches[ed.fondActuel], apres = ed.couches[vers];
    if (apres) { if (avant) carte.removeLayer(avant); apres.addTo(carte); ed.fondActuel = vers; peindreBarre(); }
  }
  else if (a === 'brouillon' && ed) { sauver().then(function () { var zb = document.getElementById('pcFondMsg'); if (zb) zb.innerHTML = avis('ok', 'Brouillon enregistré sur ce téléphone (' + ed.sommets.length + ' sommet(s)).'); }); }
  else if (a === 'effacer' && ed) { ed.effacer = true; peindreBarre(); }
  else if (a === 'effacer-non' && ed) { ed.effacer = false; peindreBarre(); }
  else if (a === 'effacer-ok' && ed) {   // Recommencer : retour au gabarit autour du point capturé (ou contour vide sans point)
    modifierEnsemble(function () { var pt = ed.mode === 'sat' && ed.x.latitude != null ? [Number(ed.x.longitude), Number(ed.x.latitude)] : null; ed.sommets = pt ? C.gabarit(pt) : []; ed.gabarit = !!pt; ed.sommets_gps = []; ed.selection = null; });
    if (carte && ed.sommets.length) carte.fitBounds(global.L.latLngBounds(ed.sommets.map(function (z) { return [z[1], z[0]]; })).pad(0.3), { maxZoom: 19 });
  }
  else if ((a === 'agrandir' || a === 'reduire') && ed && ed.sommets.length >= 3) { modifierEnsemble(function () { ed.sommets = C.echelle(ed.sommets, a === 'agrandir' ? 1.15 : 1 / 1.15); }); }
  else if (a === 'viseur' && ed) { ed.viseur = !ed.viseur; var zv = document.getElementById('pcViseur'); if (zv) zv.hidden = !ed.viseur; peindreBarre(); }
  else if (a === 'terminer' && ed) {
    var vt = C.verifier(ed.sommets, (etat.params || {}).seuils), zt = document.getElementById('pcFondMsg');
    if (ed.gabarit || !vt.ok) { if (zt) zt.innerHTML = avis('alerte', ed.gabarit ? 'Ajustez d\'abord les points aux limites de votre champ.' : vt.erreurs.map(esc).join('<br>')); return; }
    ed.selection = null; dessiner(); chargerMetaImage(true);
    var fin = document.getElementById('pcPanneau'); if (fin) fin.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (zt) zt.innerHTML = avis('ok', '<b>Superficie cartographique : ' + C.hectares(vt.area_m2) + ' ha</b> · Périmètre : ' + C.metres(vt.perimeter_m) + ' m. Vérifiez le contour avec le producteur, puis enregistrez.');
  }
  else if (a === 'supprimer' && ed && ed.selection != null && ed.sommets.length > 3) { modifier(function () { ed.sommets.splice(ed.selection, 1); if (ed.sommets_gps && ed.sommets_gps.length > ed.selection) ed.sommets_gps.splice(ed.selection, 1); ed.selection = null; }); }
  else if (a === 'envoyer' && ed) { b.disabled = true; envoyer(); }
  else if (a === 'ajout-ok') validerAjout();
  else if (a === 'classer') {
    var sel = document.querySelector('[data-ano="' + v + '"]'), j = document.querySelector('[data-ano-j="' + v + '"]');
    rpc('plot_map_classer_anomalie', { p_anomalie: v, p_classification: sel && sel.value, p_justification: j && j.value }).then(function () { valider(p[2]); })
      .catch(function (e) { alerteDecision(e.message); });
  }
  else if (a === 'preverifier' && ed && ed.validation) {
    b.disabled = true;
    rpc('plot_map_preverifier', { p_geometry: ed.validation.id, p_note: (document.getElementById('pcComment') || {}).value || null })
      .then(function () { etat.message = 'Contour pré-vérifié : transmis au Chef de Zone.'; aller('parcelles/validation'); })
      .catch(function (e) { b.disabled = false; alerteDecision(e.message); });
  }
  else if (a === 'decider' && ed && ed.validation) {
    var com = (document.getElementById('pcComment') || {}).value || '';
    b.disabled = true;
    rpc('plot_map_decider', { p_geometry: ed.validation.id, p_decision: v, p_commentaire: com, p_version: ed.validation.row_version, p_exception: false })
      .then(function () { etat.liste = null; etat.message = v === 'VALIDER' ? 'Contour validé.' : 'Correction demandée à l\'agent.'; aller('parcelles/validation'); })
      .catch(function (e) { b.disabled = false; alerteDecision(e.message); });
  }
  else if (a === 'activer') {
    var obj = { localisation: !!(document.getElementById('pcActLoc') || {}).checked, contours: !!(document.getElementById('pcActCont') || {}).checked,
      clusters_pilotes: Array.prototype.map.call(document.querySelectorAll('input[name=pcActCl]:checked'), function (i) { return i.value; }) };
    if (obj.contours && !obj.clusters_pilotes.length) { alerteDecision('Choisissez au moins un cluster pilote pour le tracé des contours.'); return; }
    b.disabled = true;
    rpc('plot_map_parametre_definir', { p_cle: 'activation', p_valeur: obj }).then(function () { etat.params = null; return parametres(); })
      .then(function () { etat.message = 'Activation enregistrée.'; pilotage(); }).catch(function (e) { b.disabled = false; alerteDecision(e.message); });
  }
  else if (a === 'mission-preparer') preparerMission(b);
  else if (a === 'suppleant') {
    var su = (document.getElementById('pcSuppleant') || {}).value || '';
    b.disabled = true;
    rpc('plot_map_parametre_definir', { p_cle: 'validation', p_valeur: { suppleants: su ? [su] : [] } }).then(function () { etat.params = null; return parametres(); })
      .then(function () { etat.message = su ? 'Suppléant enregistré : il valide les contours avec les mêmes droits que vous.' : 'Suppléant retiré : vous êtes seul à valider les contours.'; pilotage(); })
      .catch(function (e) { b.disabled = false; alerteDecision(e.message); });
  }
  else if (a === 'imagerie') {
    var im0 = (etat.params || {}).imagerie || {}, fv = (document.getElementById('pcImF') || {}).value || 'aucun', cle = ((document.getElementById('pcImCle') || {}).value || '').trim();
    var ob = { fournisseur: fv, licence_confirmee: !!(document.getElementById('pcImLicOk') || {}).checked };
    if (fv === 'esri') ob.cle = cle || im0.cle || '';
    if (fv === 'tms') { ob.url = ((document.getElementById('pcImUrl') || {}).value || '').trim(); ob.attribution = ((document.getElementById('pcImAttr') || {}).value || '').trim(); ob.licence = ((document.getElementById('pcImLic') || {}).value || '').trim(); }
    b.disabled = true;
    rpc('plot_map_parametre_definir', { p_cle: 'imagerie', p_valeur: ob }).then(function () { etat.params = null; return parametres(); })
      .then(function () { etat.message = 'Image satellite enregistrée.'; pilotage(); }).catch(function (e) { b.disabled = false; alerteDecision(e.message); });
  }
  else if (a === 'filtrer-pilotage') {
    var fd = document.getElementById('pcFiltresPil'), f = {};
    Array.prototype.forEach.call(fd.querySelectorAll('[name]'), function (i) { if (i.value) f[i.name] = i.value; });
    etat.filtresPilotage = f; pilotage();
  }
  else if (a === 'export-csv') exporterCsv();
  else if (a === 'export-geojson') exporterGeojson().catch(function (e) { alert('Export impossible : ' + e.message); });
});
function alerteDecision(m) { var z = document.querySelector('.pc-decision'); if (z) { var x = z.querySelector('.pc-avis-erreur'); if (x) x.remove(); z.insertAdjacentHTML('afterbegin', avis('erreur', esc(m))); } }
global.addEventListener('online', function () { if (/^#parcelles/.test(location.hash)) synchroniser(true); });
function demarrer() {
  if (minuterie) return;
  minuterie = setInterval(function () { if (enLigne()) synchroniser(true); }, 120000);
  setTimeout(function () { if (enLigne()) synchroniser(true); }, 4000);
}
if (global.ANAGROCI_AUTH) demarrer(); else { var att = setInterval(function () { if (global.ANAGROCI_AUTH) { clearInterval(att); demarrer(); } }, 1000); setTimeout(function () { clearInterval(att); }, 120000); }
global.ANAGROCI_PARCELLES = { render: rendre, synchroniser: synchroniser };
})(window);
