/* FIELD BUYING — moteur unique du workspace.
   Remplace field-buying-v2.js (vitrine en lecture seule) en réintégrant les
   capacités métier de l'ancien FBMS dans le shell Operations Suite.

   Principes hérités du correctif LBA Purchase :
   1. Le routeur ANAGROCI_OPS_ROUTE est publié AVANT tout appel réseau.
   2. L'en-tête d'une rubrique (titre + actions) est peint immédiatement ; les
      boutons de création font partie du premier rendu, jamais injectés après.
   3. FBStore : les référentiels (villages, RT, producteurs, achats, géographie)
      se chargent UNE fois en parallèle et se partagent entre rubriques ; le
      reste (sacherie, caisse, hubs, sustainability) se charge à la demande.

   Côté données, RIEN n'est recréé : les tables villages / rt / producteurs /
   achats / avances, la sacherie centrale (ops_bag_requests + ops_release_bags),
   la géographie AFLP (aflp_zones, aflp_clusters, log_hubs, hubs_clusters) et le
   Farmer Registry (farmer_passport_summary_v, next_producteur_code,
   farmer_possible_duplicates) sont réutilisés tels quels. Les règles d'écriture
   restent appliquées par la base (peut_editer_terrain, garde achat ≤ avances,
   stock sacs jamais négatif, anti-doublon RT).
*/
(function (global) {
'use strict';

/* Multi-campagnes : la campagne vient du contexte partagé (workspace.js, référentiel public.campaigns).
   Avant : « 2027 » et l'objectif de 3 000 MT étaient écrits en dur ici. */
function campCtx() { return window.ANAGROCI_CAMPAIGN || null; }
function campCode() { var c = campCtx(); return (c && c.code()) || ''; }
function campId() { var c = campCtx(); return (c && c.id()) || null; }
function campOnly(req) { var id = campId(); return id ? req.eq('campaign_id', id) : req; }
/* Les objectifs ne se mélangent pas entre les canaux ni entre les campagnes. */
function fieldTargets(c) {
  var rows = c.targetCampaignId === campId() ? (c.campaignTargets || []) : [];
  function positive(value) {
    if (value == null || String(value).trim() === '') return null;
    var v = Number(value); return isFinite(v) && v > 0 ? v : null;
  }
  function channel(id) {
    var matches = rows.filter(function (r) { return r.level === 'CHANNEL' && r.ref_id === id; });
    return matches.length === 1 ? positive(matches[0].target_mt) : null;
  }
  var direct = channel('AFLP_DIRECT'), coop = channel('COOPERATIVE');
  return { direct: direct, coop: coop, total: direct != null && coop != null ? direct + coop : null };
}
function fieldProgress(c, globalScope) {
  var t = fieldTargets(c), direct = 0, coop = 0, unknown = 0, unknownCount = 0;
  c.achats.forEach(function (a) {
    if (a.rejet) return;
    var kg = n(a.poids_net);
    if (a.sourcing_channel === 'AFLP_DIRECT') direct += kg;
    else if (a.sourcing_channel === 'COOPERATIVE') coop += kg;
    else { unknown += kg; unknownCount++; }
  });
  function label(kg, target) {
    if (!globalScope) return 'périmètre autorisé · objectif global non comparé';
    if (target == null) return 'objectif non renseigné';
    if (unknownCount !== 0) return 'objectif ' + num(target) + ' MT · canal à vérifier';
    return num(kg / 1000 / target * 100, 1) + ' % de ' + num(target) + ' MT';
  }
  var result = [
    ['Achats directs RT saisis', mt(direct), label(direct, t.direct)],
    ['Achats coopérative saisis', mt(coop), globalScope && t.coop != null ?
      'objectif ' + num(t.coop) + ' MT · livraisons consolidées non incluses' : 'objectif non renseigné ou hors périmètre'],
    ['Objectif AFLP total', globalScope && t.total != null ? num(t.total) + ' MT' : (globalScope ? 'Non renseigné' : 'Hors périmètre'),
      'Direct RT + coopérative · hors LBA']
  ];
  if (unknownCount !== 0) result.push(['Achats sans canal identifié', mt(unknown), unknownCount + ' achat(s) à vérifier', 'warn']);
  return result;
}
function fieldGlobalScope() {
  return ['Branch Manager', 'Assistant Branch Manager', 'Administrateur'].indexOf(currentRole()) >= 0;
}
function weightLabel(source) {
  return { SCALE: 'Pesé sur bascule', ESTIMATED: 'Estimé', BAG_STANDARD: 'Poids standard par sac' }[source] || 'Non renseigné';
}
/* Les règles d'achat sont désormais versionnées dans procurement_campaign_rules. */
var FIELD_RULE_CACHE = null;

/* ------------------------------------------------------------------ utilitaires */

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}
function n(v) { var x = Number(v || 0); return isFinite(x) ? x : 0; }
function num(v, d) {
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: d == null ? 0 : d }).format(n(v));
}
function money(v) { return num(v) + ' FCFA'; }
function mt(kg, d) { return num(n(kg) / 1000, d == null ? 1 : d) + ' MT'; }
function date(v) {
  if (!v) return '—';
  try { return new Intl.DateTimeFormat('fr-FR').format(new Date(v)); } catch (e) { return esc(v); }
}
function daysSince(v) {
  if (!v) return null;
  return Math.max(0, Math.floor((Date.now() - new Date(v).getTime()) / 86400000));
}
function routeParts() {
  return (location.hash || '#overview').slice(1).split('/').map(function (p) {
    try { return decodeURIComponent(p); } catch (e) { return p; }
  });
}
function route() { return routeParts()[0] || 'overview'; }
/* Farmer Passport : libellés FR/EN explicites (zone data-i18n-ignore, sans traduction mot à mot). */
function fbLang() { try { return localStorage.getItem('anagroci_lang') === 'en' ? 'en' : 'fr'; } catch (e) { return 'fr'; } }
function TT(fr, en) { return fbLang() === 'en' ? en : fr; }
/* Bandeau de règle et barre de contexte statiques de field-buying.html : texte complet par langue
   (le traducteur global remplace mot à mot et produisait « ne bloque never l’achat »). */
function fbShellText() {
  var bar = document.querySelector('.ops-contextbar'), rule = document.querySelector('.ops-main > .notice.ok');
  if (bar && /Campagne|Campaign/.test(bar.textContent)) { bar.setAttribute('data-i18n-ignore', ''); bar.innerHTML = '<span>' + TT('Campagne ' + (campCode() || '—'), (campCode() || '—') + ' campaign') + '</span><span>FR · Achat Bord Champ</span><span>EN · Field Buying</span>'; }
  if (rule && /Règle campagne|campaign rule/.test(rule.textContent)) { rule.setAttribute('data-i18n-ignore', ''); rule.innerHTML = '<b>' + TT('Règle campagne ' + (campCode() || '') + ' :', (campCode() || '') + ' campaign rule:') + '</b>&nbsp; ' +
    TT('la parcelle/GPS ne bloque jamais l’achat. Chaîne : Farmer ID → Achat → Sacs → Lot → Warehouse → Transfer → Factory.', 'the plot/GPS never blocks a purchase. Chain: Farmer ID → Purchase → Bags → Lot → Warehouse → Transfer → Factory.'); }
}
if (document.readyState !== 'loading') fbShellText(); else document.addEventListener('DOMContentLoaded', fbShellText);
document.addEventListener('anagroci:language', function () {
  fbShellText();
  if (route() === 'farmers' && routeParts()[1]) setTimeout(function () { renderFarmerPassport(routeParts()[1], routeParts()[2]); }, 60);
});
function badge(s) {
  var x = String(s || '').toUpperCase();
  var c = /REFUS|BLOQ|ERREUR|REJET|RETIRE|ANNUL|EXPIR|ROUGE/.test(x) ? 'danger'
    : /APPROUV|ACTIF|ACTIVE|CONFIRM|ENR|VALID|OK|VERT|RELEASED|RECEIVED|LIBERE/.test(x) ? 'ok'
    : /BROUILLON|ATTENT|PENDING|PRESSENTI|CONTROL|ORANGE|PARTIEL|SUBMITTED|REQUESTED|APPROVED/.test(x) ? 'warn' : 'info';
  return '<span class="badge ' + c + '">' + esc(s || '—') + '</span>';
}
function normName(v) {
  return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
}
function normPhone(v) { return String(v || '').replace(/[^0-9]/g, ''); }
/* Sexe : la colonne producteurs.sexe est normalisée M/F côté serveur. */
function sexeCode(v) {
  var s = String(v || '').trim().toUpperCase();
  if (s === 'M' || s === 'HOMME' || s === 'MALE') return 'M';
  if (s === 'F' || s === 'FEMME' || s === 'FEMALE') return 'F';
  return '';
}
function sexeLabel(v) {
  var c = sexeCode(v);
  return c === 'M' ? 'M · Homme' : c === 'F' ? 'F · Femme' : (v || '');
}
function uid() { return 'fb-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8); }
function activeFieldRule(){
  if(FIELD_RULE_CACHE) return Promise.resolve(FIELD_RULE_CACHE);
  var off=global.ANAGROCI_OFFLINE;
  if(off&&!off.isOnline()) return off.getBundle('field_rule',{campaign_id:campId()}).then(function(x){
    if(!x) throw new Error('Mode hors ligne non préparé : aucune règle d’achat locale. Reconnectez-vous puis utilisez « Préparer le mode hors ligne ».');
    FIELD_RULE_CACHE=x; return x;
  });
  return client().then(function(cl){return cl.rpc('procurement_active_rule',{p_campaign:campCode(),p_channel:'FIELD_BUYING',p_zone:null,p_date:new Date().toISOString().slice(0,10)});})
    .then(function(r){
      if(r.error)throw new Error(r.error.message);
      if(!r.data)throw new Error('Aucune règle de prix active pour la campagne ' + (campCode() || '?') + ' : configurez-la dans Campagnes → Règles.');
      FIELD_RULE_CACHE=r.data;
      if(off) off.setBundle('field_rule',r.data,{campaign_id:campId()}).catch(function(){});
      return r.data;
    }).catch(function(err){
      if(!off) throw err;
      return off.getBundle('field_rule',{campaign_id:campId()}).then(function(x){if(x){FIELD_RULE_CACHE=x;return x;}throw err;});
    });
}

/* --------------------------------------------------------------------- fragments */

function head(title, sub, actions) {
  return '<div class="ops-route-head"><div><h1>' + esc(title) + '</h1><p>' + esc(sub || '') +
    '</p></div><div class="ops-route-actions">' + (actions || '') + '</div></div>';
}
function empty(msg) { return '<div class="ops-empty">' + esc(msg) + '</div>'; }
function danger(msg) { return '<div class="notice danger"><b>Problème :</b>&nbsp;' + esc(msg) + '</div>'; }
function table(headers, rows) {
  if (!rows.length) return empty('Aucune donnée disponible pour ce périmètre.');
  return '<div class="table-wrap"><table><thead><tr>' +
    headers.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') +
    '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
}
/* Tableau des parcelles : sous 640 px chaque ligne devient une carte (parcelles.css,
   .fb-plots-table) ; le bouton Modifier reste visible sans défilement horizontal. */
function plotTable(headers, rows) {
  if (!rows.length) return empty('Aucune parcelle enregistrée pour ce producteur.');
  return '<div class="table-wrap fb-plots-wrap"><table class="fb-plots-table"><thead><tr>' +
    headers.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') +
    '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
}
/* Libellés terrain des codes techniques. La valeur en base ne change pas. */
var FB_CODE_FR = {
  NOT_MAPPED: 'Champ non cartographié', DEFERRED: 'À compléter après campagne', POINT_CAPTURED: 'Point GPS relevé',
  POLYGON_CAPTURED: 'Contour relevé', MAPPED: 'Champ cartographié', VERIFIED: 'Vérifié',
  DECLARED: 'Superficie déclarée', GPS_POINT: 'Point GPS', GPS_POLYGON: 'Contour GPS', MEASURED: 'Mesurée',
  NOT_ASSESSED: 'Non encore évalué', REVIEW_REQUIRED: 'Revue requise', LOW: 'Faible', MEDIUM: 'Moyen', HIGH: 'Élevé'
};
/* Même code, sens différent selon la colonne : DECLARED comme niveau de preuve = déclaratif, non vérifié. */
var FB_EVIDENCE_FR = { DECLARED: 'Déclaratif (non vérifié)' };
function codeLabel(v) { if (v == null || v === '') return '—'; var k = String(v).toUpperCase(); return FB_CODE_FR[k] || String(v); }
function badgeLabel(v) { var b = badge(v); return b.replace('>' + esc(v || '—') + '<', '>' + esc(codeLabel(v)) + '<'); }
function kpis(items) {
  /* x = [libelle, valeur, detail, ton, href]. Le 5e element rend la tuile
     cliquable : un KPI qui ne mene nulle part oblige a chercher ailleurs. */
  return '<section class="kpi-grid">' + items.map(function (x) {
    var inner = '<small>' + esc(x[0]) + '</small><b>' + esc(x[1]) + '</b><span>' + esc(x[2] || '') + '</span>';
    if (x[4]) return '<a class="kpi kpi-link ' + (x[3] || '') + '" href="' + esc(x[4]) + '">' + inner + '</a>';
    return '<div class="kpi ' + (x[3] || '') + '">' + inner + '</div>';
  }).join('') + '</section>';
}
function skeletonKpis(count) {
  var out = '';
  for (var i = 0; i < (count || 5); i++) out += '<div class="kpi"><div class="skeleton"></div></div>';
  return '<section class="kpi-grid">' + out + '</section>';
}
function skeletonRows(count) {
  var out = '';
  for (var i = 0; i < (count || 6); i++) out += '<div class="skeleton skeleton-row"></div>';
  return '<section class="card"><div class="ops-skeleton-stack">' + out + '</div></section>';
}
function skeletonPage(k) { return skeletonKpis(k) + skeletonRows(6); }
function field(label, input, span) {
  return '<div class="ops-field' + (span ? ' ops-span-2' : '') + '"><label>' + label + '</label>' + input + '</div>';
}
function selOptions(list, sel) {
  return list.map(function (v) {
    return '<option value="' + esc(v[0]) + '"' + (String(sel) === String(v[0]) ? ' selected' : '') + '>' + esc(v[1]) + '</option>';
  }).join('');
}

/* ------------------------------------------------------------ client et identité */

var root = null, sb = null, profile = {}, clientPromise = null, profilePromise = null;

function makeClient() {
  if (sb) return sb;
  if (global.supabase && global.ANAGROCI_SUPABASE_URL && global.ANAGROCI_SUPABASE_ANON) {
    sb = global.supabase.createClient(global.ANAGROCI_SUPABASE_URL, global.ANAGROCI_SUPABASE_ANON);
  }
  return sb;
}
function client() {
  if (sb) return Promise.resolve(sb);
  if (clientPromise) return clientPromise;
  clientPromise = new Promise(function (resolve) {
    if (makeClient()) return resolve(sb);
    var k = 0;
    var t = setInterval(function () {
      k++;
      if (makeClient()) { clearInterval(t); resolve(sb); }
      else if (k > 120) { clearInterval(t); resolve(null); }
    }, 50);
  });
  return clientPromise;
}
function loadProfile() {
  if (profilePromise) return profilePromise;
  profilePromise = client().then(function (c) {
    if (!c) return null;
    return c.auth.getSession().then(function (s) {
      var u = s.data && s.data.session && s.data.session.user;
      if (!u) return null;
      profile.userId = u.id;
      return c.from('profils').select('nom,role,actif,cluster,zone').eq('user_id', u.id).maybeSingle()
        .then(function (r) {
          if (!r.error && r.data) {
            profile.nom = r.data.nom; profile.role = r.data.role; profile.actif = r.data.actif;
            profile.cluster = r.data.cluster || null; profile.zone = r.data.zone || null;
          }
          return profile;
        });
    });
  }).catch(function () { return null; });
  return profilePromise;
}
/* Miroir client de peut_editer_terrain() ; la base reste l'arbitre. */
var ROLES_TERRAIN = ['Branch Manager', 'Assistant Branch Manager', 'Head of Field',
  'Procurement Officer', 'Zonal Head', 'Supervisor', 'Agent Recenseur', "Chef d'equipe", "Chef d'équipe", 'Administrateur'];
function currentRole() {
  return profile.role || (global.ANAGROCI_AUTH && global.ANAGROCI_AUTH.profile && global.ANAGROCI_AUTH.profile.role) || '';
}
/* Rôles à périmètre CLUSTER (matrice shared/aflp-access.js : villages et producteurs
   create/update, « aucune écriture hors de son cluster »). Miroir client de
   private.aflp_village_ecriture_dans_mon_cluster() et de
   private.farmer_registry_can_access_village() ; la base reste l'arbitre. */
var ROLES_CLUSTER_TERRAIN = ['Unit Head', 'Assistant Unit Head'];
var clusterRef = [];   // aflp_clusters (code, label, aliases), alimenté par base()
function resolveCluster(v) {
  var k = normName(v).replace(/ /g, '');
  if (!k) return null;
  if (!clusterRef.length && global.AFLP_ACCESS && global.AFLP_ACCESS.cluster) {
    var a = global.AFLP_ACCESS.cluster(v);   // référentiel embarqué, repli sans réseau
    return a ? a.code : null;
  }
  for (var i = 0; i < clusterRef.length; i++) {
    var c = clusterRef[i];
    var keys = [c.code, c.label].concat(c.aliases || []);
    for (var j = 0; j < keys.length; j++) if (normName(keys[j]).replace(/ /g, '') === k) return c.code;
  }
  return null;
}
/* Hors ligne, base() sert le paquet préparé : le référentiel des clusters doit en être
   rechargé, sinon un Unit Head serait refusé faute de cluster reconnu. */
function withClusterRef(x) { if (x && x.clusters && x.clusters.length) clusterRef = x.clusters; return x; }
function isClusterScoped() { return ROLES_CLUSTER_TERRAIN.indexOf(currentRole()) >= 0; }
/* Cluster d'affectation exploitable du compte, ou null (aucune écriture alors). */
function myTerrainCluster() {
  var raw = profile.cluster || (global.ANAGROCI_AUTH && global.ANAGROCI_AUTH.profile && global.ANAGROCI_AUTH.profile.cluster) || '';
  return resolveCluster(raw);
}
function canEditTerrain() {
  if (ROLES_TERRAIN.indexOf(currentRole()) >= 0) return true;
  return isClusterScoped() && profile.actif !== false && !!myTerrainCluster();
}
/* Une fiche (cluster, code, data.s1.cluster) est-elle dans le périmètre d'écriture ?
   Tous les signaux renseignés doivent désigner le cluster du compte. */
function inTerrainScope(signals) {
  if (!isClusterScoped()) return true;
  var mine = myTerrainCluster();
  if (!mine) return false;
  var seen = 0;
  for (var i = 0; i < signals.length; i++) {
    if (signals[i] == null || String(signals[i]).trim() === '') continue;
    if (resolveCluster(signals[i]) !== mine) return false;
    seen++;
  }
  return seen > 0;
}
function villageInScope(v) {
  if (!v) return !isClusterScoped();
  return inTerrainScope([v.cluster_code, v.cluster, v.data && v.data.s1 && v.data.s1.cluster]);
}
function scopeLabel() {
  var mine = myTerrainCluster();
  var c = clusterRef.filter(function (x) { return x.code === mine; })[0];
  return c ? (c.label || c.code) : (mine || '—');
}
function scopeRefusal(objet) {
  return 'Opération hors de votre périmètre : votre profil (' + esc(currentRole()) + ') ne permet d’écrire que dans le cluster ' +
    esc(scopeLabel()) + '. ' + (objet || '') + ' Demandez au Branch Manager ou au Zonal Head concerné.';
}
/* Traduit un refus RLS serveur en message métier explicite. */
function explainWriteError(m) {
  m = String(m || '');
  if (/row-level security|42501|périmètre/i.test(m)) {
    return isClusterScoped()
      ? 'Enregistrement refusé par le serveur : cette fiche est hors de votre cluster (' + scopeLabel() + ').'
      : 'Enregistrement refusé par le serveur : droits insuffisants pour cette fiche.';
  }
  return m;
}

/* --------------------------------------------------------------------- FBStore */

var TTL = 45000;
var store = Object.create(null);
var FBStore = {
  get: function (key, loader, ttl) {
    var life = ttl || TTL, slot = store[key], now = Date.now();
    if (slot && slot.data !== undefined && (now - slot.at) < life) return Promise.resolve(slot.data);
    if (slot && slot.promise) return slot.promise;
    var p = Promise.resolve().then(loader).then(function (data) {
      store[key] = { data: data, at: Date.now() };
      return data;
    }).catch(function (e) { delete store[key]; throw e; });
    store[key] = { promise: p, at: now };
    return p;
  },
  invalidate: function () { [].slice.call(arguments).forEach(function (k) { delete store[k]; if (k === 'base') delete store.farmerExtras; }); },
  clear: function () { store = Object.create(null); }
};

/* Le serveur Supabase plafonne chaque reponse a 1 000 lignes (max_rows) : une
   demande de 1 200 lignes en rendait 1 000 sans erreur, et le registre affichait
   993 producteurs au lieu de 1 154 (15/11/2026). Au-dela d'une page, q() lit
   donc par tranches de 1 000, triees sur la premiere colonne (cle unique). */
var Q_PAGE = 1000;
function q(tableName, cols, limit, mod) {
  return client().then(function (c) {
    if (!c) return [];
    function build() {
      var req = c.from(tableName).select(cols || '*');
      if (mod) req = mod(req);
      return req;
    }
    function rows(r) {
      if (r.error) throw new Error(r.error.message);
      return r.data || [];
    }
    if (!limit || limit <= Q_PAGE) {
      var req = build();
      if (limit) req = req.limit(limit);
      return req.then(rows);
    }
    var key = String(cols || '').split(',')[0].trim();
    if (!key || key === '*') key = 'id';
    var out = [];
    function page(from) {
      var to = Math.min(from + Q_PAGE, limit) - 1;
      return build().order(key, { ascending: true }).range(from, to).then(function (r) {
        var d = rows(r);
        out = out.concat(d);
        if (d.length < to - from + 1 || out.length >= limit) return out;
        return page(from + Q_PAGE);
      });
    }
    return page(0);
  });
}

/* Référentiels communs — un seul aller-retour parallèle, partagé partout. */
function base() {
  var off=global.ANAGROCI_OFFLINE, cid=campId();
  if(off&&!off.isOnline()) return off.getBundle('field_base',{campaign_id:cid}).then(function(x){
    if(!x) throw new Error('Mode hors ligne non préparé sur cet appareil. Reconnectez-vous puis utilisez « Préparer le mode hors ligne ».');
    return withClusterRef(x);
  });
  return FBStore.get('base', function () {
    return Promise.all([
      /* Vues LIGHT (security_invoker) : mêmes lignes, data sans les images
         base64 héritées du recensement (~21 Mo évités au chargement). Les
         triggers trg_fb_preserve_media_* conservent ces clés côté serveur
         quand un formulaire réécrit data sans elles. */
      q('villages_light_v', 'id,village,region,departement,cluster,cluster_code,statut,score,gps_lat,gps_lng,farmer_code_prefix,data,deleted', 500),
      q('rt_light_v', 'id,id_rt,nom,telephone,village_id,village_nom,cluster,statut,score,deleted,data', 500),
      q('farmer_passport_summary_v', 'producteur_id,farmer_id,nom,prenoms,telephone,village_id,village_nom,rt_id,rt_nom,cluster_code,cluster_label,zone_code,zone_label,operational_status,passport_stage,passport_completion,risk_profile,possible_duplicate,review_required,plot_count,gps_mapped_count,last_purchase_date,last_purchase_kg,deleted', 20000, function (r) { return r.eq('deleted', false); }),
      /* Multi-campagnes : les achats et l'objectif sont ceux de la campagne active uniquement. */
      q('achats', 'id,local_id,date,cluster,village_id,village_nom,rt_id,rt_nom,producteur_id,producteur_code,producteur_nom,producteur_tel,poids_net,poids_brut,tare,weight_source,sourcing_channel,nb_sacs,prix_kg,montant,mode_paiement,numero_recu,qualite_statut,statut_validation,validated_by,validated_at,stock_statut,cash_statut,rejet,kor,humidite,created_at', 50000, campOnly),
      q('aflp_zones', 'code,label,region,active', 20),
      q('aflp_clusters', 'code,label,zone_code,aliases,active', 30),
      cid ? q('campaign_targets', 'level,ref_id,target_mt', 50, function (r) { return r.eq('campaign_id', cid).eq('level', 'CHANNEL'); }).catch(function () { return []; }) : Promise.resolve([])
    ]).then(function (rs) {
      var villages = rs[0].filter(function (x) { return !x.deleted; });
      var rts = rs[1].filter(function (x) { return !x.deleted; });
      var farmers = rs[2].filter(function (x) { return !x.deleted; });
      var achats = rs[3].filter(function (x) { return !x.rejet; });
      villages.sort(function (a, b) { return String(a.village || '').localeCompare(String(b.village || '')); });
      rts.sort(function (a, b) { return String(a.nom || '').localeCompare(String(b.nom || '')); });
      var vm = {}, rm = {};
      villages.forEach(function (v) { vm[v.id] = v; });
      rts.forEach(function (r) { rm[r.id] = r; });
      var clusters = rs[5].filter(function (c) { return c.active !== false; });
      clusterRef = clusters;
      var zones = rs[4].filter(function (z) { return z.active !== false; });
      var zoneOf = {};
      clusters.forEach(function (c) { zoneOf[normName(c.code)] = c.zone_code; zoneOf[normName(c.label)] = c.zone_code; });
      return { villages: villages, rts: rts, farmers: farmers, achats: achats,
               zones: zones, clusters: clusters, vm: vm, rm: rm, zoneOf: zoneOf,
               targetCampaignId: cid, campaignTargets: rs[6] };
    });
  }).then(function(x){
    if(off) off.setBundle('field_base',x,{campaign_id:cid}).catch(function(){});
    return x;
  }).catch(function(err){
    if(!off) throw err;
    return off.getBundle('field_base',{campaign_id:cid}).then(function(x){if(x)return withClusterRef(x);throw err;});
  });
}

function zoneOfCluster(c, cluster) {
  return c.zoneOf[normName(cluster)] || '—';
}

/* Chargements à la demande. */

/* Isole une requête de la rubrique entière.
   Avant, les dix requêtes de la sacherie partageaient un seul Promise.all :
   une seule en échec rejetait l'ensemble et vidait les SIX sous-onglets, en
   affichant un message qui ne désignait même pas la requête fautive. C'est ce
   qui s'est produit le 30/08/2026 — une colonne mal nommée dans la lecture des
   sorties a fait tomber le Pilotage, qui n'y touche pas.
   La panne est retenue, jamais avalée : `pannes` remonte jusqu'à l'écran. */
/* Appel RPC tolerant : meme contrat que q() cote appelant (toujours un
   tableau), pour que bagsData() puisse melanger tables et fonctions. */
function rpcq(nom, args) {
  return client().then(function (c) {
    if (!c) return [];
    return c.rpc(nom, args || {}).then(function (r) {
      if (r.error) throw new Error(r.error.message);
      return r.data || [];
    });
  });
}

/* Une source en panne ne doit jamais etre presentee comme un zero mesure. */
function bagPanne(b, source) {
  var p = (b && b.pannes) || [];
  for (var i = 0; i < p.length; i++) if (p[i].source === source) return true;
  return false;
}

function tolerant(pannes, source, promesse, repli) {
  return promesse.catch(function (e) {
    var msg = (e && e.message) || String(e);
    pannes.push({ source: source, message: msg });
    try { console.warn('[FB sacherie] ' + source + ' : ' + msg); } catch (x) {}
    return repli;
  });
}

function bagsData() {
  var off=global.ANAGROCI_OFFLINE,cid=campId();
  if(off&&!off.isOnline()) return off.getBundle('bags',{campaign_id:cid}).then(function(x){
    if(!x) throw new Error('Mode hors ligne non préparé : aucun état de sacherie local.');
    return x;
  });
  return FBStore.get('bags', function () {
    var pannes = [];
    function t(source, promesse, repli) { return tolerant(pannes, source, promesse, repli); }
    return Promise.all([
      t('sacherie_ct_cluster_stock', q('sacherie_ct_cluster_stock', '*', 50), []),
      t('sacherie_ct_rt_stock', q('sacherie_ct_rt_stock', '*', 400), []),
      /* Demandes triées côté serveur : jamais « récentes » par hasard. */
      t('ops_bag_requests', q('ops_bag_requests', 'id,request_code,channel,campaign,cluster,rt_id,requested_qty,approved_qty,released_qty,received_qty,status,requested_at,approved_at,expires_at,closed_reason,notes,destination_location_code,source_location_code', 100,
        function (r) { return r.order('requested_at', { ascending: false }); }), []),
      t('aflp_bag_envelopes', q('aflp_bag_envelopes', 'id,campaign,approved_qty,status,approved_at', 20), []),
      t('aflp_bag_cluster_allocations', q('aflp_bag_cluster_allocations', 'id,envelope_id,cluster,allocated_qty', 60), []),
      /* Registre des locations : les codes réels (AFLP-CL-…, AFLP-RT-…) sont
         la clé de voûte — une demande sans code réel ne peut pas se libérer. */
      t('rcn_jute_locations', q('rcn_jute_locations', 'code,scope_type,cluster,rt_id,producteur_id,nom,actif', 800), []),
      /* Colonne canonique de la sortie : released_at (défaut now()). La table
         n'a jamais porté de created_at. */
      t('ops_bag_releases', q('ops_bag_releases', 'id,client_release_id,request_id,qty,source_location_code,destination_location_code,released_by,proof_url,notes,released_at', 60,
        function (r) { return r.order('released_at', { ascending: false }); }), []),
      t('sacherie_ct_global_stock', q('sacherie_ct_global_stock', '*', 1), []),
      t('rcn_jute_loss_requests', q('rcn_jute_loss_requests', 'id,location_code,state,qty,motif,statut,submitted_at', 50,
        function (r) { return r.order('submitted_at', { ascending: false }); }), []),
      t('sacherie_ct_latest_inventory', q('sacherie_ct_latest_inventory', 'id,location_code,state,theoretical_qty,counted_qty,difference_qty,motif,reconciliation_status,counted_at', 60), []),
      /* Stock physique par emplacement et par etat : seule source permettant
         de calculer une disponibilite emplacement par emplacement (§ DISPONIBLE).
         Un disponible global calcule en « physique global - reserve global »
         masquerait une indisponibilite locale. */
      t('rcn_jute_v_stock', q('rcn_jute_v_stock', 'location_code,state,qty', 1000), []),
      /* Demandes ENCORE OUVERTES, filtrees COTE SERVEUR : le reserve ne doit
         jamais se calculer sur une liste frontale tronquee (100 lignes). */
      t('ops_bag_requests (ouvertes)', q('ops_bag_requests', 'id,request_code,cluster,rt_id,requested_qty,approved_qty,released_qty,received_qty,status,expires_at,source_location_code,destination_location_code', 500,
        function (r) { return r.in('status', ['GM_APPROVED', 'BM_APPROVED', 'READY_FOR_RELEASE', 'PARTIALLY_RELEASED']); }), []),
      t('rcn_jute_transfers', q('rcn_jute_transfers', 'id,from_location,to_location,state,qty_sent,qty_received,statut,sent_at,received_at,ecart,motif_ecart,document_ref', 100,
        function (r) { return r.order('sent_at', { ascending: false }); }), []),
      /* Etat d'inventaire calcule PAR LE SERVEUR sur la date du dernier
         comptage. Le front ne deduit plus « inventorie » de l'existence
         d'une ligne d'inventaire quelque part dans l'historique. */
      t('sacherie_ct_inventaires_dus', rpcq('sacherie_ct_inventaires_dus',
        { p_scope: null, p_code: null, p_pertinents_seulement: true }), [])
    ]).then(function (rs) {
      return { clusterStock: rs[0], rtStock: rs[1], requests: rs[2], envelopes: rs[3], allocations: rs[4],
        locations: rs[5], releases: rs[6], global: rs[7][0] || {}, pertes: rs[8], inventaires: rs[9],
        stockParLieu: rs[10], ouvertes: rs[11], transferts: rs[12], inventairesDus: rs[13],
        pannes: pannes };
    });
  }).then(function (b) {
    /* Un chargement dégradé ne se met pas en cache : sur une liaison de terrain,
       une coupure d'une seconde figerait sinon un écran amputé pendant 45 s.
       FBStore.get a déjà rangé la valeur quand on arrive ici — d'où l'oubli
       après coup plutôt qu'avant. Aucune relance automatique : c'est la
       navigation suivante qui retentera. */
    if (b && b.pannes && b.pannes.length) FBStore.invalidate('bags');
    else if(off) off.setBundle('bags',b,{campaign_id:cid}).catch(function(){});
    return b;
  }).catch(function(err){
    if(!off) throw err;
    return off.getBundle('bags',{campaign_id:cid}).then(function(x){if(x)return x;throw err;});
  });
}

/* Nomme ce qui manque. Un tableau vide parce que la requête a échoué se lit
   sinon exactement comme un tableau vide parce qu'il n'y a rien à montrer :
   c'est la confusion qui a fait passer l'incident du 30/08 pour un écran
   « sans données » plutôt que pour une panne. */
function bagsPannesNotice(b) {
  var p = (b && b.pannes) || [];
  if (!p.length) return '';
  /* .notice est un conteneur flex : tout le corps tient dans UN seul enfant,
     sinon la liste se range en colonne à côté du libellé au lieu d'en dessous. */
  return '<div class="notice danger"><b>Données partielles :</b><div>' +
    p.length + (p.length > 1 ? ' jeux de données n’ont' : ' jeu de données n’a') +
    ' pas pu être chargé. Les tableaux concernés sont vides parce que la lecture ' +
    'a échoué, pas parce qu’il n’y a rien : les chiffres affichés sont incomplets.' +
    '<ul class="ops-pannes">' + p.map(function (x) {
      return '<li><code>' + esc(x.source) + '</code> — ' + esc(x.message) + '</li>';
    }).join('') + '</ul></div></div>';
}
function cashData() {
  var off=global.ANAGROCI_OFFLINE,cid=campId();
  if(off&&!off.isOnline()) return off.getBundle('cash',{campaign_id:cid}).then(function(x){
    if(!x) throw new Error('Mode hors ligne non préparé : aucun état de caisse local.');
    return x;
  });
  return FBStore.get('cash', function () {
    return Promise.all([
      q('avances', 'id,date,cluster,rt_id,rt_nom,source,montant,motif,statut,cycle_id,cycle_statut,volume_finance_kg,prix_reference_kg,created_by_nom,created_at', 500),
      q('reconciliations', 'id,date,cluster,rt_id,rt_nom,cash_restant,valeur_stock,total_avance,total_paye,ecart,statut,created_at', 500)
        .catch(function () { return []; })
    ]).then(function (rs) { return { avances: rs[0], recons: rs[1] }; });
  }).then(function(x){
    if(off) off.setBundle('cash',x,{campaign_id:cid}).catch(function(){});
    return x;
  }).catch(function(err){
    if(!off) throw err;
    return off.getBundle('cash',{campaign_id:cid}).then(function(x){if(x)return x;throw err;});
  });
}
/* Lecture de contrôle RT distincte des gardes historiques d'achat/dotation.
   Aucune opération, validation ou référence justificative n'est créée ici.
   Une réconciliation ne possède pas de campaign_id : elle ne peut pas servir
   à certifier une caisse de campagne. Ne pas substituer un ancien cache. */
function cashAuditData(rtId) {
  var cid=campId(), off=global.ANAGROCI_OFFLINE;
  var unavailable=function(message){return {complete:false,campaignId:cid,avances:[],achats:[],recons:null,message:message};};
  if (!cid) return Promise.resolve(unavailable('Campagne active non renseignée.'));
  if (off&&!off.isOnline()) return Promise.resolve(unavailable('Hors connexion : aucune lecture de caisse de campagne vérifiable. Les règles d’achat hors ligne restent inchangées.'));
  return client().then(function(cl){
    if(!cl) return unavailable('Client de lecture indisponible.');
    return Promise.all([
      q('avances','id,local_id,campaign_id,date,cluster,rt_id,rt_nom,source,montant,motif,statut,cycle_id,cycle_statut,created_at',50000,function(r){r=r.eq('campaign_id',cid);return rtId?r.eq('rt_id',rtId):r;}),
      q('achats','id,local_id,campaign_id,date,cluster,rt_id,rt_nom,montant,statut_validation,rejet,mode_paiement,numero_recu,cash_statut',50000,function(r){r=r.eq('campaign_id',cid);return rtId?r.eq('rt_id',rtId):r;}),
      /* Repère historique seulement : la table n'a pas de campagne. Pas de montant ni solde lu. */
      q('reconciliations','id,rt_id,statut,created_at',500,function(r){return (rtId?r.eq('rt_id',rtId):r).order('created_at',{ascending:false});})
        .catch(function(){return null;})
    ]).then(function(rs){
      if(cid!==campId()) return unavailable('Campagne changée pendant la lecture : actualiser.');
      var complete=rs[0].length<50000&&rs[1].length<50000;
      return {complete:complete,campaignId:cid,avances:rs[0],achats:rs[1],recons:rs[2],message:complete?'':'Limite de lecture atteinte : totaux non calculables.'};
    });
  }).catch(function(){return unavailable('Lecture de caisse impossible : données non renseignées, pas zéro.');});
}
function cashAuditValue(v){
  return v==null||String(v).trim()===''||typeof v==='boolean'||!Number.isSafeInteger(Number(v))||Number(v)<0?'Non renseigné':money(v);
}
function cashAuditPurchases(data,rtId,query,page){
  var needle=String(query||'').trim().toLowerCase(), size=100;
  var rows=data.achats.filter(function(a){
    return a&&a.campaign_id===data.campaignId&&(!rtId||a.rt_id===rtId)&&(!needle||String(a.numero_recu||'').toLowerCase().indexOf(needle)>=0);
  });
  var max=Math.max(0,Math.ceil(rows.length/size)-1);
  page=Math.max(0,Math.min(max,page||0));
  return {page:page,max:max,count:rows.length,html:table(['Date','RT','Montant saisi','Mode de paiement','N° reçu','Validation','État caisse','Paiement vérifié'],
    rows.slice(page*size,(page+1)*size).map(function(a){
      return '<tr><td>'+date(a.date)+'</td><td>'+esc(a.rt_nom||'—')+'</td><td>'+cashAuditValue(a.montant)+'</td><td>'+esc(a.mode_paiement||'—')+'</td><td>'+esc(a.numero_recu||'Non renseigné')+'</td><td>'+badge(a.statut_validation)+'</td><td>'+badge(a.cash_statut||'Non renseigné')+'</td><td>Non renseigné</td></tr>';
    }))};
}
function cashAuditBind(data,rtId){
  var search=document.getElementById('cashAuditReceipt'), prev=document.getElementById('cashAuditPrev'), next=document.getElementById('cashAuditNext'),
    box=document.getElementById('cashAuditResults'), info=document.getElementById('cashAuditCount'), page=0;
  if(!search||!prev||!next||!box||!info)return;
  function update(){
    var x=cashAuditPurchases(data,rtId,search.value,page);page=x.page;
    box.innerHTML=x.html;info.textContent=num(x.count)+' ligne(s) lue(s) · page '+(page+1)+' / '+(x.max+1)+(data.complete?'':' · lecture incomplète');
    prev.disabled=page===0;next.disabled=page===x.max;
  }
  search.addEventListener('input',function(){page=0;update();});
  prev.addEventListener('click',function(){page--;update();});
  next.addEventListener('click',function(){page++;update();});
  update();
}
function cashAuditView(data, rtId) {
  var sop=global.ANAGROCI_RT_SOP;
  if(!sop||!sop.declaredCash) return danger('Moteur de contrôle SOP indisponible : aucun solde officiel calculable.');
  var report=sop.declaredCash(data.avances,data.achats,{campaignId:data.campaignId,rtId:rtId||null,complete:data.complete});
  var value=cashAuditValue, open=Object.create(null), history=Object.create(null);
  data.avances.forEach(function(a){
    if(a&&a.campaign_id===data.campaignId&&(!rtId||a.rt_id===rtId)&&a.rt_id&&a.cycle_id&&
       !/^(ANNULE|REJET|VOID|CANCEL)/.test(normName(a.statut))&&/^(OPEN|EN COURS|ACTIF|ACTIVE)$/.test(normName(a.cycle_statut)))open[a.rt_id+'|'+a.cycle_id]=true;
  });
  (data.recons||[]).forEach(function(r){
    if(!r.rt_id||!r.created_at||isNaN(Date.parse(r.created_at)))return;
    if(!history[r.rt_id]||Date.parse(r.created_at)>Date.parse(history[r.rt_id].created_at))history[r.rt_id]=r;
  });
  function historyLabel(id){
    var r=history[id];
    return r?'Dernier état historique : '+esc(r.statut||'Non renseigné')+' · '+date(r.created_at)+' · campagne non établie':
      'À vérifier · '+(data.recons==null?'historique non disponible':data.recons.length>=500?'historique partiel':'aucun rapprochement lu');
  }
  var first=cashAuditPurchases(data,rtId,'',0);
  var hint=data.message?'<div class="notice warn">'+esc(data.message)+'</div>':'';
  return hint + '<section class="card"><div class="card-head"><div><h2>Contrôle SOP RT : situation documentaire</h2>'+
    '<p>Avances et achats déclarés pour la campagne active, dans le périmètre de lecture autorisé. Un achat saisi, le mode de paiement ou une validation UH ne prouvent pas un paiement.</p></div></div>'+
    kpis([
      ['Avances enregistrées',value(report.advanceRecorded),'remise effective non vérifiée'],
      ['Achats saisis',value(report.purchaseRecorded),'non rejetés · paiement non vérifié'],
      ['Avances réellement remises','Non renseigné','justificatif Finance non établi ; signature papier RT complémentaire'],
      ['Achats réellement payés','Non renseigné','preuve de paiement non disponible'],
      ['Fonds restitués','Non renseigné','registre des restitutions absent'],
      ['Solde financier RT','Non renseigné','aucun solde officiel certifiable'],
      ['Cycles en cours déclarés',data.complete?num(Object.keys(open).length):'Non renseigné','campagne active · statuts saisis'],
      ['RT à contrôler',report.complete?num(report.rows.length):'Non renseigné','preuve de campagne non établie']
    ]) +
    '<div class="notice info"><b>Contrôle de caisse :</b> les montants confirmés ne sont pas encore établis. Les enlèvements ne déduisent jamais l’argent. Rien n’est validé depuis cet écran. Si la garde d’achat ou de nouvelle avance bloque, contrôler l’avance, les reçus, la preuve de paiement et le rapprochement avec le chef d’unité ; les règles serveur existantes restent inchangées.</div>'+
    (report.orphans||report.invalid||report.duplicates?'<div class="notice warn">'+num(report.orphans)+' ligne(s) sans RT ou identifiant · '+num(report.invalid)+' anomalie(s) de valeur / doublon conflictuel · '+num(report.duplicates)+' doublon(s) à vérifier.</div>':'')+
    '<div class="ops-actions"><a class="btn secondary" href="./rt-sop-weekly-print.html" target="_blank" rel="noopener">Fiche hebdomadaire RT à imprimer</a></div></section>'+
    '<section class="card"><div class="card-head"><div><h2>Déclarations par RT · campagne '+esc(campCode())+'</h2>'+
    '<p>Les montants saisis sont indicatifs. Aucun écart arithmétique n’est présenté comme argent disponible. Achats en attente de rapprochement = statut de paiement inconnu.</p></div></div>'+
    table(['RT','Cluster','Avances déclarées','Achats déclarés','Paiement confirmé','Retour confirmé','Solde financier','Rapprochement à contrôler'],
      report.rows.map(function(r){return '<tr><td><a class="ops-link" href="#rt/'+encodeURIComponent(r.rtId)+'/caisse"><b>'+esc(r.nom||'RT identifié')+'</b></a></td><td>'+esc(r.cluster||'—')+'</td><td>'+value(r.advances)+'</td><td>'+value(r.purchases)+'</td><td>Non renseigné</td><td>Non renseigné</td><td>Non renseigné</td><td>'+historyLabel(r.rtId)+'</td></tr>';}))+'</section>'+
    '<section class="card"><div class="card-head"><div><h2>Avances déclarées · références existantes</h2><p>Le motif et le cycle ne prouvent pas une remise de fonds.</p></div></div>'+
    table(['Date','RT','Cluster','Montant saisi','Source','Motif','Cycle','Statut'],
      data.avances.filter(function(a){return a&&a.campaign_id===data.campaignId&&(!rtId||a.rt_id===rtId);}).slice(0,100).map(function(a){
        return '<tr><td>'+date(a.date)+'</td><td>'+esc(a.rt_nom||'—')+'</td><td>'+esc(a.cluster||'—')+'</td><td>'+value(a.montant==null||a.montant===''?null:a.montant)+'</td><td>'+esc(a.source||'—')+'</td><td>'+esc(a.motif||'—')+'</td><td>'+esc(a.cycle_id||'—')+'</td><td>'+badge(a.cycle_statut||a.statut)+'</td></tr>';
      }))+'</section>'+
    '<section class="card"><div class="card-head"><div><h2>Achats déclarés · reçu et mode</h2><p>Références saisies disponibles, sans prétendre qu’elles attestent le paiement ou imposer une nouvelle signature.</p></div></div>'+
    '<div class="ops-form-grid">'+field('Rechercher un numéro de reçu','<input id="cashAuditReceipt" type="search" placeholder="N° reçu">')+'</div>'+
    '<div class="ops-actions" style="margin:8px 0"><button type="button" class="btn secondary" id="cashAuditPrev" disabled>Précédent</button><button type="button" class="btn secondary" id="cashAuditNext" '+(first.max?'':'disabled')+'>Suivant</button><span id="cashAuditCount" class="muted">'+num(first.count)+' ligne(s) lue(s)</span></div>'+
    '<div id="cashAuditResults">'+first.html+'</div></section>';
}
/* Les cinq onglets lisent uniquement le résultat de cashAuditData. Aucun RPC
   financier ni option navigateur ne peut activer une écriture sur cette route. */
var cashAuditTabs=[['home','Accueil'],['advance','Avances'],['purchase','Achats payés'],['return','Restitutions'],['history','Historique']];
function cashAuditScoped(data,rt){
  function scope(a){return a&&a.campaign_id===data.campaignId&&(!rt||a.rt_id===rt);}
  return {avances:data.avances.filter(scope),achats:data.achats.filter(scope)};
}
function cashAuditTabbedView(data){
  var d=cashAuditScoped(data,''), ids=Object.create(null);
  d.avances.concat(d.achats).forEach(function(a){if(a.rt_id)ids[a.rt_id]=(a.rt_nom||'RT identifié')+' · '+(a.cluster||'—');});
  var options=Object.keys(ids).sort(function(a,b){return ids[a].localeCompare(ids[b]);}).map(function(id){return '<option value="'+esc(id)+'">'+esc(ids[id])+'</option>';}).join('');
  return (data.message?'<div class="notice warn">'+esc(data.message)+'</div>':'')+
    '<section class="card"><div class="card-head"><div><h2>Caisse RT · campagne '+esc(campCode())+'</h2><p>Lecture seule · périmètre autorisé. Les déclarations ne sont pas des preuves de remise ou de paiement.</p></div></div>'+
    '<div class="ops-actions" role="tablist" aria-label="Caisse et avances">'+cashAuditTabs.map(function(t,i){return '<button type="button" class="btn '+(i?'secondary':'primary')+'" role="tab" aria-selected="'+(!i)+'" aria-controls="cashAuditPanel" id="cashAuditTab_'+t[0]+'">'+t[1]+'</button>';}).join('')+'</div>'+
    '<div class="ops-form-grid">'+field('Filtrer par RT','<select id="cashAuditRt"><option value="">Tous les RT autorisés</option>'+options+'</select>')+'</div></section>'+
    '<div id="cashAuditPanel" role="tabpanel" aria-labelledby="cashAuditTab_home">'+cashAuditTabPanel(data,'','home')+'</div>';
}
function cashAuditTabPanel(data,rt,tab){
  var d=cashAuditScoped(data,rt), sop=global.ANAGROCI_RT_SOP;
  function card(title,hint,body){return '<section class="card"><div class="card-head"><div><h2>'+title+'</h2><p>'+hint+'</p></div></div>'+body+'</section>';}
  if(tab==='home'){
    if(!sop||!sop.declaredCash)return danger('Moteur de contrôle SOP indisponible : aucun solde officiel calculable.');
    var report=sop.declaredCash(d.avances,d.achats,{campaignId:data.campaignId,rtId:rt||null,complete:data.complete}),open=Object.create(null);
    d.avances.forEach(function(a){if(a.rt_id&&a.cycle_id&&!/^(ANNULE|REJET|VOID|CANCEL)/.test(normName(a.statut))&&/^(OPEN|EN COURS|ACTIF|ACTIVE)$/.test(normName(a.cycle_statut)))open[a.rt_id+'|'+a.cycle_id]=true;});
    return card('Situation financière','Aucun montant confirmé n’est actuellement certifiable.',
      kpis([['Avances réellement remises','Non renseigné','preuve Finance non établie'],['Achats réellement payés','Non renseigné','paiement effectif non établi'],['Fonds restitués','Non renseigné','registre des restitutions absent'],['Solde financier RT','Non renseigné','aucun solde officiel certifiable']])+
      '<div class="notice info"><b>Déclarations seulement :</b> avances enregistrées : '+cashAuditValue(report.advanceRecorded)+' · achats saisis : '+cashAuditValue(report.purchaseRecorded)+'. Cycles en cours déclarés : '+(report.complete?num(Object.keys(open).length):'Non renseigné')+' · RT à contrôler : '+(report.complete?num(report.rows.length):'Non renseigné')+'.</div>'+
      (report.orphans||report.invalid||report.duplicates?'<div class="notice warn">'+num(report.orphans)+' ligne(s) sans RT ou identifiant · '+num(report.invalid)+' anomalie(s) de valeur / doublon conflictuel · '+num(report.duplicates)+' doublon(s) à vérifier.</div>':'')+
      '<p>Si une avance ou un achat est bloqué, contrôler les justificatifs et le rapprochement avec le chef d’unité. Les enlèvements ne déduisent jamais l’argent.</p><div class="ops-actions"><a class="btn secondary" href="./rt-sop-weekly-print.html" target="_blank" rel="noopener">Fiche hebdomadaire RT à imprimer</a></div>');
  }
  if(tab==='return')return card('Restitutions de fonds','Aucun registre de restitution confirmé disponible pour cette campagne.','<div class="notice info">Montant des fonds restitués : <b>Non renseigné</b>. Aucun retour ni solde n’est présumé.</div>');
  var configs={
    advance:['Avances déclarées','Le motif, le cycle et la source déclarée ne prouvent pas une remise de fonds.','Rechercher RT, date, cycle ou source'],
    purchase:['Achats déclarés · paiement à vérifier','Mode, reçu ou validation ne constituent pas une preuve de paiement. Aucun achat n’est marqué payé par cet écran.','Rechercher un numéro de reçu'],
    history:['Historique documentaire','Déclarations de campagne et états historiques séparés : la campagne des rapprochements n’est pas établie.','Rechercher RT, date, référence ou statut']
  },c=configs[tab];
  return card(c[0],c[1],'<div class="ops-form-grid">'+field(c[2],'<input id="cashAuditReceipt" type="search" placeholder="'+esc(c[2])+'">')+'</div>'+
    '<div class="ops-actions" style="margin:8px 0"><button type="button" class="btn secondary" id="cashAuditPrev" disabled>Précédent</button><button type="button" class="btn secondary" id="cashAuditNext">Suivant</button><span id="cashAuditCount" class="muted"></span></div><div id="cashAuditResults"></div>');
}
function cashAuditTabRows(data,rt,tab,query,page){
  if(tab==='purchase')return cashAuditPurchases(data,rt,query,page);
  var d=cashAuditScoped(data,rt),needle=String(query||'').trim().toLowerCase(),rows=[],cols;
  if(tab==='advance'){
    cols=['Date','RT','Cluster','Montant saisi','Source','Motif','Cycle','Statut','Remise vérifiée'];
    rows=d.avances.map(function(a){return {date:a.date,search:[a.date,a.rt_nom,a.cluster,a.source,a.motif,a.cycle_id,a.statut].join(' '),html:'<tr><td>'+date(a.date)+'</td><td>'+esc(a.rt_nom||'—')+'</td><td>'+esc(a.cluster||'—')+'</td><td>'+cashAuditValue(a.montant)+'</td><td>'+esc(a.source||'—')+'</td><td>'+esc(a.motif||'—')+'</td><td>'+esc(a.cycle_id||'—')+'</td><td>'+badge(a.cycle_statut||a.statut)+'</td><td>Non renseigné</td></tr>'};});
  }else{
    cols=['Date','RT','Nature','Montant déclaré','Référence / statut','Périmètre'];
    var known=Object.create(null);
    function entry(a,type,reference){
      if(a.rt_id)known[a.rt_id]=a.rt_nom||'RT identifié';
      rows.push({date:a.date,search:[a.date,a.rt_nom,type,reference].join(' '),html:'<tr><td>'+date(a.date)+'</td><td>'+esc(a.rt_nom||'—')+'</td><td>'+type+'</td><td>'+cashAuditValue(a.montant)+'</td><td>'+esc(reference||'—')+'</td><td>Campagne active · déclaration</td></tr>'});
    }
    d.avances.forEach(function(a){entry(a,'Avance déclarée',a.cycle_id||a.source);});
    d.achats.forEach(function(a){entry(a,'Achat saisi',a.numero_recu);});
    (data.recons||[]).forEach(function(r){if(!r.rt_id||!known[r.rt_id])return;rows.push({date:r.created_at,search:[r.created_at,known[r.rt_id],r.statut].join(' '),html:'<tr><td>'+date(r.created_at)+'</td><td>'+esc(known[r.rt_id])+'</td><td>État historique : '+esc(r.statut||'Non renseigné')+'</td><td>Non renseigné</td><td>À vérifier</td><td>campagne non établie</td></tr>'});});
  }
  rows=rows.filter(function(r){return !needle||r.search.toLowerCase().indexOf(needle)>=0;}).sort(function(a,b){return String(b.date||'').localeCompare(String(a.date||''));});
  var max=Math.max(0,Math.ceil(rows.length/100)-1);page=Math.max(0,Math.min(max,page||0));
  return {page:page,max:max,count:rows.length,html:table(cols,rows.slice(page*100,(page+1)*100).map(function(r){return r.html;}))+
    (tab==='history'&&(data.recons==null||data.recons.length>=500)?'<p class="muted">Historique de rapprochement non disponible ou partiel : à vérifier.</p>':'')};
}
function cashAuditTabsBind(data){
  var tab='home',rt='',panel=document.getElementById('cashAuditPanel'),select=document.getElementById('cashAuditRt');
  if(!panel||!select)return;
  function show(){
    cashAuditTabs.forEach(function(t){var el=document.getElementById('cashAuditTab_'+t[0]);if(el){el.className='btn '+(t[0]===tab?'primary':'secondary');if(el.setAttribute)el.setAttribute('aria-selected',String(t[0]===tab));}});
    if(panel.setAttribute)panel.setAttribute('aria-labelledby','cashAuditTab_'+tab);
    panel.innerHTML=cashAuditTabPanel(data,rt,tab);
    if(tab==='home'||tab==='return')return;
    var search=document.getElementById('cashAuditReceipt'),prev=document.getElementById('cashAuditPrev'),next=document.getElementById('cashAuditNext'),box=document.getElementById('cashAuditResults'),info=document.getElementById('cashAuditCount'),page=0;
    if(!search||!prev||!next||!box||!info)return;
    function update(){var x=cashAuditTabRows(data,rt,tab,search.value,page);page=x.page;box.innerHTML=x.html;info.textContent=num(x.count)+' ligne(s) lue(s) · page '+(page+1)+' / '+(x.max+1)+(data.complete?'':' · lecture incomplète');prev.disabled=page===0;next.disabled=page===x.max;}
    search.value='';search.addEventListener('input',function(){page=0;update();});prev.addEventListener('click',function(){page--;update();});next.addEventListener('click',function(){page++;update();});update();
  }
  cashAuditTabs.forEach(function(t){var el=document.getElementById('cashAuditTab_'+t[0]);if(el)el.addEventListener('click',function(){tab=t[0];show();});});
  select.addEventListener('change',function(){rt=select.value;show();});show();
}
/* Règle caisse conservée : une nouvelle avance exige la réconciliation de la précédente. */
function lastReconByRt(recons) {
  var m = {};
  recons.forEach(function (r) {
    var k = r.rt_id || normName(r.rt_nom);
    if (!m[k] || new Date(r.created_at) > new Date(m[k].created_at)) m[k] = r;
  });
  return m;
}
/* Réseau 24/11/2026 : hors ligne, la carte des villages restait sur son squelette (aucun
   repli ici, aucune erreur interceptée dans renderHubs). Les hubs sont désormais gardés sur
   l'appareil comme les référentiels ; sans copie locale, la carte s'affiche quand même et
   place chaque hub au barycentre de ses villages. */
function hubsData() {
  var off = global.ANAGROCI_OFFLINE, cid = campId(), vide = { logHubs: [], hubs: [], local: true };
  function local() {
    if (!off) return Promise.resolve(vide);
    return off.getBundle('hubs', { campaign_id: cid }).then(function (x) { return x ? Object.assign({ local: true }, x) : vide; }).catch(function () { return vide; });
  }
  if (off && !off.isOnline()) return local();
  return FBStore.get('hubs', function () {
    return Promise.all([
      q('log_hubs', 'cluster,zone,hub_nom,statut_hub,potentiel_mt,distance_km,etat_route,commentaire,updated_at', 50),
      q('hubs_clusters', 'id_hub,nom,region,departement,localite,gps_lat,gps_lng,distance_usine_gps,distance_usine_routiere,statut,deleted', 100)
    ]).then(function (rs) {
      return { logHubs: rs[0], hubs: rs[1].filter(function (h) { return !h.deleted; }) };
    });
  }).then(function (x) {
    if (off) off.setBundle('hubs', x, { campaign_id: cid }).catch(function () {});
    return x;
  }).catch(function () { return local(); });
}
function sustainabilityData() {
  return FBStore.get('sust', function () {
    return q('farmer_sustainability_dashboard_v', '*', 400);
  });
}

/* Agrégats dérivés des référentiels — calculés une fois par cache. */
function derive(c) {
  var byVillageBuy = {}, byRtBuy = {}, lastRtBuy = {};
  var buyKg = 0, buyVal = 0, dayKg = 0, weekKg = 0;
  var now = Date.now();
  c.achats.forEach(function (a) {
    var kg = n(a.poids_net);
    buyKg += kg; buyVal += n(a.montant);
    byVillageBuy[a.village_id] = (byVillageBuy[a.village_id] || 0) + kg;
    if (a.rt_id) {
      byRtBuy[a.rt_id] = (byRtBuy[a.rt_id] || 0) + kg;
      var d = a.date || a.created_at;
      if (d && (!lastRtBuy[a.rt_id] || new Date(d) > new Date(lastRtBuy[a.rt_id]))) lastRtBuy[a.rt_id] = d;
    }
    var t = new Date(a.date || a.created_at || 0).getTime();
    if (now - t < 86400000) dayKg += kg;
    if (now - t < 7 * 86400000) weekKg += kg;
  });
  var rtByVillage = {};
  c.rts.forEach(function (r) { if (r.village_id) (rtByVillage[r.village_id] = rtByVillage[r.village_id] || []).push(r); });
  var farmersByRt = {}, farmersByVillage = {};
  c.farmers.forEach(function (f) {
    if (f.rt_id) farmersByRt[f.rt_id] = (farmersByRt[f.rt_id] || 0) + 1;
    if (f.village_id) farmersByVillage[f.village_id] = (farmersByVillage[f.village_id] || 0) + 1;
  });
  var potMT = 0, secMT = 0;
  c.villages.forEach(function (v) {
    var s3 = (v.data && v.data.s3) || {};
    potMT += n(s3.potentielMT);
    secMT += n(s3.potentielSecuriseMT);
  });
  return { buyKg: buyKg, buyVal: buyVal, dayKg: dayKg, weekKg: weekKg,
           byVillageBuy: byVillageBuy, byRtBuy: byRtBuy, lastRtBuy: lastRtBuy,
           rtByVillage: rtByVillage, farmersByRt: farmersByRt, farmersByVillage: farmersByVillage,
           potMT: potMT, secMT: secMT };
}

/* ------------------------------------------------------------------ vue d'ensemble */

function renderOverview() {
  paint(head('Vue d’ensemble',
    'Pilotage de la campagne Achat Bord Champ : recensement, achats, sacherie et alertes.',
    '<a class="btn primary" href="#purchases/new">+ Nouvel achat</a><a class="btn secondary" href="#census">Recensement</a>') +
    skeletonPage(6));

  return base().then(function (c) {
    var d = derive(c);
    var activeV = c.villages.filter(function (v) { return v.statut === 'Approuvé BM'; }).length;
    var activeRt = c.rts.filter(function (r) { return r.statut === 'Confirmé'; }).length;
    var noRt = c.villages.filter(function (v) { return !(d.rtByVillage[v.id] || []).length; });
    var noBuy = c.villages.filter(function (v) { return !d.byVillageBuy[v.id]; });
    var idleRt = c.rts.filter(function (r) {
      var last = d.lastRtBuy[r.id];
      return !last || daysSince(last) > 14;
    });

    /* Vue par zone puis par cluster : mêmes référentiels, deux niveaux de lecture. */
    var perCluster = {};
    c.villages.forEach(function (v) {
      var k = v.cluster || '—';
      var s = perCluster[k] = perCluster[k] || { zone: zoneOfCluster(c, k), villages: 0, rts: 0, farmers: 0, pot: 0, sec: 0, buy: 0 };
      s.villages++;
      s.rts += (d.rtByVillage[v.id] || []).length;
      s.farmers += d.farmersByVillage[v.id] || 0;
      var s3 = (v.data && v.data.s3) || {};
      s.pot += n(s3.potentielMT); s.sec += n(s3.potentielSecuriseMT);
      s.buy += d.byVillageBuy[v.id] || 0;
    });

    paint(head('Vue d’ensemble',
      'Pilotage de la campagne Achat Bord Champ : recensement, achats, sacherie et alertes.',
      '<a class="btn primary" href="#purchases/new">+ Nouvel achat</a><a class="btn secondary" href="#census">Recensement</a>') +
      kpis([
        ['Achats terrain saisis ' + campCode(), mt(d.buyKg), 'hors achats rejetés'],
        ['Achats du jour', mt(d.dayKg), 'semaine : ' + mt(d.weekKg)],
        ['Montant acheté', money(d.buyVal), c.achats.length + ' achat(s)'],
        ['Villages', String(c.villages.length), activeV + ' approuvé(s) BM'],
        ['RT', String(c.rts.length), activeRt + ' confirmé(s)'],
        ['Producteurs recensés', String(c.farmers.length), 'Farmer Registry']
      ]) +
      kpis(fieldProgress(c, fieldGlobalScope())) +
      /* Canaux AFLP 2027 : un producteur n'est compté qu'une fois (affiliation principale). */
      '<div id="fbChannelKpis"></div>' +
      kpis([
        ['Volume potentiel', mt(d.potMT * 1000), 'recensement villages'],
        ['Volume sécurisé', mt(d.secMT * 1000), 'engagements RT'],
        ['Villages sans RT', String(noRt.length), noRt.length ? 'à couvrir' : 'tous couverts', noRt.length ? 'warn' : ''],
        ['Villages sans achat', String(noBuy.length), 'depuis le début de campagne', noBuy.length > c.villages.length / 2 ? 'warn' : ''],
        ['RT sans activité 14 j', String(idleRt.length), 'aucun achat récent', idleRt.length ? 'warn' : ''],
        ['Alertes', String(noRt.length + idleRt.length), 'détail au Command Center', (noRt.length + idleRt.length) ? 'warn' : '']
      ]) +
      '<div class="grid-2"><section class="card"><div class="card-head"><div><h2>Par zone et cluster</h2>' +
      '<p>Villages, RT, producteurs, potentiel et achats par cluster AFLP.</p></div>' +
      '<div class="ops-route-actions"><a class="btn secondary" href="#hubs">Carte →</a></div></div>' +
      table(['Zone', 'Cluster', 'Villages', 'RT', 'Producteurs', 'Potentiel', 'Sécurisé', 'Acheté'],
        Object.keys(perCluster).sort().map(function (k) {
          var s = perCluster[k];
          return '<tr class="ops-click" onclick="location.hash=\'#hubs/' + encodeURIComponent(k) + '\'">' +
            '<td>' + esc(s.zone) + '</td><td><b>' + esc(k) + '</b></td><td>' + s.villages + '</td>' +
            '<td>' + s.rts + '</td><td>' + s.farmers + '</td><td>' + num(s.pot, 1) + ' MT</td>' +
            '<td>' + num(s.sec, 1) + ' MT</td><td>' + mt(s.buy) + '</td></tr>';
        })) +
      '</section><section class="card"><div class="card-head"><div><h2>Accès rapide</h2>' +
      '<p>Toutes les rubriques restent dans FIELD BUYING.</p></div></div><div class="quick-grid">' +
      '<a class="quick" href="#census"><b>Recensement</b><span>Villages, RT et producteurs.</span><em>Ouvrir →</em></a>' +
      '<a class="quick" href="#purchases"><b>Achat Bord Champ</b><span>Saisir et suivre les achats.</span><em>Ouvrir →</em></a>' +
      '<a class="quick" href="#bags"><b>Sacherie AFLP</b><span>Demandes, sorties et balances RT.</span><em>Ouvrir →</em></a>' +
      '<a class="quick" href="#command"><b>Command Center</b><span>Alertes et exceptions terrain.</span><em>Ouvrir →</em></a>' +
      '</div></section></div>' +
      '<div id="fbCoopEntry"></div>');
    if (global.ANAGROCI_COOP && global.ANAGROCI_COOP.fillOverview) global.ANAGROCI_COOP.fillOverview();
  });
}

/* ------------------------------------------------------------------- recensement */

function censusActions() {
  return '<button class="btn primary ops-cta-create" type="button" onclick="ANAGROCI_FB.openVillageForm()">+ Nouveau village</button>' +
    '<button class="btn primary" type="button" onclick="ANAGROCI_FB.openFarmerForm()">+ Nouveau producteur</button>' +
    '<button class="btn primary" type="button" onclick="ANAGROCI_FB.openRtForm()">+ Nouveau RT</button>';
}
function createHost() { return '<section id="fbFormHost" class="ops-form-card" hidden></section>'; }

function renderCensus() {
  paint(head('Recensement', 'Créer et suivre villages, RT et producteurs — la porte d’entrée du terrain.',
    censusActions()) + createHost() + skeletonPage(4));

  return base().then(function (c) {
    var d = derive(c);
    var recentV = c.villages.slice().sort(function (a, b) { return String(b.id).localeCompare(String(a.id)); }).slice(0, 8);
    paint(head('Recensement', 'Créer et suivre villages, RT et producteurs — la porte d’entrée du terrain.',
      censusActions()) + createHost() +
      kpis([
        ['Villages', String(c.villages.length), c.villages.filter(function (v) { return v.statut === 'Brouillon'; }).length + ' brouillon(s)'],
        ['RT', String(c.rts.length), c.rts.filter(function (r) { return r.statut === 'Pressenti'; }).length + ' pressenti(s)'],
        ['Producteurs', String(c.farmers.length), c.farmers.filter(function (f) { return f.review_required; }).length + ' à revoir'],
        ['Sans parcelle GPS', String(c.farmers.filter(function (f) { return !n(f.gps_mapped_count); }).length), 'parcelle à compléter après campagne — jamais bloquant']
      ]) +
      '<div class="grid-2"><section class="card"><div class="card-head"><div><h2>Derniers villages</h2>' +
      '<p>Le détail complet est dans RT &amp; Villages.</p></div>' +
      '<div class="ops-route-actions"><a class="btn secondary" href="#rt">Tout voir</a></div></div>' +
      table(['Village', 'Cluster', 'RT', 'Producteurs', 'Statut'], recentV.map(function (v) {
        return '<tr><td><b>' + esc(v.village) + '</b></td><td>' + esc(v.cluster || '—') + '</td>' +
          '<td>' + (d.rtByVillage[v.id] || []).length + '</td><td>' + (d.farmersByVillage[v.id] || 0) + '</td>' +
          '<td>' + badge(v.statut) + '</td></tr>';
      })) +
      '</section><section class="card"><div class="card-head"><div><h2>Règles du recensement</h2></div></div>' +
      '<div class="notice ok"><b>Règle campagne ' + esc(campCode()) + ' :</b> la parcelle/GPS est facultative. Son absence ne bloque ' +
      'jamais la création du producteur ni l’achat — afficher « Parcelle à compléter après campagne ».</div>' +
      '<div class="notice info">Le code producteur est généré automatiquement par village. ' +
      'Les doublons (nom, téléphone) sont détectés avant enregistrement.</div></section></div>');
  });
}

/* --- Formulaire village : réutilise la structure s1…s9 du recensement FBMS. --- */

/* ==================== formulaires riches — recensement complet ====================
   Mêmes données que l'ancien FBMS (villages.data s1…s9, dossier RT, enrôlement
   producteur), présentées en sections progressives : un dossier incomplet reste
   utilisable, la règle 2027 (parcelle/GPS jamais bloquante) est intacte.
   Trois niveaux : Minimum opérationnel → Profil enrichi → Dossier complet. */

/* Référentiel officiel des régions et départements de Côte d'Ivoire — identique
   à celui du recensement historique ; la région est dérivée du département. */
var REGIONS = [
  { region: 'Gbêkê', departements: ['Bouaké', 'Béoumi', 'Botro', 'Sakassou'] },
  { region: 'Bélier', departements: ['Yamoussoukro', 'Attiégouakro', 'Didiévi', 'Djékanou', 'Tiébissou', 'Toumodi'] },
  { region: 'Hambol', departements: ['Katiola', 'Dabakala', 'Niakaramandougou'] },
  { region: 'Worodougou', departements: ['Séguéla', 'Kani'] },
  { region: 'Béré', departements: ['Mankono', 'Dianra', 'Kounahiri'] },
  { region: 'Bagoué', departements: ['Boundiali', 'Kouto', 'Tengréla'] },
  { region: 'Poro', departements: ['Korhogo', 'Dikodougou', "M'Bengué", 'Sinématiali'] },
  { region: 'Tchologo', departements: ['Ferkessédougou', 'Kong', 'Ouangolodougou'] },
  { region: 'Agnéby-Tiassa', departements: ['Agboville', 'Sikensi', 'Taabo', 'Tiassalé'] },
  { region: 'Bafing', departements: ['Touba', 'Koro', 'Ouaninou'] },
  { region: 'Bounkani', departements: ['Bouna', 'Doropo', 'Nassian', 'Téhini'] },
  { region: 'Cavally', departements: ['Guiglo', 'Bloléquin', 'Taï', 'Toulepleu'] },
  { region: 'Folon', departements: ['Minignan', 'Kaniasso'] },
  { region: 'Gbôklé', departements: ['Sassandra', 'Fresco'] },
  { region: 'Gôh', departements: ['Gagnoa', 'Oumé'] },
  { region: 'Gontougo', departements: ['Bondoukou', 'Koun-Fao', 'Sandégué', 'Tanda', 'Transua'] },
  { region: 'Grands-Ponts', departements: ['Dabou', 'Grand-Lahou', 'Jacqueville'] },
  { region: 'Guémon', departements: ['Duékoué', 'Bangolo', 'Facobly', 'Kouibly'] },
  { region: 'Haut-Sassandra', departements: ['Daloa', 'Issia', 'Vavoua', 'Zoukougbeu'] },
  { region: 'Iffou', departements: ['Daoukro', "M'Bahiakro", 'Prikro'] },
  { region: 'Indénié-Djuablin', departements: ['Abengourou', 'Agnibilékrou', 'Bettié'] },
  { region: 'Kabadougou', departements: ['Odienné', 'Gbéléban', 'Madinani', 'Samatiguila', 'Séguélon'] },
  { region: 'La Mé', departements: ['Adzopé', 'Akoupé', 'Alépé', 'Yakassé-Attobrou'] },
  { region: 'Lôh-Djiboua', departements: ['Divo', 'Guitry', 'Lakota'] },
  { region: 'Marahoué', departements: ['Bouaflé', 'Sinfra', 'Zuénoula'] },
  { region: 'Moronou', departements: ['Bongouanou', 'Arrah', "M'Batto"] },
  { region: 'Nawa', departements: ['Soubré', 'Buyo', 'Guéyo', 'Méagui'] },
  { region: "N'Zi", departements: ['Dimbokro', 'Bocanda', 'Kouassi-Kouassikro'] },
  { region: 'San-Pédro', departements: ['San-Pédro', 'Tabou'] },
  { region: 'Sud-Comoé', departements: ['Aboisso', 'Adiaké', 'Grand-Bassam', 'Tiapoum'] },
  { region: 'Tonkpi', departements: ['Man', 'Biankouma', 'Danané', 'Sipilou', 'Zouan-Hounien'] },
  { region: 'Abidjan (district)', departements: ['Abidjan', 'Anyama'] }
];

function val(id) { var e = document.getElementById(id); return e ? String(e.value || '').trim() : ''; }
function numVal(id) { var v = val(id); return v === '' ? null : n(v); }
function chk(id) { var e = document.getElementById(id); return !!(e && e.checked); }
function checkbox(id, label, checked) {
  return '<label class="ops-check"><input type="checkbox" id="' + id + '"' + (checked ? ' checked' : '') + '> ' + esc(label) + '</label>';
}
/* Section dépliable d'un formulaire progressif. */
function section(titre, contenu, open, sous) {
  return '<details class="ops-sec"' + (open ? ' open' : '') + '><summary>' + esc(titre) +
    (sous ? ' <span class="muted">' + esc(sous) + '</span>' : '') + '</summary>' +
    '<div class="ops-sec-body">' + contenu + '</div></details>';
}
/* Barre de complétude : compte les champs marqués data-c non vides dans le
   formulaire. Un dossier incomplet reste UTILISABLE — la barre informe, elle ne
   bloque jamais. */
function completenessBar(formId) {
  return '<div class="ops-progressline"><div class="ops-progresstrack"><i id="' + formId + '_fill"></i></div>' +
    '<span id="' + formId + '_pct" class="muted">0 %</span>' +
    '<span id="' + formId + '_level" class="badge info">Minimum opérationnel</span></div>';
}
function bindCompleteness(formId) {
  var form = document.getElementById(formId);
  if (!form) return function () {};
  function refresh() {
    var fields = [].slice.call(form.querySelectorAll('[data-c]'));
    var done = fields.filter(function (e) {
      return e.type === 'checkbox' ? e.checked : String(e.value || '').trim() !== '';
    }).length;
    var pct = fields.length ? Math.round(done / fields.length * 100) : 0;
    var fill = document.getElementById(formId + '_fill');
    var lbl = document.getElementById(formId + '_pct');
    var lvl = document.getElementById(formId + '_level');
    if (fill) fill.style.width = pct + '%';
    if (lbl) lbl.textContent = 'Complétude du dossier : ' + pct + ' %';
    if (lvl) {
      lvl.textContent = pct >= 80 ? 'Dossier complet' : pct >= 45 ? 'Profil enrichi' : 'Minimum opérationnel';
      lvl.className = 'badge ' + (pct >= 80 ? 'ok' : pct >= 45 ? 'info' : 'warn');
    }
    return pct;
  }
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  refresh();
  return refresh;
}
/* Bouton « Utiliser ma position » — facultatif, jamais bloquant. */
function geoButton(latId, lngId) {
  return '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.fillGps(\'' + latId + '\',\'' + lngId + '\')">📍 Utiliser ma position</button>';
}
function fillGps(latId, lngId) {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(function (p) {
    var la = document.getElementById(latId), lo = document.getElementById(lngId);
    if (la) la.value = p.coords.latitude.toFixed(6);
    if (lo) lo.value = p.coords.longitude.toFixed(6);
    var f = la && la.closest('form');
    if (f) f.dispatchEvent(new Event('input'));
  }, function () {}, { enableHighAccuracy: true, timeout: 8000 });
}
var NOTE20 = [['', '—'], ['0', '0'], ['5', '5'], ['10', '10'], ['15', '15'], ['20', '20']];

/* ------------------------------- VILLAGE — recensement complet s1…s9 ---------- */

function openVillageForm(editId) {
  var host = formHost();
  host.innerHTML = '<p class="muted">Ouverture du formulaire…</p>';
  /* Réseau 24/11/2026 : le village ne dépend PAS de la règle de prix d'achat. Ce lien, ajouté
     par erreur avec le correctif des achats (26396f5), bloquait l'ouverture hors ligne
     (« Ouverture du formulaire… » sans fin) et sur toute campagne sans règle de prix. */
  Promise.all([base(), loadProfile()]).then(function (rs) {
    var c = rs[0];
    if (!guardTerrain(host)) return;
    /* Mode édition : mêmes sections, valeurs préremplies, MÊME ligne mise à jour. */
    var editRow = editId ? c.vm[editId] : null;
    if (editRow && !villageInScope(editRow)) {
      host.innerHTML = '<div class="notice danger"><b>Modification non autorisée.</b> ' +
        scopeRefusal('Le village ' + esc(editRow.village || editRow.id) + ' appartient au cluster ' + esc(editRow.cluster || '—') + '.') + '</div>' +
        '<div class="ops-actions"><button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Fermer</button></div>';
      return;
    }
    var E = (editRow && editRow.data) || {};
    var E1 = E.s1 || {}, E2 = E.s2 || {}, E3 = E.s3 || {}, E4 = E.s4 || {}, E5 = E.s5 || {},
        E6 = E.s6 || {}, E7 = E.s7 || {}, E8 = E.s8 || {}, E9 = E.s9 || {};
    function pv(x) { return x == null ? '' : esc(x); }
    /* Unit Head : seul son cluster est proposé (le serveur refuse les autres). */
    var clustersProposes = isClusterScoped()
      ? c.clusters.filter(function (x) { return x.code === myTerrainCluster(); })
      : c.clusters;
    var clusterOpts = selOptions(clustersProposes.map(function (x) { return [x.label, x.label + ' — zone ' + (x.zone_code || '')]; }),
      isClusterScoped() && clustersProposes[0] ? clustersProposes[0].label : '');
    var regionOpts = selOptions(REGIONS.map(function (r) { return [r.region, r.region]; }), 'Gbêkê');
    var influence = selOptions([['', '—'], ['Forte', 'Forte'], ['Moyenne', 'Moyenne'], ['Faible', 'Faible']], '');
    var reput = selOptions([['', '—'], ['Excellente', 'Excellente'], ['Bonne', 'Bonne'], ['Moyenne', 'Moyenne'], ['Faible', 'Faible']], '');

    function candidat(i) {
      return section('Candidat RT n° ' + i, '<div class="ops-form-grid">' +
        field('Nom', '<input id="vc' + i + '_nom" data-c maxlength="120">') +
        field('Téléphone', '<input id="vc' + i + '_tel" data-c inputmode="tel">') +
        field('Activité', '<input id="vc' + i + '_act" data-c placeholder="Ex. Producteur, pisteur">') +
        field('Instruction', '<select id="vc' + i + '_ins" data-c><option value="">—</option><option>Lit et écrit</option><option>Lit seulement</option><option>Aucune</option></select>') +
        field('Réputation', '<select id="vc' + i + '_rep" data-c>' + reput + '</select>') +
        field('Équipement', checkbox('vc' + i + '_smart', 'Smartphone') + checkbox('vc' + i + '_bank', 'Compte bancaire') + checkbox('vc' + i + '_wave', 'Compte Wave')) +
        '</div>', false);
    }

    host.innerHTML = '<div class="card-head"><div><h2>' + (editRow ? 'Modifier le village — ' + esc(editRow.village) : 'Nouveau village — fiche de recensement') + '</h2>' +
      '<p>Les 9 sections du recensement terrain. Seuls le nom et le cluster sont requis pour créer le village ' +
      '(minimum opérationnel) ; le reste enrichit le dossier et peut être complété plus tard.</p></div></div>' +
      '<form id="villageForm">' + avisConnexion('le village') + completenessBar('villageForm') +

      section('1. Identification', '<div class="ops-form-grid">' +
        field('Nom du village *', '<input id="vf_nom" data-c required maxlength="120" value="' + pv(editRow && editRow.village) + '">', true) +
        field('Cluster (hub de rattachement) *', '<select id="vf_cluster" data-c required><option value="">Choisir…</option>' + clusterOpts + '</select>') +
        field('Région', '<select id="vf_region" data-c>' + regionOpts + '</select>') +
        field('Département', '<select id="vf_dept" data-c></select>') +
        field('Sous-préfecture', '<input id="vf_sp" data-c value="' + pv(E1.sousPrefecture) + '">') +
        field('Date de visite', '<input id="vf_date" data-c type="date" value="' + new Date().toISOString().slice(0, 10) + '">') +
        field('Enquêteur', '<input id="vf_enq" data-c value="' + esc(profile.nom || '') + '">') +
        '</div>', true) +

      section('2. Localisation & GPS', '<div class="ops-form-grid">' +
        field('Latitude', '<input id="vf_lat" data-c type="number" step="any" placeholder="Facultatif — jamais bloquant" value="' + pv(E1.gpsLat) + '">') +
        field('Longitude', '<input id="vf_lng" data-c type="number" step="any" value="' + pv(E1.gpsLng) + '">') +
        field('&nbsp;', geoButton('vf_lat', 'vf_lng')) +
        field('Distance au hub (km, saisie terrain)', '<input id="vf_dist" data-c type="number" step="any" min="0" value="' + pv(E1.distanceHub) + '">') +
        '</div><p class="muted">La distance routière validée reste gérée par l’audit des distances ' +
        '(validation avec motif) ; la valeur saisie ici sert d’estimation initiale.</p>', false) +

      section('3. Potentiel de production', '<div class="ops-form-grid">' +
        field('Nombre de producteurs estimé', '<input id="vf_nbprod" data-c type="number" min="0" value="' + pv(E3.nbProducteurs) + '">') +
        field('Production moyenne / producteur (kg)', '<input id="vf_prodmoy" data-c type="number" min="0" value="' + pv(E3.prodMoyenneKg) + '">') +
        field('Potentiel (MT)', '<input id="vf_pot" data-c type="number" step="any" min="0" value="' + pv(E3.potentielMT) + '"> <button class="btn secondary" type="button" onclick="ANAGROCI_FB.calcPotentiel()">Calculer</button>') +
        field('Potentiel sécurisé ANAGROCI (MT)', '<input id="vf_sec" data-c type="number" step="any" min="0" value="' + pv(E3.potentielSecuriseMT) + '">') +
        field('Période forte de disponibilité', '<input id="vf_periode" data-c placeholder="Ex. Février – Avril" value="' + pv(E3.periodeForte) + '">') +
        '</div>', false) +

      section('4. Concurrence & achat', '<div id="vf_acheteurs"></div>' +
        '<div class="ops-actions"><button class="btn secondary" type="button" onclick="ANAGROCI_FB.addAcheteur()">+ Ajouter un acheteur concurrent</button></div>' +
        '<div class="ops-form-grid" style="margin-top:10px">' +
        field('Acheteur dominant — nom', '<input id="vf_dom_nom" data-c value="' + pv(E4.dominant && E4.dominant.nom) + '">') +
        field('Acheteur dominant — téléphone', '<input id="vf_dom_tel" data-c inputmode="tel" value="' + pv(E4.dominant && E4.dominant.telephone) + '">') +
        field('Commentaires concurrence', '<textarea id="vf_dom_com" data-c>' + pv(E4.dominant && E4.dominant.commentaires) + '</textarea>', true) +
        '</div>', false) +

      section('5. Accessibilité & route', '<div class="ops-form-grid">' +
        field('Type d’accès', '<select id="vf_acces" data-c><option value="">—</option><option>Route praticable</option><option>Piste</option><option>Enclavé</option></select>') +
        field('Note route (/10)', '<input id="vf_noteroute" data-c type="number" min="0" max="10" value="' + pv(E5.noteRoute) + '">') +
        field('Caractéristiques', checkbox('vf_bitume', 'Route bitumée') + checkbox('vf_piste', 'Piste praticable') + checkbox('vf_pluies', 'Accessible en saison des pluies'), true) +
        field('Accès camion', checkbox('vf_c10', 'Camion 10 T') + checkbox('vf_c30', 'Camion 30 T'), true) +
        '</div>', false) +

      section('6. Paiement & services financiers', '<div class="ops-form-grid">' +
        field('Réseau mobile disponible', checkbox('vf_ro', 'Orange') + checkbox('vf_rm', 'MTN') + checkbox('vf_rv', 'Moov'), true) +
        field('Mobile money accepté', checkbox('vf_mo', 'Orange Money') + checkbox('vf_mw', 'Wave') + checkbox('vf_mm', 'MTN Money'), true) +
        field('Banque la plus proche', '<input id="vf_banque" data-c value="' + pv(E6.banque && E6.banque.nom) + '">') +
        field('Distance banque (km)', '<input id="vf_banque_km" data-c type="number" step="any" min="0" value="' + pv(E6.banque && E6.banque.distance) + '">') +
        field('Préférence de paiement', '<select id="vf_pref" data-c><option value="">—</option><option>Cash</option><option>Wave</option><option>Orange Money</option><option>Virement</option></select>') +
        '</div>', false) +

      section('7. Candidats RT identifiés', candidat(1) + candidat(2) + candidat(3) +
        '<p class="muted">Un candidat retenu se crée ensuite comme RT depuis Recensement → + Nouveau RT.</p>', false) +

      section('8. Organisation locale & conformité', '<div class="ops-form-grid">' +
        field('Chef de village — nom', '<input id="vf_chef" data-c value="' + pv(E2.chef && E2.chef.nom) + '">') +
        field('Chef — téléphone', '<input id="vf_chef_tel" data-c inputmode="tel" value="' + pv(E2.chef && E2.chef.telephone) + '">') +
        field('Chef — influence', '<select id="vf_chef_inf" data-c>' + influence + '</select>') +
        field('Leader communautaire — nom', '<input id="vf_lead" data-c value="' + pv(E2.leader && E2.leader.nom) + '">') +
        field('Leader — téléphone', '<input id="vf_lead_tel" data-c inputmode="tel" value="' + pv(E2.leader && E2.leader.telephone) + '">') +
        field('Président coopérative — nom', '<input id="vf_pres" data-c value="' + pv(E2.president && E2.president.nom) + '">') +
        field('Coopérative', '<input id="vf_coop" data-c value="' + pv(E2.president && E2.president.cooperative) + '">') +
        field('Conformité', checkbox('vf_zone_ok', 'Village dans la zone du cluster') + checkbox('vf_carte', 'Carte pisteur disponible') +
          checkbox('vf_foncier', 'Pas de conflit foncier') + checkbox('vf_commu', 'Pas de conflit communautaire'), true) +
        '</div>', false) +

      section('9. Évaluation & risques', '<div class="ops-form-grid">' +
        field('Potentiel (/20)', '<select id="vf_s9_pot" data-c>' + selOptions(NOTE20, '') + '</select>') +
        field('Route (/20)', '<select id="vf_s9_route" data-c>' + selOptions(NOTE20, '') + '</select>') +
        field('Disponibilité RT (/20)', '<select id="vf_s9_rt" data-c>' + selOptions(NOTE20, '') + '</select>') +
        field('Risque concurrentiel (/20)', '<select id="vf_s9_conc" data-c>' + selOptions(NOTE20, '') + '</select>') +
        field('Faisabilité paiement (/20)', '<select id="vf_s9_pay" data-c>' + selOptions(NOTE20, '') + '</select>') +
        field('Score', '<input id="vf_score" readonly class="mono" placeholder="—">') +
        field('Décision / observations', '<textarea id="vf_decision" data-c>' + pv(E9.decision) + '</textarea>', true) +
        '</div>', false) +

      section('10. Photos du recensement (recommandées)', '<div class="notice ok">La photo est recommandée, ' +
        'jamais bloquante : le village peut être créé sans photo et la galerie complétée depuis sa fiche.</div>' +
        '<div class="ops-actions"><button class="btn secondary" type="button" id="vf_photo_btn">📷 Prendre / ajouter des photos</button></div>' +
        '<div id="vf_photos_list" class="muted"></div>', false) +
      '<div id="vf_dup"></div><div class="ops-actions" style="margin-top:12px">' +
      '<button class="btn primary" type="submit" id="vf_submit">' + (editRow ? 'Enregistrer les modifications' : 'Créer le village') + '</button>' +
      '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Annuler</button></div>' +
      '<div id="vf_msg" class="muted" style="margin-top:10px"></div></form>';

    /* Départements dépendants de la région — référentiel officiel. */
    var regSel = document.getElementById('vf_region'), depSel = document.getElementById('vf_dept');
    function syncDept() {
      var r = REGIONS.filter(function (x) { return x.region === regSel.value; })[0];
      depSel.innerHTML = '<option value="">—</option>' +
        selOptions((r ? r.departements : []).map(function (d) { return [d, d]; }), '');
    }
    regSel.addEventListener('change', syncDept);
    if (editRow) {
      regSel.value = E1.region || 'Gbêkê';
    }
    syncDept();
    if (editRow) {
      var setV = function (id, v) { var e = document.getElementById(id); if (e && v != null && v !== '') e.value = v; };
      var setC = function (id, v) { var e = document.getElementById(id); if (e) e.checked = !!v; };
      setV('vf_cluster', E1.cluster || editRow.cluster);
      setV('vf_dept', E1.departement);
      setV('vf_date', E1.dateVisite);
      setV('vf_enq', E1.enqueteur);
      setV('vf_acces', E5.typeAcces);
      setC('vf_bitume', E5.routeBitumee); setC('vf_piste', E5.pistePraticable); setC('vf_pluies', E5.accessiblePluies);
      setC('vf_c10', E5.camion10T); setC('vf_c30', E5.camion30T);
      var res = E6.reseau || {}, mm = E6.mobileMoney || {};
      setC('vf_ro', res.Orange); setC('vf_rm', res.MTN); setC('vf_rv', res.Moov);
      setC('vf_mo', mm.OrangeMoney); setC('vf_mw', mm.Wave); setC('vf_mm', mm.MTNMoney);
      setV('vf_pref', typeof E6.preference === 'string' ? E6.preference : '');
      setC('vf_zone_ok', E8.zoneCluster); setC('vf_carte', E8.cartePisteur);
      setC('vf_foncier', E8.pasConflitFoncier); setC('vf_commu', E8.pasConflitCommunautaire);
      ['potentiel20:vf_s9_pot', 'route20:vf_s9_route', 'dispoRT20:vf_s9_rt',
       'risqueConcurrentiel20:vf_s9_conc', 'faisabilitePaiement20:vf_s9_pay'].forEach(function (m) {
        var kv = m.split(':');
        if (E9[kv[0]] != null) setV(kv[1], String(E9[kv[0]]));
      });
      (E7.candidats || []).slice(0, 3).forEach(function (cd, i) {
        var j = i + 1;
        setV('vc' + j + '_nom', cd.nom); setV('vc' + j + '_tel', cd.telephone);
        setV('vc' + j + '_act', cd.activite); setV('vc' + j + '_ins', cd.instruction);
        setV('vc' + j + '_rep', cd.reputation);
        setC('vc' + j + '_smart', cd.smartphone); setC('vc' + j + '_bank', cd.compteBancaire); setC('vc' + j + '_wave', cd.compteWave);
      });
    }

    /* Score /100 = somme des 5 critères, comme l'ancien recensement. */
    function syncScore() {
      var ids = ['vf_s9_pot', 'vf_s9_route', 'vf_s9_rt', 'vf_s9_conc', 'vf_s9_pay'];
      var vals = ids.map(val);
      document.getElementById('vf_score').value = vals.every(function (v) { return v !== ''; })
        ? vals.reduce(function (t, v) { return t + n(v); }, 0) + ' / 100'
        : (vals.some(function (v) { return v !== ''; }) ? 'notation incomplète' : '');
    }
    ['vf_s9_pot', 'vf_s9_route', 'vf_s9_rt', 'vf_s9_conc', 'vf_s9_pay'].forEach(function (id) {
      document.getElementById(id).addEventListener('change', syncScore);
    });

    var pendingPhotos = [];
    var photoBtn = document.getElementById('vf_photo_btn');
    if (photoBtn) photoBtn.addEventListener('click', function () {
      pickPhoto({ capture: true }).then(function (file) {
        if (!file) return;
        pendingPhotos.push(file);
        document.getElementById('vf_photos_list').textContent =
          pendingPhotos.length + ' photo(s) prête(s) — téléversées à l’enregistrement.';
      });
    });
    var refresh = bindCompleteness('villageForm');
    if (editRow && (E4.acheteurs || []).length) {
      (E4.acheteurs || []).forEach(function (a) { addAcheteur(a); });
    } else addAcheteur();
    refresh();

    var nom = document.getElementById('vf_nom');
    nom.focus();
    nom.addEventListener('input', function () {
      var k = normName(nom.value);
      var hit = c.villages.filter(function (v) { return normName(v.village) === k && (!editRow || v.id !== editRow.id); })[0];
      document.getElementById('vf_dup').innerHTML = hit
        ? '<div class="notice danger"><b>Un village de ce nom existe déjà :</b> ' + esc(hit.village) +
          ' (' + esc(hit.cluster || '—') + ', ' + esc(hit.region || '—') + '). Vérifiez avant de créer un doublon.</div>' : '';
    });

    document.getElementById('villageForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var msg = document.getElementById('vf_msg'), btn = document.getElementById('vf_submit');
      var name = val('vf_nom'), cluster = val('vf_cluster');
      if (!name || !cluster) { msg.className = 'ops-danger-text'; msg.textContent = 'Nom et cluster sont le minimum opérationnel.'; return; }
      /* Contrôle au moment de l'enregistrement, sur le cluster réellement sélectionné
         (et, en édition, sur le cluster d'origine : ni sortie ni entrée). */
      if (!inTerrainScope([cluster]) || (editRow && !villageInScope(editRow))) {
        msg.className = 'ops-danger-text';
        msg.textContent = 'Enregistrement refusé : vous ne pouvez créer ou modifier un village que dans le cluster ' + scopeLabel() + '.';
        return;
      }
      var id = editRow ? editRow.id : uid();
      var acheteurs = collectAcheteurs();
      var s9vals = ['vf_s9_pot', 'vf_s9_route', 'vf_s9_rt', 'vf_s9_conc', 'vf_s9_pay'].map(val);
      var score = s9vals.every(function (v) { return v !== ''; })
        ? s9vals.reduce(function (t, v) { return t + n(v); }, 0) : null;
      var candidats = [1, 2, 3].map(function (i) {
        return { nom: val('vc' + i + '_nom'), telephone: val('vc' + i + '_tel'), activite: val('vc' + i + '_act'),
          instruction: val('vc' + i + '_ins'), reputation: val('vc' + i + '_rep'),
          smartphone: chk('vc' + i + '_smart'), compteBancaire: chk('vc' + i + '_bank'), compteWave: chk('vc' + i + '_wave') };
      }).filter(function (x) { return x.nom; });
      /* Structure identique à l'ancien recensement : tout vit dans data s1…s9,
         les colonnes plates sont synchronisées. */
      var data = {
        id: id,
        statut: editRow ? (editRow.statut || 'Brouillon') : 'Brouillon',
        createdAt: editRow ? (E.createdAt || null) : new Date().toISOString(),
        createdBy: editRow ? (E.createdBy || '') : (profile.nom || ''),
        updatedAt: editRow ? new Date().toISOString() : undefined,
        updatedBy: editRow ? (profile.nom || '') : undefined,
        galerie: editRow ? (E.galerie || []) : [],
        s1: { village: name, cluster: cluster, region: val('vf_region'), departement: val('vf_dept'),
              sousPrefecture: val('vf_sp'), dateVisite: val('vf_date'), enqueteur: val('vf_enq'),
              gpsLat: numVal('vf_lat'), gpsLng: numVal('vf_lng'), distanceHub: numVal('vf_dist') },
        s2: { chef: { nom: val('vf_chef'), telephone: val('vf_chef_tel'), influence: val('vf_chef_inf') },
              leader: { nom: val('vf_lead'), telephone: val('vf_lead_tel') },
              president: { nom: val('vf_pres'), cooperative: val('vf_coop') } },
        s3: { nbProducteurs: numVal('vf_nbprod'), prodMoyenneKg: numVal('vf_prodmoy'),
              potentielMT: numVal('vf_pot'), potentielSecuriseMT: numVal('vf_sec'), periodeForte: val('vf_periode') },
        s4: { acheteurs: acheteurs,
              dominant: { nom: val('vf_dom_nom'), telephone: val('vf_dom_tel'), commentaires: val('vf_dom_com') } },
        s5: { typeAcces: val('vf_acces'), noteRoute: numVal('vf_noteroute'),
              routeBitumee: chk('vf_bitume'), pistePraticable: chk('vf_piste'), accessiblePluies: chk('vf_pluies'),
              camion10T: chk('vf_c10'), camion30T: chk('vf_c30') },
        s6: { reseau: { Orange: chk('vf_ro'), MTN: chk('vf_rm'), Moov: chk('vf_rv') },
              mobileMoney: { OrangeMoney: chk('vf_mo'), Wave: chk('vf_mw'), MTNMoney: chk('vf_mm') },
              banque: { nom: val('vf_banque'), distance: numVal('vf_banque_km') },
              preference: val('vf_pref') },
        s7: { candidats: candidats },
        s8: { zoneCluster: chk('vf_zone_ok'), cartePisteur: chk('vf_carte'),
              pasConflitFoncier: chk('vf_foncier'), pasConflitCommunautaire: chk('vf_commu') },
        s9: { potentiel20: numVal('vf_s9_pot'), route20: numVal('vf_s9_route'), dispoRT20: numVal('vf_s9_rt'),
              risqueConcurrentiel20: numVal('vf_s9_conc'), faisabilitePaiement20: numVal('vf_s9_pay'),
              decision: val('vf_decision') },
        completude: refresh()
      };
      if (bloquerSiHorsLigne(msg, 'le village')) return;
      btn.disabled = true; msg.className = 'muted';
      msg.textContent = editRow ? 'Enregistrement des modifications…' : 'Création en cours…';
      client().then(function (cl) {
        var row = {
          village: name, cluster: cluster,
          region: data.s1.region || null, departement: data.s1.departement || null,
          gps_lat: data.s1.gpsLat, gps_lng: data.s1.gpsLng, score: score, data: data
        };
        /* Édition : la MÊME ligne est mise à jour ; l'id ne change jamais. */
        if (editRow) return cl.from('villages').update(row).eq('id', editRow.id);
        row.id = id; row.statut = 'Brouillon';
        return cl.from('villages').insert(row);
      }).then(function (r) {
        btn.disabled = false;
        if (r.error) { msg.className = 'ops-danger-text'; msg.textContent = explainWriteError(r.error.message); return; }
        msg.className = 'ops-ok-text';
        msg.textContent = editRow
          ? 'Village modifié : ' + name + ' (dossier ' + data.completude + ' %).'
          : 'Village créé : ' + name + ' (dossier ' + data.completude + ' %). Visible dans RT & Villages, la carte et le Command Center.';
        auditLog(editRow ? 'village_modifie' : 'village_cree', id + ' · ' + name);
        /* Photos du recensement : après l'enregistrement, jamais bloquantes. */
        if (pendingPhotos.length) {
          msg.textContent += ' Téléversement de ' + pendingPhotos.length + ' photo(s)…';
          var chain = Promise.resolve();
          pendingPhotos.forEach(function (file) {
            chain = chain.then(function () {
              return compressImage(file, 1280, 0.8).then(function (blob) {
                return client().then(function (cl2) {
                  var path = id + '/gallery/' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6) + '.jpg';
                  return cl2.storage.from(BUCKET_PHOTOS).upload(path, blob, { contentType: 'image/jpeg' })
                    .then(function (up) {
                      if (up.error) return;
                      data.galerie = (data.galerie || []).concat([{ path: path, legende: '', categorie: 'Autre',
                        date: new Date().toISOString(), agent: profile.nom || '' }]);
                    });
                });
              }).catch(function () {});
            });
          });
          chain.then(function () {
            client().then(function (cl3) {
              cl3.from('villages').update({ data: data }).eq('id', id).then(function () {
                auditLog('village_photo_ajoutee', id + ' · recensement × ' + pendingPhotos.length);
              });
            });
          });
        }
        FBStore.invalidate('base');
        setTimeout(function () {
          closeForm();
          if (editRow) location.hash = '#villages/' + encodeURIComponent(editRow.id);
          render();
        }, 1100);
      }).catch(function (err) {
        btn.disabled = false; msg.className = 'ops-danger-text';
        msg.textContent = messageEchecEcriture(err);
      });
    });
  }).catch(echecOuverture(host, 'le formulaire village'));
}

/* Liste dynamique des acheteurs concurrents — reprise de l'ancien s4. */
var acheteurSeq = 0;
function addAcheteur(prefill) {
  var box = document.getElementById('vf_acheteurs');
  if (!box) return;
  var i = ++acheteurSeq;
  var row = document.createElement('div');
  row.className = 'ops-form-grid ops-acheteur';
  row.innerHTML = field('Acheteur concurrent', '<input id="va' + i + '_nom" data-c placeholder="Nom" value="' + esc(prefill && prefill.nom || '') + '">') +
    field('Volume estimé (MT)', '<input id="va' + i + '_vol" data-c type="number" step="any" min="0" value="' + esc(prefill && prefill.volumeEstime != null ? prefill.volumeEstime : '') + '">') +
    field('&nbsp;', '<button class="btn secondary" type="button" onclick="this.closest(\'.ops-acheteur\').remove()">Retirer</button>');
  box.appendChild(row);
}
function collectAcheteurs() {
  return [].slice.call(document.querySelectorAll('#vf_acheteurs .ops-acheteur')).map(function (row) {
    var inp = row.querySelectorAll('input');
    return { nom: String(inp[0].value || '').trim(), volumeEstime: inp[1].value === '' ? null : n(inp[1].value) };
  }).filter(function (a) { return a.nom; });
}
function calcPotentiel() {
  var nb = numVal('vf_nbprod'), moy = numVal('vf_prodmoy');
  var out = document.getElementById('vf_pot');
  if (out && nb != null && moy != null) {
    out.value = Math.round(nb * moy / 1000 * 10) / 10;
    out.closest('form').dispatchEvent(new Event('input'));
  }
}

/* ---------------------------------- RT — dossier complet ---------------------- */

function openRtForm(prefill, editId) {
  var host = formHost();
  host.innerHTML = '<p class="muted">Ouverture du formulaire…</p>';
  Promise.all([base(), loadProfile()]).then(function (rs) {
    var c = rs[0];
    if (!guardTerrain(host)) return;
    var editRow = editId ? c.rm[editId] : null;
    var ED = (editRow && editRow.data) || {};
    var villageOpts = selOptions(c.villages.filter(villageInScope).map(function (v) { return [v.id, v.village + ' · ' + (v.cluster || '—')]; }), prefill && prefill.village_id || '');
    var reput = selOptions([['', '—'], ['Excellente', 'Excellente'], ['Bonne', 'Bonne'], ['Moyenne', 'Moyenne'], ['Faible', 'Faible']], '');

    host.innerHTML = '<div class="card-head"><div><h2>' + (editRow ? 'Modifier le RT — ' + esc(editRow.nom) + ' <span class="mono muted">' + esc(editRow.id_rt || '') + '</span>' : 'Nouveau RT — dossier complet') + '</h2>' +
      '<p>Nom, téléphone et village suffisent pour créer le RT (minimum opérationnel) ; ' +
      'le reste construit la fiche exploitable par le Branch Manager.</p></div></div>' +
      '<form id="rtForm">' + avisConnexion('le RT') + completenessBar('rtForm') +

      section('1. Identité', '<div class="ops-form-grid">' +
        field('Nom du RT *', '<input id="rf_nom" data-c required maxlength="120">', true) +
        field('Téléphone principal *', '<input id="rf_tel" data-c required inputmode="tel" placeholder="10 chiffres — clé de dédoublonnage">') +
        field('Téléphone secondaire', '<input id="rf_tel2" data-c inputmode="tel">') +
        field('Village *', '<select id="rf_village" data-c required><option value="">Choisir…</option>' + villageOpts + '</select>') +
        field('Cluster / zone', '<input id="rf_cluster_ro" readonly class="mono" placeholder="dérivés du village">') +
        '</div>', true) +

      section('2. Activité', '<div class="ops-form-grid">' +
        field('Activité principale', '<select id="rf_act" data-c><option value="">—</option><option>Producteur</option><option>Pisteur</option><option>Commerçant</option><option>Planteur</option><option>Autre</option></select>') +
        field('Producteur lui-même', '<select id="rf_prod" data-c><option value="">—</option><option value="OUI">OUI — pourra être enrôlé comme producteur</option><option value="NON">NON</option></select>') +
        field('Instruction', '<select id="rf_ins" data-c><option value="">—</option><option>Lit et écrit</option><option>Lit seulement</option><option>Aucune</option></select>') +
        field('Moyen de déplacement', '<select id="rf_depl" data-c><option value="">—</option><option>Moto</option><option>Vélo</option><option>Véhicule</option><option>Aucun</option></select>') +
        '</div>', false) +

      section('3. Capacité & terrain', '<div class="ops-form-grid">' +
        field('Expérience achat RCN (années)', '<input id="rf_exp" data-c type="number" min="0">') +
        field('Producteurs connus / mobilisables', '<input id="rf_nbprod" data-c type="number" min="0">') +
        field('Volume potentiel (MT)', '<input id="rf_vol" data-c type="number" step="any" min="0">') +
        field('Zone d’influence', '<input id="rf_zone_inf" data-c placeholder="Villages ou campements couverts">') +
        field('Disponibilité', '<select id="rf_dispo" data-c><option value="">—</option><option>Temps plein</option><option>Temps partiel</option><option>Saisonnier</option></select>') +
        '</div>', false) +

      section('4. Finance & paiement', '<div class="ops-form-grid">' +
        field('Équipement', checkbox('rf_smart', 'Smartphone') + checkbox('rf_bank', 'Compte bancaire') + checkbox('rf_wave', 'Compte Wave'), true) +
        field('Tonnage engagé (MT)', '<input id="rf_teng" data-c type="number" step="any" min="0">') +
        field('Tonnage livré historique (MT)', '<input id="rf_tliv" data-c type="number" step="any" min="0">') +
        field('Avances historiques (FCFA)', '<input id="rf_av" data-c type="number" min="0">') +
        '</div><p class="muted">Les avances réelles et leur réconciliation restent gérées dans Caisse & Avances.</p>', false) +

      section('5. Évaluation', '<div class="ops-form-grid">' +
        field('Réputation', '<select id="rf_rep" data-c>' + reput + '</select>') +
        field('Score (/100)', '<input id="rf_score" data-c type="number" min="0" max="100">') +
        field('Statut', '<select id="rf_statut" data-c><option>Pressenti</option><option>Confirmé</option><option>Actif</option><option>Écarté</option></select>') +
        field('Recommandation / observations', '<textarea id="rf_notes" data-c></textarea>', true) +
        '</div>', false) +

      '<div id="rf_dup"></div><div class="ops-actions" style="margin-top:12px">' +
      '<button class="btn primary" type="submit" id="rf_submit">' + (editRow ? 'Enregistrer les modifications' : 'Créer le RT') + '</button>' +
      '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Annuler</button></div>' +
      '<div id="rf_msg" class="muted" style="margin-top:10px"></div></form>';

    var refresh = bindCompleteness('rtForm');
    var nom = document.getElementById('rf_nom'), tel = document.getElementById('rf_tel');
    var villageSel = document.getElementById('rf_village');
    if (prefill && prefill.nom) nom.value = prefill.nom;
    if (editRow) {
      var setV = function (id, v) { var e = document.getElementById(id); if (e && v != null && v !== '') e.value = v; };
      var setC = function (id, v) { var e = document.getElementById(id); if (e) e.checked = !!v; };
      nom.value = editRow.nom || '';
      tel.value = editRow.telephone || '';
      setV('rf_tel2', ED.telephoneSecondaire);
      villageSel.value = editRow.village_id || '';
      setV('rf_statut', editRow.statut);
      setV('rf_act', ED.activite); setV('rf_prod', ED.estProducteur);
      setV('rf_ins', ED.instruction); setV('rf_depl', ED.deplacement);
      setV('rf_exp', ED.experienceAnnees); setV('rf_nbprod', ED.nbProducteurs);
      setV('rf_vol', ED.volumePotentielMT); setV('rf_zone_inf', ED.zoneInfluence);
      setV('rf_dispo', ED.disponibilite);
      setC('rf_smart', ED.smartphone); setC('rf_bank', ED.compteBancaire); setC('rf_wave', ED.compteWave);
      if (ED.perf) { setV('rf_teng', ED.perf.tonnageEngage); setV('rf_tliv', ED.perf.tonnageLivre); setV('rf_av', ED.perf.avances); }
      setV('rf_rep', ED.reputation); setV('rf_score', editRow.score != null ? editRow.score : ED.score);
      setV('rf_notes', ED.notes);
      refresh();
    }
    nom.focus();
    function syncCluster() {
      var v = c.vm[villageSel.value] || {};
      document.getElementById('rf_cluster_ro').value = v.cluster
        ? v.cluster + ' — ' + zoneOfCluster(c, v.cluster) : '';
    }
    villageSel.addEventListener('change', syncCluster);
    syncCluster();
    function checkDup() {
      var k = normName(nom.value), t = normPhone(tel.value);
      var hit = c.rts.filter(function (r) {
        if (editRow && r.id === editRow.id) return false;
        return (t && t.length >= 8 && normPhone(r.telephone) === t) ||
               (k && normName(r.nom) === k && r.village_id === villageSel.value);
      })[0];
      document.getElementById('rf_dup').innerHTML = hit
        ? '<div class="notice danger"><b>Un RT très proche existe déjà :</b> ' + esc(hit.nom) +
          ' · ' + esc(hit.village_nom || '—') + ' · ' + esc(hit.telephone || '—') + '.</div>' : '';
    }
    nom.addEventListener('input', checkDup);
    tel.addEventListener('input', checkDup);
    villageSel.addEventListener('change', checkDup);

    document.getElementById('rtForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var msg = document.getElementById('rf_msg'), btn = document.getElementById('rf_submit');
      var name = val('rf_nom'), vid = villageSel.value, phone = normPhone(val('rf_tel'));
      if (!name || !vid || !phone) { msg.className = 'ops-danger-text'; msg.textContent = 'Nom, téléphone et village sont le minimum opérationnel.'; return; }
      if (phone.length !== 10) { msg.className = 'ops-danger-text'; msg.textContent = 'Le téléphone doit comporter 10 chiffres — c’est la clé de dédoublonnage.'; return; }
      var v = c.vm[vid] || {};
      var id = editRow ? editRow.id : uid();
      var data = {
        id: id, idRt: editRow ? editRow.id_rt : undefined,
        nom: name, telephone: phone, telephoneSecondaire: val('rf_tel2'),
        villageId: vid, villageNom: v.village || '', cluster: v.cluster || '',
        statut: val('rf_statut'), activite: val('rf_act'), estProducteur: val('rf_prod'),
        instruction: val('rf_ins'), deplacement: val('rf_depl'),
        experienceAnnees: numVal('rf_exp'), nbProducteurs: numVal('rf_nbprod'),
        volumePotentielMT: numVal('rf_vol'), zoneInfluence: val('rf_zone_inf'), disponibilite: val('rf_dispo'),
        smartphone: chk('rf_smart'), compteBancaire: chk('rf_bank'), compteWave: chk('rf_wave'),
        perf: { tonnageEngage: numVal('rf_teng'), tonnageLivre: numVal('rf_tliv'), avances: numVal('rf_av') },
        reputation: val('rf_rep'), score: numVal('rf_score'), notes: val('rf_notes'),
        completude: refresh(),
        createdAt: editRow ? (ED.createdAt || null) : new Date().toISOString(),
        createdBy: editRow ? (ED.createdBy || '') : (profile.nom || ''),
        historique: editRow ? ((ED.historique || []).concat([{ date: new Date().toISOString(), par: profile.nom || '', type: 'Modification', note: 'Fiche modifiée' }])) : []
      };
      if (bloquerSiHorsLigne(msg, 'le RT')) return;
      btn.disabled = true; msg.className = 'muted';
      msg.textContent = editRow ? 'Enregistrement des modifications…' : 'Création en cours…';
      client().then(function (cl) {
        var row = {
          nom: name, telephone: phone, village_id: vid,
          village_nom: v.village || null, cluster: v.cluster || null,
          statut: val('rf_statut'), score: numVal('rf_score'), data: data
        };
        /* Édition : id et id_rt ne changent JAMAIS ; la même ligne est mise à jour. */
        if (editRow) return cl.from('rt').update(row).eq('id', editRow.id);
        row.id = id;
        return cl.from('rt').insert(row);
      }).then(function (r) {
        btn.disabled = false;
        if (r.error) { msg.className = 'ops-danger-text'; msg.textContent = explainWriteError(r.error.message); return; }
        msg.className = 'ops-ok-text';
        msg.textContent = (editRow ? 'RT modifié : ' : 'RT créé : ') + name + ' (dossier ' + data.completude + ' %).' +
          (!editRow && data.estProducteur === 'OUI' ? ' Il pourra être enrôlé comme producteur depuis sa fiche.' : '');
        auditLog(editRow ? 'rt_modifie' : 'rt_cree', id + ' · ' + name);
        FBStore.invalidate('base');
        setTimeout(function () {
          closeForm();
          if (editRow) location.hash = '#rt/' + encodeURIComponent(editRow.id);
          render();
        }, 1100);
      }).catch(function (err) {
        btn.disabled = false; msg.className = 'ops-danger-text';
        msg.textContent = messageEchecEcriture(err);
      });
    });
  }).catch(echecOuverture(host, 'le formulaire RT'));
}

/* ------------------------ PRODUCTEUR — porte d'entrée du Farmer Passport ------ */

function openFarmerForm(prefill, editId) {
  var host = formHost();
  host.innerHTML = '<p class="muted">Ouverture du formulaire…</p>';
  Promise.all([base(), loadProfile(),
    editId ? q('producteurs', 'id,nom,prenoms,sexe,birth_year,telephone,telephone_alt,id_document_type,id_document_number,village_id,rt_id,statut,data', 1,
      function (r) { return r.eq('id', editId); }).catch(function () { return []; }) : Promise.resolve([])
  ]).then(function (rs) {
    var c = rs[0];
    if (!guardTerrain(host)) return;
    var editRow = editId ? (rs[2] || [])[0] : null;
    if (editId && !editRow) { host.innerHTML = danger('Producteur introuvable.'); return; }
    if (editRow && !villageInScope(c.vm[editRow.village_id])) {
      host.innerHTML = '<div class="notice danger"><b>Modification non autorisée.</b> ' +
        scopeRefusal('Ce producteur est rattaché à un village hors de votre cluster.') + '</div>' +
        '<div class="ops-actions"><button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Fermer</button></div>';
      return;
    }
    var ED = (editRow && editRow.data) || {};
    /* Unit Head : seuls les villages de son cluster sont proposés. */
    var villagesProposes = c.villages.filter(villageInScope);
    if (isClusterScoped() && !villagesProposes.length) {
      host.innerHTML = '<div class="notice warn"><b>Aucun village disponible.</b> Aucun village n’est encore enregistré dans le cluster ' +
        esc(scopeLabel()) + '. Créez d’abord le village, puis enrôlez ses producteurs.</div>' +
        '<div class="ops-actions"><button class="btn primary" type="button" onclick="ANAGROCI_FB.openVillageForm()">+ Nouveau village</button>' +
        '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Fermer</button></div>';
      return;
    }
    var villageOpts = selOptions(villagesProposes.map(function (v) { return [v.id, v.village + ' · ' + (v.cluster || '—')]; }), prefill && prefill.village_id || '');
    var anneeMax = new Date().getFullYear() - 16;

    host.innerHTML = '<div class="card-head"><div><h2>' + (editRow ? 'Modifier le producteur — ' + esc(editRow.nom) : 'Nouveau producteur — enrôlement Farmer Passport') + '</h2>' +
      '<p>Création rapide : identité + village suffisent. Les sections suivantes enrichissent le dossier ' +
      'maintenant ou plus tard, depuis le Farmer Passport.</p></div></div>' +
      '<form id="farmerForm">' + completenessBar('farmerForm') +

      section('1. Création rapide — identité', '<div class="ops-form-grid">' +
        field('Nom *', '<input id="ff_nom" data-c required maxlength="120">') +
        field('Prénoms', '<input id="ff_prenoms" data-c maxlength="120">') +
        field('Village *', '<select id="ff_village" data-c required><option value="">Choisir…</option>' + villageOpts + '</select>') +
        field('RT référent *', '<select id="ff_rt" data-c><option value="">— Choisir le RT —</option></select><small class="muted" id="ff_rt_hint"></small>') +
        field('Sexe', '<select id="ff_sexe" data-c><option value="">—</option><option value="M">M · Homme</option><option value="F">F · Femme</option></select>') +
        field('Année de naissance', '<input id="ff_annee" data-c type="number" min="1930" max="' + anneeMax + '" placeholder="1930 – ' + anneeMax + '">') +
        field('Téléphone', '<input id="ff_tel" data-c inputmode="tel" placeholder="10 chiffres">') +
        field('Titulaire du téléphone', '<select id="ff_teltit" data-c><option value="">—</option><option>Propre</option><option>Famille</option><option>Voisin</option><option>RT</option></select>') +
        field('Téléphone alternatif', '<input id="ff_tel2" data-c inputmode="tel">') +
        field('Campement / localité', '<input id="ff_camp" data-c>') +
        '</div>', true) +

      section('2. Pièce d’identité', '<div class="ops-form-grid">' +
        field('Type de pièce', '<select id="ff_piece" data-c><option value="">—</option><option>CNI</option><option>Attestation</option><option>Passeport</option><option>Aucune</option></select>') +
        field('Numéro de pièce', '<input id="ff_piece_num" data-c>') +
        '</div>', false) +

      section('3. Profil agricole', '<div class="ops-form-grid">' +
        field('Années dans l’anacarde', '<input id="ff_exp" data-c type="number" min="0" max="80">') +
        field('Superficie déclarée (ha)', '<input id="ff_ha" data-c type="number" step="any" min="0" max="100">') +
        field('Nombre d’arbres', '<input id="ff_arbres" data-c type="number" min="0">') +
        field('Âge de la plantation (années)', '<input id="ff_age_pl" data-c type="number" min="0" max="80">') +
        field('Production campagne précédente (kg)', '<input id="ff_prodprec" data-c type="number" min="0" max="1000000">') +
        field('Potentiel campagne ' + esc(campCode()) + ' (kg)', '<input id="ff_pot27" data-c type="number" min="0">') +
        field('Engagement ANAGROCI (kg)', '<input id="ff_eng" data-c type="number" min="0">') +
        field('Coopérative déclarée (information libre)', '<input id="ff_coop" data-c placeholder="Texte seul : ne crée pas d’affiliation" title="Pour rattacher ce producteur à une coopérative AFLP : Coopératives › fiche › Associer un producteur existant">') +
        field('Autres cultures', '<input id="ff_cultures" data-c placeholder="Ex. Igname, coton">') +
        field('Acheteur habituel', '<input id="ff_ach_hab" data-c>') +
        field('Prix campagne précédente (FCFA/kg)', '<input id="ff_prix_prec" data-c type="number" min="0">') +
        '</div>', false) +

      section('4. Paiement', '<div class="ops-form-grid">' +
        field('Mode de paiement préféré', '<select id="ff_pay" data-c><option value="">—</option><option>Cash</option><option>Wave</option><option>Orange Money</option><option>MTN Money</option><option>Virement</option></select>') +
        field('Numéro mobile money', '<input id="ff_mm_num" data-c inputmode="tel">') +
        field('Titulaire du compte', '<input id="ff_mm_tit" data-c>') +
        '</div>', false) +

      section('5. Parcelle (facultative — règle de campagne)', '<div class="notice ok"><b>Parcelle à compléter après campagne :</b> ' +
        'son absence n’empêche ni l’enrôlement, ni l’achat, ni le lot. Si vous avez les informations, ' +
        'elles alimentent directement le registre des parcelles (farmer_plots).</div>' +
        '<div class="ops-form-grid">' +
        field('Nom local de la parcelle', '<input id="ff_plot_nom" data-c>') +
        field('Superficie déclarée (ha)', '<input id="ff_plot_ha" data-c type="number" step="any" min="0">') +
        field('Latitude', '<input id="ff_plot_lat" data-c type="number" step="any">') +
        field('Longitude', '<input id="ff_plot_lng" data-c type="number" step="any">') +
        field('&nbsp;', geoButton('ff_plot_lat', 'ff_plot_lng')) +
        '</div>', false) +

      section('6. Observations', '<div class="ops-form-grid">' +
        field('Notes', '<textarea id="ff_notes" data-c></textarea>', true) +
        '</div>', false) +

      '<div id="ff_dup"></div><div class="ops-actions" style="margin-top:12px">' +
      '<button class="btn primary" type="submit" id="ff_submit">' + (editRow ? 'Enregistrer les modifications' : 'Créer le producteur') + '</button>' +
      '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Annuler</button></div>' +
      '<div id="ff_msg" class="muted" style="margin-top:10px"></div></form>';

    var refresh = bindCompleteness('farmerForm');
    var nom = document.getElementById('ff_nom'), tel = document.getElementById('ff_tel');
    var villageSel = document.getElementById('ff_village'), rtSel = document.getElementById('ff_rt');
    if (prefill) {
      if (prefill.nom) nom.value = prefill.nom;
      if (prefill.telephone) tel.value = prefill.telephone;
      if (prefill.activite) document.getElementById('ff_notes').value = 'Enrôlement initié depuis la fiche RT' + (prefill.id_rt ? ' ' + prefill.id_rt : '') + '.';
    }
    /* RT obligatoire (08/11/2026) : tout producteur en canal direct est rattaché à un RT de son village.
       Un seul RT dans le village : il est présélectionné. Plusieurs : l'agent choisit. Aucun : on le dit. */
    function villageRts(vid) { return c.rts.filter(function (r) { return r.village_id === vid; }); }
    function syncRt() {
      var vid = villageSel.value, list = villageRts(vid), hint = document.getElementById('ff_rt_hint');
      var pre = prefill && prefill.rt_id || (list.length === 1 ? list[0].id : '');
      rtSel.innerHTML = '<option value="">' + (vid && !list.length ? 'Aucun RT enregistré dans ce village' : '— Choisir le RT —') + '</option>' +
        selOptions(list.map(function (r) { return [r.id, (r.id_rt ? r.id_rt + ' · ' : '') + r.nom]; }), pre);
      if (hint) hint.textContent = !vid ? '' : (!list.length ? 'Créez d’abord le RT du village dans FBMS.' : (list.length === 1 ? 'RT unique du village, présélectionné.' : list.length + ' RT dans ce village : choisissez celui qui suit le producteur.'));
    }
    /* Exemption : un producteur enrôlé par une coopérative est suivi par sa coopérative, pas par un RT. */
    function rtRequis() { return !(editRow && (ED.source === 'AFLP_COOPERATIVE' || String(ED.source || '').indexOf('COOP') >= 0)); }
    villageSel.addEventListener('change', syncRt);
    if (editRow) {
      var setV = function (id, v) { var e = document.getElementById(id); if (e && v != null && v !== '') e.value = v; };
      nom.value = editRow.nom || '';
      setV('ff_prenoms', editRow.prenoms);
      villageSel.value = editRow.village_id || '';
      /* La base stocke M/F (normalisation serveur) ; d'anciens dossiers portent Homme/Femme. */
      setV('ff_sexe', sexeCode(editRow.sexe));
      setV('ff_annee', editRow.birth_year);
      tel.value = editRow.telephone || '';
      setV('ff_tel2', editRow.telephone_alt);
      setV('ff_teltit', ED.telTitulaire);
      setV('ff_camp', ED.campement);
      setV('ff_piece', editRow.id_document_type);
      setV('ff_piece_num', editRow.id_document_number);
      setV('ff_exp', ED.anneesAnacarde); setV('ff_ha', ED.superficieHa);
      setV('ff_arbres', ED.nbArbres); setV('ff_age_pl', ED.agePlantation);
      setV('ff_prodprec', ED.prodPrecKg); setV('ff_pot27', ED.potentiel2027Kg);
      setV('ff_eng', ED.engagementKg); setV('ff_coop', ED.cooperative);
      setV('ff_cultures', ED.autresCultures); setV('ff_ach_hab', ED.acheteurHabituel);
      setV('ff_prix_prec', ED.prixPrecedent);
      setV('ff_pay', ED.paiementMode); setV('ff_mm_num', ED.mobileMoneyNum); setV('ff_mm_tit', ED.mobileMoneyTitulaire);
      setV('ff_notes', ED.notes);
    }
    syncRt();
    if (editRow && editRow.rt_id) rtSel.value = editRow.rt_id;
    refresh();
    nom.focus();

    function checkDupLocal() {
      var k = normName(nom.value), t = normPhone(tel.value);
      var hit = c.farmers.filter(function (f) {
        if (editRow && f.producteur_id === editRow.id) return false;
        return (k && normName(f.nom + ' ' + (f.prenoms || '')) === k) ||
               (t && t.length >= 8 && normPhone(f.telephone) === t);
      })[0];
      document.getElementById('ff_dup').innerHTML = hit
        ? '<div class="notice danger"><b>Un producteur très proche existe déjà :</b> ' +
          esc(hit.farmer_id || hit.producteur_id) + ' · ' + esc(hit.nom) + ' (' + esc(hit.village_nom || '—') + ').</div>' : '';
    }
    nom.addEventListener('input', checkDupLocal);
    tel.addEventListener('input', checkDupLocal);

    var duplicateJustification = '';
    document.getElementById('farmerForm').addEventListener('submit', function (e) {
      e.preventDefault(); duplicateJustification = '';
      var msg = document.getElementById('ff_msg'), btn = document.getElementById('ff_submit');
      var name = val('ff_nom'), vid = villageSel.value;
      if (!name || !vid) { msg.className = 'ops-danger-text'; msg.textContent = 'Nom et village sont le minimum opérationnel.'; return; }
      if (!rtSel.value && rtRequis()) {
        msg.className = 'ops-danger-text';
        msg.textContent = villageRts(vid).length
          ? 'Choisissez le RT référent : un producteur ne peut pas être enregistré sans RT.'
          : 'Ce village n’a encore aucun RT dans FBMS. Créez d’abord le RT, puis enrôlez le producteur.';
        rtSel.focus(); return;
      }
      /* Le village choisi ET, en édition, le village d'origine doivent être dans le cluster. */
      if (!villageInScope(c.vm[vid]) || (editRow && !villageInScope(c.vm[editRow.village_id]))) {
        msg.className = 'ops-danger-text';
        msg.textContent = 'Enregistrement refusé : le producteur doit être rattaché à un village du cluster ' + scopeLabel() + '.';
        return;
      }
      var phone = normPhone(val('ff_tel'));
      if (phone && phone.length !== 10) { msg.className = 'ops-danger-text'; msg.textContent = 'Le téléphone doit comporter 10 chiffres (ou rester vide).'; return; }
      var annee = numVal('ff_annee');
      if (annee != null && (annee < 1930 || annee > anneeMax)) {
        msg.className = 'ops-danger-text'; msg.textContent = 'Année de naissance entre 1930 et ' + anneeMax + '.'; return;
      }
      var v = c.vm[vid] || {};
      var off = global.ANAGROCI_OFFLINE;
      if (off && !off.isOnline()) {
        if (editRow) {
          msg.className = 'ops-danger-text';
          msg.textContent = 'Hors ligne : la modification d’un producteur existant reste désactivée pour éviter un conflit de version. Vous pouvez continuer les enrôlements et achats ; cette modification sera possible à la reconnexion.';
          return;
        }
        var fullNorm = normName(name + ' ' + (val('ff_prenoms') || ''));
        var localHits = c.farmers.filter(function (x) {
          var samePhone = phone && phone.length >= 8 && normPhone(x.telephone) === phone;
          var sameFull = fullNorm && normName((x.nom || '') + ' ' + (x.prenoms || '')) === fullNorm;
          var sameVillage = x.village_id === vid;
          return samePhone || (sameFull && sameVillage);
        });
        var strong = localHits.filter(function (x) {
          return phone && normPhone(x.telephone) === phone &&
            normName((x.nom || '') + ' ' + (x.prenoms || '')) === fullNorm && x.village_id === vid;
        });
        if (strong.length) {
          msg.className = 'ops-danger-text';
          msg.textContent = 'Doublon probable dans les données présentes sur ce téléphone : ' +
            (strong[0].farmer_id || strong[0].producteur_id) + ' · ' + strong[0].nom +
            '. Ouvrez la fiche existante ou reconnectez-vous pour la vérification serveur.';
          return;
        }
        var localId = 'local-farmer-' + off.uuid();
        var pctLocal = refresh();
        var localData = {
          id: localId, source: prefill && prefill.sourceRtId ? 'RT_TO_PRODUCER_OFFLINE' : 'OPERATIONS_FIELD_BUYING_OFFLINE',
          sourceRtId: prefill && prefill.sourceRtId || null,
          campement: val('ff_camp'), cooperative: val('ff_coop'),
          anneesAnacarde: numVal('ff_exp'), superficieHa: numVal('ff_ha'),
          nbArbres: numVal('ff_arbres'), agePlantation: numVal('ff_age_pl'),
          prodPrecKg: numVal('ff_prodprec'), potentiel2027Kg: numVal('ff_pot27'),
          engagementKg: numVal('ff_eng'), autresCultures: val('ff_cultures'),
          acheteurHabituel: val('ff_ach_hab'), prixPrecedent: numVal('ff_prix_prec'),
          paiementMode: val('ff_pay'), mobileMoneyNum: val('ff_mm_num'), mobileMoneyTitulaire: val('ff_mm_tit'),
          telTitulaire: val('ff_teltit'), notes: val('ff_notes'), completude: pctLocal
        };
        var serverRow = {
          nom: name, prenoms: val('ff_prenoms') || null, sexe: val('ff_sexe') || null, birth_year: annee,
          telephone: phone || null, telephone_alt: normPhone(val('ff_tel2')) || null,
          id_document_type: val('ff_piece') || null, id_document_number: val('ff_piece_num') || null,
          village_id: vid, rt_id: rtSel.value || null, data: localData
        };
        var plot = {
          local_name: val('ff_plot_nom') || null, declared_area: numVal('ff_plot_ha'),
          latitude: numVal('ff_plot_lat'), longitude: numVal('ff_plot_lng')
        };
        btn.disabled = true; msg.className = 'muted'; msg.textContent = 'Enregistrement sur cet appareil…';
        off.queue('FARMER_ENROLL', { local_id: localId, row: serverRow, plot: plot }, {
          label: 'Enrôlement producteur', entity_label: name + ' · ' + (v.village || vid)
        }).then(function (op) {
          var localFarmer = {
            producteur_id: localId, farmer_id: 'LOCAL · EN ATTENTE', nom: name, prenoms: val('ff_prenoms') || null,
            telephone: phone || null, village_id: vid, village_nom: v.village || null,
            rt_id: rtSel.value || null, rt_nom: (c.rm[rtSel.value] || {}).nom || null,
            cluster_code: v.cluster_code || null, cluster_label: v.cluster || null,
            operational_status: 'Enrôlé', passport_completion: pctLocal, review_required: localHits.length > 0,
            possible_duplicate: localHits.length > 0, local_only: true, pending_sync: true, local_operation_id: op.id,
            gps_mapped_count: plot.latitude != null && plot.longitude != null ? 1 : 0
          };
          return off.appendLocalFarmer(localFarmer);
        }).then(function () {
          btn.disabled = false; msg.className = 'ops-ok-text';
          msg.textContent = 'Producteur enregistré sur cet appareil. Farmer ID définitif attribué lors de la synchronisation.' +
            (localHits.length ? ' Une correspondance locale existe : vérification serveur obligatoire à la reconnexion.' : '');
          FBStore.invalidate('base');
          setTimeout(function () { closeForm(); location.hash = '#farmers'; render(); }, 1200);
        }).catch(function (err) {
          btn.disabled = false; msg.className = 'ops-danger-text';
          msg.textContent = err && err.message ? err.message : 'Enregistrement local impossible.';
        });
        return;
      }
      btn.disabled = true; msg.className = 'muted'; msg.textContent = 'Contrôle des doublons…';
      client().then(function (cl) {
        return cl.rpc('farmer_possible_duplicates', {
          p_nom: name, p_telephone: phone || null, p_village_id: vid,
          p_exclude_id: editRow ? editRow.id : null
        }).then(function (dup) {
          var hits = (dup.data || []);
          /* Audit campagne 2027 : contrôle anti-doublon bloquant si le serveur ne répond pas (avant : création sans contrôle). */
          if (dup.error) {
            btn.disabled = false; msg.className = 'ops-danger-text';
            msg.textContent = 'Contrôle des doublons indisponible (connexion ou serveur). Réessayez avant de créer le producteur.';
            return null;
          }
          /* Finalisation 2027 : un téléphone partagé (téléphone familial) ou un homonyme ne bloque plus définitivement.
             La correspondance est affichée ; l'utilisateur ouvre la fiche existante ou crée avec une justification
             (≥ 10 caractères) : le producteur est alors marqué « À vérifier ». Le serveur refuse toujours le doublon
             fort (même téléphone + même identité) sauf supervision. */
          var justif = (document.getElementById('ff_justif') || {}).value || '';
          if (hits.length && !editRow && justif.trim().length < 10) {
            btn.disabled = false; msg.className = 'ops-danger-text';
            msg.textContent = 'Correspondance(s) trouvée(s) dans le registre : vérifiez avant de créer.';
            var REASONS = { SAME_PHONE_SAME_VILLAGE: 'même téléphone, même village', SAME_PHONE_OTHER_VILLAGE: 'même téléphone, autre village', SAME_NAME_SAME_VILLAGE: 'même nom, même village' };
            document.getElementById('ff_dup').innerHTML = '<div class="notice danger"><b>Producteur(s) proche(s) déjà enregistré(s) :</b><ul style="margin:6px 0 0 18px">' +
              hits.map(function (h) { return '<li><a class="ops-link" href="#farmers/' + encodeURIComponent(h.producteur_id) + '">' + esc(h.farmer_id || h.producteur_id) + '</a> · ' + esc(h.nom || '') + ' — ' + esc(REASONS[h.reason] || h.reason) + '</li>'; }).join('') +
              '</ul><p style="margin:8px 0 4px">S’il s’agit d’une autre personne (téléphone familial, homonyme), justifiez la création ; le dossier sera marqué « À vérifier ».</p>' +
              '<textarea id="ff_justif" rows="2" maxlength="300" style="width:100%" placeholder="Ex. : épouse du producteur existant, même téléphone familial"></textarea></div>';
            return null;
          }
          if (hits.length && !editRow) { duplicateJustification = justif.trim(); }
          msg.textContent = editRow ? 'Enregistrement des modifications…' : 'Création en cours…';
          var id = editRow ? editRow.id : uid();
          var pct = refresh();
          var data = {
            id: id,
            source: editRow ? (ED.source || null) : (prefill && prefill.sourceRtId ? 'RT_TO_PRODUCER' : 'OPERATIONS_FIELD_BUYING'),
            sourceRtId: editRow ? (ED.sourceRtId || null) : (prefill && prefill.sourceRtId || null),
            campement: val('ff_camp'), cooperative: val('ff_coop'),
            anneesAnacarde: numVal('ff_exp'), superficieHa: numVal('ff_ha'),
            nbArbres: numVal('ff_arbres'), agePlantation: numVal('ff_age_pl'),
            prodPrecKg: numVal('ff_prodprec'), potentiel2027Kg: numVal('ff_pot27'),
            engagementKg: numVal('ff_eng'), autresCultures: val('ff_cultures'),
            acheteurHabituel: val('ff_ach_hab'), prixPrecedent: numVal('ff_prix_prec'),
            paiementMode: val('ff_pay'), mobileMoneyNum: val('ff_mm_num'), mobileMoneyTitulaire: val('ff_mm_tit'),
            telTitulaire: val('ff_teltit'), notes: val('ff_notes'), completude: pct
          };
          var row = {
            nom: name, prenoms: val('ff_prenoms') || null,
            sexe: val('ff_sexe') || null, birth_year: annee,
            telephone: phone || null, telephone_alt: normPhone(val('ff_tel2')) || null,
            id_document_type: val('ff_piece') || null, id_document_number: val('ff_piece_num') || null,
            village_id: vid, village_nom: v.village || null,
            rt_id: rtSel.value || null, data: data
          };
          /* Édition : id et Farmer ID ne changent JAMAIS ; la même personne est mise à jour. */
          if (!editRow && duplicateJustification) { row.possible_duplicate = true; row.review_required = true; row.review_reason = 'Créé malgré correspondance : ' + duplicateJustification; }
          var write = editRow
            ? cl.from('producteurs').update(row).eq('id', editRow.id)
            : (row.id = id, row.statut = 'Enrôlé', cl.from('producteurs').insert(row));
          return write.then(function (r) {
            if (r.error) throw new Error(r.error.message);
            /* Parcelle facultative : registre canonique farmer_plots, jamais data. */
            var plotNom = val('ff_plot_nom'), plotHa = numVal('ff_plot_ha');
            var plotLat = numVal('ff_plot_lat'), plotLng = numVal('ff_plot_lng');
            if (!plotNom && plotHa == null && plotLat == null) return { id: id, pct: pct, plot: false };
            return cl.from('farmer_plots').insert({
              id: uid(), producteur_id: id, village_id: vid,
              local_name: plotNom || 'PARCELLE PRINCIPALE',
              declared_area: plotHa, area_unit: 'HA',
              latitude: plotLat, longitude: plotLng,
              gps_status: (plotLat != null && plotLng != null) ? 'POINT_CAPTURED' : 'DEFERRED',
              gps_captured_at: (plotLat != null && plotLng != null) ? new Date().toISOString() : null,
              area_source: 'DECLARED', evidence_level: 'DECLARED', status: 'ACTIVE'
            }).then(function (pr) {
              if (pr.error) return { id: id, pct: pct, plot: false, plotError: pr.error.message };
              return { id: id, pct: pct, plot: true };
            });
          }).then(function (res) {
            btn.disabled = false;
            if (!res) return;
            msg.className = 'ops-ok-text';
            auditLog(editRow ? 'producteur_modifie' : 'producteur_cree', res.id + ' · ' + name);
            if (global.FBMS_FOM) global.FBMS_FOM.activite(editRow ? 'FARMER_UPDATE' : 'FARMER_ENROLL', vid);
            msg.textContent = (editRow ? 'Producteur modifié : ' : 'Producteur créé : ') + name + ' — Opérationnel ✓ · Passport ' + res.pct + ' %' +
              (res.plot ? ' · parcelle enregistrée.' : ' · parcelle à compléter après campagne.') +
              (res.plotError ? ' (parcelle non enregistrée : ' + res.plotError + ')' : '') +
              (editRow ? '' : ' · Étape suivante : confirmer le consentement GPS avec le producteur, dans son Farmer Passport.');
            FBStore.invalidate('base');
            var newId = res.id;
            setTimeout(function () { closeForm(); location.hash = '#farmers/' + encodeURIComponent(newId) + (editRow ? '' : '/consents'); render(); }, 1200);
          });
        });
      }).catch(function (err) {
        btn.disabled = false; msg.className = 'ops-danger-text';
        msg.textContent = err && err.message ? explainWriteError(err.message) : 'Création impossible.';
      });
    });
  }).catch(echecOuverture(host, 'le formulaire producteur'));
}

/* Réseau 24/11/2026 — un formulaire ne doit jamais rester figé sur « Ouverture du
   formulaire… » : toute erreur d'ouverture est affichée avec un bouton Fermer. */
function echecOuverture(host, quoi) {
  return function (err) {
    if (!host) return;
    host.innerHTML = '<div class="notice danger"><b>Impossible d’ouvrir ' + esc(quoi) + '.</b> ' +
      esc(err && err.message ? err.message : String(err || 'Erreur inconnue')) + '</div>' +
      '<div class="ops-actions"><button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Fermer</button></div>';
  };
}
function enLigne() {
  var off = global.ANAGROCI_OFFLINE;
  if (off && typeof off.isOnline === 'function') return off.isOnline();
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}
/* Villages et RT : création EN LIGNE uniquement (pas de file d'attente locale pour ces
   objets — seuls l'enrôlement producteur et l'achat sont pris en charge hors ligne). */
function avisConnexion(objet) {
  /* Pas d'attribut hidden : .notice a un display d'auteur qui l'emporterait. */
  if (enLigne()) return '';
  return '<div class="notice warn fb-avis-connexion"><b>Connexion Internet requise pour enregistrer ' + esc(objet) + '.</b> ' +
    'Ce téléphone est hors ligne : rien ne sera enregistré tant que le réseau ne revient pas. ' +
    'Le formulaire reste rempli tant que vous ne le fermez pas ; appuyez sur « Enregistrer » au retour du réseau.</div>';
}
function bloquerSiHorsLigne(msg, objet) {
  if (enLigne()) return false;
  msg.className = 'ops-danger-text';
  msg.textContent = 'Hors ligne : ' + objet + ' n’a PAS été enregistré. La création exige une connexion Internet ; ' +
    'vos saisies restent dans le formulaire, réessayez au retour du réseau.';
  return true;
}
function messageEchecEcriture(err) {
  var m = err && err.message ? err.message : String(err || '');
  if (!enLigne() || /fetch|network|load failed|timeout|offline/i.test(m)) {
    return 'Connexion perdue pendant l’envoi : rien n’a été enregistré. Vos saisies restent dans le formulaire ; réessayez au retour du réseau.';
  }
  return m ? explainWriteError(m) : 'Création impossible.';
}

function formHost() {
  var host = document.getElementById('fbFormHost');
  if (!host) {
    host = document.createElement('section');
    host.id = 'fbFormHost';
    host.className = 'ops-form-card';
    var h = document.querySelector('.ops-route-head');
    if (h) h.insertAdjacentElement('afterend', host); else if (root) root.prepend(host);
  }
  host.hidden = false;
  host.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  return host;
}
function guardTerrain(host) {
  if (canEditTerrain()) return true;
  var raison = isClusterScoped()
    ? (profile.actif === false
        ? 'Votre compte est désactivé.'
        : 'Aucun cluster d’affectation exploitable n’est enregistré sur votre compte : l’enrôlement reste bloqué tant que le Branch Manager n’a pas renseigné votre cluster.')
    : 'Votre profil (' + esc(profile.role || 'non identifié') + ') ne permet pas de modifier le référentiel terrain.';
  host.innerHTML = '<div class="notice danger"><b>Création non autorisée.</b> ' + raison + '</div>' +
    '<div class="ops-actions"><button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Fermer</button></div>';
  return false;
}
/* Achats : règle historique conservée à l'identique (liste ROLES_TERRAIN seule).
   L'ouverture du référentiel aux Unit Heads ne doit pas modifier le module achats. */
function guardTerrainRoles(host) {
  if (ROLES_TERRAIN.indexOf(currentRole()) >= 0) return true;
  host.innerHTML = '<div class="notice danger"><b>Création non autorisée.</b> Votre profil (' +
    esc(profile.role || 'non identifié') + ') ne permet pas de modifier le référentiel terrain.</div>' +
    '<div class="ops-actions"><button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Fermer</button></div>';
  return false;
}
function closeForm() {
  var host = document.getElementById('fbFormHost');
  if (host) { host.hidden = true; host.innerHTML = ''; }
}

/* ------------------------------------------------------------------- producteurs */

var farmerFilter = { q: '', village: '', statut: '', canal: '', coop: '', cluster: '', rt: '', compl: '', flag: '' };
/* Finalisation 2027 : la liste Producteurs montre le canal 2027, la coopérative principale, le Member ID, la complétude
   du dossier et le consentement, avec les filtres demandés par le Branch Manager. Les deux vues de canal et de qualité
   sont lues en parallèle de base() (une seule fois, mises en cache). */
function farmerExtras() {
  return FBStore.get('farmerExtras', function () {
    return Promise.all([
      q('aflp_producer_channel_v', 'producer_id,campaign,sourcing_channel,primary_cooperative_id,primary_cooperative_code,primary_cooperative_name,member_number,followup_rt_id,enrollment_channel', 5000)
        .catch(function () { return []; }),
      q('aflp_producer_quality_v', 'producer_id,has_phone,has_gps,completeness_pct,missing_fields,consent_status,review_required', 5000).catch(function () { return []; })
    ]).then(function (rs) {
      var ch = {}, ql = {};
      rs[0].forEach(function (x) { if (!x.campaign || String(x.campaign) === campCode() || !ch[x.producer_id]) ch[x.producer_id] = x; });
      rs[1].forEach(function (x) { ql[x.producer_id] = x; });
      var ok = rs[0].length > 0 || rs[1].length > 0, off = global.ANAGROCI_OFFLINE;
      /* P1-3 : en ligne, on garde un état local daté (par compte) ; hors ligne on
         le relit. Sans lui, qualityKnown=false et le KPI affiche « Indisponible
         hors ligne » au lieu de 0. */
      if (ok && rs[1].length && off && off.setBundle && passportUid()) {
        off.setBundle('farmer_quality', { uid: passportUid(), at: new Date().toISOString(), ch: ch, ql: ql }, { campaign_id: null }).catch(function () {});
        return { ch: ch, ql: ql, ok: true, qualityKnown: true, qualityAt: null };
      }
      if (ok) return { ch: ch, ql: ql, ok: true, qualityKnown: rs[1].length > 0, qualityAt: null };
      if (!off || !off.getBundle || !passportUid()) return { ch: ch, ql: ql, ok: false, qualityKnown: false, qualityAt: null };
      return off.getBundle('farmer_quality', { campaign_id: null }).then(function (x) {
        setTimeout(function () { FBStore.invalidate('farmerExtras'); }, 0);
        if (x && x.uid === passportUid() && x.ql) return { ch: x.ch || {}, ql: x.ql, ok: true, qualityKnown: true, qualityAt: x.at };
        return { ch: ch, ql: ql, ok: false, qualityKnown: false, qualityAt: null };
      }).catch(function () { return { ch: ch, ql: ql, ok: false, qualityKnown: false, qualityAt: null }; });
    });
  });
}
var PF_PAGE = 300;
var CONSENT_FR = { GRANTED: 'Recueilli', PARTIAL: 'Partiel', REFUSED: 'Refusé', NOT_RECORDED: 'Non recueilli', WITHDRAWN: 'Retiré' };
function renderFarmers(id, tab) {
  if (id) return renderFarmerPassport(id, tab);
  var cta = '<button class="btn primary ops-cta-create" id="newFarmerBtn" type="button" onclick="ANAGROCI_FB.openFarmerForm()">+ Nouveau producteur</button>';
  paint(head('Producteurs', 'Farmer Registry : identité, canal, coopérative, complétude et consentement de chaque producteur.', cta) + createHost() + skeletonPage(4));

  return Promise.all([base(), farmerExtras()]).then(function (rs) {
    var c = rs[0], X = rs[1];
    var coops = {};
    Object.keys(X.ch).forEach(function (k) { var x = X.ch[k]; if (x.primary_cooperative_id) coops[x.primary_cooperative_id] = (x.primary_cooperative_code || '') + ' · ' + (x.primary_cooperative_name || ''); });
    var rtsUsed = {}; c.farmers.forEach(function (f) { if (f.rt_id) rtsUsed[f.rt_id] = 1; });
    var F = farmerFilter;
    function opt(v, l, cur) { return '<option value="' + esc(v) + '"' + (cur === v ? ' selected' : '') + '>' + esc(l) + '</option>'; }
    var nCoop = c.farmers.filter(function (f) { var x = X.ch[f.producteur_id]; return x && x.primary_cooperative_id; }).length;
    var nLow = c.farmers.filter(function (f) { var x = X.ql[f.producteur_id]; return x && n(x.completeness_pct) < 50; }).length;
    /* Indicateur qualité : producteurs sans RT, hors membres de coopérative (suivis par leur coopérative). */
    function sansRt(f) { var x = X.ch[f.producteur_id]; return !f.rt_id && !(x && x.primary_cooperative_id); }
    var noRt = c.farmers.filter(sansRt), noRtCl = {};
    noRt.forEach(function (f) { var k = f.cluster_label || f.cluster_code || 'Sans cluster'; noRtCl[k] = (noRtCl[k] || 0) + 1; });
    var noRtDetail = noRt.length ? Object.keys(noRtCl).sort().map(function (k) { return k + ' ' + noRtCl[k]; }).join(' · ') : 'tous rattachés';
    paint(head('Producteurs', 'Farmer Registry : identité, canal, coopérative, complétude et consentement de chaque producteur.', cta) +
      createHost() +
      kpis([
        ['Producteurs', String(c.farmers.length), 'au référentiel'],
        ['Membres de coopérative', String(nCoop), 'canal Coopérative ' + campCode()],
        ['Complétude < 50 %', X.qualityKnown ? String(nLow) : 'Indisponible hors ligne', !X.qualityKnown ? 'données de complétude non disponibles sur ce téléphone' : X.qualityAt ? 'état local du ' + new Date(X.qualityAt).toLocaleString('fr-FR') : 'dossiers à compléter', X.qualityKnown ? '' : 'warn'],
        ['À vérifier', String(c.farmers.filter(function (f) { return f.review_required; }).length), 'doublon possible / identité'],
        ['Sans RT', String(noRt.length), noRtDetail, noRt.length ? 'attn' : '']
      ]) +
      '<section class="card"><div class="card-head"><div><h2>Recherche et filtres</h2></div><div class="ops-route-actions"><button class="btn secondary" type="button" id="pfReset">Réinitialiser</button></div></div><div class="ops-form-grid pf-filters">' +
      field('Nom, Farmer ID, Member ID ou téléphone', '<input id="pfQ" value="' + esc(F.q) + '" placeholder="Rechercher…">') +
      field('Canal ' + esc(campCode()), '<select id="pfCanal">' + opt('', 'Tous', F.canal) + opt('AFLP_DIRECT', 'Direct RT', F.canal) + opt('COOPERATIVE', 'Coopérative', F.canal) + opt('NO_COOP', 'Sans coopérative', F.canal) + '</select>') +
      field('Coopérative', '<select id="pfCoop">' + opt('', 'Toutes', F.coop) + Object.keys(coops).sort(function (a, b) { return coops[a].localeCompare(coops[b]); }).map(function (k) { return opt(k, coops[k], F.coop); }).join('') + '</select>') +
      field('Village', '<select id="pfVillage"><option value="">Tous</option>' + selOptions(c.villages.map(function (v) { return [v.id, v.village]; }), F.village) + '</select>') +
      field('Cluster', '<select id="pfCluster">' + opt('', 'Tous', F.cluster) + c.clusters.map(function (k) { return opt(k.code, k.label || k.code, F.cluster); }).join('') + '</select>') +
      field('RT', '<select id="pfRt">' + opt('', 'Tous', F.rt) + c.rts.filter(function (r) { return rtsUsed[r.id]; }).map(function (r) { return opt(r.id, (r.id_rt || r.id) + ' · ' + r.nom, F.rt); }).join('') + '</select>') +
      field('Complétude', '<select id="pfCompl">' + opt('', 'Toutes', F.compl) + opt('LT50', 'Moins de 50 %', F.compl) + opt('INCOMPLETE', 'Incomplet (< 100 %)', F.compl) + opt('FULL', 'Complet (100 %)', F.compl) + '</select>') +
      field('Point à traiter', '<select id="pfFlag">' + opt('', 'Aucun filtre', F.flag) + opt('NO_RT', 'Sans RT (hors coopérative)', F.flag) + opt('NO_PHONE', 'Sans téléphone', F.flag) + opt('NO_GPS', 'Sans GPS', F.flag) + opt('NO_CONSENT', 'Consentement non recueilli', F.flag) + opt('REVIEW', 'À vérifier (doublon / identité)', F.flag) + '</select>') +
      '</div></section>' +
      '<section class="card"><div class="card-head"><div><h2>Producteurs <span class="muted" id="pfCount"></span></h2>' +
      '<p>Cliquez sur une ligne pour ouvrir le Farmer Passport.</p></div></div><div id="farmerTable"></div></section>');

    function apply() {
      var k = normName(F.q), t = normPhone(F.q);
      var list = c.farmers.filter(function (f) {
        var ch = X.ch[f.producteur_id] || {}, ql = X.ql[f.producteur_id] || {};
        if (F.village && f.village_id !== F.village) return false;
        if (F.cluster && f.cluster_code !== F.cluster) return false;
        if (F.rt && f.rt_id !== F.rt) return false;
        if (F.canal === 'COOPERATIVE' && !ch.primary_cooperative_id) return false;
        if (F.canal === 'AFLP_DIRECT' && (ch.primary_cooperative_id || !f.rt_id)) return false;
        if (F.canal === 'NO_COOP' && ch.primary_cooperative_id) return false;
        if (F.coop && ch.primary_cooperative_id !== F.coop) return false;
        var cp = ql.completeness_pct == null ? null : n(ql.completeness_pct);
        if (F.compl === 'LT50' && !(cp != null && cp < 50)) return false;
        if (F.compl === 'INCOMPLETE' && !(cp != null && cp < 100)) return false;
        if (F.compl === 'FULL' && cp !== 100) return false;
        if (F.flag === 'NO_RT' && !sansRt(f)) return false;
        if (F.flag === 'NO_PHONE' && f.telephone) return false;
        if (F.flag === 'NO_GPS' && n(f.gps_mapped_count) > 0) return false;
        if (F.flag === 'NO_CONSENT' && (ql.consent_status || f.consent_status) === 'GRANTED') return false;
        if (F.flag === 'REVIEW' && !(f.review_required || f.possible_duplicate)) return false;
        if (!F.q) return true;
        return normName(f.nom + ' ' + (f.prenoms || '') + ' ' + (f.farmer_id || '') + ' ' + (ch.member_number || '')).indexOf(k) >= 0 ||
               (t.length >= 4 && normPhone(f.telephone).indexOf(t) >= 0);
      });
      /* P1-6 : plus de troncature silencieuse à 300. Affichage progressif par
         tranches de 300 (mémoire des téléphones d'entrée de gamme), compteur
         exact et bouton « Afficher les suivants ». La recherche porte toujours
         sur la liste complète. */
      var shown = Math.min(list.length, farmerFilter._shown || PF_PAGE);
      document.getElementById('pfCount').textContent = '· ' + list.length + (list.length > shown ? ' (' + shown + ' affichés)' : '');
      if (!list.length) { document.getElementById('farmerTable').innerHTML = empty('Aucun producteur pour ces filtres.'); return; }
      document.getElementById('farmerTable').innerHTML = '<div class="table-wrap"><table class="pf-table"><thead><tr>' +
        ['Farmer ID', 'Nom', 'Village', 'RT', 'Canal ' + campCode(), 'Coopérative principale', 'Member ID', 'Complétude', 'Consentement', 'Statut'].map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') +
        '</tr></thead><tbody>' + list.slice(0, shown).map(function (f) {
          var rr = c.rm[f.rt_id], vv = c.vm[f.village_id], ch = X.ch[f.producteur_id] || {}, ql = X.ql[f.producteur_id] || {};
          var coop = ch.primary_cooperative_id, cp = ql.completeness_pct == null ? null : n(ql.completeness_pct);
          var canal = coop ? badge('Coopérative') : (f.rt_id ? badge('Direct RT') : '<span class="muted">Non rattaché</span>');
          var consent = ql.consent_status || f.consent_status || 'NOT_RECORDED';
          return '<tr class="ops-click" onclick="location.hash=\'#farmers/' + encodeURIComponent(f.producteur_id) + '\'">' +
            '<td data-l="Farmer ID"><a class="ops-link mono" href="#farmers/' + encodeURIComponent(f.producteur_id) + '">' + esc(f.farmer_id || '—') + '</a></td>' +
            '<td data-l="Nom" class="pf-name"><b>' + esc(f.nom) + '</b>' + (f.prenoms ? ' ' + esc(f.prenoms) : '') + (f.review_required || f.possible_duplicate ? ' <span class="badge warn" title="' + esc(f.review_reason || 'Doublon possible ou identité à vérifier') + '">À vérifier</span>' : '') + '</td>' +
            '<td data-l="Village">' + (vv ? villageLink(vv) : esc(f.village_nom || '—')) + '</td>' +
            '<td data-l="RT" class="pf-lo">' + (rr ? rtLink(rr) : esc(f.rt_nom || '—')) + '</td>' +
            '<td data-l="Canal">' + canal + '</td>' +
            '<td data-l="Coopérative">' + (coop ? '<a class="ops-link" onclick="event.stopPropagation()" href="#cooperatives/' + encodeURIComponent(coop) + '/overview">' + esc(ch.primary_cooperative_code || '') + '</a> <span class="muted">' + esc(ch.primary_cooperative_name || '') + '</span>' : '<span class="muted">—</span>') + '</td>' +
            '<td data-l="Member ID" class="mono pf-lo">' + esc(ch.member_number || '—') + '</td>' +
            '<td data-l="Complétude">' + (cp == null ? '—' : '<span class="badge ' + (cp === 100 ? 'ok' : cp < 50 ? 'danger' : 'warn') + '">' + cp + ' %</span>') + '</td>' +
            '<td data-l="Consentement" class="pf-lo">' + '<span class="badge ' + (consent === 'GRANTED' ? 'ok' : 'warn') + '">' + esc(CONSENT_FR[consent] || consent) + '</span></td>' +
            '<td data-l="Statut" class="pf-lo">' + badge(f.operational_status || 'Enrôlé') + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        (list.length > shown ? '<div class="ops-route-actions pf-more"><button class="btn secondary" type="button" id="pfMore">' +
          'Afficher les ' + Math.min(PF_PAGE, list.length - shown) + ' suivants (' + (list.length - shown) + ' restants)</button></div>' : '');
      var more = document.getElementById('pfMore');
      if (more) more.addEventListener('click', function () { farmerFilter._shown = shown + PF_PAGE; apply(); });
    }
    var t = null;
    document.getElementById('pfQ').addEventListener('input', function () { var v = this.value; clearTimeout(t); t = setTimeout(function () { F.q = v; F._shown = 0; apply(); }, 200); });
    [['pfCanal', 'canal'], ['pfCoop', 'coop'], ['pfVillage', 'village'], ['pfCluster', 'cluster'], ['pfRt', 'rt'], ['pfCompl', 'compl'], ['pfFlag', 'flag']].forEach(function (x) {
      document.getElementById(x[0]).addEventListener('change', function () { F[x[1]] = this.value; F._shown = 0; apply(); });
    });
    document.getElementById('pfReset').addEventListener('click', function () { Object.keys(F).forEach(function (k) { F[k] = ''; }); renderFarmers(); });
    apply();
  });
}

/* Farmer Passport — fiche 360° du producteur, 12 sections dans le shell.
   Chaque rubrique lit sa table canonique ; le dossier lourd (parcelles,
   sustainability, visites, inspections, consentements, actions, historique)
   ne se charge que lorsqu'on ouvre le passeport, en un seul Promise.all. */

/* P0 audit itel 20/11/2026 : hors ligne, chaque requête échouait en « [] » et
   l'onglet Parcelles affichait « Aucune donnée » avec l'ajout actif (risque de
   doublon). Désormais :
   - en ligne, la liste serveur des parcelles (et la ligne producteur) est
     enregistrée dans un instantané local RATTACHÉ AU COMPTE (ANAGROCI_OFFLINE,
     clé :u:<uid>) ; un autre compte du téléphone ne le lit jamais ;
   - hors ligne ou en échec réseau, on relit cet instantané (plotsState 'cache',
     plotsAt = date de l'état local) ;
   - sans instantané fiable, plotsState 'unknown' : la liste n'est PAS présentée
     comme vide et la création est bloquée jusqu'à la reconnexion ;
   - les parcelles créées sur ce téléphone et pas encore confirmées par le
     serveur (file du registre) restent visibles, marquées en attente. */
function passportUid() {
  var a = global.ANAGROCI_AUTH && global.ANAGROCI_AUTH.profile;
  return a ? (a.user_id || a.userId || null) : null;
}
function passportSnapshotKey(pid) { return 'passport_plots:' + pid; }
function passportSnapshotSave(pid, plots, producteur) {
  var off = global.ANAGROCI_OFFLINE;
  if (!off || !off.setBundle || !passportUid()) return Promise.resolve(false);
  return off.setBundle(passportSnapshotKey(pid),
    { pid: pid, uid: passportUid(), at: new Date().toISOString(), plots: plots || [], producteur: producteur || null },
    { campaign_id: null }).then(function () { return true; }).catch(function () { return false; });
}
function passportSnapshotRead(pid) {
  var off = global.ANAGROCI_OFFLINE, uid = passportUid();
  if (!off || !off.getBundle || !uid) return Promise.resolve(null);
  return off.getBundle(passportSnapshotKey(pid), { campaign_id: null }).then(function (x) {
    /* Double garde : clé par compte ET propriétaire inscrit dans la valeur. */
    return x && x.pid === pid && x.uid === uid && Array.isArray(x.plots) ? x : null;
  }).catch(function () { return null; });
}
function passportPendingPlots(pid) {
  return passportLocalPlots(pid).then(function (x) { return x.pending; });
}
/* Écriture itel 21/11/2026 : une parcelle créée EN LIGNE par ce téléphone
   (TEST_PARCELLE_A, 04:55) n'apparaissait pas hors ligne, car l'instantané du
   passeport datait de la lecture précédente (04:54). L'agent voyait « Aucune
   parcelle » et pouvait la recréer : un doublon a été produit à 05:03.
   Le registre local (synchronisation) garde pourtant les lignes que CE
   téléphone a envoyées et que le serveur a confirmées : hors ligne, elles
   complètent l'instantané. En ligne, la liste serveur reste seule autorité. */
function passportLocalPlots(pid) {
  var fr = global.AFLP_FARMER_REGISTRY && global.AFLP_FARMER_REGISTRY.syncEngine;
  if (!fr || !fr.listCache) return Promise.resolve({ pending: [], synced: [] });
  return fr.listCache('farmer_plots', pid).then(function (rows) {
    var ok = (rows || []).filter(function (r) { return r && r.id && !r.deleted && r.producteur_id === pid; });
    return {
      pending: ok.filter(function (r) { return r._sync_status && r._sync_status !== 'SYNCED'; }),
      synced: ok.filter(function (r) { return r._sync_status === 'SYNCED'; })
    };
  }).catch(function () { return { pending: [], synced: [] }; });
}
function mergePlotLists(server, pending) {
  var map = {}, out = [];
  /* La modification locale en attente prime sur la copie serveur du même id. */
  (pending || []).forEach(function (x) { if (x && x.id && !map[x.id]) { map[x.id] = 1; out.push(x); } });
  (server || []).forEach(function (x) { if (x && x.id && !map[x.id]) { map[x.id] = 1; out.push(x); } });
  return out;
}
function passportData(pid) {
  var key = 'passport:' + pid;
  return FBStore.get(key, function () {
    var off = global.ANAGROCI_OFFLINE, offline = !!(off && off.isOnline && !off.isOnline());
    /* strict : une erreur reste une erreur (pas de « [] » silencieux). */
    function strict(tableName, cols, col, limit) {
      if (offline) return Promise.reject(new Error('offline'));
      return client().then(function (c) {
        if (!c) throw new Error('client indisponible');
        return q(tableName, cols, limit || 200, function (r) { return r.eq(col || 'producteur_id', pid); });
      });
    }
    function tq(tableName, cols, col) { return strict(tableName, cols, col).catch(function () { return []; }); }
    return Promise.all([
      strict('farmer_plots', '*').then(function (r) { return { ok: true, rows: r }; }, function () { return { ok: false, rows: [] }; }),
      tq('farmer_production_baselines', '*'),
      tq('farmer_sustainability_baselines', '*'),
      tq('farmer_consents', '*'),
      tq('farmer_visits', '*'),
      tq('farmer_inspections', '*'),
      tq('farmer_action_plans_effective_v', '*'),
      offline ? Promise.resolve([]) : q('farmer_change_log', 'id,table_name,record_id,operation,actor_email,actor_role,reason,created_at', 100,
        function (r) { return r.eq('record_id', pid).order('created_at', { ascending: false }); })
        .catch(function () { return []; }),
      offline ? Promise.resolve([]) : q('sustainability_question_catalog', '*', 200, function (r) {
        return r.eq('active', true).order('sequence_no', { ascending: true });
      }).catch(function () { return []; }),
      strict('producteurs', 'id,data,sexe,birth_year,telephone_alt,id_document_type,id_document_number,consent_status,consent_date', 'id', 1)
        .then(function (r) { return { ok: true, row: (r || [])[0] || null }; }, function () { return { ok: false, row: null }; }),
      passportLocalPlots(pid)
    ]).then(function (rs) {
      var plotsRes = rs[0], prodRes = rs[9], local = rs[10], pending = local.pending;
      var base = { baselines: rs[1], sustainability: rs[2], consents: rs[3], visits: rs[4],
                   inspections: rs[5], actions: rs[6], changes: rs[7], catalog: rs[8] };
      if (plotsRes.ok) {
        var live = plotsRes.rows.filter(function (x) { return !x.deleted; });
        passportSnapshotSave(pid, live, prodRes.ok ? prodRes.row : null);
        return Object.assign(base, { plots: mergePlotLists(live, pending), plotsState: 'server', plotsAt: new Date().toISOString(),
          producteur: prodRes.row });
      }
      return passportSnapshotRead(pid).then(function (snap) {
        /* Un état local n'est jamais gardé en mémoire comme s'il était frais :
           au retour du réseau, le passeport relit le serveur. */
        setTimeout(function () { FBStore.invalidate(key); }, 0);
        /* Priorité : modification en attente, puis copie confirmée gardée par ce
           téléphone (plus récente que l'instantané), puis instantané. */
        var locales = mergePlotLists(local.synced, pending);
        if (snap) return Object.assign(base, { plots: mergePlotLists(snap.plots, locales), plotsState: 'cache', plotsAt: snap.at,
          producteur: prodRes.ok ? prodRes.row : snap.producteur });
        /* Sans instantané, la liste reste « inconnue » (création bloquée) même si
           quelques parcelles locales sont connues : elles ne prouvent pas l'absence d'autres. */
        return Object.assign(base, { plots: locales, plotsState: 'unknown', plotsAt: null, producteur: prodRes.row });
      });
    });
  });
}
/* P2 (E4/I1) : un formulaire de sous-dossier (#frSubDialogRoot) restait ouvert
   derrière la navigation et « réapparaissait » plus tard avec des saisies non
   enregistrées. On le ferme quand l'agent change de rubrique. */
if (global.addEventListener) global.addEventListener('hashchange', function () {
  var root = document.getElementById('frSubDialogRoot');
  if (root && root.innerHTML) root.innerHTML = '';
});
function plotsUnknown(p) { return p && p.plotsState === 'unknown'; }
global.ANAGROCI_FB_PLOTS_STATE = function () { return global.__fbPlotsState || null; };

function passportTabs() { return [
  ['overview', TT('Vue d’ensemble', 'Overview')], ['identity', TT('Identité', 'Identity')], ['farm', TT('Exploitation', 'Farm')],
  ['plots', TT('Parcelles', 'Plots')], ['production', 'Production'], ['sustainability', 'Sustainability'],
  ['consents', TT('Consentements', 'Consents')], ['visits', TT('Visites', 'Visits')], ['inspections', 'Inspections'],
  ['purchases', TT('Achats', 'Purchases')], ['actions', 'Actions'], ['history', TT('Historique', 'History')]
]; }

/* Consentement GPS : une inscription au programme ne suffit pas. Chaque décision est
   enregistrée en nouvel événement, jamais inférée d'une ancienne attestation BM. */
var FB_GPS_SCOPES = ['identity','agriculture','gps','photos','training','inspections','transactions'];
function latestGpsConsent(rows) {
  return (rows || []).slice().sort(function (a, b) {
    return Number(b.event_order || 0) - Number(a.event_order || 0) ||
      new Date(b.created_at || b.consent_at || 0).getTime() - new Date(a.created_at || a.consent_at || 0).getTime();
  })[0] || null;
}
function consentGpsActif(row) {
  return !!(row && (row.status === 'GRANTED' || row.status === 'PARTIAL')
    && row.scopes && row.scopes.gps === true);
}
function enregistrerDecisionGps(pid, cluster) {
  var bt = document.getElementById('fbGpsSave'), msg = document.getElementById('fbGpsMsg');
  var choix = (document.getElementById('fbGpsDecision') || {}).value || '';
  var methode = (document.getElementById('fbGpsMethod') || {}).value || '';
  var certifie = document.getElementById('fbGpsAttest');
  var note = ((document.getElementById('fbGpsNote') || {}).value || '').trim();
  function message(t, error) { if (msg) { msg.textContent = t; msg.className = error ? 'ops-danger-text' : 'ops-ok-text'; } }
  if (!['ACCORDE','REFUSE','RETIRE'].includes(choix) || !['VERBAL','WRITTEN','DIGITAL','WITNESSED'].includes(methode) || !certifie || !certifie.checked) {
    message('Choisissez la décision réellement exprimée, sa méthode et confirmez avoir personnellement constaté cet accord ou refus.', true); return Promise.resolve();
  }
  if (global.ANAGROCI_OFFLINE && !global.ANAGROCI_OFFLINE.isOnline()) {
    message('Connexion obligatoire : aucune décision GPS ne sera présumée ou déclarée enregistrée hors ligne.', true); return Promise.resolve();
  }
  if (!canEditTerrain() || !inTerrainScope([cluster])) {
    message('Ce producteur est hors de votre périmètre de saisie.', true); return Promise.resolve();
  }
  if (bt) bt.disabled = true;
  message('Enregistrement de la décision GPS…', false);
  return loadProfile().then(function () { return client(); }).then(async function (cl) {
    if (!cl || !profile.userId) throw new Error('Session agent non disponible. Reconnectez-vous.');
    var rep = await cl.from('farmer_consents').select('status,scopes,event_order,created_at')
      .eq('producteur_id', pid).order('event_order', { ascending: false }).limit(1).maybeSingle();
    if (rep.error) throw new Error(rep.error.message);
    var previous = rep.data || null;
    var scopes = previous && (previous.status === 'GRANTED' || previous.status === 'PARTIAL')
      ? Object.assign({}, previous.scopes || {}) : {};
    scopes.gps = choix === 'ACCORDE';
    var auMoinsUn = FB_GPS_SCOPES.some(function (k) { return scopes[k] === true; });
    var tous = FB_GPS_SCOPES.every(function (k) { return scopes[k] === true; });
    var statut = choix === 'ACCORDE' ? (tous ? 'GRANTED' : 'PARTIAL')
      : auMoinsUn ? 'PARTIAL' : choix === 'RETIRE' ? 'WITHDRAWN' : 'REFUSED';
    var r = await cl.from('farmer_consents').insert({
      producteur_id: pid, status: statut, scopes: scopes,
      consent_at: new Date().toISOString(), method: methode,
      text_version: 'AFLP-DATA-CONSENT-2026.1',
      agent_id: profile.userId, created_by: profile.userId,
      source: 'FIELD_GPS_DECISION',
      notes: 'Décision GPS exprimée et constatée sur la fiche Farmer Passport. ' + (note || 'Aucune référence documentaire saisie.')
    });
    if (r.error) throw new Error(r.error.message);
    FBStore.invalidate('passport:' + pid);
    FBStore.invalidate('base');
    return renderFarmerPassport(pid, 'consents');
  }).catch(function (error) {
    message('Décision GPS NON enregistrée : ' + (error && error.message || 'erreur'), true);
  }).finally(function () { if (bt) bt.disabled = false; });
}
function renderFarmerPassport(id, tab) {
  tab = passportTabs().some(function (t) { return t[0] === tab; }) ? tab : 'overview';
  paint(head('Farmer Passport', TT('Chargement du producteur…', 'Loading farmer…'),
    '<a class="btn secondary" href="#farmers">' + TT('← Producteurs', '← Farmers') + '</a>') + skeletonPage(8));

  return base().then(function (c) {
    var f = c.farmers.filter(function (x) { return x.producteur_id === id || x.farmer_id === id; })[0];
    if (!f) {
      paint(head('Farmer Passport', TT('Producteur introuvable.', 'Farmer not found.'),
        '<a class="btn secondary" href="#farmers">' + TT('← Producteurs', '← Farmers') + '</a>') + empty(TT('Aucun producteur ne porte cet identifiant.', 'No farmer has this identifier.')));
      return;
    }
    var pid = f.producteur_id;
    return Promise.all([passportData(pid)]).then(function (rs) {
      var p = rs[0];
      var row = p.producteur || {};
      global.__fbPlotsState = { pid: pid, state: p.plotsState, at: p.plotsAt };
      var extra = row.data || {};
      var mine = c.achats.filter(function (a) { return a.producteur_id === pid || a.producteur_code === f.farmer_id; });
      var kg = mine.reduce(function (t, a) { return t + n(a.poids_net); }, 0);
      var valAch = mine.reduce(function (t, a) { return t + n(a.montant); }, 0);

      if (global.ANAGROCI_FARMER_EDIT_BRIDGE && typeof global.ANAGROCI_FARMER_EDIT_BRIDGE.sync === 'function') {
        global.ANAGROCI_FARMER_EDIT_BRIDGE.sync({ pid: pid, tab: tab, summary: f, data: p });
      }

      function editButton(label, handler, disabled, title) {
        if (!canEditTerrain() || !inTerrainScope([f.cluster_code])) return '';
        return '<button class="btn secondary" type="button" ' + (disabled ? 'disabled ' : '') +
          (title ? 'title="' + esc(title) + '" ' : '') + 'onclick="' + handler + '">' + esc(label) + '</button>';
      }
      function tabs() {
        return '<div class="ops-passport-tabs">' + passportTabs().map(function (t) {
          return '<a class="' + (tab === t[0] ? 'active' : '') + '" href="#farmers/' +
            encodeURIComponent(pid) + '/' + t[0] + '">' + esc(t[1]) + '</a>';
        }).join('') + '</div>';
      }
      function defGrid(pairs) {
        return '<div class="ops-def-grid">' + pairs.map(function (d) {
          return '<div><small>' + esc(d[0]) + '</small><b>' + esc(d[1] == null || d[1] === '' ? '—' : d[1]) + '</b></div>';
        }).join('') + '</div>';
      }
      function dtLocal(iso) { try { var d = new Date(iso); return d.toLocaleDateString('fr-FR') + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); } catch (e) { return '—'; } }
      var parcelleEtat = plotsUnknown(p)
        ? TT('Inconnu hors ligne', 'Unknown offline')
        : p.plots.length
        ? p.plots.length + TT(' parcelle(s)', ' plot(s)') + (p.plots.some(function (x) { return x.latitude != null; }) ? ' · GPS' : '')
        : TT('À compléter après campagne', 'To complete after the campaign');
      /* Bandeau de provenance : serveur, état local daté ou inconnu. */
      var plotsNotice = p.plotsState === 'cache'
        ? '<div class="notice warn fb-plots-source" data-plots-state="cache"><b>' + TT('Hors ligne :', 'Offline:') + '</b> ' +
          TT('dernier état local enregistré sur ce téléphone le ', 'last local state saved on this phone on ') + esc(dtLocal(p.plotsAt)) +
          TT('. Les changements faits depuis par d’autres agents ne sont pas visibles.', '. Changes made since by other agents are not shown.') + '</div>'
        : plotsUnknown(p)
        ? '<div class="notice danger fb-plots-source" data-plots-state="unknown"><b>' +
          TT('Impossible de vérifier les parcelles existantes hors ligne. Reconnectez-vous avant de créer une nouvelle parcelle.',
             'Existing plots cannot be checked offline. Reconnect before creating a new plot.') + '</b></div>'
        : '';

      var body = '';
      if (tab === 'overview') {
        body = kpis([
          [TT('Statut', 'Status'), TT('Opérationnel ✓', 'Operational ✓'), esc(f.operational_status || TT('Enrôlé', 'Enrolled'))],
          ['Farmer Passport', n(f.passport_completion) + ' %', esc(f.passport_stage || 'BASIC')],
          [TT('Parcelle', 'Plot'), parcelleEtat, plotsUnknown(p) ? TT('liste non vérifiable sans réseau', 'list not verifiable offline') : TT('jamais bloquante (règle de campagne)', 'never blocking (campaign rule)'), p.plots.length && !plotsUnknown(p) ? '' : 'warn'],
          [TT('Achats campagne', 'Campaign purchases'), mt(kg), mine.length + TT(' achat(s) · ', ' purchase(s) · ') + money(valAch)],
          [TT('Risque', 'Risk'), esc(f.risk_profile ? codeLabel(f.risk_profile) : TT('Non encore évalué', 'Not yet assessed')), f.review_required ? TT('revue requise', 'review required') : '', f.review_required ? 'warn' : ''],
          [TT('Actions ouvertes', 'Open actions'), String(p.actions.filter(function (a) { return /OPEN|IN_PROGRESS|OVERDUE/i.test(String(a.status || '')); }).length), TT('plans correctifs', 'corrective plans')]
        ]) +
        '<section class="card"><div class="card-head"><div><h2>' + TT('Résumé', 'Summary') + '</h2></div></div>' +
        defGrid([['Farmer ID', f.farmer_id], [TT('Nom', 'Name'), (f.nom + ' ' + (f.prenoms || '')).trim()],
          ['Village', f.village_nom], ['Cluster', f.cluster_label || f.cluster_code],
          ['Zone', f.zone_label || f.zone_code], ['RT', f.rt_nom],
          [TT('Baselines production', 'Production baselines'), String(p.baselines.length)], [TT('Baselines durabilité', 'Sustainability baselines'), String(p.sustainability.length)],
          [TT('Visites', 'Visits'), String(p.visits.length)], ['Inspections', String(p.inspections.length)],
          [TT('Consentements', 'Consents'), String(p.consents.length)], [TT('Dernier achat', 'Last purchase'), date(f.last_purchase_date)]]) + '</section>' +
        /* Canal AFLP 2027 (DIRECT RT ou COOPÉRATIVE) : rempli par aflp-cooperatives.js. */
        '<section class="card" id="fbCoopChannel" data-pid="' + esc(pid) + '"><div class="skeleton skeleton-row"></div></section>';
      } else if (tab === 'identity') {
        body = '<section class="card"><div class="card-head"><div><h2>' + TT('Identité', 'Identity') + '</h2><p>' + TT('Données maître du producteur.', 'Farmer master data.') + '</p></div>' +
          '<div class="ops-route-actions">' + editButton(TT('Modifier l’identité', 'Edit identity'), "ANAGROCI_FB.openFarmerForm(null,'" + esc(pid) + "')") + '</div></div>' +
          defGrid([['Farmer ID', f.farmer_id], [TT('Nom', 'Name'), f.nom], [TT('Prénoms', 'First names'), f.prenoms],
            [TT('Sexe', 'Sex'), sexeLabel(row.sexe)], [TT('Année de naissance', 'Birth year'), row.birth_year],
            [TT('Téléphone', 'Phone'), f.telephone], [TT('Téléphone alternatif', 'Alternative phone'), row.telephone_alt],
            [TT('Titulaire téléphone', 'Phone holder'), extra.telTitulaire],
            [TT('Pièce', 'ID document'), row.id_document_type], [TT('N° de pièce', 'ID number'), row.id_document_number ? TT('••• (protégé)', '••• (protected)') : '—'],
            [TT('Campement', 'Camp'), extra.campement], ['Village', f.village_nom],
            ['RT', f.rt_nom], ['Cluster', f.cluster_label || f.cluster_code],
            [TT('Consentement', 'Consent'), row.consent_status], [TT('Date consentement', 'Consent date'), date(row.consent_date)]]) + '</section>';
      } else if (tab === 'farm') {
        body = '<section class="card"><div class="card-head"><div><h2>' + TT('Exploitation', 'Farm') + '</h2>' +
          '<p>' + TT('Profil agricole déclaré à l’enrôlement — les mesures GPS vivent dans Parcelles.', 'Farming profile declared at enrolment — GPS measurements live in Plots.') + '</p></div>' +
          '<div class="ops-route-actions">' + editButton(TT('Modifier l’exploitation', 'Edit farm'), "ANAGROCI_FB.openFarmerForm(null,'" + esc(pid) + "')") + '</div></div>' +
          defGrid([[TT('Années dans l’anacarde', 'Years in cashew'), extra.anneesAnacarde],
            [TT('Superficie déclarée', 'Declared area'), extra.superficieHa != null ? num(extra.superficieHa, 2) + ' ha' : null],
            [TT('Nombre d’arbres', 'Number of trees'), extra.nbArbres], [TT('Âge plantation', 'Plantation age'), extra.agePlantation != null ? extra.agePlantation + TT(' ans', ' years') : null],
            [TT('Production précédente', 'Previous production'), extra.prodPrecKg != null ? num(extra.prodPrecKg) + ' kg' : null],
            [TT('Potentiel ' + campCode(), campCode() + ' potential'), extra.potentiel2027Kg != null ? num(extra.potentiel2027Kg) + ' kg' : null],
            [TT('Engagement ANAGROCI', 'ANAGROCI commitment'), extra.engagementKg != null ? num(extra.engagementKg) + ' kg' : null],
            [TT('Coopérative', 'Cooperative'), extra.cooperative], [TT('Autres cultures', 'Other crops'), extra.autresCultures],
            [TT('Acheteur habituel', 'Usual buyer'), extra.acheteurHabituel],
            [TT('Prix précédent', 'Previous price'), extra.prixPrecedent != null ? num(extra.prixPrecedent) + ' F/kg' : null],
            [TT('Paiement préféré', 'Preferred payment'), extra.paiementMode]]) + '</section>';
      } else if (tab === 'plots') {
        body = '<div class="notice ok"><b>' + TT('Règle de campagne :', 'Campaign rule:') + '</b> ' + TT('la parcelle et son GPS sont facultatifs — « à compléter après campagne ».', 'the plot and its GPS are optional — “to complete after the campaign”.') + '</div>' +
          '<section class="card"><div class="card-head"><div><h2>' + TT('Parcelles', 'Plots') + '</h2><p>' + TT('Chaque parcelle reste une entité distincte du producteur. Enregistrez-la, puis cartographiez-la dans la plantation : accord du producteur, position GPS, contour.', 'Each plot stays separate. Save it, then map it in the field: producer consent, GPS position, boundary.') + '</p></div>' +
          '<div class="ops-route-actions">' + (plotsUnknown(p)
            ? '<button class="btn secondary" type="button" disabled aria-disabled="true" data-plot-add="blocked" title="' + esc(TT('Reconnectez-vous pour vérifier les parcelles existantes', 'Reconnect to check existing plots')) + '">' + esc(TT('+ Ajouter une parcelle', '+ Add a plot')) + '</button>'
            : editButton(TT('+ Ajouter une parcelle', '+ Add a plot'), 'openFarmerPlotForm()')) + '</div></div>' + plotsNotice +
          (plotsUnknown(p) && !p.plots.length ? '<div class="ops-empty" data-plots-state="unknown">' + esc(TT('Liste des parcelles indisponible hors ligne (inconnue, pas vide).', 'Plot list unavailable offline (unknown, not empty).')) + '</div>' :
          plotTable([TT('Parcelle', 'Plot'), TT('Superficie', 'Area'), TT('Arbres', 'Trees'), 'GPS', TT('Statut GPS', 'GPS status'), 'Source', TT('Niveau de preuve', 'Evidence level'), ''],
          p.plots.map(function (x) {
            var attente = x._sync_status && x._sync_status !== 'SYNCED';
            return '<tr data-plot-id="' + esc(x.id) + '"><td data-l="' + esc(TT('Parcelle', 'Plot')) + '"><b>' + esc(x.local_name || '—') + '</b>' +
                (attente ? ' <span class="badge warn">' + esc(TT('En attente serveur', 'Pending server')) + '</span>' : '') + '</td>' +
              '<td data-l="' + esc(TT('Superficie', 'Area')) + '">' + (x.declared_area != null ? num(x.declared_area, 2) + ' ' + (x.area_unit || 'ha') : '—') + '</td>' +
              '<td data-l="' + esc(TT('Arbres', 'Trees')) + '">' + (x.tree_count != null ? num(x.tree_count) : '—') + '</td>' +
              '<td data-l="GPS">' + (x.latitude != null ? num(x.latitude, 5) + ', ' + num(x.longitude, 5) : '—') + '</td>' +
              '<td data-l="' + esc(TT('Statut GPS', 'GPS status')) + '">' + badgeLabel(x.gps_status || 'DEFERRED') + '</td>' +
              '<td data-l="Source">' + esc(codeLabel(x.area_source)) + '</td><td data-l="' + esc(TT('Niveau de preuve', 'Evidence level')) + '">' + esc(FB_EVIDENCE_FR[String(x.evidence_level || '').toUpperCase()] || codeLabel(x.evidence_level)) + '</td>' +
              '<td class="fb-plot-actions">' + editButton(TT('Modifier', 'Edit'), "openFarmerPlotForm('" + esc(x.id) + "')") +
              (attente
                ? '<small>' + esc(TT('En attente serveur : carte indisponible', 'Pending server: map unavailable')) + '</small>'
                : '<a class="btn secondary" href="#parcelles/' + (x.latitude != null ? 'p/' : 'parcours/') + encodeURIComponent(x.id) + '">' +
                  (x.latitude != null ? TT('Carte du champ', 'Plot map') : TT('Cartographie à compléter', 'Mapping to complete')) + '</a>') + '</td></tr>';
          }))) + '</section>';
      } else if (tab === 'production') {
        body = '<section class="card"><div class="card-head"><div><h2>Production</h2><p>' + TT('Une baseline FINAL est historisée et ne se réécrit pas ; une correction passe par une nouvelle version.', 'A FINAL baseline is kept in history and never rewritten; a correction goes through a new version.') + '</p></div>' +
          '<div class="ops-route-actions">' + editButton(TT('+ Nouvelle baseline', '+ New baseline'), 'openProductionBaselineForm()') + '</div></div>' +
          table([TT('Campagne', 'Campaign'), TT('Surface productive', 'Productive area'), TT('Production précédente', 'Previous production'), TT('Prévision', 'Forecast'), TT('Arbres productifs', 'Productive trees'), TT('Canal précédent', 'Previous channel'), TT('Déjà fournisseur', 'Already supplier'), TT('Statut', 'Status'), ''],
          p.baselines.map(function (x) {
            var finalisee = String(x.status || '').toUpperCase() === 'FINAL';
            return '<tr><td><b>' + esc(x.campaign) + '</b></td>' +
              '<td>' + (x.productive_area_ha != null ? num(x.productive_area_ha, 2) + ' ha' : '—') + '</td>' +
              '<td>' + (x.previous_production_kg != null ? num(x.previous_production_kg) + ' kg' : '—') + '</td>' +
              '<td>' + (x.forecast_kg != null ? num(x.forecast_kg) + ' kg' : '—') + '</td>' +
              '<td>' + (x.productive_tree_count != null ? num(x.productive_tree_count) : '—') + '</td>' +
              '<td>' + esc(x.previous_sales_channel || '—') + '</td>' +
              '<td>' + (x.already_anagroci_supplier ? TT('Oui', 'Yes') : TT('Non', 'No')) + '</td>' +
              '<td>' + badge(x.status) + '</td><td>' +
              editButton(finalisee ? TT('Consulter', 'View') : TT('Modifier', 'Edit'), "openProductionBaselineForm('" + esc(x.id) + "')", false,
                finalisee ? TT('Baseline finalisée : consultation uniquement.', 'Finalised baseline: view only.') : '') + '</td></tr>';
          })) + '</section>';
      } else if (tab === 'sustainability') {
        body = '<div class="notice info">' + TT('La durabilité documente les pratiques : elle ne vaut pas certification automatique.', 'Sustainability documents practices: it is not an automatic certification.') + '</div>' +
          '<section class="card"><div class="card-head"><div><h2>Sustainability</h2><p>' + TT('Les brouillons restent modifiables ; les évaluations finalisées restent historisées.', 'Drafts stay editable; finalised assessments stay in history.') + '</p></div>' +
          '<div class="ops-route-actions">' + editButton(TT('+ Nouvelle baseline', '+ New baseline'), 'openSustainabilityBaselineForm()') + '</div></div>' +
          table([TT('Campagne', 'Campaign'), 'Date', 'Catalogue', TT('Risque', 'Risk'), TT('Statut', 'Status'), ''],
          p.sustainability.map(function (x) {
            var finalisee = String(x.status || '').toUpperCase() === 'FINAL';
            return '<tr><td><b>' + esc(x.campaign || '—') + '</b></td><td>' + date(x.inspection_date) + '</td>' +
              '<td class="mono">' + esc(x.catalog_version || '—') + '</td>' +
              '<td>' + badge(x.risk_profile || TT('NON ÉVALUÉ', 'NOT ASSESSED')) + '</td><td>' + badge(x.status) + '</td><td>' +
              editButton(finalisee ? TT('Consulter', 'View') : TT('Modifier', 'Edit'), "openSustainabilityBaselineForm('" + esc(x.id) + "')") + '</td></tr>';
          })) + '</section>';
      } else if (tab === 'consents') {
        var derniereDecision = latestGpsConsent(p.consents);
        var gpsAutorise = consentGpsActif(derniereDecision);
        var saisie = canEditTerrain() && inTerrainScope([f.cluster_code]);
        body = '<div class="notice info"><b>' + TT('Consentement historisé :', 'Consent history:') + '</b> ' +
          TT('La participation AFLP ne vaut pas automatiquement consentement GPS. Seule la décision explicite du producteur active la cartographie. Les décisions précédentes restent historisées.', 'AFLP participation does not automatically constitute GPS consent. Only the producer’s explicit decision enables mapping. Earlier decisions are preserved.') + '</div>' +
          '<div class="notice ' + (gpsAutorise ? 'ok' : 'warn') + '"><b>' + (gpsAutorise
            ? TT('GPS : accord explicite actif.', 'GPS: active explicit consent.')
            : derniereDecision && ['REFUSED','WITHDRAWN'].includes(derniereDecision.status)
              ? TT('GPS : dernier consentement refusé ou retiré.', 'GPS: latest consent refused or withdrawn.')
              : TT('GPS : aucune autorisation active retrouvée dans FBMS.', 'GPS: no active authorisation found in FBMS.')) +
          '</b> ' + TT('Un accord oral ou papier recueilli mais non saisi doit être confirmé et enregistré individuellement. Ne jamais présumer l’accord à partir de l’enrôlement.', 'Previously collected verbal or paper consent must be confirmed and individually recorded. Do not infer consent from enrollment.') + '</div>' +
          (saisie ? '<section class="card" id="fbGpsForm"><div class="card-head"><div><h2>' +
            TT('Enregistrer la décision GPS du producteur', 'Record producer GPS decision') +
            '</h2><p>' + TT('Saisie actuelle et traçable. Aucun accord présélectionné ; ne pas antidater une décision.', 'Current, auditable entry. No preselected agreement; do not backdate.') + '</p></div></div>' +
            '<div class="ops-form-grid">' +
            '<label>' + TT('Décision réellement exprimée', 'Actual decision') +
            '<select id="fbGpsDecision"><option value="">— Choisir —</option><option value="ACCORDE">' + TT('Accord GPS et limites du champ', 'GPS and plot boundaries consent') +
            '</option><option value="REFUSE">' + TT('Refus GPS', 'GPS refusal') + '</option><option value="RETIRE">' + TT('Retrait du consentement GPS', 'Withdrawal of GPS consent') + '</option></select></label>' +
            '<label>' + TT('Méthode de recueil', 'Method') +
            '<select id="fbGpsMethod"><option value="">— Choisir —</option><option value="VERBAL">' + TT('Verbal', 'Verbal') +
            '</option><option value="WRITTEN">' + TT('Écrit', 'Written') + '</option><option value="DIGITAL">' + TT('Numérique', 'Digital') +
            '</option><option value="WITNESSED">' + TT('Avec témoin', 'Witnessed') + '</option></select></label>' +
            '<label>' + TT('Référence de preuve ou observation (facultatif)', 'Evidence reference or note (optional)') +
            '<input type="text" maxlength="350" id="fbGpsNote" placeholder="' + TT('Ex. formulaire papier conservé au bureau', 'e.g. paper form kept in the office') + '"></label></div>' +
            '<label style="display:block;margin:12px 0"><input id="fbGpsAttest" type="checkbox"> ' +
            TT('Je confirme avoir personnellement constaté cette décision explicite du producteur sur la géolocalisation et le tracé de son champ. Ce n’est pas une simple déduction de son enrôlement.', 'I confirm I personally verified this explicit decision about geolocation and boundary mapping. It is not inferred from enrollment.') +
            '</label><div class="ops-actions"><button class="btn primary" type="button" id="fbGpsSave">' +
            TT('Enregistrer la décision GPS', 'Save GPS decision') +
            '</button></div><p id="fbGpsMsg" class="muted" role="status"></p></section>' : '') +
          '<section class="card"><div class="card-head"><div><h2>' + TT('Historique des consentements', 'Consent history') + '</h2></div></div>' +
          table(['Date', TT('Statut', 'Status'), TT('Périmètres autorisés', 'Allowed scopes'), TT('Méthode', 'Method'), 'Agent', TT('Origine', 'Source'), TT('Version du texte', 'Text version')],
          p.consents.map(function (x) {
            var scopesAutorises = Array.isArray(x.scopes) ? x.scopes
              : Object.keys(x.scopes || {}).filter(function (k) { return x.scopes[k] === true; });
            return '<tr><td>' + date(x.consent_at) + '</td><td>' + badge(x.status) + '</td>' +
              '<td>' + esc(scopesAutorises.join(', ') || '—') + '</td>' +
              '<td>' + esc(x.method || '—') + '</td><td>' + esc(x.agent_name || '—') + '</td>' +
              '<td>' + esc(x.source || '—') + '</td><td class="mono">' + esc(x.text_version || '—') + '</td></tr>';
          })) + '</section>';
      } else if (tab === 'visits') {
        body = '<section class="card"><div class="card-head"><div><h2>' + TT('Visites', 'Visits') + '</h2><p>' + TT('Une visite est un événement terrain historisé ; on ajoute une nouvelle visite plutôt que réécrire le passé.', 'A visit is a logged field event; add a new visit rather than rewrite the past.') + '</p></div>' +
          '<div class="ops-route-actions">' + editButton(TT('+ Nouvelle visite', '+ New visit'), 'openFarmerVisitForm()') + '</div></div>' +
          table(['Date', 'Type', 'Agent', TT('Objet', 'Purpose'), TT('Résultat', 'Outcome'), TT('Prochaine action', 'Next action')],
          p.visits.map(function (x) {
            return '<tr><td>' + date(x.visit_date) + '</td><td>' + badge(x.visit_type) + '</td>' +
              '<td>' + esc(x.agent_name || '—') + '</td><td>' + esc(x.purpose || '—') + '</td>' +
              '<td>' + esc(x.outcome || '—') + '</td><td>' + esc(x.next_action || '—') + '</td></tr>';
          })) + '</section>';
      } else if (tab === 'inspections') {
        body = '<section class="card"><div class="card-head"><div><h2>Inspections</h2><p>' + TT('Les brouillons sont modifiables ; une inspection FINAL reste immuable.', 'Drafts are editable; a FINAL inspection stays immutable.') + '</p></div>' +
          '<div class="ops-route-actions">' + editButton(TT('+ Nouvelle inspection', '+ New inspection'), 'openFarmerInspectionForm()') + '</div></div>' +
          table(['Date', 'Type', TT('Statut', 'Status'), 'Notes', ''],
          p.inspections.map(function (x) {
            var finalisee = String(x.status || '').toUpperCase() === 'FINAL';
            return '<tr><td>' + date(x.inspection_date) + '</td><td>' + badge(x.inspection_type) + '</td>' +
              '<td>' + badge(x.status) + '</td><td>' + esc(x.notes || '—') + '</td><td>' +
              editButton(finalisee ? TT('Consulter', 'View') : TT('Modifier', 'Edit'), "openFarmerInspectionForm('" + esc(x.id) + "')") + '</td></tr>';
          })) + '</section>';
      } else if (tab === 'purchases') {
        body = '<section class="card"><div class="card-head"><div><h2>' + TT('Achats Bord Champ', 'Field Buying purchases') + '</h2></div>' +
          '<div class="ops-route-actions"><a class="btn primary" href="#purchases/new/' + encodeURIComponent(pid) + '">' + TT('+ Nouvel achat', '+ New purchase') + '</a></div></div>' +
          table(['Date', TT('Poids net', 'Net weight'), TT('Sacs', 'Bags'), TT('Prix', 'Price'), TT('Montant', 'Amount'), TT('Paiement', 'Payment'), TT('Reçu', 'Receipt'), 'Validation', 'Stock'],
          mine.map(function (a) {
            return '<tr><td>' + date(a.date) + '</td><td>' + num(a.poids_net) + ' kg</td>' +
              '<td>' + n(a.nb_sacs) + '</td><td>' + num(a.prix_kg) + ' /kg</td>' +
              '<td>' + money(a.montant) + '</td><td>' + esc(a.mode_paiement || '—') + '</td>' +
              '<td class="mono">' + esc(a.numero_recu || '—') + '</td>' +
              '<td>' + badge(a.statut_validation) + '</td><td>' + badge(a.stock_statut) + '</td></tr>';
          })) + '</section>' +
          '<section class="card"><div class="card-head"><div><h2>Traceability</h2></div></div>' +
          '<p class="muted">' + TT('Chaîne Farmer → Achat → Sacs → Lot → Warehouse → Factory.', 'Chain Farmer → Purchase → Bags → Lot → Warehouse → Factory.') + '</p>' +
          '<div class="ops-actions"><a class="btn secondary" href="#traceability/' + encodeURIComponent(f.farmer_id || f.nom) + '">' + TT('Tracer ce producteur', 'Trace this farmer') + '</a></div></section>';
      } else if (tab === 'actions') {
        body = '<section class="card"><div class="card-head"><div><h2>' + TT('Actions correctives', 'Corrective actions') + '</h2></div>' +
          '<div class="ops-route-actions">' + editButton(TT('+ Nouvelle action', '+ New action'), 'openFarmerActionForm()') + '</div></div>' +
          table([TT('Catégorie', 'Category'), TT('Problème', 'Issue'), TT('Action corrective', 'Corrective action'), TT('Responsable', 'Owner'), TT('Échéance', 'Due date'), TT('Priorité', 'Priority'), TT('Statut', 'Status'), ''],
          p.actions.map(function (x) {
            return '<tr><td>' + badge(x.category || '—') + '</td><td>' + esc(x.issue || '—') + '</td>' +
              '<td>' + esc(x.corrective_action || '—') + '</td><td>' + esc(x.responsible_name || '—') + '</td>' +
              '<td>' + date(x.due_date) + '</td><td>' + badge(x.priority || '—') + '</td>' +
              '<td>' + badge(x.status) + '</td><td>' + editButton(TT('Ouvrir', 'Open'), "openFarmerActionForm('" + esc(x.id) + "')") + '</td></tr>';
          })) + '</section>';
      } else if (tab === 'history') {
        body = '<section class="card"><div class="card-head"><div><h2>' + TT('Historique', 'History') + '</h2>' +
          '<p>' + TT('Journal immuable du Farmer Registry pour ce dossier.', 'Immutable Farmer Registry log for this file.') + '</p></div></div>' +
          table(['Date', TT('Opération', 'Operation'), 'Table', TT('Acteur', 'Actor'), TT('Motif', 'Reason')],
          p.changes.slice(0, 60).map(function (x) {
            return '<tr><td>' + date(x.created_at) + '</td><td>' + badge(x.operation || '—') + '</td>' +
              '<td class="mono">' + esc(x.table_name || '—') + '</td>' +
              '<td>' + esc(x.actor_email || x.actor_role || '—') + '</td>' +
              '<td>' + esc(x.reason || '—') + '</td></tr>';
          })) + '</section>';
      }

      paint('<div data-i18n-ignore>' + head((f.farmer_id || '—') + ' · ' + f.nom + (f.prenoms ? ' ' + f.prenoms : ''),
        TT('Farmer Passport · fiche 360° — Opérationnel ✓ · Passport ', 'Farmer Passport · 360° profile — Operational ✓ · Passport ') + n(f.passport_completion) + TT(' % · Parcelle : ', ' % · Plot: ') + parcelleEtat + '.',
        '<a class="btn primary" href="#purchases/new/' + encodeURIComponent(pid) + '">' + TT('+ Nouvel achat', '+ New purchase') + '</a>' +
        (canEditTerrain() && inTerrainScope([f.cluster_code]) ? '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.openFarmerForm(null,\'' + esc(pid) + '\')">' + TT('Modifier', 'Edit') + '</button>' : '') +
        '<a class="btn secondary" href="#farmers">' + TT('← Producteurs', '← Farmers') + '</a>') +
        tabs() + '<div id="fbFormHost" class="ops-form-card" hidden></div>' + body + '</div>');
      if (tab === 'consents') {
        var gpsBt = document.getElementById('fbGpsSave');
        if (gpsBt) gpsBt.addEventListener('click', function () { enregistrerDecisionGps(pid, f.cluster_code); });
      }
      if (tab === 'overview' && global.ANAGROCI_COOP && global.ANAGROCI_COOP.fillChannel) global.ANAGROCI_COOP.fillChannel(pid);
    });
  });
}

/* ------------------------------------------------------------------ RT & Villages */

/* Filtre de consultation uniquement : codes, libelles et alias du referentiel.
   Ne transforme aucune donnee et ne remplace jamais les autorisations RLS. */
function rtClusterResolver(c) {
  var keys = Object.create(null);
  function key(value) { return normName(value).replace(/\s+/g, ''); }
  (c.clusters || []).forEach(function (ref) {
    var code = key(ref.code);
    if (!code) return;
    [ref.code, ref.label].concat(Array.isArray(ref.aliases) ? ref.aliases : []).forEach(function (alias) {
      var k = key(alias);
      if (k) keys[k] = code;
    });
  });
  return function (value) {
    if (value && typeof value === 'object') {
      var village = c.vm && c.vm[value.village_id];
      value = value.cluster_code || value.cluster || value.cluster_label ||
        (village && (village.cluster_code || village.cluster)) || '';
    }
    var k = key(value);
    return keys[k] || k;
  };
}

var rtTab = 'recherche';
var rtFilter = { cluster: '', statut: '', q: '' };

var RT_LIST_TABS = ['recherche', 'villages', 'rts', 'assign', 'anomalies'];
function renderRt(sub, fichTab) {
  /* #rt/villages … = vues de gestion ; #rt/<id> = fiche RT 360°. */
  if (sub && RT_LIST_TABS.indexOf(sub) < 0) return renderRtFiche(sub, fichTab);
  if (sub) rtTab = sub;
  paint(head('RT & Villages', 'Gestion du référentiel : villages, RT, affectations et anomalies.',
    censusActions()) + createHost() + skeletonPage(4));

  return base().then(function (c) {
    var d = derive(c);
    function tabs() {
      return '<div class="ops-actions rt-onglets" style="margin-bottom:14px">' +
        [['recherche', 'Rechercher'], ['villages', 'Villages'], ['rts', 'RT'], ['assign', 'Producteurs par RT'], ['anomalies', 'Anomalies']].map(function (t) {
          return '<a class="btn ' + (rtTab === t[0] ? 'primary' : 'secondary') + '" href="#rt/' + t[0] + '"' + (rtTab === t[0] ? ' aria-current="page"' : '') + '>' + t[1] + '</a>';
        }).join('') + '</div>';
    }
    var clusterOf = rtClusterResolver(c);
    rtFilter.cluster = clusterOf(rtFilter.cluster);
    function inCluster(row) { return !rtFilter.cluster || clusterOf(row) === rtFilter.cluster; }
    var clusterOpts = selOptions(c.clusters.map(function (x) { return [clusterOf(x.code), x.label]; }), rtFilter.cluster);
    var html = head('RT & Villages', 'Gestion du référentiel : villages, RT, affectations et anomalies.',
      censusActions()) + createHost() + tabs() +
      (rtTab === 'recherche' ? '' :
      '<section class="card"><div class="card-head"><div><h2>Filtres</h2></div></div><div class="ops-form-grid">' +
      field('Recherche', '<input id="rtQ" type="search" value="' + esc(rtFilter.q) + '" placeholder="Nom, code, village, téléphone…">') +
      field('Cluster', '<select id="rtCluster"><option value="">Tous</option>' + clusterOpts + '</select>') +
      '</div></section>') + '<div id="rtBody"></div>';
    paint(html);

    /* Même tolérance que la recherche transversale (accents, apostrophes, espaces). */
    function match(txt) {
      if (!rtFilter.q) return true;
      if (normPhone(rtFilter.q).length >= 4 && normPhone(txt).indexOf(normPhone(rtFilter.q)) >= 0) return true;
      return rsCorrespond(txt, rtFilter.q, false);
    }
    function draw() {
      var body = document.getElementById('rtBody'), out = '';
      if (rtTab === 'recherche') { drawRecherche(body, c, clusterOf); return; }
      if (rtTab === 'villages') {
        var list = c.villages.filter(function (v) {
          return inCluster(v) && match(v.village + ' ' + (v.cluster || '') + ' ' + (v.farmer_code_prefix || ''));
        });
        out = '<section class="card">' + table(
          ['Village', 'Cluster', 'Région', 'Statut', 'RT', 'Producteurs', 'Potentiel', 'Acheté', 'GPS'],
          list.map(function (v) {
            var s3 = (v.data && v.data.s3) || {};
            return '<tr><td>' + villageLink(v) + '</td><td>' + esc(v.cluster || '—') + '</td>' +
              '<td>' + esc(v.region || '—') + '</td><td>' + badge(v.statut) + '</td>' +
              '<td>' + (d.rtByVillage[v.id] || []).map(function (r) { return esc(r.nom); }).join(', ') + '</td>' +
              '<td>' + (d.farmersByVillage[v.id] || 0) + '</td>' +
              '<td>' + (s3.potentielMT != null ? num(s3.potentielMT, 1) + ' MT' : '—') + '</td>' +
              '<td>' + mt(d.byVillageBuy[v.id] || 0) + '</td>' +
              '<td>' + (v.gps_lat != null ? badge('GPS') : '—') + '</td></tr>';
          })) + '</section>';
      } else if (rtTab === 'rts') {
        var list2 = c.rts.filter(function (r) {
          return inCluster(r) && match(r.nom + ' ' + (r.id_rt || '') + ' ' + (r.village_nom || '') + ' ' + (r.telephone || ''));
        });
        out = '<section class="card">' + table(
          ['RT ID', 'Nom', 'Téléphone', 'Village', 'Cluster', 'Activité', 'Statut', 'Producteurs', 'Achats', 'Dernière activité', ''],
          list2.map(function (r) {
            var act = (r.data && r.data.activite) || '—';
            var isProd = /producteur/i.test(String(act)) || (r.data && r.data.estProducteur === 'OUI');
            var vv = c.vm[r.village_id];
            return '<tr><td class="mono">' + esc(r.id_rt || '—') + '</td><td>' + rtLink(r) + '</td>' +
              '<td>' + esc(r.telephone || '—') + '</td><td>' + (vv ? villageLink(vv) : esc(r.village_nom || '—')) + '</td>' +
              '<td>' + esc(r.cluster || '—') + '</td><td>' + esc(act) + '</td><td>' + badge(r.statut) + '</td>' +
              '<td>' + (d.farmersByRt[r.id] || 0) + '</td><td>' + mt(d.byRtBuy[r.id] || 0) + '</td>' +
              '<td>' + date(d.lastRtBuy[r.id]) + '</td>' +
              '<td>' + (isProd ? '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.rtToFarmer(\'' + esc(r.id) + '\')">Enrôler comme producteur</button>' : '') + '</td></tr>';
          })) + '</section>';
      } else if (rtTab === 'assign') {
        var rows = c.rts.filter(function (r) { return inCluster(r) && match(r.nom + ' ' + (r.village_nom || '') + ' ' + (r.telephone || '')); })
          .map(function (r) {
            var mine = c.farmers.filter(function (f) { return f.rt_id === r.id; });
            return '<tr><td><b>' + esc(r.nom) + '</b><br><span class="muted">' + esc(r.village_nom || '—') + '</span></td>' +
              '<td>' + mine.length + '</td><td>' + mine.slice(0, 6).map(function (f) {
                return '<a href="#farmers/' + encodeURIComponent(f.producteur_id) + '">' + esc(f.farmer_id || f.nom) + '</a>';
              }).join(' · ') + (mine.length > 6 ? ' · …' : '') + '</td></tr>';
          });
        out = '<section class="card">' + table(['RT', 'Producteurs', 'Rattachés'], rows) + '</section>';
      } else {
        var an = [];
        c.villages.filter(function (v) { return inCluster(v) && match(v.village + ' ' + (v.cluster || '')); }).forEach(function (v) {
          if (!(d.rtByVillage[v.id] || []).length) an.push(['Village sans RT', v.village, '#rt/villages', 'danger']);
        });
        c.rts.filter(function (r) { return inCluster(r) && match(r.nom + ' ' + (r.village_nom || '') + ' ' + (r.telephone || '')); }).forEach(function (r) {
          if (!r.village_id) an.push(['RT sans village', r.nom, '#rt/rts', 'danger']);
          var last = d.lastRtBuy[r.id];
          if (!last || daysSince(last) > 14) an.push(['RT sans activité récente', r.nom + ' · ' + (r.village_nom || '—'), '#rt/rts', 'warn']);
        });
        c.farmers.filter(function (f) { return inCluster(f) && match((f.farmer_id || '') + ' ' + (f.nom || '') + ' ' + (f.prenoms || '') + ' ' + (f.village_nom || '') + ' ' + (f.telephone || '')); }).forEach(function (f) {
          if (f.possible_duplicate) an.push(['Doublon producteur possible', (f.farmer_id || '') + ' · ' + f.nom, '#farmers/' + encodeURIComponent(f.producteur_id), 'warn']);
        });
        out = '<section class="card">' + table(['Anomalie', 'Objet', ''], an.map(function (a) {
          return '<tr><td>' + badge(a[0]) + '</td><td>' + esc(a[1]) + '</td>' +
            '<td><a class="btn secondary" href="' + a[2] + '">Ouvrir</a></td></tr>';
        })) + '</section>';
      }
      body.innerHTML = out;
    }
    if (rtTab !== 'recherche') {
      document.getElementById('rtQ').addEventListener('input', function () { rtFilter.q = this.value; draw(); });
      document.getElementById('rtCluster').addEventListener('change', function () { rtFilter.cluster = clusterOf(this.value); draw(); });
    }
    draw();
  });
}

/* Pont RT → Producteur : préremplit le Farmer Registry depuis la fiche RT. */
function rtToFarmer(rtId) {
  base().then(function (c) {
    var r = c.rm[rtId];
    if (!r) return;
    /* Même règle que shared/rt-to-producer.js : si la personne existe déjà
       (même RT source, ou même village + même téléphone + même nom), on OUVRE
       sa fiche au lieu de recréer une deuxième personne. */
    var t = normPhone(r.telephone), k = normName(r.nom);
    var existing = c.farmers.filter(function (f) {
      var fd = null;
      return (f.village_id === r.village_id && t && t.length >= 8 && normPhone(f.telephone) === t && normName(f.nom + ' ' + (f.prenoms || '')) === k);
    })[0];
    if (existing) {
      location.hash = '#farmers/' + encodeURIComponent(existing.producteur_id);
      return;
    }
    location.hash = '#farmers';
    setTimeout(function () {
      openFarmerForm({ nom: r.nom, telephone: r.telephone, village_id: r.village_id, rt_id: r.id,
        sourceRtId: r.id, id_rt: r.id_rt, activite: (r.data && r.data.activite) || '' });
    }, 250);
  });
}

/* ===================== Réseau : recherche transversale (24/11/2026) =====================
   Une seule zone de recherche pour les clusters, villages, RT et producteurs, avec des
   filtres combinables. Règles :
   - la recherche porte sur TOUTES les fiches chargées pour le compte (base(), mêmes droits
     de lecture que les listes et les fiches), jamais sur la seule page affichée ;
   - majuscules, accents, espaces, apostrophes (' et ’) et traits d'union sont ignorés
     (« nguessankro » trouve « N'GUESSANKRO ») ; les noms d'origine ne sont jamais modifiés ;
   - catégories de filtres combinées par ET ; plusieurs clusters ou types combinés par OU ;
   - les filtres portent sur les identifiants réels (cluster du village, village_id, rt_id) :
     un RT est rattaché à UN village (rt.village_id), un producteur à un village et, s'il en
     a un, à un RT (producteurs.rt_id) — jamais au créateur de la fiche ;
   - hors ligne, la portée « données de cet appareil » est annoncée. */
var RS_PAGE = 50;
var RS_TYPES = [['cluster', 'Clusters', 'Cluster'], ['village', 'Villages', 'Village'], ['rt', 'RT', 'RT'], ['producteur', 'Producteurs', 'Producteur']];
var RS_CLE = 'fbms_reseau_recherche_v1';
var rsEtat = (function () {
  var e = { q: '', types: ['cluster', 'village', 'rt', 'producteur'], clusters: [], village: '', rt: '', shown: RS_PAGE };
  try {
    var s = JSON.parse(sessionStorage.getItem(RS_CLE) || 'null');
    if (s && typeof s === 'object') {
      if (typeof s.q === 'string') e.q = s.q;
      if (Array.isArray(s.types) && s.types.length) e.types = s.types.filter(function (x) { return /^(cluster|village|rt|producteur)$/.test(x); });
      if (!e.types.length) e.types = ['cluster', 'village', 'rt', 'producteur'];
      if (Array.isArray(s.clusters)) e.clusters = s.clusters.map(String);
      if (typeof s.village === 'string') e.village = s.village;
      if (typeof s.rt === 'string') e.rt = s.rt;
      if (s.shown > 0) e.shown = Number(s.shown);
    }
  } catch (x) {}
  return e;
})();
var rsSeq = 0;
function rsSauver() { try { sessionStorage.setItem(RS_CLE, JSON.stringify(rsEtat)); } catch (x) {} }
/* Correspondance tolérante : sous-chaîne sur le texte normalisé, ou sur le texte collé
   (sans espaces). Ordre des mots libre (« yao kouame ») seulement sur le NOM de la fiche
   (motsDe), et mot par mot en début de mot : appliqué au texte concaténé (nom + village),
   il ferait correspondre « RT … 10 » à « … 01 » par le nom de son village. */
function rsCorrespond(texte, requete, motsDe) {
  var q = normName(requete);
  if (!q) return true;
  var tx = normName(texte), colle = tx.replace(/ /g, ''), qc = q.replace(/ /g, '');
  if (tx.indexOf(q) >= 0 || colle.indexOf(qc) >= 0) return true;
  if (motsDe === false || q.indexOf(' ') < 0) return false;
  var mots = normName(motsDe == null ? texte : motsDe).split(' ');
  return q.split(' ').every(function (m) { return mots.some(function (w) { return w.indexOf(m) === 0; }); });
}
function rsIndex(c, clusterOf) {
  var items = [], clusterLabel = {};
  c.clusters.forEach(function (x) { clusterLabel[clusterOf(x.code)] = x.label || x.code; });
  function lbl(k) { return clusterLabel[k] || k || 'Sans cluster'; }
  var zones = {}; (c.zones || []).forEach(function (z) { zones[z.code] = z.label || z.code; });
  c.clusters.forEach(function (x) {
    var k = clusterOf(x.code);
    items.push({ type: 'cluster', id: k, nom: x.label || x.code, code: x.code, cluster: k, village: null, rt: null,
      texte: (x.label || '') + ' ' + x.code + ' ' + (x.aliases || []).join(' '),
      contexte: 'Zone ' + (zones[x.zone_code] || x.zone_code || '—'), href: null });
  });
  c.villages.forEach(function (v) {
    var k = clusterOf(v);
    items.push({ type: 'village', id: v.id, nom: v.village || v.id, code: v.farmer_code_prefix || '', cluster: k, village: v.id, rt: null,
      texte: (v.village || '') + ' ' + (v.farmer_code_prefix || ''), contexte: 'Cluster ' + lbl(k),
      statut: v.statut, geo: !!villageCoords(v), href: '#villages/' + encodeURIComponent(v.id) });
  });
  c.rts.forEach(function (r) {
    var k = clusterOf(r), vv = c.vm[r.village_id];
    items.push({ type: 'rt', id: r.id, nom: r.nom || r.id, code: r.id_rt || '', tel: r.telephone || '', cluster: k, village: r.village_id || null, rt: r.id,
      texte: (r.nom || '') + ' ' + (r.id_rt || ''),
      contexte: (vv ? vv.village : (r.village_nom || 'Sans village')) + ' · Cluster ' + lbl(k),
      statut: r.statut, href: '#rt/' + encodeURIComponent(r.id) });
  });
  c.farmers.forEach(function (f) {
    var vv = c.vm[f.village_id], rr = c.rm[f.rt_id];
    var k = clusterOf(f.cluster_code || f.cluster_label || (vv && (vv.cluster_code || vv.cluster)) || '');
    items.push({ type: 'producteur', id: f.producteur_id, nom: (f.nom || '') + (f.prenoms ? ' ' + f.prenoms : ''), code: f.farmer_id || '', tel: f.telephone || '',
      cluster: k, village: f.village_id || null, rt: f.rt_id || null,
      texte: (f.nom || '') + ' ' + (f.prenoms || '') + ' ' + (f.farmer_id || ''),
      contexte: (vv ? vv.village : (f.village_nom || 'Sans village')) + ' · Cluster ' + lbl(k) + ' · ' +
        (f.rt_id ? 'RT ' + (rr ? rr.nom : (f.rt_nom || f.rt_id)) : 'Sans RT'),
      href: '#farmers/' + encodeURIComponent(f.producteur_id) });
  });
  return { items: items, clusterLabel: lbl };
}
function rsFiltrer(items, e) {
  var tq = normPhone(e.q), avecTel = tq.length >= 4 && tq.length === String(e.q).replace(/[\s.+\-]/g, '').length;
  return items.filter(function (it) {
    if (e.types.indexOf(it.type) < 0) return false;
    if (e.clusters.length && e.clusters.indexOf(it.cluster) < 0) return false;
    if (e.village) {
      if (it.type === 'cluster') return false;
      if (it.village !== e.village) return false;
    }
    if (e.rt) {
      if (e.rt === '__sans__') { if (it.type !== 'producteur' || it.rt) return false; }
      else if ((it.type !== 'rt' && it.type !== 'producteur') || it.rt !== e.rt) return false;
    }
    if (!e.q) return true;
    if (avecTel && it.tel && normPhone(it.tel).indexOf(tq) >= 0) return true;
    return rsCorrespond(it.texte, e.q, it.nom);
  });
}
function drawRecherche(body, c, clusterOf) {
  var e = rsEtat, idx = rsIndex(c, clusterOf), lbl = idx.clusterLabel, avis = [];
  /* Cohérence parent → enfant : une sélection devenue incompatible est retirée et signalée. */
  if (e.village) {
    var vSel = c.vm[e.village];
    if (!vSel) { e.village = ''; }
    else if (e.clusters.length && e.clusters.indexOf(clusterOf(vSel)) < 0) {
      avis.push('Filtre village « ' + (vSel.village || '') + ' » retiré : il n’appartient pas aux clusters choisis.'); e.village = '';
    }
  }
  if (e.rt && e.rt !== '__sans__') {
    var rSel = c.rm[e.rt];
    if (!rSel) { e.rt = ''; }
    else if ((e.clusters.length && e.clusters.indexOf(clusterOf(rSel)) < 0) || (e.village && rSel.village_id !== e.village)) {
      avis.push('Filtre RT « ' + (rSel.nom || '') + ' » retiré : il n’est pas rattaché au cluster ou au village choisi.'); e.rt = '';
    }
  }
  rsSauver();
  var villagesOk = c.villages.filter(function (v) { return !e.clusters.length || e.clusters.indexOf(clusterOf(v)) >= 0; });
  var rtsOk = c.rts.filter(function (r) {
    return (!e.clusters.length || e.clusters.indexOf(clusterOf(r)) >= 0) && (!e.village || r.village_id === e.village);
  });
  var horsLigne = !enLigne();
  var limite = c.villages.length >= 500 || c.rts.length >= 500;
  var html = '<section class="card rs-card"><div class="card-head"><div><h2>Rechercher dans le réseau</h2>' +
    '<p>Cluster, village, RT ou producteur : nom (même partiel), code ou identifiant, téléphone.</p></div>' +
    '<div class="ops-route-actions"><button class="btn secondary" type="button" id="rsReset">Réinitialiser</button></div></div>' +
    (horsLigne
      ? '<div class="notice warn rs-portee"><b>Recherche dans les données disponibles sur cet appareil.</b>&nbsp;Hors ligne : une fiche absente ici peut exister dans FBMS ; relancez la recherche au retour du réseau.</div>'
      : '<p class="muted rs-portee">Recherche dans les fiches chargées pour votre compte : ' + c.villages.length + ' villages, ' + c.rts.length + ' RT, ' + c.farmers.length + ' producteurs.</p>') +
    (limite ? '<div class="notice warn"><b>Liste limitée :</b>&nbsp;500 villages ou RT chargés au maximum sur ce téléphone ; affinez par cluster.</div>' : '') +
    '<div class="rs-q">' + field('Rechercher', '<input id="rsQ" type="search" autocomplete="off" enterkeyhint="search" value="' + esc(e.q) + '" placeholder="Ex. Konankro, RT-012, 0700…">', true) + '</div>' +
    '<fieldset class="rs-groupe"><legend>Types (un ou plusieurs)</legend><div class="rs-puces">' +
    RS_TYPES.map(function (t) {
      var on = e.types.indexOf(t[0]) >= 0;
      return '<button type="button" class="rs-puce' + (on ? ' on' : '') + '" aria-pressed="' + on + '" data-rs-type="' + t[0] + '">' + esc(t[1]) + '</button>';
    }).join('') + '</div></fieldset>' +
    '<fieldset class="rs-groupe"><legend>Clusters (un ou plusieurs)</legend><div class="rs-puces">' +
    c.clusters.map(function (x) {
      var k = clusterOf(x.code), on = e.clusters.indexOf(k) >= 0;
      return '<button type="button" class="rs-puce' + (on ? ' on' : '') + '" aria-pressed="' + on + '" data-rs-cluster="' + esc(k) + '">' + esc(x.label || x.code) + '</button>';
    }).join('') + '</div></fieldset>' +
    '<div class="ops-form-grid rs-selects">' +
    field('Village', '<select id="rsVillage"><option value="">Tous les villages' + (e.clusters.length ? ' des clusters choisis' : '') + '</option>' +
      selOptions(villagesOk.map(function (v) { return [v.id, v.village + ' · ' + lbl(clusterOf(v)) + (v.farmer_code_prefix ? ' · ' + v.farmer_code_prefix : '')]; }), e.village) + '</select>') +
    field('RT', '<select id="rsRt"><option value="">Tous les RT</option><option value="__sans__"' + (e.rt === '__sans__' ? ' selected' : '') + '>Producteurs sans RT</option>' +
      selOptions(rtsOk.map(function (r) { return [r.id, r.nom + (r.id_rt ? ' · ' + r.id_rt : '') + ' · ' + (c.vm[r.village_id] ? c.vm[r.village_id].village : (r.village_nom || '—'))]; }), e.rt) + '</select>') +
    '</div>' +
    (avis.length ? '<div class="notice info" role="status">' + avis.map(esc).join('<br>') + '</div>' : '') +
    '<div id="rsActifs"></div></section><section class="card"><div id="rsRes" aria-live="polite"></div></section>';
  body.innerHTML = html;

  function puces() {
    var a = [];
    if (e.q) a.push(['q', 'Texte : « ' + e.q + ' »']);
    if (e.types.length < RS_TYPES.length) a.push(['types', 'Types : ' + RS_TYPES.filter(function (t) { return e.types.indexOf(t[0]) >= 0; }).map(function (t) { return t[1]; }).join(' ou ')]);
    e.clusters.forEach(function (k) { a.push(['cluster:' + k, 'Cluster : ' + lbl(k)]); });
    if (e.village && c.vm[e.village]) a.push(['village', 'Village : ' + c.vm[e.village].village]);
    if (e.rt) a.push(['rt', e.rt === '__sans__' ? 'Producteurs sans RT' : 'RT : ' + (c.rm[e.rt] ? c.rm[e.rt].nom : e.rt)]);
    document.getElementById('rsActifs').innerHTML = a.length
      ? '<div class="rs-actifs"><span class="muted">Filtres actifs :</span> ' + a.map(function (x) {
          return '<button type="button" class="rs-actif" data-rs-retirer="' + esc(x[0]) + '" aria-label="Retirer le filtre ' + esc(x[1]) + '">' + esc(x[1]) + ' <span aria-hidden="true">×</span></button>';
        }).join('') + '</div>'
      : '';
  }
  function resultats() {
    var seq = ++rsSeq;
    var sansCritere = !e.q && !e.clusters.length && !e.village && !e.rt;
    var list = rsFiltrer(idx.items, e);
    if (sansCritere) list = list.filter(function (it) { return it.type === 'cluster'; });
    if (seq !== rsSeq) return;   // une saisie plus récente a déjà été traitée
    var ordre = { cluster: 0, village: 1, rt: 2, producteur: 3 };
    list.sort(function (a, b) { return ordre[a.type] - ordre[b.type] || String(a.nom).localeCompare(String(b.nom), 'fr'); });
    var parType = { cluster: 0, village: 0, rt: 0, producteur: 0 };
    list.forEach(function (it) { parType[it.type]++; });
    var shown = Math.min(list.length, e.shown || RS_PAGE);
    var out = '<div class="rs-entete"><h2>' + (sansCritere ? 'Clusters' : 'Résultats') + ' <span class="muted" id="rsCount">· ' + list.length +
      (list.length > shown ? ' (' + shown + ' affichés)' : '') + '</span></h2>' +
      (sansCritere ? '<p class="muted">Saisissez un nom, un code ou un téléphone, ou choisissez un filtre, pour afficher villages, RT et producteurs.</p>'
        : '<p class="muted">' + RS_TYPES.map(function (t) { return t[1] + ' ' + parType[t[0]]; }).join(' · ') + '</p>') + '</div>';
    if (!list.length) {
      out += '<div class="ops-empty">Aucun résultat pour ces critères' + (horsLigne ? ' dans les données de cet appareil' : '') + '. ' +
        'Vérifiez l’orthographe, retirez un filtre ou appuyez sur « Réinitialiser ».</div>';
    } else {
      out += '<ul class="rs-liste">' + list.slice(0, shown).map(function (it) {
        var t = RS_TYPES.filter(function (x) { return x[0] === it.type; })[0];
        var titre = it.href ? '<a class="ops-link" href="' + esc(it.href) + '"><b>' + esc(it.nom) + '</b></a>' : '<b>' + esc(it.nom) + '</b>';
        return '<li class="rs-item rs-' + it.type + '"><div class="rs-ligne"><span class="badge info rs-type">' + esc(t[2]) + '</span> ' + titre +
          (it.code ? ' <span class="mono muted rs-code">' + esc(it.code) + '</span>' : '') +
          (it.statut ? ' ' + badge(it.statut) : '') + '</div>' +
          '<div class="muted rs-ctx">' + esc(it.contexte) + '</div>' +
          (it.type === 'cluster' ? '<button type="button" class="btn secondary rs-voir" data-rs-cluster-voir="' + esc(it.id) + '">Voir ses villages, RT et producteurs</button>' : '') +
          (it.type === 'village' && it.geo ? '<button type="button" class="btn secondary rs-voir" data-rs-carte="' + esc(it.id) + '">Voir sur la carte</button>' : '') +
          '</li>';
      }).join('') + '</ul>' +
      (list.length > shown ? '<div class="ops-route-actions rs-plus"><button class="btn secondary" type="button" id="rsPlus">Afficher les ' +
        Math.min(RS_PAGE, list.length - shown) + ' suivants (' + (list.length - shown) + ' restants)</button></div>' : '');
    }
    document.getElementById('rsRes').innerHTML = out;
    puces();
  }
  function relancer() { e.shown = RS_PAGE; rsSauver(); drawRecherche(body, c, clusterOf); }
  var minuteur = null;
  var champ = document.getElementById('rsQ');
  champ.addEventListener('input', function () {
    var v = this.value; clearTimeout(minuteur);
    minuteur = setTimeout(function () { e.q = v.trim(); e.shown = RS_PAGE; rsSauver(); resultats(); }, 200);
  });
  champ.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); clearTimeout(minuteur); e.q = this.value.trim(); e.shown = RS_PAGE; rsSauver(); resultats(); this.blur(); }
  });
  document.getElementById('rsVillage').addEventListener('change', function () { e.village = this.value; relancer(); });
  document.getElementById('rsRt').addEventListener('change', function () { e.rt = this.value; relancer(); });
  document.getElementById('rsReset').addEventListener('click', function () {
    e.q = ''; e.types = RS_TYPES.map(function (t) { return t[0]; }); e.clusters = []; e.village = ''; e.rt = ''; relancer();
  });
  /* Le corps est réécrit à chaque relance : l'écouteur est posé sur la carte neuve, pas sur body. */
  [].slice.call(body.querySelectorAll('.rs-card, #rsRes')).forEach(function (zone) {
    zone.addEventListener('click', function (ev) {
      var b = ev.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-rs-type')) {
        var ty = b.getAttribute('data-rs-type'), i = e.types.indexOf(ty);
        if (i >= 0) { if (e.types.length > 1) e.types.splice(i, 1); } else e.types.push(ty);
        relancer();
      } else if (b.hasAttribute('data-rs-cluster')) {
        var k = b.getAttribute('data-rs-cluster'), j = e.clusters.indexOf(k);
        if (j >= 0) e.clusters.splice(j, 1); else e.clusters.push(k);
        relancer();
      } else if (b.hasAttribute('data-rs-carte')) {
        voirSurCarte(b.getAttribute('data-rs-carte'));
      } else if (b.hasAttribute('data-rs-cluster-voir')) {
        e.clusters = [b.getAttribute('data-rs-cluster-voir')]; e.types = ['village', 'rt', 'producteur']; e.q = ''; relancer();
      } else if (b.hasAttribute('data-rs-retirer')) {
        var r = b.getAttribute('data-rs-retirer');
        if (r === 'q') e.q = ''; else if (r === 'types') e.types = RS_TYPES.map(function (t) { return t[0]; });
        else if (r === 'village') e.village = ''; else if (r === 'rt') e.rt = '';
        else if (r.indexOf('cluster:') === 0) e.clusters = e.clusters.filter(function (x) { return x !== r.slice(8); });
        relancer();
      } else if (b.id === 'rsPlus') {
        e.shown = (e.shown || RS_PAGE) + RS_PAGE; rsSauver(); resultats();
      }
    });
  });
  resultats();
}

/* --------------------------------------------------------------- Achat Bord Champ */

var buyFilter = { cluster: '', village: '', rt: '', statut: '', from: '', to: '' };

/* Bilan quotidien BM : lecture seule, sans nouveau registre ni écriture.
   Les achats/enlèvements sont datés UTC (Côte d'Ivoire), les soldes et stocks
   sont les situations actuelles, jamais reconstitués à la date choisie. */
var dailyBuyingFilter={day:'',cluster:''};
function dailyBuyingAction(){
  return currentRole()==='Branch Manager' ? '<a class="btn secondary" href="#purchases/daily">Bilan quotidien</a>' : '';
}
function dailyNumber(v, signed, integer){
  if(v==null||typeof v==='boolean'||String(v).trim()==='')return null;
  var x=Number(v);
  return Number.isFinite(x)&&(signed||x>=0)&&(!integer||Number.isSafeInteger(x))?x:null;
}
function dailySum(rows,key,signed,integer){
  if(!Array.isArray(rows))return null;
  var total=0;
  for(var i=0;i<rows.length;i++){
    var x=dailyNumber(rows[i][key],signed,integer);
    if(x===null)return null;
    total+=x;
    if(!Number.isFinite(total)||(integer&&!Number.isSafeInteger(total)))return null;
  }
  return total;
}
function dailyUnique(rows,key){
  if(!Array.isArray(rows))return null;
  var seen=new Map();
  for(var i=0;i<rows.length;i++){
    var row=rows[i],id=row&&row[key];
    if(typeof id!=='string'||!id.trim()||seen.has(id))return null;
    seen.set(id,row);
  }
  return seen;
}
function dailyModel(data,clusterOf,normalize){
  var scopes=dailyUnique(data.scopes,'rt_id');
  if(!scopes||!scopes.size)throw new Error('Périmètre RT indisponible ou ambigu.');
  var clusters=new Map(),rts=new Map(),unknown={purchase:0,shipment:0,stock:0,stockNegative:0,stockCancelled:0,coop:0,channel:0};
  data.scopes.forEach(function(s){
    var code=clusterOf(s.cluster_code);
    if(!code)throw new Error('Cluster RT non renseigné dans le périmètre autorisé.');
    if(!clusters.has(code))clusters.set(code,{code:code,rts:[],buys:[],ships:[],stocks:[]});
    var row={id:s.rt_id,name:s.rt_name||s.rt_id,code:code,buys:[],cash:null,capacity:null,bags:null};
    clusters.get(code).rts.push(row);rts.set(row.id,row);
  });
  var purchases=dailyUnique(data.purchases,'id');
  if(purchases)purchases.forEach(function(a){
    if(a.rejet===true)return;
    if(a.sourcing_channel==='COOPERATIVE'){unknown.coop++;return;}
    if(a.sourcing_channel!=='AFLP_DIRECT'){unknown.channel++;return;}
    var code=clusterOf(a.cluster),rt=rts.get(a.rt_id);
    if(!rt||!code||code!==rt.code){unknown.purchase++;return;}
    rt.buys.push(a);clusters.get(code).buys.push(a);
  });
  // Cash report and capacity are separate read-only RPCs. Never infer a zero
  // or available amount from absent accounts/legacy declarations.
  function fullAccountMap(input){
    var m=dailyUnique(input,'rt_id');
    if(!m||m.size!==scopes.size)return null;
    for(var s of scopes.values()){
      var a=m.get(s.rt_id);
      if(!a||(a.cluster_code&&clusterOf(a.cluster_code)!==clusterOf(s.cluster_code)))return null;
    }
    return m;
  }
  var accounts=fullAccountMap(data.accounts),capacity=fullAccountMap(data.capacity);
  // Some RT locations have not been created. Missing stock is not zero.
  var bagMap=Array.isArray(data.bags)?new Map():null;
  if(bagMap)data.bags.forEach(function(b){
    if(!b||!b.rt_id||!rts.has(b.rt_id))return;
    if(bagMap.has(b.rt_id)){bagMap.set(b.rt_id,null);return;}
    if(clusterOf(b.cluster)!==rts.get(b.rt_id).code){bagMap.set(b.rt_id,null);return;}
    bagMap.set(b.rt_id,b);
  });
  rts.forEach(function(rt){
    rt.cash=accounts&&accounts.get(rt.id);rt.capacity=capacity&&capacity.get(rt.id);
    rt.bags=bagMap&&bagMap.get(rt.id)||null;
  });
  // Village ID is the authoritative dispatch link. A free-text label alone
  // is never sufficient to classify a dispatch or to allocate it to a RT.
  var villages=dailyUnique(data.villages,'id'),villageByLabel=new Map();
  if(villages)villages.forEach(function(v){
    if(v.deleted===true)return;
    var k=normalize(v.village),code=clusterOf(v.cluster_code||v.cluster);
    if(!k||!clusters.has(code))return;
    if(villageByLabel.has(k)){villageByLabel.set(k,null);return;}
    villageByLabel.set(k,code);
  });
  var shipments=dailyUnique(data.shipments,'id');
  if(shipments&&villages)shipments.forEach(function(s){
    if(s.origin_type!=='VILLAGE'||['DISPATCHED','RECEIVED','CLOSED'].indexOf(s.status)<0)return;
    var v=villages.get(s.origin_id),code=v&&v.deleted!==true&&clusterOf(v.cluster_code||v.cluster);
    if(!code||!clusters.has(code)){unknown.shipment++;return;}
    clusters.get(code).ships.push(s);
  });
  // field_stock_balance_v is a theoretical current ledger by lot/location,
  // not a physical count. A lot can have pooled RT contributions. Only a
  // uniquely mapped village position is attributed, never split by RT.
  var stockOk=Array.isArray(data.stock)&&!!villages;
  var stockKeys=new Set();
  if(stockOk)for(var b of data.stock){
    var k=b.lot_id+'|'+b.location_type+'|'+b.location_label;
    if(stockKeys.has(k)){stockOk=false;break;} stockKeys.add(k);
  }
  if(stockOk)data.stock.forEach(function(b){
    if(b.location_type!=='VILLAGE')return;
    if(b.lot_status==='CANCELLED'){unknown.stockCancelled++;return;}
    var code=villageByLabel.get(normalize(b.location_label));
    if(!code){unknown.stock++;return;}
    clusters.get(code).stocks.push(b);
    if(dailyNumber(b.balance_kg,true,false)<0)unknown.stockNegative++;
  });
  function buyMetrics(rows){
    if(!purchases)return {count:null,kg:null,amount:null,receipt:null,quality:null,price:null};
    return {count:rows.length,kg:dailySum(rows,'poids_net',false,false),amount:dailySum(rows,'montant',false,true),
      receipt:rows.filter(function(a){return !String(a.numero_recu||'').trim();}).length,
      quality:rows.filter(function(a){return !a.qualite_statut||a.qualite_statut!=='OK';}).length,
      price:rows.filter(function(a){return a.statut_validation==='Validation BM requise'||a.prix_hors_bareme===true;}).length};
  }
  function strictRows(rows,key,prop,signed,integer){
    if(!rows.length||rows.some(function(r){return !r[prop];}))return null;
    return dailySum(rows.map(function(r){return r[prop];}),key,signed,integer);
  }
  function statusOf(r){
    var m=buyMetrics(r.buys);
    return {id:r.id,name:r.name,code:r.code,count:m.count,kg:m.kg,amount:m.amount,missingReceipt:m.receipt,
      quality:m.quality,price:m.price,
      funded:r.cash?dailyNumber(r.cash.funding,false,true):null,
      paid:r.cash?dailyNumber(r.cash.payments,false,true):null,
      unpaid:r.cash?dailyNumber(r.cash.unpaid,false,true):null,
      balance:r.cash?dailyNumber(r.cash.documented_balance,true,true):null,
      available:r.capacity?dailyNumber(r.capacity.available,false,true):null,
      pendingProof:r.cash?dailySum([r.cash],'unmatched_purchases',false,true):null,
      paper:r.cash?dailyNumber(r.cash.paper_missing,false,true):null,
      empty:r.bags?dailyNumber(r.bags.vides,false,true):null,
      full:r.bags?dailyNumber(r.bags.pleins,false,true):null};
  }
  var rtRows=Array.from(rts.values()).map(statusOf).sort(function(a,b){return a.code.localeCompare(b.code)||a.name.localeCompare(b.name,'fr');});
  var clusterRows=Array.from(clusters.values()).map(function(c){
    var m=buyMetrics(c.buys),shOk=!!shipments&&!!villages;
    return {code:c.code,rtCount:c.rts.length,count:m.count,kg:m.kg,amount:m.amount,
     missingReceipt:m.receipt,quality:m.quality,price:m.price,
     funded:strictRows(c.rts,'funding','cash',false,true),
     balance:strictRows(c.rts,'documented_balance','cash',true,true),
     available:strictRows(c.rts,'available','capacity',false,true),
     empty:strictRows(c.rts,'vides','bags',false,true),
     full:strictRows(c.rts,'pleins','bags',false,true),
     shipments:shOk?c.ships.length:null,dispatchKg:shOk?dailySum(c.ships,'dispatched_qty_kg',false,false):null,
     missingBev:shOk?c.ships.filter(function(s){return !String(s.document_ref||'').trim();}).length:null,
     villageStock:stockOk&&unknown.stock===0&&unknown.stockCancelled===0?dailySum(c.stocks,'balance_kg',true,false):null,
     negativeStock:stockOk?c.stocks.filter(function(s){return dailyNumber(s.balance_kg,true,false)<0;}).length:null};
  }).sort(function(a,b){return a.code.localeCompare(b.code);});
  return {rtRows:rtRows,clusterRows:clusterRows,unknown:unknown,complete:{purchases:!!purchases,accounts:!!accounts,capacity:!!capacity,bags:!!bagMap,shipments:!!shipments&&!!villages,stock:stockOk}};
}
/* Explicit full reads use exact count, stable ordering and bounded pagination.
   Partial results or source errors return null, not an empty collection. */
function dailyRead(cl,name,cols,modify,keys,max){
  var out=[],total=null,pageSize=1000;
  function page(from){
    var req=cl.from(name).select(cols,{count:'exact'});
    if(modify)req=modify(req);
    keys.forEach(function(k){req=req.order(k,{ascending:true});});
    return req.range(from,from+pageSize-1).then(function(r){
      if(r.error||!Array.isArray(r.data)||!Number.isSafeInteger(r.count)||r.count<0||r.count>max||(total!=null&&r.count!==total))throw new Error('Lecture non exhaustive de '+name);
      total=r.count;out=out.concat(r.data);
      if(out.length===total)return out;
      if(out.length>total||r.data.length!==pageSize)throw new Error('Pagination incomplète de '+name);
      return page(from+pageSize);
    });
  }
  return page(0);
}
function dailySafe(p){return Promise.resolve(p).catch(function(){return null;});}
function renderDailyBuying(){
  var cid=campId(),token=renderToken,day=dailyBuyingFilter.day||new Date().toISOString().slice(0,10);
  dailyBuyingFilter.day=day;
  var title=function(){return head('Bilan quotidien des achats AFLP','Lecture seule · campagne '+(campCode()||'—')+' · préparation et contrôle de fin de journée.','<a class="btn secondary" href="#purchases">Retour aux achats</a>');};
  function live(){return token===renderToken&&routeParts()[0]==='purchases'&&routeParts()[1]==='daily'&&campId()===cid;}
  function online(){return !(global.ANAGROCI_OFFLINE&&!global.ANAGROCI_OFFLINE.isOnline());}
  function refused(message){if(live())paint(title()+'<div class="notice warn">'+esc(message)+'</div>');}
  paint(title()+skeletonPage(4));
  if(!cid||!online()){refused('Connexion et campagne active nécessaires : aucun bilan financier ne sera déduit du cache hors ligne.');return Promise.resolve();}
  return loadProfile().then(function(p){
    if(!p||p.actif!==true||p.role!=='Branch Manager'||currentRole()!=='Branch Manager'){refused('Ce bilan de supervision est réservé au Branch Manager actif. Les écrans habituels restent accessibles selon vos droits.');return;}
    return client().then(function(cl){
      if(!cl)throw new Error('Client de lecture indisponible.');
      return cl.rpc('aflp_rt_cash_capabilities',{p_campaign:cid}).then(function(capResult){
        var cap=capResult.data;
        if(capResult.error||!cap||cap.campaign_id!==cid||cap.enabled!==true||!Array.isArray(cap.scopes)||!cap.scopes.length){refused('Les comptes RT autorisés ne sont pas vérifiables. Aucun total financier ne peut être présenté.');return;}
        function rpc(n){return cl.rpc(n,{p_campaign:cid,p_rt:null}).then(function(r){if(r.error)throw new Error('Caisse non disponible');return r.data&&r.data.accounts;});}
        var next=new Date(day+'T00:00:00Z');next.setUTCDate(next.getUTCDate()+1);
        if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||isNaN(next.getTime())){refused('Date non valide.');return;}
        var lots=dailySafe(dailyRead(cl,'field_lots','id,campaign_id,status',function(r){return r.eq('campaign_id',cid);},['id'],20000));
        var stock=lots.then(async function(ls){
          if(!ls||!dailyUnique(ls,'id'))return null;
          var out=[],lotMap=dailyUnique(ls,'id');
          for(var i=0;i<ls.length;i+=80){
            var ids=ls.slice(i,i+80).map(function(l){return l.id;});
            var part=await dailyRead(cl,'field_stock_balance_v','lot_id,location_type,location_label,balance_kg',function(r){return r.in('lot_id',ids).eq('location_type','VILLAGE');},['lot_id','location_type','location_label'],10000);
            if(out.length+part.length>50000)return null;
            out=out.concat(part.map(function(b){return Object.assign({},b,{lot_status:lotMap.get(b.lot_id).status});}));
          }
          return out;
        });
        return Promise.all([
          dailyRead(cl,'aflp_clusters','code,label,aliases,active',function(r){return r.eq('active',true);},['code'],100),
          dailySafe(dailyRead(cl,'villages_light_v','id,village,cluster,cluster_code,deleted',function(r){return r.eq('deleted',false);},['id'],1000)),
          dailySafe(dailyRead(cl,'achats','id,date,cluster,rt_id,sourcing_channel,rejet,poids_net,montant,numero_recu,qualite_statut,statut_validation,prix_hors_bareme',function(r){return r.eq('campaign_id',cid).eq('date',day);},['id'],50000)),
          dailySafe(rpc('aflp_rt_cash_report')),
          dailySafe(rpc('aflp_rt_cash_available')),
          dailySafe(dailyRead(cl,'sacherie_ct_rt_stock','cluster,rt_id,vides,pleins',null,['cluster','rt_id'],2000)),
          dailySafe(dailyRead(cl,'field_shipments','id,origin_type,origin_id,status,departed_at,dispatched_qty_kg,document_ref',function(r){return r.eq('campaign_id',cid).eq('origin_type','VILLAGE').in('status',['DISPATCHED','RECEIVED','CLOSED']).gte('departed_at',day+'T00:00:00Z').lt('departed_at',next.toISOString());},['id'],20000)),
          dailySafe(stock)
        ]).then(function(rs){
          if(!live()||!online()||currentRole()!=='Branch Manager')return;
          var reference={clusters:rs[0]},clusterOf=rtClusterResolver(reference);
          // Unknown cluster codes are not silently attached to the nearest label.
          var validCodes=new Set(rs[0].map(function(x){return clusterOf(x.code);}));
          var canonical=function(v){var code=clusterOf(v);return validCodes.has(code)?code:'';};
          var model=dailyModel({scopes:cap.scopes,villages:rs[1],purchases:rs[2],accounts:rs[3],capacity:rs[4],bags:rs[5],shipments:rs[6],stock:rs[7]},canonical,normName);
          var labels=new Map(rs[0].map(function(x){return [canonical(x.code),x.label||x.code];}));
          function draw(){
          var selected=dailyBuyingFilter.cluster;
          if(!model.clusterRows.some(function(x){return x.code===selected;}))selected='';
          dailyBuyingFilter.cluster=selected;
          var label=function(code){return labels.get(code)||code;};
          var visibleClusters=model.clusterRows.filter(function(x){return !selected||x.code===selected;});
          var visibleRT=model.rtRows.filter(function(x){return !selected||x.code===selected;});
          var fmt=function(v,suffix){return v==null?'Non renseigné':num(v,2)+(suffix||'');};
          var td=function(v){return '<td>'+esc(v)+'</td>';};
          var linesTd=function(values){return '<td>'+values.map(function(v){return esc(v);}).join('<br>')+'</td>';};
          var exp=function(v){return fmt(v,' FCFA');};
          var qty=function(v){return fmt(v,' kg');};
          var integer=function(v){return fmt(v,'');};
          var totals=function(key,signed,integer){return dailySum(visibleClusters,key,signed,integer);};
          var notices=['purchases','accounts','capacity','bags','shipments','stock'].filter(function(k){return !model.complete[k];}).map(function(k){return ({purchases:'achats du jour',accounts:'preuves de caisse',capacity:'disponible financier',bags:'stock sacherie',shipments:'enlèvements',stock:'stock théorique RCN'})[k];});
          var u=model.unknown,anyUnknown=u.purchase+u.channel+u.shipment+u.stock+u.stockNegative+u.stockCancelled;
          var html=title()+'<div class="notice info">Les achats et les départs sont ceux du jour choisi (heure Côte d’Ivoire). Les soldes financiers et les stocks correspondent à la lecture actuelle, pas à un solde historique. Le stock théorique ne couvre que les lots et mouvements enregistrés, pas les achats non alloués à un lot. Aucun paiement, contrôle physique ni clôture n’est attesté ici.</div>'+
            '<section class="card"><div class="ops-form-grid">'+field('Date des achats / départs','<input id="dailyBuyingDay" type="date" max="'+new Date().toISOString().slice(0,10)+'" value="'+esc(day)+'">')+
            field('Cluster','<select id="dailyBuyingCluster"><option value="">Tous les clusters autorisés</option>'+selOptions(model.clusterRows.map(function(x){return [x.code,label(x.code)];}),selected)+'</select>')+
            '</div><div class="ops-actions"><button class="btn secondary" id="dailyBuyingRefresh" type="button">Actualiser</button><span class="muted">Lecture : '+esc(new Date().toISOString().replace('T',' ').slice(0,19))+' UTC</span></div></section>'+
            (notices.length?'<div class="notice warn">Sources indisponibles ou incomplètes : '+esc(notices.join(', '))+'. Les valeurs manquantes ne valent pas zéro.</div>':'')+
            (anyUnknown||u.coop?'<div class="notice '+(anyUnknown?'warn':'info')+'">Contrôle tous clusters (jour choisi et positions actuelles) : '+esc(u.purchase+' achat(s) direct(s) sans rattachement RT/cluster concordant ; '+u.channel+' achat(s) sans canal établi ; '+u.coop+' achat(s) coopérative, séparés des RT ; '+u.shipment+' départ(s) village non attribués ; '+u.stock+' position(s) village non attribuées ; '+u.stockNegative+' position(s) négatives ; '+u.stockCancelled+' position(s) de lots annulés à vérifier.')+'</div>':'')+
            kpis([['Achats directs RT saisis (jour)',qty(totals('kg',false,false)),'rattachés au périmètre des RT'],['Montant saisi (jour)',exp(totals('amount',false,true)),'non rejeté, pas une preuve de paiement'],['Disponible actuel',exp(totals('available',false,true)),'calcul serveur après engagements'],['Enlevé des villages (jour)',qty(totals('dispatchKg',false,false)),'départs enregistrés, pas réception'],['Stock théorique actuel au village',qty(totals('villageStock',true,false)),'mouvements sur lots, pas inventaire'],['Sacs vides actuels chez RT',integer(totals('empty',false,true)),'positions enregistrées, pas comptage physique']])+
            '<section class="card"><div class="card-head"><div><h2>Situation par cluster</h2><p>Achats directs du jour, départs village, stocks et caisse actuels. Le départ est distinct de la réception.</p></div></div>'+
            table(['Cluster','RT','Achats (kg)','Montant saisi','Avances attestées','Disponible actuel','Sacherie actuelle','Enlèvements du jour','Stock théorique village'],visibleClusters.map(function(x){return '<tr>'+td(label(x.code))+td(x.rtCount)+td(qty(x.kg))+td(exp(x.amount))+td(exp(x.funded))+td(exp(x.available))+linesTd(['Vides : '+integer(x.empty),'Pleins : '+integer(x.full)])+linesTd([integer(x.shipments)+' départ(s)',qty(x.dispatchKg),'Sans réf. BEV : '+integer(x.missingBev)])+td(qty(x.villageStock))+'</tr>';}))+'</section>'+
            '<section class="card"><div class="card-head"><div><h2>Bilan par RT</h2><p>Achats du jour et rapprochement avec la carte financière et la carte de sacherie. Le stock RCN et les enlèvements ne sont pas répartis entre RT sans preuve de leur attribution.</p></div></div>'+
            table(['Cluster','RT','Achats du jour','Kg net','Montant saisi','Caisse actuelle','Disponible','Sacherie actuelle','À contrôler'],visibleRT.map(function(r){return '<tr>'+td(label(r.code))+td(r.name)+td(integer(r.count))+td(qty(r.kg))+td(exp(r.amount))+linesTd(['Avances : '+exp(r.funded),'Payé : '+exp(r.paid),'Engagé impayé : '+exp(r.unpaid),'Solde doc. : '+exp(r.balance)])+td(exp(r.available))+linesTd(['Vides : '+integer(r.empty),'Pleins : '+integer(r.full)])+linesTd(['Reçus absents : '+integer(r.missingReceipt),'Qualité : '+integer(r.quality),'Prix : '+integer(r.price),'Preuves à rapprocher : '+integer(r.pendingProof),'Signature papier : '+integer(r.paper)])+'</tr>';}))+'</section>'+
            '<section class="card"><h2>À rapprocher avec les documents papier</h2><p>Reçu d’achat et cahier de vente : poids et montant saisi. Carte financière RT : preuves d’avance, paiement et solde documenté. Carte sacherie : sacs physiques. BEV : départ village, référence et poids. En cas d’écart, contrôler les pièces dans les écrans concernés ; ne pas valider sur la base de ce bilan seul.</p><div class="ops-actions"><a class="btn secondary" href="#purchases">Achats</a><a class="btn secondary" href="#cash">Caisse & Avances</a><a class="btn secondary" href="#bags">Sacherie</a><a class="btn secondary" href="#traceability">Traçabilité</a><a class="btn secondary" href="#command">Anomalies</a></div></section>';
          paint(html);
          document.getElementById('dailyBuyingDay').addEventListener('change',function(){if(this.value){dailyBuyingFilter.day=this.value;render();}});
          document.getElementById('dailyBuyingCluster').addEventListener('change',function(){dailyBuyingFilter.cluster=this.value;draw();});
          document.getElementById('dailyBuyingRefresh').addEventListener('click',function(){render();});
          }
          draw();
        });
      });
    });
  }).catch(function(){refused('Bilan non disponible. Actualisez après vérification de la connexion et des droits. Aucune valeur n’est estimée.');});
}

function renderPurchases(sub, farmerId) {
  if(sub==='daily')return renderDailyBuying();
  var openForm = sub === 'new';
  paint(head('Achat Bord Champ',
    'Producteur → Achat → Sacs → Poids → Prix → Paiement → Lot → Stock → Traceability.',
    '<button class="btn primary ops-cta-create" id="newBuyBtn" type="button" onclick="ANAGROCI_FB.openBuyForm()">+ Nouvel achat</button>' + dailyBuyingAction()) +
    createHost() + skeletonPage(6));

  return base().then(function (c) {

    // Consultation uniquement : même référentiel de codes/alias que RT & Villages.
    var clusterOf = rtClusterResolver(c);
    var accessible = (c.clusters || []).filter(function (x) {
      if (isClusterScoped()) return clusterOf(x.code) === clusterOf(myTerrainCluster());
      if (fieldGlobalScope()) return true;
      return c.villages.some(function(v){return clusterOf(v)===clusterOf(x.code);}) ||
             c.achats.some(function(a){return clusterOf(a)===clusterOf(x.code);});
    });
    buyFilter.cluster = clusterOf(buyFilter.cluster);
    if (buyFilter.cluster && !accessible.some(function(x){return clusterOf(x.code)===buyFilter.cluster;})) buyFilter.cluster='';
    function inCluster(row) {return !buyFilter.cluster || clusterOf(row)===buyFilter.cluster;}
    function villageOptions(){
      var choices=c.villages.filter(inCluster);
      if(buyFilter.village&&!choices.some(function(v){return v.id===buyFilter.village;}))buyFilter.village='';
      return '<option value="">Tous</option>'+selOptions(choices.map(function(v){return [v.id,v.village];}),buyFilter.village);
    }
    function purchaseKpis(){
      // Les filtres village/statut/date restent ceux du tableau. Le cluster
      // recalcule les indicateurs et exclut toute comparaison au seul objectif global.
      var scoped=Object.assign({},c,{achats:c.achats.filter(inCluster)}),d=derive(scoped);
      var cluster=accessible.filter(function(x){return clusterOf(x.code)===buyFilter.cluster;})[0];
      return '<p class="muted">Indicateurs : '+esc(cluster?(cluster.label||cluster.code):'tous les clusters autorisés')+'</p>'+
      kpis([
        ['Volume jour', mt(d.dayKg), 'dernières 24 h'],
        ['Volume semaine', mt(d.weekKg), '7 derniers jours'],
        ['Achats terrain saisis ' + campCode(), mt(d.buyKg), 'hors achats rejetés'],
        ['Valeur', money(d.buyVal), scoped.achats.length + ' achat(s)'],
        ['Producteurs vendeurs', String(Object.keys(scoped.achats.reduce(function (m, a) { if (a.producteur_id) m[a.producteur_id] = 1; return m; }, {})).length), 'campagne'],
        ['RT actifs', String(Object.keys(d.byRtBuy).length), 'avec au moins un achat']
      ])+kpis(fieldProgress(scoped,fieldGlobalScope()&&!buyFilter.cluster));
    }
    var villages = villageOptions();
    var statuts = {};
    c.achats.forEach(function (a) { if (a.statut_validation) statuts[a.statut_validation] = 1; });

    paint(head('Achat Bord Champ',
      'Producteur → Achat → Sacs → Poids → Prix → Paiement → Lot → Stock → Traceability.',
      '<button class="btn primary ops-cta-create" id="newBuyBtn" type="button" onclick="ANAGROCI_FB.openBuyForm()">+ Nouvel achat</button>' + dailyBuyingAction()) +
      createHost() +
      '<div id="bfKpis">'+purchaseKpis()+'</div>'+
      '<section class="card"><div class="card-head"><div><h2>Filtres</h2></div></div><div class="ops-form-grid">' +
      field('Cluster', '<select id="bfCluster"><option value="">Tous les clusters autorisés</option>' +
        selOptions(accessible.map(function (x) { return [clusterOf(x.code), x.label||x.code]; }), buyFilter.cluster) + '</select>') +
      field('Village', '<select id="bfVillage">' + villages + '</select>') +
      field('Statut', '<select id="bfStatut"><option value="">Tous</option>' +
        selOptions(Object.keys(statuts).sort().map(function (s) { return [s, s]; }), buyFilter.statut) + '</select>') +
      field('Du', '<input id="bfFrom" type="date" value="' + esc(buyFilter.from) + '">') +
      field('Au', '<input id="bfTo" type="date" value="' + esc(buyFilter.to) + '">') +
      '</div></section>' +
      '<section class="card"><div class="card-head"><div><h2>Achats</h2>' +
      '<p>La validation, la libération du stock et la caisse suivent leurs circuits existants.</p></div></div>' +
      '<div id="buyTable"></div></section>');

    function apply() {
      var list = c.achats.filter(function (a) {
        if (!inCluster(a)) return false;
        if (buyFilter.village && a.village_id !== buyFilter.village) return false;
        if (buyFilter.statut && a.statut_validation !== buyFilter.statut) return false;
        var dt = a.date || a.created_at;
        if (buyFilter.from && (!dt || new Date(dt) < new Date(buyFilter.from))) return false;
        if (buyFilter.to && (!dt || new Date(dt) > new Date(buyFilter.to + 'T23:59:59'))) return false;
        return true;
      });
      document.getElementById('buyTable').innerHTML = table(
        ['Date', 'Farmer ID', 'Producteur', 'RT', 'Village', 'Cluster', 'Poids net', 'Source du poids', 'Sacs', 'Prix', 'Montant', 'Mode paiement', 'État caisse', 'N° reçu', 'Validation', 'Stock'],
        list.slice(0, 200).map(function (a) {
          var ff = c.farmers.filter(function (x) { return x.producteur_id === a.producteur_id; })[0];
          var rr = c.rm[a.rt_id], vv = c.vm[a.village_id];
          return '<tr><td>' + date(a.date) + '</td><td class="mono">' + esc(a.producteur_code || '—') + '</td>' +
            '<td>' + (ff ? '<a class="ops-link" href="#farmers/' + encodeURIComponent(ff.producteur_id) + '"><b>' + esc(a.producteur_nom || '—') + '</b></a>' : '<b>' + esc(a.producteur_nom || '—') + '</b>') + '</td>' +
            '<td>' + (rr ? rtLink(rr) : esc(a.rt_nom || '—')) + '</td>' +
            '<td>' + (vv ? villageLink(vv) : esc(a.village_nom || '—')) + '</td><td>' + esc(a.cluster || '—') + '</td>' +
            '<td>' + num(a.poids_net) + ' kg</td><td>' + esc(weightLabel(a.weight_source)) + '</td><td>' + n(a.nb_sacs) + '</td>' +
            '<td>' + num(a.prix_kg) + ' /kg</td><td>' + money(a.montant) + '</td>' +
            '<td>' + esc(a.mode_paiement || '—') + '</td><td>' + badge(a.cash_statut || 'Non renseigné') + '</td>' +
            '<td>' + esc(a.numero_recu || 'Non renseigné') + '</td><td>' + badge(a.statut_validation) + '</td>' +
            '<td>' + badge(a.stock_statut) + '</td></tr>';
        }));
    }
    var clusterSelect = document.getElementById('bfCluster');
    if(clusterSelect) clusterSelect.addEventListener('change',function(){
      buyFilter.cluster=this.value;
      var villageSelect=document.getElementById('bfVillage'),kpiHost=document.getElementById('bfKpis');
      if(villageSelect)villageSelect.innerHTML=villageOptions();
      if(kpiHost)kpiHost.innerHTML=purchaseKpis();
      apply();
    });
    ['bfVillage', 'bfStatut', 'bfFrom', 'bfTo'].forEach(function (id, i) {
      var key = ['village', 'statut', 'from', 'to'][i];
      var el = document.getElementById(id);
      if (el) el.addEventListener('change', function () { buyFilter[key] = this.value; apply(); });
    });
    apply();
    if (openForm) openBuyForm(farmerId);
  });
}

/* Formulaire d'achat : mêmes colonnes que le moteur achats existant.
   La garde « montant ≤ avances du RT » et la validation restent côté base. */
function openBuyForm(farmerId) {
  var host = formHost();
  host.innerHTML = '<p class="muted">Ouverture du formulaire…</p>';
  Promise.all([base(), loadProfile(), activeFieldRule()]).then(function (rs) {
    var c = rs[0], rule = rs[2] || {};
    var prixCampagne = Number(rule.price_per_kg), commissionRt = Number(rule.rt_commission_per_kg),
        seuilHumidite = Number(rule.max_moisture_pct), seuilKor = Number(rule.min_kor);
    if(!isFinite(prixCampagne)||prixCampagne<=0||!isFinite(commissionRt)||!isFinite(seuilHumidite)||!isFinite(seuilKor)){
      throw new Error('Règle Procurement FIELD_BUYING incomplète : prix, commission et seuils qualité sont requis.');
    }
    if (!guardTerrainRoles(host)) return;
    var pre = farmerId ? c.farmers.filter(function (f) { return f.producteur_id === farmerId; })[0] : null;
    var villageOpts = selOptions(c.villages.map(function (v) { return [v.id, v.village + ' · ' + (v.cluster || '—')]; }), pre ? pre.village_id : '');

    var campMsg = campCtx() && campCtx().blockedMessage();
    host.innerHTML = '<div class="card-head"><div><h2>Nouvel achat Bord Champ</h2>' +
      '<p>Village → RT → producteur, puis poids, prix et paiement. La parcelle absente ne bloque jamais.</p></div>' +
      '<span class="ops-chip">' + esc(TT('Campagne ', 'Campaign ') + (campCode() || '—')) + '</span></div>' +
      (campMsg ? '<div class="notice warn">' + esc(campMsg) + '</div>' : '') +
      '<form id="buyForm"><div class="ops-form-grid">' +
      field('Village *', '<select id="bf_village" required><option value="">Choisir…</option>' + villageOpts + '</select>') +
      field('RT', '<select id="bf_rt"><option value="">—</option></select>') +
      field('Producteur *', '<select id="bf_farmer" required><option value="">Choisir…</option></select>') +
      field('Date *', '<input id="bf_date" type="date" required value="' + new Date().toISOString().slice(0, 10) + '">') +
      field('Poids brut (kg) *', '<input id="bf_brut" type="number" step="any" min="0" required>') +
      field('Tare (kg)', '<input id="bf_tare" type="number" step="any" min="0" value="0">') +
      field('Poids net (kg)', '<input id="bf_net" type="number" step="any" readonly class="mono">') +
      field('Nombre de sacs *', '<input id="bf_sacs" type="number" min="0" required>') +
      field('Source du poids *', '<select id="bf_weight_source" required><option value="SCALE">Balance terrain</option><option value="ESTIMATED">Estimation</option><option value="BAG_STANDARD">Standard sacs</option></select>') +
      field('Prix (FCFA/kg) *', '<input id="bf_prix" type="number" step="any" min="0" required value="' + prixCampagne + '">') +
      field('Montant (FCFA)', '<input id="bf_montant" type="number" readonly class="mono">') +
      field('Motif prix hors barème', '<input id="bf_motif_prix" placeholder="Obligatoire si prix ≠ ' + prixCampagne + '" hidden>') +
      field('Mode de paiement', '<select id="bf_pay"><option value="WAVE">Wave</option><option value="CASH">Cash</option><option value="BANK">Bank</option><option value="OTHER">Other approved method</option></select>') +
      field('N° de reçu', '<input id="bf_ref" placeholder="Obligatoire pour un achat complet">') +
      field('Humidité (%)', '<input id="bf_hum" type="number" step="any" min="0" max="100" placeholder="Facultatif">') +
      field('KOR', '<input id="bf_kor" type="number" step="any" min="0" placeholder="Facultatif">') +
      field('Observations', '<textarea id="bf_obs"></textarea>', true) +
      '</div><div id="bf_ctx" class="notice info" hidden></div>' +
      '<div class="ops-actions" style="margin-top:12px">' +
      '<button class="btn primary" type="submit" id="bf_submit">Enregistrer l’achat</button>' +
      '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Annuler</button></div>' +
      '<div id="bf_msg" class="muted" style="margin-top:10px"></div></form>';

    var vSel = document.getElementById('bf_village'), rSel = document.getElementById('bf_rt'),
        fSel = document.getElementById('bf_farmer'), ctx = document.getElementById('bf_ctx');
    function syncRt() {
      var vid = vSel.value;
      rSel.innerHTML = '<option value="">—</option>' + selOptions(
        c.rts.filter(function (r) { return r.village_id === vid; }).map(function (r) { return [r.id, r.nom]; }),
        pre ? pre.rt_id : '');
      syncFarmers();
    }
    function syncFarmers() {
      var vid = vSel.value, rid = rSel.value;
      fSel.innerHTML = '<option value="">Choisir…</option>' + selOptions(
        c.farmers.filter(function (f) { return f.village_id === vid && (!rid || f.rt_id === rid); })
          .map(function (f) { return [f.producteur_id, (f.farmer_id || '—') + ' · ' + f.nom]; }),
        pre ? pre.producteur_id : '');
      syncCtx();
    }
    function syncCtx() {
      var f = c.farmers.filter(function (x) { return x.producteur_id === fSel.value; })[0];
      if (!f) { ctx.hidden = true; return; }
      ctx.hidden = false;
      ctx.innerHTML = '<b>' + esc(f.farmer_id || '—') + '</b> · ' + esc(f.nom) +
        ' · RT ' + esc(f.rt_nom || '—') + ' · ' + esc(f.village_nom || '—') +
        ' · Cluster ' + esc(f.cluster_label || f.cluster_code || '—') +
        (n(f.gps_mapped_count) > 0 ? '' : ' · <i>parcelle à compléter après campagne (non bloquant)</i>');
    }
    function syncMontant() {
      var net = Math.max(0, n(document.getElementById('bf_brut').value) - n(document.getElementById('bf_tare').value));
      document.getElementById('bf_net').value = net || '';
      document.getElementById('bf_montant').value = Math.round(net * n(document.getElementById('bf_prix').value)) || '';
      var horsBareme = n(document.getElementById('bf_prix').value) !== prixCampagne;
      var motif = document.getElementById('bf_motif_prix');
      motif.hidden = !horsBareme;
      motif.closest('.ops-field').hidden = !horsBareme;
    }
    syncMontant();
    vSel.addEventListener('change', syncRt);
    rSel.addEventListener('change', syncFarmers);
    fSel.addEventListener('change', syncCtx);
    ['bf_brut', 'bf_tare', 'bf_prix'].forEach(function (id) {
      document.getElementById(id).addEventListener('input', syncMontant);
    });
    if (pre) { syncRt(); }

    document.getElementById('buyForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var msg = document.getElementById('bf_msg'), btn = document.getElementById('bf_submit');
      var f = c.farmers.filter(function (x) { return x.producteur_id === fSel.value; })[0];
      var v = c.vm[vSel.value] || {};
      var rt = c.rm[rSel.value] || {};
      var net = Math.max(0, n(document.getElementById('bf_brut').value) - n(document.getElementById('bf_tare').value));
      var prix = n(document.getElementById('bf_prix').value);
      var sacs = n(document.getElementById('bf_sacs').value);
      var recu = document.getElementById('bf_ref').value.trim();
      var motifPrix = document.getElementById('bf_motif_prix').value.trim();
      if (!f || net <= 0 || prix <= 0) {
        msg.className = 'ops-danger-text'; msg.textContent = 'Producteur, poids et prix sont obligatoires.'; return;
      }
      if (sacs < 1) { msg.className = 'ops-danger-text'; msg.textContent = 'Au moins un sac est requis.'; return; }
      if (!recu) { msg.className = 'ops-danger-text'; msg.textContent = 'Le n° de reçu est obligatoire pour un achat complet.'; return; }
      var horsBareme = prix !== prixCampagne;
      if (horsBareme && !motifPrix) {
        msg.className = 'ops-danger-text';
        msg.textContent = 'Prix hors barème (' + prixCampagne + ' FCFA/kg) : le motif est obligatoire et l’achat partira en validation BM.';
        return;
      }
      /* Statut qualité et échelle de validation : mêmes règles que l'ancien moteur. */
      var hum = document.getElementById('bf_hum').value ? n(document.getElementById('bf_hum').value) : null;
      var kor = document.getElementById('bf_kor').value ? n(document.getElementById('bf_kor').value) : null;
      var qualite = (hum != null && hum > seuilHumidite) ? 'À sécher'
        : (kor != null && kor < seuilKor) ? 'À trier' : 'OK';
      var statutValidation = horsBareme ? 'Validation BM requise'
        : (qualite !== 'OK' ? 'À contrôler' : 'À valider');
      var stockOk = qualite === 'OK';
      /* Multi-campagnes : aucun achat dans une campagne non ouverte (le serveur refuse aussi). */
      var campBlock = campCtx() && campCtx().blockedMessage();
      if (campBlock) { msg.className = 'ops-danger-text'; msg.textContent = campBlock; return; }
      btn.disabled = true; msg.className = 'muted'; msg.textContent = 'Enregistrement…';
      var montant = Math.round(net * prix);
      var localId = 'fb-buy-' + (global.ANAGROCI_OFFLINE ? global.ANAGROCI_OFFLINE.uuid() : uid());
      var row = {
        local_id: localId, campaign: campCode() || String(rule.campaign || ''), campaign_id: campId(), date: document.getElementById('bf_date').value,
        cluster: v.cluster || f.cluster_label || null,
        village_id: v.id || f.village_id, village_nom: v.village || f.village_nom,
        rt_id: rt.id || f.rt_id || null, rt_nom: rt.nom || f.rt_nom || null,
        producteur_id: f.producteur_id, producteur_code: f.local_only ? null : (f.farmer_id || null),
        producteur_nom: f.nom, producteur_tel: f.telephone || null,
        poids_brut: n(document.getElementById('bf_brut').value),
        tare: n(document.getElementById('bf_tare').value), poids_net: net,
        prix_kg: n(document.getElementById('bf_prix').value), montant: montant,
        nb_sacs: n(document.getElementById('bf_sacs').value),
        mode_paiement: document.getElementById('bf_pay').value,
        weight_source: document.getElementById('bf_weight_source').value,
        numero_recu: recu, humidite: hum, kor: kor,
        observation: document.getElementById('bf_obs').value.trim() || null,
        prix_hors_bareme: horsBareme, motif_prix: horsBareme ? motifPrix : null,
        commission_rt: Math.round(net * commissionRt),
        qualite_statut: qualite, statut_validation: statutValidation,
        refinancable: !!recu, stock_libere: stockOk,
        stock_statut: stockOk ? 'Entrée RT' : 'Stock non libéré',
        saisie_mode: 'OPERATIONS_FIELD_BUYING', created_by: profile.userId || null,
        created_by_nom: profile.nom || null
      };
      var off = global.ANAGROCI_OFFLINE;
      if (off && !off.isOnline()) {
        if (!row.rt_id) {
          btn.disabled = false; msg.className = 'ops-danger-text';
          msg.textContent = 'Hors ligne : un RT est requis pour sécuriser le contrôle de caisse.';
          return;
        }
        off.leaseAllows(row.rt_id).then(function(auth){
          if(!auth.ok) throw new Error(auth.reason+' Reconnectez-vous puis utilisez « Préparer le mode hors ligne ».');
          return cashData().then(function(cash){
            return off.estimatedCashAvailable(row.rt_id,c,cash).then(function(bal){return {auth:auth,bal:bal};});
          });
        }).then(function(x) {
          var bal=x.bal;
          if (montant > bal.available) {
            throw new Error('Solde local insuffisant. Dernière avance connue : ' + money(bal.advance) +
              ' · achats serveur : ' + money(bal.server_used) + ' · opérations locales : ' + money(bal.pending) +
              ' · disponible estimé : ' + money(bal.available) + '.');
          }
          var deps = f.local_only && f.local_operation_id ? [f.local_operation_id] : [];
          return off.queue('FIELD_PURCHASE_CREATE', { row: row, lease_token:x.auth.lease.lease_token }, {
            dependencies: deps, label: 'Achat Bord Champ',
            entity_label: (f.farmer_id || 'LOCAL') + ' · ' + f.nom + ' · ' + num(net) + ' kg'
          });
        }).then(function () {
          var localRow = Object.assign({}, row, {
            id: localId, local_only: true, pending_sync: true, created_at: new Date().toISOString(),
            statut_validation: 'LOCAL · EN ATTENTE', cash_statut: 'Solde calculé depuis la dernière synchronisation'
          });
          return off.appendPendingPurchase(localRow);
        }).then(function () {
          btn.disabled = false; msg.className = 'ops-ok-text';
          msg.textContent = 'Achat sauvegardé sur cet appareil : ' + num(net) + ' kg · ' + money(montant) +
            '. En attente de synchronisation. Solde calculé depuis la dernière synchronisation.';
          FBStore.invalidate('base');
          setTimeout(function () { closeForm(); render(); }, 1200);
        }).catch(function (err) {
          btn.disabled = false; msg.className = 'ops-danger-text';
          msg.textContent = err && err.message ? err.message : 'Enregistrement local impossible.';
        });
        return;
      }
      client().then(function (cl) {
        return cl.from('achats').insert(row);
      }).then(function (r) {
        btn.disabled = false;
        if (r.error) { msg.className = 'ops-danger-text'; msg.textContent = r.error.message; return; }
        msg.className = 'ops-ok-text';
        msg.textContent = 'Achat enregistré : ' + num(net) + ' kg · ' + money(montant) + '. Statut « ' + statutValidation + ' ».';
        if (global.FBMS_FOM) global.FBMS_FOM.activite('FIELD_PURCHASE_CREATE', row.village_id);
        FBStore.invalidate('base');
        setTimeout(function () { closeForm(); render(); }, 1000);
      }).catch(function (err) {
        btn.disabled = false; msg.className = 'ops-danger-text';
        msg.textContent = err && err.message ? err.message : 'Enregistrement impossible.';
      });
    });
  });
}

/* --------------------------------------------------------- Hubs & Cartographie */

/* Coordonnées : villages via colonnes synchronisées puis repli data.s1 (texte,
   virgule décimale tolérée) ; hubs via hubs_clusters (PK id_hub) ; usine via
   parametres_calcul. Cascade de distance : routière validée > saisie > vol d'oiseau. */
function coordNum(v) {
  if (v == null || v === '') return null;
  var x = Number(String(v).replace(',', '.'));
  return isFinite(x) ? x : null;
}
function villageCoords(v) {
  var lat = coordNum(v.gps_lat), lng = coordNum(v.gps_lng);
  if (lat == null || lng == null) {
    var s1 = (v.data && v.data.s1) || {};
    lat = coordNum(s1.gpsLat); lng = coordNum(s1.gpsLng);
  }
  return (lat != null && lng != null) ? [lat, lng] : null;
}
function haversine(a, b) {
  var R = 6371, dLat = (b[0] - a[0]) * Math.PI / 180, dLng = (b[1] - a[1]) * Math.PI / 180;
  var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}
function villageDistance(v, hubPos) {
  var s1 = (v.data && v.data.s1) || {};
  if (n(s1.distanceHubRoutiere)) return { km: n(s1.distanceHubRoutiere), src: 'validée' };
  if (n(s1.distanceHub)) return { km: n(s1.distanceHub), src: 'saisie' };
  var pos = villageCoords(v);
  if (pos && hubPos) return { km: haversine(pos, hubPos), src: 'estimée' };
  return null;
}
/* Couleur du village sur la carte : vert = normal, orange = attention, rouge = problème. */
function villageColor(v, d) {
  var hasRt = (d.rtByVillage[v.id] || []).length > 0;
  if (!hasRt) return '#C0392B';
  var s5 = (v.data && v.data.s5) || {};
  var attention = v.statut === 'Brouillon' || s5.typeAcces === 'Enclavé' ||
    (s5.noteRoute != null && n(s5.noteRoute) <= 3) || !d.byVillageBuy[v.id];
  return attention ? '#EE9E00' : '#1F9D6E';
}

var USINE_DEFAUT = { lat: 6.741972, lng: -5.34575 };
var BOUAKE = { lat: 7.6906, lng: -5.0304 };

function renderHubs(clusterCode) {
  if (clusterCode) return renderClusterPassport(clusterCode);
  paint(head('Hubs & Cartographie', 'Géographie opérationnelle AFLP : zones, clusters, hubs, villages et usine.',
    '<a class="btn secondary" href="#rt/villages">Villages en liste</a>') + skeletonPage(4));

  return Promise.all([base(), hubsData(),
    (enLigne() ? q('parametres_calcul', 'cle,valeur', 10, function (r) { return r.in('cle', ['usine_lat', 'usine_lng']); }) : Promise.resolve([]))
      .catch(function () { return []; })
  ]).then(function (rs) {
    var c = rs[0], hd = rs[1], params = rs[2] || [];
    var d = derive(c);
    var usine = { lat: USINE_DEFAUT.lat, lng: USINE_DEFAUT.lng };
    params.forEach(function (p) {
      if (p.cle === 'usine_lat' && coordNum(p.valeur) != null) usine.lat = coordNum(p.valeur);
      if (p.cle === 'usine_lng' && coordNum(p.valeur) != null) usine.lng = coordNum(p.valeur);
    });

    /* Position de chaque hub : hubs_clusters, sinon barycentre des villages du cluster. */
    var hubPos = {}, hubRow = {};
    hd.hubs.forEach(function (h) {
      var k = normName(h.nom);
      hubRow[k] = h;
      var lat = coordNum(h.gps_lat), lng = coordNum(h.gps_lng);
      if (lat != null && lng != null) hubPos[k] = [lat, lng];
    });
    var byCluster = {};
    c.villages.forEach(function (v) {
      var k = normName(v.cluster || '');
      (byCluster[k] = byCluster[k] || []).push(v);
    });
    Object.keys(byCluster).forEach(function (k) {
      if (hubPos[k]) return;
      var pts = byCluster[k].map(villageCoords).filter(Boolean);
      if (pts.length) {
        hubPos[k] = [pts.reduce(function (t, p) { return t + p[0]; }, 0) / pts.length,
                     pts.reduce(function (t, p) { return t + p[1]; }, 0) / pts.length];
      }
    });

    var geoRows = c.clusters.map(function (cl) {
      var k = normName(cl.label);
      var vs = byCluster[k] || byCluster[normName(cl.code)] || [];
      var pot = 0, sec = 0, buy = 0, rts = 0;
      vs.forEach(function (v) {
        var s3 = (v.data && v.data.s3) || {};
        pot += n(s3.potentielMT); sec += n(s3.potentielSecuriseMT);
        buy += d.byVillageBuy[v.id] || 0;
        rts += (d.rtByVillage[v.id] || []).length;
      });
      var h = hubRow[k] || {};
      return { cluster: cl, villages: vs.length, rts: rts, pot: pot, sec: sec, buy: buy,
               distUsine: h.distance_usine_routiere || h.distance_usine_gps || null, hub: h };
    });

    var nbGeo = c.villages.filter(function (v) { return villageCoords(v); }).length;
    var carte = '<section class="card fb-carte-villages"><div class="card-head"><div><h2>Carte des villages</h2>' +
      '<p><span class="ops-dot ok"></span> normal &nbsp; <span class="ops-dot warn"></span> attention &nbsp; ' +
      '<span class="ops-dot danger"></span> problème (village sans RT) · ' + nbGeo + ' village(s) placé(s) sur ' + c.villages.length + '</p></div></div>' +
      (enLigne() ? '' : '<div class="notice warn"><b>Hors ligne :</b>&nbsp;villages, RT et hubs affichés depuis les données de cet appareil. ' +
        'Le fond de carte peut manquer là où il n’a pas encore été affiché ; les points restent placés à leurs coordonnées GPS.</div>') +
      '<div class="ops-field fb-carte-q"><label for="fbCarteQ">Trouver un village sur la carte</label>' +
      '<input id="fbCarteQ" type="search" autocomplete="off" enterkeyhint="search" placeholder="Nom du village (partiel)…"></div>' +
      '<ul id="fbCarteRes" class="rs-liste fb-carte-res"></ul>' +
      '<div id="fbMap" class="ops-map"></div></section>';
    paint(head('Carte des villages & hubs', 'Géographie opérationnelle AFLP : villages, clusters, hubs et usine.',
      '<a class="btn secondary" href="#rt/recherche">Rechercher</a><a class="btn secondary" href="#rt/villages">Villages en liste</a>') +
      carte +
      kpis([
        ['Zones', String(c.zones.length), c.zones.map(function (z) { return z.label; }).join(' · ')],
        ['Clusters', String(c.clusters.length), 'hubs relais'],
        ['Villages géolocalisés', String(nbGeo), 'sur ' + c.villages.length],
        ['Destination finale', 'Usine ANAGROCI', 'Yamoussoukro']
      ]) +
      '<section class="card"><div class="card-head"><div><h2>Zones et clusters</h2>' +
      '<p>Cliquez sur un cluster pour ouvrir son passeport.</p></div></div>' +
      table(['Zone', 'Cluster', 'Villages', 'RT', 'Potentiel', 'Sécurisé', 'Acheté', 'Distance usine', 'Statut hub'],
        geoRows.map(function (g) {
          return '<tr class="ops-click" onclick="location.hash=\'#hubs/' + encodeURIComponent(g.cluster.label) + '\'">' +
            '<td>' + esc(g.cluster.zone_code || '—') + '</td><td><b>' + esc(g.cluster.label) + '</b></td>' +
            '<td>' + g.villages + '</td><td>' + g.rts + '</td>' +
            '<td>' + num(g.pot, 1) + ' MT</td><td>' + num(g.sec, 1) + ' MT</td><td>' + mt(g.buy) + '</td>' +
            '<td>' + (g.distUsine ? num(g.distUsine, 1) + ' km' : '—') + '</td>' +
            '<td>' + badge(g.hub.statut || 'À géolocaliser') + '</td></tr>';
        })) + '</section>');

    drawMap(c, d, hubPos, usine, hubRow);
    if (!global.L) {
      var mapEl = document.getElementById('fbMap');
      if (mapEl) mapEl.outerHTML = '<div class="notice warn">La bibliothèque de carte n’a pas pu être chargée sur cet appareil. ' +
        'La liste des villages reste disponible dans « Villages en liste ».</div>';
    }
    carteRecherche(c);
    var focus = FB_MAP_FOCUS; FB_MAP_FOCUS = null;
    if (focus) fbFocusVillage(focus);
  }).catch(function (err) {
    paint(head('Carte des villages & hubs', 'Géographie opérationnelle AFLP : villages, clusters, hubs et usine.',
      '<a class="btn secondary" href="#rt/villages">Villages en liste</a>') +
      danger('La carte n’a pas pu être préparée : ' + (err && err.message ? err.message : String(err))));
  });
}

/* Liaison recherche ↔ carte : centrer la carte sur un village et ouvrir sa fiche-bulle. */
var FB_MAP_FOCUS = null, FB_VILLAGE_MARKERS = {};
function fbFocusVillage(id) {
  var m = FB_VILLAGE_MARKERS[id];
  if (!m || !FB_MAP) return false;
  var el = document.getElementById('fbMap');
  if (el) el.scrollIntoView({ block: 'center' });
  FB_MAP.setView(m.getLatLng(), Math.max(FB_MAP.getZoom(), 13));
  m.openPopup();
  return true;
}
function voirSurCarte(id) {
  FB_MAP_FOCUS = id;
  if (location.hash === '#hubs') render(); else location.hash = '#hubs';
}
function carteRecherche(c) {
  var champ = document.getElementById('fbCarteQ'), out = document.getElementById('fbCarteRes');
  if (!champ || !out) return;
  var minuteur = null;
  function montrer() {
    var qv = champ.value.trim();
    if (!qv) { out.innerHTML = ''; return; }
    var hits = c.villages.filter(function (v) { return rsCorrespond((v.village || '') + ' ' + (v.farmer_code_prefix || ''), qv); });
    out.innerHTML = hits.length ? hits.slice(0, 8).map(function (v) {
      var place = !!villageCoords(v);
      return '<li class="rs-item"><button type="button" class="btn secondary fb-carte-hit" data-village="' + esc(v.id) + '"' + (place ? '' : ' disabled') + '>' +
        esc(v.village) + ' · ' + esc(v.cluster || '—') + (place ? '' : ' — sans coordonnées GPS') + '</button></li>';
    }).join('') + (hits.length > 8 ? '<li class="muted">' + (hits.length - 8) + ' autre(s) : précisez le nom.</li>' : '')
      : '<li class="muted">Aucun village ne correspond à « ' + esc(qv) + ' ».</li>';
  }
  champ.addEventListener('input', function () { clearTimeout(minuteur); minuteur = setTimeout(montrer, 200); });
  out.addEventListener('click', function (ev) {
    var b = ev.target.closest('button[data-village]');
    if (b) fbFocusVillage(b.getAttribute('data-village'));
  });
}

/* Instance courante : une seule carte vivante a la fois. Rejouer la rubrique
   detruit la precedente, sinon les marqueurs, les etiquettes et les ecouteurs
   se superposent a chaque aller-retour de navigation. */
var FB_MAP = null;

function fbDestroyMap() {
  if (!FB_MAP) return;
  try { FB_MAP.remove(); } catch (e) { /* conteneur deja retire du DOM */ }
  FB_MAP = null;
}

/* Placement des etiquettes de village.
   Principe : toutes les etiquettes sont liees une fois pour toutes (tooltip
   permanent Leaflet) ; leur visibilite se joue ensuite par une simple classe
   CSS, jamais par un bind/unbind — pas de recreation, pas de clignotement.
   Les villages sont traites par potentiel decroissant : en cas de collision,
   c'est le village le plus important qui garde son nom. */
function fbBoite(el, ref, marge) {
  var r = el.getBoundingClientRect();
  if (!r.width && !r.height) return null;
  return { x1: r.left - ref.left - marge, y1: r.top - ref.top - marge,
           x2: r.right - ref.left + marge, y2: r.bottom - ref.top + marge };
}
function fbChevauche(b, liste) {
  for (var i = 0; i < liste.length; i++) {
    var o = liste[i];
    if (!(b.x2 < o.x1 || b.x1 > o.x2 || b.y2 < o.y1 || b.y1 > o.y2)) return true;
  }
  return false;
}
function fbPlaceLabels(map, labels, fixes, actif) {
  if (!map || !labels) return;
  var cont = map.getContainer();
  if (!cont) return;
  var ref = cont.getBoundingClientRect();
  var z = map.getZoom();
  var petitEcran = (global.innerWidth || 1280) < 820;
  var toutAfficher = z >= (petitEcran ? 14 : 13);
  var marge = 3, boites = [];

  /* Les reperes structurants (usine, base, hubs) sont toujours affiches et
     reservent leur place en premier : un nom de village ne vient jamais
     recouvrir un hub ou l'usine. */
  (fixes || []).forEach(function (el) {
    if (!el) return;
    el.classList.remove('fb-label-off');
    var b = fbBoite(el, ref, marge);
    if (b) boites.push(b);
  });

  labels.forEach(function (it) {
    var tip = it.marker.getTooltip();
    var el = tip && tip.getElement();
    if (!el) return;
    if (!actif) { el.classList.add('fb-label-off'); return; }
    el.classList.remove('fb-label-off');
    var b = fbBoite(el, ref, marge);
    if (!b) return;
    if (!toutAfficher && fbChevauche(b, boites)) el.classList.add('fb-label-off');
    else boites.push(b);
  });
}

function drawMap(c, d, hubPos, usine, hubRow) {
  var el = document.getElementById('fbMap');
  if (!el || !global.L) return;
  fbDestroyMap();
  FB_VILLAGE_MARKERS = {};
  try {
    var map = L.map('fbMap').setView([7.52, -5.08], 9);
    FB_MAP = map;
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      { maxZoom: 18, attribution: '© OpenStreetMap' }).addTo(map);

    /* Usine : marqueur distinct (epingle Leaflet) + etiquette permanente. */
    L.marker([usine.lat, usine.lng]).addTo(map)
      .bindPopup('<b>Usine ANAGROCI</b><br>Yamoussoukro')
      .bindTooltip('Usine ANAGROCI<br><span>Yamoussoukro</span>',
        { permanent: true, direction: 'right', offset: [12, 0], className: 'fb-map-label fb-usine-label' });

    L.circleMarker([BOUAKE.lat, BOUAKE.lng], { radius: 8, fillColor: '#053B23', color: '#fff', weight: 2, fillOpacity: 0.9 })
      .addTo(map).bindPopup('<b>Bouaké</b><br>Base opérationnelle')
      .bindTooltip('Bouaké', { permanent: true, direction: 'right', offset: [10, 0], className: 'fb-map-label fb-base-label' });

    /* Hubs : marqueur plus gros + etiquette au vrai libelle du cluster. */
    Object.keys(hubPos).forEach(function (k) {
      var pos = hubPos[k];
      var row = (hubRow && hubRow[k]) || {};
      var nomHub = row.nom || k;
      L.circleMarker(pos, { radius: 13, fillColor: '#053B23', color: '#fff', weight: 3, fillOpacity: 0.95 })
        .addTo(map).bindPopup('<b>' + esc(nomHub) + '</b><br>Hub relais')
        .bindTooltip('Hub ' + esc(nomHub),
          { permanent: true, direction: 'top', offset: [0, -13], className: 'fb-map-label fb-hub-label' });
      L.polyline([pos, [usine.lat, usine.lng]],
        { color: '#EE9E00', weight: 3, dashArray: '8 7', opacity: 0.8 }).addTo(map);
    });

    /* Villages : le nom vient de la donnee FBMS (v.village), jamais d'une liste. */
    var labels = [];
    c.villages.forEach(function (v) {
      var pos = villageCoords(v);
      if (!pos) return;
      var k = normName(v.cluster || '');
      var hub = hubPos[k] || null;
      var dist = villageDistance(v, hub);
      var s5 = (v.data && v.data.s5) || {};
      var s3 = (v.data && v.data.s3) || {};
      var rts = (d.rtByVillage[v.id] || []);
      var m = L.circleMarker(pos, {
        radius: 7, weight: 2, color: '#fff', fillOpacity: 0.95, fillColor: villageColor(v, d)
      }).addTo(map);
      FB_VILLAGE_MARKERS[v.id] = m;
      m.bindPopup('<b>' + esc(v.village) + '</b><br>' +
        'Zone : ' + esc(zoneOfCluster(c, v.cluster)) + ' · Cluster : ' + esc(v.cluster || '—') + '<br>' +
        'RT : ' + (rts.length ? rts.map(function (r) { return esc(r.nom); }).join(', ') : '<b>aucun</b>') + '<br>' +
        'Producteurs : ' + (d.farmersByVillage[v.id] || 0) + '<br>' +
        'Potentiel : ' + num(s3.potentielMT || 0, 1) + ' MT · ' +
        'Sécurisé : ' + num(s3.potentielSecuriseMT || 0, 1) + ' MT<br>' +
        'Acheté : ' + mt(d.byVillageBuy[v.id] || 0) + '<br>' +
        'Route : ' + esc(s5.typeAcces || '—') +
        ' · Camion : ' + (s5.camion30T ? '30T' : s5.camion10T ? '10T' : '—') + '<br>' +
        (dist ? 'Distance hub : ' + num(dist.km, 1) + ' km (' + dist.src + ')' : 'Distance hub : —'));

      var nom = String(v.village == null ? '' : v.village).trim();
      if (nom) {
        m.bindTooltip(esc(nom), {
          permanent: true, direction: 'right', offset: [9, 0],
          className: 'fb-map-label fb-village-label', interactive: false
        });
        labels.push({ marker: m, poids: n(s3.potentielMT) });
        /* Appariement point <-> etiquette trace dans le DOM : sert au
           diagnostic et aux tests automatises, sans effet sur le rendu. */
        var pel = m.getElement && m.getElement();
        if (pel) pel.setAttribute('data-village', v.id);
        var tel0 = m.getTooltip() && m.getTooltip().getElement();
        if (tel0) tel0.setAttribute('data-village', v.id);
        /* Survol : le nom devient visible meme s'il a ete masque par le
           calcul anti-chevauchement, et le point est mis en evidence sans
           changer sa couleur de statut. */
        m.on('mouseover', function () {
          var tip = m.getTooltip(), tel = tip && tip.getElement();
          if (tel) { tel.classList.remove('fb-label-off'); tel.classList.add('fb-label-hot'); }
          m.setStyle({ radius: 9, weight: 3 });
        });
        m.on('mouseout', function () {
          var tip = m.getTooltip(), tel = tip && tip.getElement();
          if (tel) tel.classList.remove('fb-label-hot');
          m.setStyle({ radius: 7, weight: 2 });
          fbPlaceLabels(map, labels, fbFixes, fbLabelsOn);
        });
      }

      if (hub) {
        L.polyline([pos, hub], dist && dist.src === 'validée'
          ? { color: '#1F9D6E', weight: 3, opacity: 0.8 }
          : { color: '#1d6fa5', weight: 2, dashArray: '7 6', opacity: 0.7 }).addTo(map);
      }
    });

    /* Les villages a fort potentiel gardent leur nom en cas de collision. */
    labels.sort(function (a, b) { return b.poids - a.poids; });

    /* Reperes structurants : leurs etiquettes sont prioritaires. */
    var fbFixes = [];
    map.eachLayer(function (ly) {
      var tip = ly.getTooltip && ly.getTooltip();
      var el = tip && tip.getElement();
      if (!el) return;
      /* Usine et hubs sont des reperes : toujours affiches. La base de
         Bouake reste utile mais cede la place a un hub si elle le touche. */
      if (el.classList.contains('fb-usine-label') || el.classList.contains('fb-hub-label')) fbFixes.push(el);
      else if (el.classList.contains('fb-base-label')) labels.unshift({ marker: ly, poids: Infinity });
    });

    var fbLabelsOn = true;
    var ctl = L.control({ position: 'topright' });
    ctl.onAdd = function () {
      var box = L.DomUtil.create('div', 'fb-labels-ctl');
      box.innerHTML = '<label><input type="checkbox" checked> Noms des villages</label>';
      L.DomEvent.disableClickPropagation(box);
      L.DomEvent.disableScrollPropagation(box);
      box.querySelector('input').addEventListener('change', function (ev) {
        fbLabelsOn = !!ev.target.checked;
        fbPlaceLabels(map, labels, fbFixes, fbLabelsOn);
      });
      return box;
    };
    ctl.addTo(map);

    map.on('zoomend moveend resize', function () { fbPlaceLabels(map, labels, fbFixes, fbLabelsOn); });
    fbPlaceLabels(map, labels, fbFixes, fbLabelsOn);
    /* Les tooltips ne sont mesurables qu'une fois peints. */
    setTimeout(function () { fbPlaceLabels(map, labels, fbFixes, fbLabelsOn); }, 0);
  } catch (e) { console.warn('[FB carte]', e.message); }
}

/* Cluster Passport */
function renderClusterPassport(label) {
  paint(head(label, 'Cluster Passport', '<a class="btn secondary" href="#hubs">← Hubs & Cartographie</a>') + skeletonPage(6));
  return Promise.all([base(), hubsData(), bagsData().catch(function () { return null; })]).then(function (rs) {
    var c = rs[0], hd = rs[1], bg = rs[2];
    var d = derive(c);
    var k = normName(label);
    var cl = c.clusters.filter(function (x) { return normName(x.label) === k || normName(x.code) === k; })[0] || { label: label };
    var vs = c.villages.filter(function (v) { return normName(v.cluster || '') === k; });
    var rts = c.rts.filter(function (r) { return normName(r.cluster || '') === k; });
    var pot = 0, sec = 0, buy = 0;
    vs.forEach(function (v) {
      var s3 = (v.data && v.data.s3) || {};
      pot += n(s3.potentielMT); sec += n(s3.potentielSecuriseMT); buy += d.byVillageBuy[v.id] || 0;
    });
    var farmers = vs.reduce(function (t, v) { return t + (d.farmersByVillage[v.id] || 0); }, 0);
    var hub = hd.hubs.filter(function (h) { return normName(h.nom) === k; })[0] || {};
    var stock = bg && bg.clusterStock.filter(function (s) { return normName(s.cluster) === k; })[0];

    paint(head(cl.label + ' · ' + (cl.zone_code || '—'), 'Cluster Passport · villages, RT, potentiel, achats, sacs et logistique.',
      '<a class="btn secondary" href="#hubs">← Hubs & Cartographie</a>') +
      kpis([
        ['Villages', String(vs.length), vs.filter(function (v) { return v.statut === 'Approuvé BM'; }).length + ' approuvé(s)'],
        ['RT', String(rts.length), rts.filter(function (r) { return r.statut === 'Confirmé'; }).length + ' confirmé(s)'],
        ['Producteurs', String(farmers), 'recensés'],
        ['Potentiel', num(pot, 1) + ' MT', 'sécurisé : ' + num(sec, 1) + ' MT'],
        ['Acheté', mt(buy), 'campagne'],
        ['Distance usine', hub.distance_usine_routiere ? num(hub.distance_usine_routiere, 1) + ' km' : (hub.distance_usine_gps ? num(hub.distance_usine_gps, 1) + ' km (GPS)' : '—'), esc(hub.statut || '—')],
        ['Sacs au cluster', stock ? num(n(stock.stock_cluster_vide) + n(stock.stock_cluster_plein)) : '—', stock ? num(stock.stock_chez_rt) + ' chez les RT' : 'sacherie'],
        ['Alertes', String(vs.filter(function (v) { return !(d.rtByVillage[v.id] || []).length; }).length), 'villages sans RT']
      ]) +
      '<section class="card"><div class="card-head"><div><h2>Villages du cluster</h2></div></div>' +
      table(['Village', 'Statut', 'RT', 'Producteurs', 'Potentiel', 'Acheté', 'Route'],
        vs.map(function (v) {
          var s3 = (v.data && v.data.s3) || {}, s5 = (v.data && v.data.s5) || {};
          return '<tr><td><b>' + esc(v.village) + '</b></td><td>' + badge(v.statut) + '</td>' +
            '<td>' + (d.rtByVillage[v.id] || []).map(function (r) { return esc(r.nom); }).join(', ') + '</td>' +
            '<td>' + (d.farmersByVillage[v.id] || 0) + '</td>' +
            '<td>' + (s3.potentielMT != null ? num(s3.potentielMT, 1) + ' MT' : '—') + '</td>' +
            '<td>' + mt(d.byVillageBuy[v.id] || 0) + '</td>' +
            '<td>' + esc(s5.typeAcces || '—') + '</td></tr>';
        })) + '</section>');
  });
}

/* ---------------------------------------------------------------- Sacherie AFLP */

/* ------------------------------------------------------- Sacherie AFLP (P0) */
/* Un seul registre canonique (rcn_jute_movements) via le circuit central :
   demande ops_bag_requests → revue → consolidation → approbation BM →
   sorties multi-release ops_release_bags → confirmation de réception.
   Les contrôles patrimoniaux (pertes, inventaires, états) passent par les
   RPC sacherie_ct_* existants. La base reste l'arbitre de chaque action. */

var BAG_CAMPAGNE = campCode(); /* campagne active (contexte partagé), plus de « 2027 » en dur */
var BUCKET_SACHERIE = 'rcn-jute-proofs';
var BAG_ROLES = {
  /* Valeurs CANONIQUES de profils.role uniquement (profils_role_check).
     Les anciennes valeurs 'Warehouse Keeper', 'Assistant Unit Head' et
     'Administrateur' n'existent pas en base : retirees du miroir. */
  demander: ['Unit Head', 'Branch Manager', 'General Manager',
    'Procurement Officer', 'Field Buying Operations Officer', 'Zonal Head'],
  revoir: ['Zonal Head', 'Branch Manager'],
  consolider: ['Field Buying Operations Officer', 'Branch Manager'],
  approuver: ['Branch Manager'],
  liberer: ['Warehouse Manager', 'Storekeeper', 'Procurement Officer', 'Branch Manager'],
  recevoir: ['Unit Head', 'Field Buying Operations Officer', 'Branch Manager'],
  cloturer: ['General Manager', 'Branch Manager', 'Procurement Officer',
    'Field Buying Operations Officer', 'Zonal Head'],
  bm: ['Branch Manager'],
  gm: ['General Manager', 'Branch Manager'],
  /* Gestes physiques sur emplacement (inventaire, etat, perte) : le serveur
     (sacherie_ct_assert_location_access) borne ensuite au cluster du compte. */
  physique: ['Branch Manager', 'Unit Head', 'Storekeeper']
};
/* Garde d'ouverture des formulaires Sacherie. Avant : guardTerrain(), qui
   reserve la saisie aux roles du REFERENTIEL terrain (ROLES_TERRAIN) et
   excluait donc le Unit Head et le magasinier de leurs propres gestes. */
function guardBag(host, roles, action) {
  if (bagRole(roles)) return true;
  host.innerHTML = '<div class="notice danger"><b>Action non autorisée.</b> Votre rôle (' +
    esc(profile.role || 'non identifié') + ') ne permet pas de ' + esc(action) + '.</div>' +
    '<div class="ops-actions"><button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Fermer</button></div>';
  return false;
}
/* Miroir client des rôles ; le serveur (RLS + triggers + RPC) reste l'arbitre. */
function bagRole(list) { return list.indexOf(profile.role) >= 0; }

function bagLoc(b, scope, key) {
  var k = normName(key || '');
  return (b.locations || []).filter(function (l) {
    if (!l.actif || l.scope_type !== scope) return false;
    if (scope === 'RT') return String(l.rt_id) === String(key);
    return normName(l.cluster || '') === k;
  })[0] || null;
}
function bagReqById(b, id) {
  return (b.requests || []).filter(function (r) { return String(r.id) === String(id); })[0] || null;
}
function bagEnv(b) {
  var open = b.envelopes.filter(function (e) {
    return String(e.campaign) === BAG_CAMPAGNE && /APPROV|ACTIVE|OPEN/i.test(String(e.status || ''));
  });
  return open[0] || b.envelopes.filter(function (e) { return String(e.campaign) === BAG_CAMPAGNE; })[0] || null;
}
function bagProofUpload(file, msg) {
  /* Preuve dans le bucket privé jute existant, chemin (uid)/… ; URL signée à la lecture. */
  if (!file) return Promise.resolve(null);
  if (msg) msg.textContent = 'Compression et envoi de la preuve…';
  return Promise.all([client(), compressImage(file, 1600, 0.85)]).then(function (rs) {
    var cl = rs[0], blob = rs[1];
    return cl.auth.getSession().then(function (s) {
      var uidv = s.data && s.data.session && s.data.session.user && s.data.session.user.id;
      if (!uidv) throw new Error('Session requise pour joindre une preuve.');
      var path = uidv + '/sacherie-' + Date.now() + '.jpg';
      return cl.storage.from(BUCKET_SACHERIE).upload(path, blob, { contentType: 'image/jpeg', upsert: false })
        .then(function (u) { if (u.error) throw new Error(u.error.message); return path; });
    });
  });
}
function bagStatusFr(s) {
  var m = { REQUESTED: 'Demandée', REVIEWED: 'Revue', CONSOLIDATED: 'Consolidée',
    BM_APPROVED: 'Approuvée BM', GM_APPROVED: 'Approuvée GM', PARTIALLY_RELEASED: 'Sortie partielle',
    FULLY_RELEASED: 'Sortie totale', REJECTED: 'Rejetée', CANCELLED: 'Annulée', EXPIRED: 'Expirée' };
  return m[s] || s || '—';
}

/* ============================================================================
   SACHERIE AFLP — JUTE BAG CONTROL TOWER
   ----------------------------------------------------------------------------
   Un seul routeur, cinq ecrans, aucun moteur metier duplique. Les tables, vues
   et RPC restent celles du backend existant : rcn_jute_movements reste le
   registre physique canonique, ops_bag_requests le workflow, les vues
   sacherie_ct_* les agregats. Ce fichier ne fait que reorganiser l'acces.

   Logique UX : Resume -> Alerte -> Drill-down -> Transaction.
   ========================================================================== */

var BAG_TABS = [
  ['overview', 'Cockpit',              '#bags/overview'],
  ['flows',    'Flux',                 '#bags/flows'],
  ['rt',       'Comptes RT',           '#bags/rt'],
  ['stock',    'Stocks & Mouvements',  '#bags/stock'],
  ['control',  'Contrôle',             '#bags/control']
];
/* Aucune ancienne URL ne doit casser : elles sont redirigees, pas supprimees. */
var BAG_ALIAS = {
  '': 'overview', 'pilotage': 'overview', 'overview': 'overview',
  'requests': 'flows', 'flows': 'flows',
  'rt': 'rt',
  'network': 'stock', 'transfers': 'stock', 'history': 'stock', 'stock': 'stock',
  'closure': 'control', 'control': 'control'
};

function bagNav(active) {
  return '<div class="ops-passport-tabs ops-sacherie-tabs">' + BAG_TABS.map(function (t) {
    return '<a class="' + (active === t[0] ? 'active' : '') + '" href="' + t[2] + '">' + esc(t[1]) + '</a>';
  }).join('') + '</div>';
}

/* Barre de recherche + filtres globaux. Quatre filtres seulement : le reste
   releve des filtres avances de chaque ecran. */
function bagBar(active, q0) {
  return '<div class="ops-sacherie-bar">' +
    '<input id="bagSearch" class="ops-sacherie-search" type="search" autocomplete="off" ' +
    'placeholder="Rechercher RT, référence, cluster, emplacement, mouvement…" value="' + esc(q0 || '') + '">' +
    '<div class="ops-sacherie-filters" id="bagFilters">' +
    '<span class="ops-chip">Campagne ' + esc(BAG_CAMPAGNE) + '</span>' +
    '<select id="bagFZone" class="ops-mini-select"><option value="">Toutes zones</option></select>' +
    '<select id="bagFCluster" class="ops-mini-select"><option value="">Tous clusters</option></select>' +
    '<select id="bagFLoc" class="ops-mini-select"><option value="">Tous emplacements</option></select>' +
    '</div></div>' +
    '<div id="bagSearchOut" class="ops-sacherie-results" hidden></div>';
}

function bagShell(active, sousTitre, actions, corps, q0) {
  paint(head('Sacherie AFLP', sousTitre, actions) + createHost() +
    '<div class="ops-sacherie">' + bagNav(active) + bagBar(active, q0) + corps + '</div>');
}

/* ---- Calculs de stock ---------------------------------------------------- */

/* Etat physiquement utilisable : la valeur canonique du backend est
   UTILISABLE (rcn_jute_v_stock.state). On ne suppose jamais VIDE = UTILISABLE :
   « vide » est une situation de remplissage, pas un etat de sante du sac. */
var BAG_ETAT_UTILISABLE = 'UTILISABLE';

function bagUsableByLocation(b) {
  var m = {};
  (b.stockParLieu || []).forEach(function (r) {
    if (String(r.state || '').toUpperCase() !== BAG_ETAT_UTILISABLE) return;
    m[r.location_code] = n(m[r.location_code]) + n(r.qty);
  });
  return m;
}
/* Reserve = approuve encore valide et pas encore physiquement sorti.
   L'approbation ne bouge aucun stock : elle immobilise une quantite. */
function bagReservedByLocation(b) {
  var m = {}, total = 0, maintenant = Date.now();
  (b.ouvertes || []).forEach(function (r) {
    if (r.expires_at && new Date(r.expires_at).getTime() < maintenant) return;
    var reste = n(r.approved_qty) - n(r.released_qty);
    if (reste <= 0) return;
    total += reste;
    var code = r.source_location_code || '__SANS_EMPLACEMENT__';
    m[code] = n(m[code]) + reste;
  });
  return { parLieu: m, total: total };
}
function bagAvailability(b) {
  var usable = bagUsableByLocation(b), res = bagReservedByLocation(b);
  var totalUsable = 0, dispo = 0, lieux = {};
  Object.keys(usable).forEach(function (code) {
    totalUsable += usable[code];
    var d = Math.max(0, usable[code] - n(res.parLieu[code]));
    lieux[code] = { usable: usable[code], reserve: n(res.parLieu[code]), dispo: d };
    dispo += d;
  });
  /* Une reservation attachee a un emplacement sans stock utilisable reste
     comptee dans le reserve global : elle ne doit pas disparaitre du bilan. */
  Object.keys(res.parLieu).forEach(function (code) {
    if (lieux[code]) return;
    lieux[code] = { usable: 0, reserve: res.parLieu[code], dispo: 0 };
  });
  return { lieux: lieux, totalUsable: totalUsable, totalReserve: res.total, totalDispo: dispo };
}

/* ---- Exceptions : le coeur du pilotage par exception --------------------- */
function bagExceptions(b) {
  var out = [];
  var ecarts = (b.requests || []).filter(function (r) {
    return n(r.released_qty) > 0 && n(r.received_qty) < n(r.released_qty) && /RELEASED/i.test(String(r.status || ''));
  });
  var aDecider = (b.requests || []).filter(function (r) { return String(r.status || '') === 'CONSOLIDATED'; });
  var aRevoir = (b.requests || []).filter(function (r) { return /^(REQUESTED|REVIEWED)$/.test(String(r.status || '')); });
  var pertes = (b.pertes || []).filter(function (x) { return x.statut === 'SOUMIS'; });
  var holds = (b.inventaires || []).filter(function (x) { return x.reconciliation_status === 'HOLD'; });
  var transits = (b.transferts || []).filter(function (x) { return /EXPED|TRANSIT|PART/i.test(String(x.statut || '')); });
  var abimes = (b.clusterStock || []).reduce(function (t, x) { return t + n(x.dechires) + n(x.a_reparer); }, 0);

  if (ecarts.length) out.push(['danger', ecarts.length + ' écart(s) de réception', '#bags/flows?f=ecart']);
  if (aDecider.length) out.push(['warn', aDecider.length + ' demande(s) attendent une décision BM', '#bags/flows?f=approuver']);
  if (pertes.length) out.push(['danger', pertes.length + ' perte(s) attendent une décision', '#bags/control']);
  if (holds.length) out.push(['danger', holds.length + ' inventaire(s) en HOLD', '#bags/control']);
  /* Periodicite : un emplacement compte il y a six mois n'est pas « inventorie ». */
  var dus = b.inventairesDus || [];
  var enRetard = dus.filter(function (x) { return x.statut === 'EN_RETARD'; });
  var aFaire = dus.filter(function (x) { return x.statut === 'A_FAIRE'; });
  var jamais = dus.filter(function (x) { return x.statut === 'JAMAIS_INVENTORIE'; });
  if (enRetard.length) out.push(['danger', enRetard.length + ' inventaire(s) en retard', '#bags/control']);
  if (jamais.length) out.push(['warn', jamais.length + ' emplacement(s) jamais inventorié(s)', '#bags/control']);
  if (aFaire.length) out.push(['warn', aFaire.length + ' inventaire(s) à faire', '#bags/control']);
  if (transits.length) out.push(['info', transits.length + ' transfert(s) attendent une réception', '#bags/stock']);
  if (aRevoir.length) out.push(['warn', aRevoir.length + ' demande(s) en revue / consolidation', '#bags/flows']);
  if (abimes) out.push(['warn', num(abimes) + ' sac(s) abîmés ou à réparer', '#bags/control']);
  return out;
}
function bagAlertRows(list) {
  if (!list.length) return '<div class="ops-empty ops-empty-ok">Rien à traiter. Aucun écart, aucune décision en attente.</div>';
  return '<div class="ops-alert-list">' + list.map(function (x) {
    return '<a class="ops-alert-row ' + x[0] + '" href="' + x[2] + '"><span class="ops-dot ' +
      (x[0] === 'danger' ? 'danger' : x[0] === 'warn' ? 'warn' : 'info') + '"></span>' +
      '<b>' + esc(x[1]) + '</b><em>Voir</em></a>';
  }).join('') + '</div>';
}

/* ---- Routeur unique de la sacherie --------------------------------------- */
function renderBags(sub, id) {
  var cle = BAG_ALIAS[String(sub || '')] || null;
  /* Routes de detail : #bags/flow/{id}, #bags/rt/{id}, #bags/location/{id} */
  if (sub === 'flow' && id) return renderBagFlowDetail(id);
  if (sub === 'rt' && id) return renderBagRtAccount(id);
  if (sub === 'location' && id) return renderBagStock('positions', id);
  if (sub === 'movement' && id) return renderBagStock('journal', null, id);
  if (!cle) cle = 'overview';
  if (cle === 'overview') return renderBagOverview();
  if (cle === 'flows') return renderBagFlows();
  if (cle === 'rt') return renderBagRtList();
  if (cle === 'control') return renderBagControl();
  /* #bags/network, #bags/transfers, #bags/history gardent leur sous-vue. */
  var vue = sub === 'transfers' ? 'transferts' : sub === 'history' ? 'journal' : sub === 'network' ? 'reseau' : 'positions';
  return renderBagStock(vue);
}

function bagCta() {
  return '<button class="btn primary ops-cta-create" id="newBagReqBtn" type="button" onclick="ANAGROCI_FB.openBagRequest()">+ Nouvelle demande</button>';
}
function bagLoading(active, sousTitre) {
  paint(head('Sacherie AFLP', sousTitre, bagCta()) + createHost() + bagNav(active) + skeletonPage(6));
}

/* ---- ECRAN 1 : COCKPIT --------------------------------------------------- */
function renderBagOverview() {
  bagLoading('overview', 'Où sont les sacs, combien sont disponibles, que faut-il traiter ?');
  return Promise.all([base(), bagsData(), loadProfile()]).then(function (rs) {
    var c = rs[0], b = rs[1];
    var g = b.global || {};
    var av = bagAvailability(b);
    var mesure = (b.stockParLieu || []).length > 0;
    var withRt = (b.rtStock || []).reduce(function (t, s) { return t + n(s.total_sous_responsabilite); }, 0);
    var abimes = n(g.dechires) + n(g.a_reparer);
    var ex = bagExceptions(b);
    var anomalies = ex.filter(function (x) { return x[0] !== 'info'; }).length;
    var env = bagEnv(b) || {};

    /* Preparation campagne : un bandeau compact, jamais un grand tableau. */
    var clustersRef = c.clusters.map(function (x) { return x.label; });
    var manque = [];
    if (!(env.approved_qty > 0)) manque.push('enveloppe campagne');
    var allocOk = clustersRef.filter(function (l) {
      return b.allocations.some(function (a) { return normName(a.cluster) === normName(l); });
    }).length;
    if (allocOk < clustersRef.length) manque.push('allocations clusters (' + allocOk + '/' + clustersRef.length + ')');
    var locOk = clustersRef.filter(function (l) { return !!bagLoc(b, 'CLUSTER', l); }).length;
    if (locOk < clustersRef.length) manque.push('emplacements clusters (' + locOk + '/' + clustersRef.length + ')');

    var initNotice = manque.length
      ? '<div class="notice warn ops-inline-notice"><b>Préparation campagne incomplète :</b>&nbsp; ' +
        manque.length + ' élément(s) à configurer — ' + esc(manque.join(', ')) +
        (bagRole(BAG_ROLES.gm) ? '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.openBagEnvelope()">Examiner</button>' : '') +
        '</div>' : '';

    var corps = bagsPannesNotice(b) + initNotice +
      kpis([
        ['Parc total', g.total != null ? num(g.total) : '—', 'patrimoine ANAGROCI', '', '#bags/stock'],
        /* Une source muette n'est pas un stock nul : sans aucune ligne de stock
           par emplacement on affiche « — » plutôt qu'un zéro trompeur. */
        ['Stock utilisable', mesure ? num(av.totalUsable) : '—', mesure ? 'état ' + BAG_ETAT_UTILISABLE : 'stock par emplacement indisponible', mesure ? '' : 'warn', '#bags/stock'],
        ['Réservé', num(av.totalReserve), 'approuvé non sorti', av.totalReserve ? 'warn' : '', '#bags/flows'],
        ['Disponible', mesure ? num(av.totalDispo) : '—', mesure ? 'somme par emplacement' : 'calcul impossible sans les emplacements', mesure ? '' : 'warn', '#bags/stock'],
        ['Chez les RT', num(withRt), (b.rtStock || []).length + ' RT', '', '#bags/rt'],
        ['À contrôler', num(abimes) + ' sacs', anomalies + ' anomalie(s)', anomalies ? 'danger' : '', '#bags/control']
      ]) +
      '<section class="card"><div class="card-head"><div><h2>À traiter</h2>' +
      '<p>Pilotage par exception : ce qui est normal ne s’affiche pas.</p></div></div>' +
      bagAlertRows(ex) + '</section>' +
      '<div class="grid-2">' +
      '<section class="card"><div class="card-head"><div><h2>État physique</h2>' +
      '<p>Santé du sac, indépendante de sa localisation.</p></div></div>' +
      table(['État', 'Sacs'], [
        '<tr><td>Utilisable</td><td><b>' + num(av.totalUsable) + '</b></td></tr>',
        '<tr><td>Endommagé / déchiré</td><td>' + num(g.dechires) + '</td></tr>',
        '<tr><td>À réparer</td><td>' + num(g.a_reparer) + '</td></tr>',
        '<tr><td>Réparé</td><td>' + num(g.repares) + '</td></tr>',
        '<tr><td>Réforme / rebut</td><td>' + num(g.rebut) + '</td></tr>'
      ]) + '</section>' +
      '<section class="card"><div class="card-head"><div><h2>Position réseau</h2>' +
      '<p>Où se trouve le sac. « Chez RT » est une position, jamais un état.</p></div></div>' +
      table(['Position', 'Sacs'], [
        '<tr><td>Entrepôts et clusters</td><td>' + num((b.clusterStock || []).reduce(function (t, x) { return t + n(x.stock_cluster_vide) + n(x.stock_cluster_plein); }, 0)) + '</td></tr>',
        '<tr><td>Chez les RT</td><td><b>' + num(withRt) + '</b></td></tr>',
        '<tr><td>Chez les producteurs</td><td>' + num((b.clusterStock || []).reduce(function (t, x) { return t + n(x.stock_chez_producteur); }, 0)) + '</td></tr>',
        '<tr><td>En transit</td><td>' + num(g.transit) + '</td></tr>'
      ]) + '</section></div>' +
      '<section class="card"><div class="card-head"><div><h2>Situation par cluster</h2>' +
      '<p>Cliquez un cluster pour ouvrir son détail.</p></div></div>' +
      table(['Cluster', 'Disponible', 'Chez RT', 'Transit', 'Écart', 'Statut'],
        (b.clusterStock || []).map(function (x) {
          var code = (bagLoc(b, 'CLUSTER', x.cluster) || {}).code;
          var d = code && av.lieux[code] ? av.lieux[code].dispo : n(x.stock_cluster_vide);
          var ec = (b.inventaires || []).filter(function (i) { return code && i.location_code === code; })
            .reduce(function (t, i) { return t + (n(i.counted_qty) - n(i.theoretical_qty)); }, 0);
          var ton = ec < 0 ? 'danger' : ec > 0 ? 'warn' : 'ok';
          return '<tr class="ops-click" onclick="location.hash=\'#bags/location/' + encodeURIComponent(code || x.cluster) + '\'">' +
            '<td><b>' + esc(x.cluster) + '</b></td><td>' + num(d) + '</td>' +
            '<td>' + num(x.stock_chez_rt) + '</td><td>' + num(x.transit) + '</td>' +
            '<td>' + (ec ? (ec > 0 ? '+' : '') + num(ec) : '0') + '</td>' +
            '<td><span class="ops-dot ' + ton + '"></span></td></tr>';
        })) + '</section>';

    bagShell('overview', 'Où sont les sacs, combien sont disponibles, que faut-il traiter ?', bagCta(), corps);
    bagWireBar(c, b);
  });
}

/* ---- ECRAN 2 : FLUX ------------------------------------------------------ */
var BAG_FLOW_FILTERS = [
  ['', 'Tous'], ['approuver', 'À approuver'], ['sortir', 'À sortir'],
  ['transit', 'En transit'], ['recevoir', 'À recevoir'], ['ecart', 'Avec écart'], ['clos', 'Clôturés']
];
function bagFlowMatch(r, f) {
  var s = String(r.status || '');
  if (!f) return true;
  if (f === 'approuver') return /^(REQUESTED|REVIEWED|CONSOLIDATED)$/.test(s);
  if (f === 'sortir') return /^(GM_APPROVED|BM_APPROVED|READY_FOR_RELEASE|PARTIALLY_RELEASED)$/.test(s);
  if (f === 'transit') return /RELEASED/.test(s) && n(r.received_qty) === 0 && n(r.released_qty) > 0;
  if (f === 'recevoir') return /RELEASED/.test(s) && n(r.received_qty) < n(r.released_qty);
  if (f === 'ecart') return n(r.released_qty) > 0 && n(r.received_qty) < n(r.released_qty);
  if (f === 'clos') return /^(RECEIVED|CLOSED|REJECTED|CANCELLED|EXPIRED)$/.test(s);
  return true;
}
function bagEtapeFr(r) {
  var s = String(r.status || '');
  if (/^(REQUESTED)$/.test(s)) return 'Revue';
  if (/^(REVIEWED)$/.test(s)) return 'Consolidation';
  if (/^(CONSOLIDATED)$/.test(s)) return 'Décision BM';
  if (/^(GM_APPROVED|BM_APPROVED|READY_FOR_RELEASE)$/.test(s)) return 'Sortie';
  if (s === 'PARTIALLY_RELEASED') return 'Sortie partielle';
  if (s === 'FULLY_RELEASED') return 'Réception';
  return bagStatusFr(s);
}
function renderBagFlows(filtre) {
  bagLoading('flows', 'Où en est chaque dossier de sacherie ?');
  var f = filtre != null ? filtre : (location.hash.split('?f=')[1] || '');
  return Promise.all([base(), bagsData(), loadProfile()]).then(function (rs) {
    var c = rs[0], b = rs[1];
    var liste = (b.requests || []).filter(function (r) { return bagFlowMatch(r, f); });
    var chips = '<div class="ops-filter-chips">' + BAG_FLOW_FILTERS.map(function (x) {
      return '<a class="' + (f === x[0] ? 'active' : '') + '" href="#bags/flows' + (x[0] ? '?f=' + x[0] : '') + '">' + esc(x[1]) + '</a>';
    }).join('') + '</div>';

    var corps = bagsPannesNotice(b) +
      '<div class="notice info"><b>Règle :</b>&nbsp; l’approbation n’est pas la sortie physique. Elle réserve une quantité ; ' +
      'seul un mouvement confirmé modifie le registre canonique. Une approbation de 2 000 sacs peut se libérer ' +
      'en plusieurs sorties (700 + 500 + 800) sans se clôturer après la première.</div>' +
      '<section class="card"><div class="card-head"><div><h2>Dossiers sacherie</h2>' +
      '<p>' + liste.length + ' dossier(s) sur ' + (b.requests || []).length + ' chargé(s).</p></p></div></div>' + chips +
      table(['Référence', 'RT', 'Demandé', 'Approuvé', 'Sorti', 'Reçu', 'Écart', 'Étape', 'Action'],
        liste.map(function (r) {
          var ecart = n(r.released_qty) - n(r.received_qty);
          /* Une demande heritee dont les codes de location ne sont pas des codes
             AFLP ne peut pas se liberer : on le dit sur la ligne, pas dans un log. */
          var locBad = r.source_location_code && !/^AFLP-/.test(String(r.source_location_code));
          return '<tr><td class="mono">' + esc(r.request_code || r.id) +
            (locBad ? '<br><span class="badge danger">codes location invalides — recréer</span>' : '') + '</td>' +
            '<td>' + esc((c.rm[r.rt_id] || {}).nom || r.rt_id || '—') + '<br><span class="muted">' + esc(r.cluster || '') + '</span></td>' +
            '<td>' + num(r.requested_qty) + '</td><td>' + num(r.approved_qty) + '</td>' +
            '<td>' + num(r.released_qty) + '</td><td>' + num(r.received_qty) + '</td>' +
            '<td>' + (n(r.released_qty) > 0 && ecart > 0 ? '<span class="badge danger">−' + num(ecart) + '</span>' : (n(r.released_qty) > 0 ? '0' : '—')) + '</td>' +
            '<td>' + badge(bagEtapeFr(r)) + '</td>' +
            '<td><a class="btn secondary" href="#bags/flow/' + encodeURIComponent(r.id) + '">Examiner</a></td></tr>';
        })) + '</section>';
    bagShell('flows', 'Où en est chaque dossier de sacherie ?', bagCta(), corps);
    bagWireBar(c, b);
  });
}

function renderBagFlowDetail(id) {
  bagLoading('flows', 'Dossier sacherie');
  return Promise.all([base(), bagsData(), loadProfile()]).then(function (rs) {
    var c = rs[0], b = rs[1];
    var r = bagReqById(b, id) || (b.ouvertes || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!r) {
      bagShell('flows', 'Dossier sacherie', '', '<div class="ops-empty">Dossier introuvable parmi les dossiers chargés.</div>' +
        '<div class="ops-actions"><a class="btn secondary" href="#bags/flows">← Flux</a></div>');
      return;
    }
    var etapes = [
      ['Demande', true],
      ['Revue', /REVIEWED|CONSOLIDATED|APPROVED|RELEASED|RECEIVED|CLOSED/i.test(String(r.status))],
      ['Approbation', /APPROVED|RELEASED|RECEIVED|CLOSED/i.test(String(r.status))],
      ['Sortie', n(r.released_qty) > 0],
      ['Reception', n(r.received_qty) > 0 && n(r.received_qty) >= n(r.released_qty)],
      ['Cloture', /CLOSED|RECEIVED/i.test(String(r.status))]
    ];
    var timeline = '<div class="ops-timeline">' + etapes.map(function (e, i) {
      var precedentOk = i === 0 || etapes[i - 1][1];
      var etat = e[1] ? 'ok' : (precedentOk ? 'now' : '');
      return '<span class="ops-timeline-step ' + etat + '"><b>' + (e[1] ? '✓' : (precedentOk ? '!' : '·')) + '</b>' + esc(e[0]) + '</span>';
    }).join('') + '</div>';
    var ecart = n(r.released_qty) - n(r.received_qty);
    var sorties = (b.releases || []).filter(function (x) { return String(x.request_id) === String(r.id); });

    var corps = '<div class="ops-actions"><a class="btn secondary" href="#bags/flows">← Flux</a></div>' +
      '<section class="card"><div class="card-head"><div><h2>' + esc(r.request_code || r.id) + '</h2>' +
      '<p>' + esc((c.rm[r.rt_id] || {}).nom || r.rt_id || '—') + ' · ' + esc(r.cluster || '—') + '</p></div>' +
      '<div class="ops-route-actions">' + bagFlowActions(r) + '</div></div>' + timeline +
      table(['Demandé', 'Approuvé', 'Sorti', 'Reçu', 'Écart'], ['<tr><td>' + num(r.requested_qty) + '</td><td>' + num(r.approved_qty) +
        '</td><td>' + num(r.released_qty) + '</td><td>' + num(r.received_qty) + '</td><td>' +
        (ecart > 0 ? '<span class="badge danger">−' + num(ecart) + '</span>' : '0') + '</td></tr>']) + '</section>' +
      '<section class="card"><div class="card-head"><div><h2>Sorties physiques</h2>' +
      '<p>Chaque sortie est un mouvement du registre canonique.</p></div></div>' +
      table(['Date', 'Qté', 'Trajet', 'Preuve'], sorties.map(function (x) {
        return '<tr><td>' + date(x.released_at) + '</td><td>' + num(x.qty) + '</td>' +
          '<td class="mono">' + esc(x.source_location_code || '—') + ' → ' + esc(x.destination_location_code || '—') + '</td>' +
          '<td>' + (x.proof_url ? '<a href="#bags" class="ops-link" onclick="ANAGROCI_FB.openBagProof(\'' + esc(x.proof_url) + '\');return false;"><b>voir</b></a>' : '—') + '</td></tr>';
      })) + '</section>';
    bagShell('flows', 'Dossier sacherie', '', corps);
    bagWireBar(c, b);
  });
}
function bagFlowActions(r) {
  var s = String(r.status || ''), btns = [];
  var expire = r.expires_at && new Date(r.expires_at) < new Date();
  function btn2(label, fn, primary) {
    btns.push('<button class="btn ' + (primary ? 'primary' : 'secondary') + '" type="button" onclick="ANAGROCI_FB.' + fn + '(\'' + esc(r.id) + '\')">' + label + '</button>');
  }
  if (s === 'REQUESTED' && bagRole(BAG_ROLES.revoir)) btn2('Marquer revue', 'bagReview');
  if (s === 'REVIEWED' && bagRole(BAG_ROLES.consolider)) btn2('Consolider', 'bagConsolidate');
  if (s === 'CONSOLIDATED' && bagRole(BAG_ROLES.approuver)) btn2('Décision BM', 'openBagApprove', true);
  if (/^(BM_APPROVED|GM_APPROVED|PARTIALLY_RELEASED)$/.test(s)) {
    if (expire) { if (bagRole(BAG_ROLES.cloturer)) btn2('Marquer expirée', 'bagMarkExpired'); }
    else if (bagRole(BAG_ROLES.liberer)) btn2('Libérer', 'openBagRelease', true);
  }
  if (/RELEASED/.test(s) && n(r.received_qty) < n(r.released_qty) && bagRole(BAG_ROLES.recevoir)) btn2('Confirmer réception', 'openBagReceipt', true);
  if (/^(REQUESTED|REVIEWED|CONSOLIDATED)$/.test(s) && bagRole(BAG_ROLES.cloturer)) btn2('Rejeter', 'openBagReject');
  return btns.join(' ');
}

/* ---- ECRAN 3 : COMPTES RT ------------------------------------------------ */
function renderBagRtList() {
  bagLoading('rt', 'Qui détient les sacs ANAGROCI et pourquoi ?');
  return Promise.all([base(), bagsData(), loadProfile()]).then(function (rs) {
    var c = rs[0], b = rs[1];
    var corps = bagsPannesNotice(b) +
      '<section class="card"><div class="card-head"><div><h2>Comptes sacherie RT</h2>' +
      '<p>' + (b.rtStock || []).length + ' RT porteurs d’une balance.</p></div></div>' +
      table(['RT', 'Cluster', 'Sous responsabilité', 'Utilisables', 'Abîmés', 'Dernière activité', 'Ancienneté', 'Statut'],
        (b.rtStock || []).map(function (s2) {
          var age = daysSince(s2.derniere_activite);
          var abim = n(s2.dechires) + n(s2.a_reparer);
          var ton = abim ? 'warn' : 'ok';
          return '<tr class="ops-click" onclick="location.hash=\'#bags/rt/' + encodeURIComponent(s2.rt_id) + '\'">' +
            '<td><b>' + esc(s2.rt_nom || s2.rt_id) + '</b></td><td>' + esc(s2.cluster || '—') + '</td>' +
            '<td>' + num(s2.total_sous_responsabilite) + '</td><td>' + num(s2.vides) + '</td>' +
            '<td>' + (abim ? '<span class="badge warn">' + num(abim) + '</span>' : '0') + '</td>' +
            '<td>' + date(s2.derniere_activite) + '</td>' +
            '<td>' + (age == null ? '—' : (age > 30 ? '<span class="badge warn">' + age + ' j</span>' : age + ' j')) + '</td>' +
            '<td><span class="ops-dot ' + ton + '"></span></td></tr>';
        })) + '</section>';
    bagShell('rt', 'Qui détient les sacs ANAGROCI et pourquoi ?', bagCta(), corps);
    bagWireBar(c, b);
  });
}

function renderBagRtAccount(rtId) {
  bagLoading('rt', 'Compte sacherie RT');
  return Promise.all([base(), bagsData(), loadProfile()]).then(function (rs) {
    var c = rs[0], b = rs[1];
    var s2 = (b.rtStock || []).filter(function (x) { return String(x.rt_id) === String(rtId); })[0];
    var rt = c.rm[rtId] || {};
    if (!s2 && !rt.id) {
      bagShell('rt', 'Compte sacherie RT', '', '<div class="ops-empty">RT introuvable.</div>' +
        '<div class="ops-actions"><a class="btn secondary" href="#bags/rt">← Comptes RT</a></div>');
      return;
    }
    s2 = s2 || {};
    var recus = (b.releases || []).filter(function (x) {
      var req = bagReqById(b, x.request_id) || {};
      return String(req.rt_id) === String(rtId);
    });
    var totalRecu = recus.reduce(function (t, x) { return t + n(x.qty); }, 0);
    var theorique = n(s2.total_sous_responsabilite);
    var dossiers = (b.requests || []).filter(function (x) { return String(x.rt_id) === String(rtId); });

    var corps = '<div class="ops-actions"><a class="btn secondary" href="#bags/rt">← Comptes RT</a></div>' +
      '<section class="card"><div class="card-head"><div><h2>' + esc(s2.rt_nom || rt.nom || rtId) + '</h2>' +
      '<p>' + esc(s2.cluster || rt.cluster || '—') + ' · ' + esc(rt.village_nom || '') + '</p></div></div>' +
      table(['Poste', 'Sacs'], [
        '<tr><td>Sorties reçues sur la campagne</td><td>' + num(totalRecu) + '</td></tr>',
        '<tr><td>Utilisables détenus</td><td>' + num(s2.vides) + '</td></tr>',
        '<tr><td>Pleins détenus</td><td>' + num(s2.pleins) + '</td></tr>',
        '<tr><td>Déchirés</td><td>' + num(s2.dechires) + '</td></tr>',
        '<tr><td>À réparer</td><td>' + num(s2.a_reparer) + '</td></tr>',
        '<tr><td><b>Solde théorique (vue serveur)</b></td><td><b>' + num(theorique) + '</b></td></tr>'
      ]) + '</section>' +
      '<section class="card"><div class="card-head"><div><h2>Historique du compte</h2>' +
      '<p>Chaque ligne explique le solde. Aucun solde n’est posé sans mouvement.</p></div></div>' +
      table(['Date', 'Mouvement', 'Origine', 'Destination', 'Entrée', 'Sortie'],
        recus.map(function (x) {
          return '<tr><td>' + date(x.released_at) + '</td><td>Sortie magasin</td>' +
            '<td class="mono">' + esc(x.source_location_code || '—') + '</td>' +
            '<td class="mono">' + esc(x.destination_location_code || '—') + '</td>' +
            '<td>' + num(x.qty) + '</td><td>—</td></tr>';
        })) + '</section>' +
      '<section class="card"><div class="card-head"><div><h2>Dossiers du RT</h2></div></div>' +
      table(['Référence', 'Demandé', 'Approuvé', 'Sorti', 'Reçu', 'Étape'],
        dossiers.map(function (r) {
          return '<tr class="ops-click" onclick="location.hash=\'#bags/flow/' + encodeURIComponent(r.id) + '\'">' +
            '<td class="mono">' + esc(r.request_code || r.id) + '</td><td>' + num(r.requested_qty) + '</td>' +
            '<td>' + num(r.approved_qty) + '</td><td>' + num(r.released_qty) + '</td>' +
            '<td>' + num(r.received_qty) + '</td><td>' + badge(bagEtapeFr(r)) + '</td></tr>';
        })) + '</section>';
    bagShell('rt', 'Compte sacherie RT', '', corps);
    bagWireBar(c, b);
  });
}

/* ---- ECRAN 4 : STOCKS & MOUVEMENTS -------------------------------------- */
var BAG_STOCK_VUES = [['positions', 'Positions'], ['transferts', 'Transferts'], ['journal', 'Journal'], ['reseau', 'Réseau terrain']];
function renderBagStock(vue, lieu) {
  vue = vue || 'positions';
  bagLoading('stock', 'Où sont physiquement les sacs ?');
  /* Les sous-vues heritees du module P1 gardent leur moteur : on ne reecrit
     pas un second systeme de transferts ni un second journal. */
  if (vue !== 'positions' && global.ANAGROCI_SACHERIE_P1) {
    var fn = global.ANAGROCI_SACHERIE_P1[vue === 'transferts' ? 'transfers' : vue === 'journal' ? 'history' : 'network'];
    if (fn) return Promise.resolve(fn()).then(function () { bagDecorate('stock', vue); });
  }
  return Promise.all([base(), bagsData(), loadProfile()]).then(function (rs) {
    var c = rs[0], b = rs[1];
    var av = bagAvailability(b);
    var codes = Object.keys(av.lieux).filter(function (k) { return k !== '__SANS_EMPLACEMENT__'; });
    if (lieu) codes = codes.filter(function (k) { return k === lieu; });
    var locByCode = {};
    (b.locations || []).forEach(function (l) { locByCode[l.code] = l; });

    var corps = bagsPannesNotice(b) + bagStockVues(vue) +
      (lieu ? '<div class="ops-actions"><a class="btn secondary" href="#bags/stock">← Toutes les positions</a></div>' : '') +
      '<section class="card"><div class="card-head"><div><h2>Positions' + (lieu ? ' · ' + esc(lieu) : '') + '</h2>' +
      '<p>Emplacements issus de rcn_jute_locations. Disponible = utilisable − réservé, emplacement par emplacement.</p></div></div>' +
      table(['Emplacement', 'Type', 'Utilisable', 'Réservé', 'Disponible'],
        codes.map(function (code) {
          var x = av.lieux[code], l = locByCode[code] || {};
          return '<tr class="ops-click" onclick="location.hash=\'#bags/location/' + encodeURIComponent(code) + '\'">' +
            '<td class="mono"><b>' + esc(code) + '</b>' + (l.nom ? '<br><span class="muted">' + esc(l.nom) + '</span>' : '') + '</td>' +
            '<td>' + esc(l.scope_type || '—') + '</td><td>' + num(x.usable) + '</td>' +
            '<td>' + (x.reserve ? '<span class="badge warn">' + num(x.reserve) + '</span>' : '0') + '</td>' +
            '<td><b>' + num(x.dispo) + '</b></td></tr>';
        })) + '</section>';
    bagShell('stock', 'Où sont physiquement les sacs ?', bagCta(), corps);
    bagWireBar(c, b);
  });
}
function bagStockVues(actif) {
  return '<div class="ops-filter-chips">' + BAG_STOCK_VUES.map(function (v) {
    var href = v[0] === 'positions' ? '#bags/stock' : v[0] === 'transferts' ? '#bags/transfers' : v[0] === 'journal' ? '#bags/history' : '#bags/network';
    return '<a class="' + (actif === v[0] ? 'active' : '') + '" href="' + href + '">' + esc(v[1]) + '</a>';
  }).join('') + '</div>';
}
/* Les rendus P1 peignent leur propre page : on y re-injecte la navigation
   unique pour qu’il n’existe qu’une seule barre d’onglets dans l’application. */
function bagDecorate(active, vue) {
  var host = document.getElementById('opsRouteView');
  if (!host) return;
  var vieux = host.querySelectorAll('.ops-sacherie-tabs');
  for (var i = 0; i < vieux.length; i++) vieux[i].remove();
  var h = host.querySelector('.ops-route-head');
  if (h) h.insertAdjacentHTML('afterend', bagNav(active) + bagStockVues(vue));
}

/* Etat d'inventaire de chaque emplacement, base sur la DATE du dernier
   comptage. Les seuils derivent de la frequence configuree (table
   rcn_jute_settings) : < f a jour, f a 2f a faire, >= 2f en retard.
   Aucun seuil n'est code ici. */
var BAG_INV_STATUTS = {
  EN_RETARD:         ['EN RETARD', 'danger'],
  JAMAIS_INVENTORIE: ['JAMAIS INVENTORIÉ', 'warn'],
  A_FAIRE:           ['À FAIRE', 'warn'],
  A_JOUR:            ['À JOUR', 'ok']
};
function bagInventaireTable(b, dus, mesure, freq) {
  var entete = '<section class="card"><div class="card-head"><div><h2>Périodicité des inventaires</h2>' +
    '<p>Fréquence appliquée : ' + num(freq) + ' jours. À faire à partir de ' + num(freq) +
    ' jours, en retard à partir de ' + num(freq * 2) + ' jours. Emplacements portant du stock, ' +
    'déjà comptés ou en HOLD.</p></div></div>';
  if (!mesure) {
    return entete + '<div class="notice warn"><b>État d’inventaire indisponible :</b>&nbsp;' +
      'le calcul serveur n’a pas répondu. Ce tableau est vide parce que la lecture a échoué, ' +
      'pas parce que tous les emplacements sont à jour.</div></section>';
  }
  if (!dus.length) {
    return entete + '<div class="ops-empty ops-empty-ok">Aucun emplacement à enjeu : ' +
      'rien à compter aujourd’hui.</div></section>';
  }
  return entete + table(
    ['Localisation', 'Type', 'Dernier inventaire', 'Jours écoulés', 'Fréquence',
     'Prochaine échéance', 'Statut', 'Écart dernier inventaire', 'Action'],
    dus.map(function (x) {
      var st = BAG_INV_STATUTS[x.statut] || [x.statut, 'info'];
      var ec = x.ecart_dernier == null ? '—'
        : (n(x.ecart_dernier) === 0 ? '0'
           : '<span class="badge ' + (x.hold ? 'danger' : 'warn') + '">' +
             (n(x.ecart_dernier) > 0 ? '+' : '') + num(x.ecart_dernier) + '</span>');
      var code = String(x.location_code || '');
      return '<tr class="ops-click" onclick="location.hash=\'#bags/location/' + encodeURIComponent(code) + '\'">' +
        '<td class="mono"><b>' + esc(code) + '</b>' +
          (x.nom ? '<br><span class="muted">' + esc(x.nom) + '</span>' : '') + '</td>' +
        '<td>' + esc(x.scope_type || '—') + '</td>' +
        '<td>' + (x.dernier_inventaire ? date(x.dernier_inventaire) : '<span class="muted">Jamais</span>') + '</td>' +
        '<td>' + (x.jours_ecoules == null ? '—' : num(x.jours_ecoules) + ' j') + '</td>' +
        '<td>' + num(x.frequence_jours) + ' j</td>' +
        '<td>' + (x.prochaine_echeance ? date(x.prochaine_echeance) : '—') + '</td>' +
        '<td><span class="badge ' + st[1] + '">' + esc(st[0]) + '</span>' +
          (x.hold ? ' <span class="badge danger">HOLD</span>' : '') + '</td>' +
        '<td>' + ec + '</td>' +
        '<td><button class="btn secondary" type="button" onclick="event.stopPropagation();' +
          'ANAGROCI_FB.openBagControl(\'inventaire\',\'' + esc(code) + '\')">' +
          (x.statut === 'A_JOUR' ? 'Voir' : 'Inventorier') + '</button></td></tr>';
    })) + '</section>';
}

/* ---- ECRAN 5 : CONTROLE & RECONCILIATION -------------------------------- */
function renderBagControl() {
  bagLoading('control', 'Quelles anomalies doivent être contrôlées, justifiées ou décidées ?');
  return Promise.all([base(), bagsData(), loadProfile()]).then(function (rs) {
    var c = rs[0], b = rs[1];
    var g = b.global || {};
    var holds = (b.inventaires || []).filter(function (x) { return x.reconciliation_status === 'HOLD'; });
    var pertes = (b.pertes || []).filter(function (x) { return x.statut === 'SOUMIS'; });
    var ecarts = (b.requests || []).filter(function (r) {
      return n(r.released_qty) > 0 && n(r.received_qty) < n(r.released_qty);
    });
    /* Periodicite d'inventaire : calculee par le serveur sur la DATE du
       dernier comptage (RPC sacherie_ct_inventaires_dus). L'ancienne
       approximation « nombre de locations moins nombre de lignes
       d'inventaire » comptait 43 emplacements a faire des qu'un seul
       avait ete compte une fois, il y a six mois. */
    var dus = b.inventairesDus || [];
    var mesureInv = !bagPanne(b, 'sacherie_ct_inventaires_dus');
    var enRetard = dus.filter(function (x) { return x.statut === 'EN_RETARD'; });
    var aFaire = dus.filter(function (x) { return x.statut === 'A_FAIRE'; });
    var jamais = dus.filter(function (x) { return x.statut === 'JAMAIS_INVENTORIE'; });
    var duus = enRetard.concat(jamais).concat(aFaire);
    var freq = dus.length ? n(dus[0].frequence_jours) : 7;
    var actions = '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.openBagControl(\'inventaire\')">Inventaire</button>' +
      '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.openBagControl(\'etat\')">Sacs abîmés</button>' +
      '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.openBagControl(\'perte\')">Déclarer une perte</button>';

    var corps = bagsPannesNotice(b) +
      kpis([
        ['Inventaires à faire', mesureInv ? String(duus.length) : '—',
          mesureInv ? (freq + ' j · ' + enRetard.length + ' en retard, ' + jamais.length + ' jamais comptés')
                    : 'source indisponible',
          enRetard.length ? 'danger' : duus.length ? 'warn' : '', '#bags/control'],
        ['Écarts ouverts', String(ecarts.length + holds.length), 'réception et inventaire', (ecarts.length + holds.length) ? 'danger' : ''],
        ['Sacs endommagés', num(n(g.dechires) + n(g.a_reparer)), 'déchirés + à réparer', (n(g.dechires) + n(g.a_reparer)) ? 'warn' : ''],
        ['Pertes à décider', String(pertes.length), 'décision Branch Manager', pertes.length ? 'warn' : '']
      ]) +
      '<section class="card"><div class="card-head"><div><h2>Exceptions prioritaires</h2></div>' +
      '<div class="ops-route-actions">' + actions + '</div></div>' +
      bagAlertRows(bagExceptions(b)) + '</section>' +
      '<div class="notice info"><b>Aucun ajustement silencieux :</b>&nbsp; un inventaire en écart passe en HOLD. ' +
      'Le stock n’est jamais aligné automatiquement sur le comptage.</div>' +
      bagInventaireTable(b, dus, mesureInv, freq) +
      '<div class="grid-2"><section class="card"><div class="card-head"><div><h2>Derniers inventaires</h2></div></div>' +
      table(['Date', 'Emplacement', 'État', 'Théorique', 'Compté', 'Écart', 'Statut'],
        (b.inventaires || []).map(function (i) {
          var d = n(i.counted_qty) - n(i.theoretical_qty);
          return '<tr><td>' + date(i.counted_at) + '</td><td class="mono">' + esc(i.location_code) + '</td>' +
            '<td>' + esc(i.state) + '</td><td>' + num(i.theoretical_qty) + '</td><td>' + num(i.counted_qty) + '</td>' +
            '<td>' + (d ? '<span class="badge ' + (i.reconciliation_status === 'HOLD' ? 'danger' : 'warn') + '">' + (d > 0 ? '+' : '') + num(d) + '</span>' : '0') + '</td>' +
            '<td>' + badge(i.reconciliation_status || '—') + '</td></tr>';
        })) + '</section>' +
      '<section class="card"><div class="card-head"><div><h2>Pertes déclarées</h2>' +
      '<p>Une perte ne diminue le stock qu’après décision du Branch Manager.</p></div></div>' +
      table(['Date', 'Emplacement', 'État', 'Qté', 'Motif', 'Statut', 'Décision'],
        (b.pertes || []).map(function (x) {
          return '<tr><td>' + date(x.submitted_at) + '</td><td class="mono">' + esc(x.location_code) + '</td>' +
            '<td>' + esc(x.state) + '</td><td>' + num(x.qty) + '</td><td>' + esc(x.motif || '—') + '</td>' +
            '<td>' + badge(x.statut) + '</td>' +
            '<td>' + (x.statut === 'SOUMIS' && bagRole(BAG_ROLES.bm)
              ? '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.openBagLossDecision(\'' + esc(x.id) + '\')">Examiner</button>' : '—') + '</td></tr>';
        })) + '</section></div>';
    bagShell('control', 'Quelles anomalies doivent être contrôlées, justifiées ou décidées ?', actions, corps);
    bagWireBar(c, b);
  });
}

/* ---- Recherche universelle et filtres ------------------------------------ */
function bagWireBar(c, b) {
  var zs = document.getElementById('bagFZone'), cs = document.getElementById('bagFCluster'),
      ls = document.getElementById('bagFLoc'), inp = document.getElementById('bagSearch'),
      out = document.getElementById('bagSearchOut');
  if (zs) c.zones.forEach(function (z) { zs.insertAdjacentHTML('beforeend', '<option>' + esc(z.label) + '</option>'); });
  if (cs) c.clusters.forEach(function (x) { cs.insertAdjacentHTML('beforeend', '<option>' + esc(x.label) + '</option>'); });
  if (ls) (b.locations || []).filter(function (l) { return l.actif; })
    .forEach(function (l) { ls.insertAdjacentHTML('beforeend', '<option>' + esc(l.code) + '</option>'); });
  function filtrerTables() {
    var cl = cs ? cs.value : '', lc = ls ? ls.value : '', zn = zs ? zs.value : '';
    var lignes = document.querySelectorAll('.ops-route-view .card table tbody tr, #opsRouteView .card table tbody tr');
    for (var i = 0; i < lignes.length; i++) {
      var t = lignes[i].textContent;
      var ok = (!cl || t.indexOf(cl) >= 0) && (!lc || t.indexOf(lc) >= 0) && (!zn || t.indexOf(zn) >= 0);
      lignes[i].style.display = ok ? '' : 'none';
    }
  }
  [zs, cs, ls].forEach(function (el) { if (el) el.onchange = filtrerTables; });
  if (!inp || !out) return;
  inp.oninput = function () {
    var v = normName(inp.value);
    if (v.length < 2) { out.hidden = true; out.innerHTML = ''; return; }
    var res = [];
    (b.rtStock || []).forEach(function (s2) {
      if (normName((s2.rt_nom || '') + ' ' + (s2.rt_id || '')).indexOf(v) >= 0)
        res.push(['RT', s2.rt_nom || s2.rt_id, (s2.cluster || '') + ' · ' + num(s2.total_sous_responsabilite) + ' sacs', '#bags/rt/' + encodeURIComponent(s2.rt_id)]);
    });
    (b.requests || []).forEach(function (r) {
      if (normName((r.request_code || '') + ' ' + (r.id || '') + ' ' + (r.cluster || '')).indexOf(v) >= 0)
        res.push(['Dossier', r.request_code || r.id, bagEtapeFr(r), '#bags/flow/' + encodeURIComponent(r.id)]);
    });
    (b.locations || []).forEach(function (l) {
      if (normName((l.code || '') + ' ' + (l.nom || '')).indexOf(v) >= 0)
        res.push(['Emplacement', l.code, l.scope_type || '', '#bags/location/' + encodeURIComponent(l.code)]);
    });
    c.clusters.forEach(function (x) {
      if (normName(x.label).indexOf(v) >= 0) res.push(['Cluster', x.label, x.zone_code || '', '#bags/stock']);
    });
    out.hidden = false;
    out.innerHTML = res.length
      ? res.slice(0, 12).map(function (r) {
          return '<a class="ops-sacherie-result" href="' + r[3] + '"><span class="badge info">' + esc(r[0]) + '</span>' +
            '<b>' + esc(r[1]) + '</b><span class="muted">' + esc(r[2]) + '</span></a>';
        }).join('')
      : '<div class="ops-empty">Aucun résultat parmi les données chargées. ' +
        'La recherche des mouvements anciens passe par le Journal.</div>';
  };
}

/* --- Demande RT : contrôles SOP restaurés (plafond serveur 80 kg / +10 %). */
function openBagRequest() {
  var host = formHost();
  host.innerHTML = '<p class="muted">Ouverture du formulaire…</p>';
  Promise.all([base(), bagsData(), cashData(), loadProfile()]).then(function (rs) {
    var c = rs[0], b = rs[1], cash = rs[2];
    if (!guardBag(host, BAG_ROLES.demander, 'créer une demande de sacs')) return;
    /* Idempotence : la clé est fixée à l'ouverture du formulaire — un double
       clic ou un retry après timeout rejoue LA MÊME demande, jamais deux. */
    var clientRequestId = 'bagreq-' + uid();
    var lastCalc = null;
    var clusterOpts = selOptions(c.clusters.map(function (x) { return [x.label, x.label]; }), '');
    host.innerHTML = '<div class="card-head"><div><h2>Nouvelle demande de sacs RT</h2>' +
      '<p>Règle serveur : 80 kg / sac · marge max 10 %. Le stock RCN provient d’un comptage physique. ' +
      'Une demande n’est jamais une approbation ; la sortie physique reste une étape distincte, en une ou plusieurs libérations.</p></div></div>' +
      '<form id="bagReqForm"><div class="ops-form-grid">' +
      field('Cluster *', '<select id="bq_cluster" required><option value="">Choisir…</option>' + clusterOpts + '</select>') +
      field('RT *', '<select id="bq_rt" required><option value="">Choisir…</option></select>') +
      field('Quantité demandée *', '<input id="bq_qty" type="number" min="1" required>') +
      field('Cycle financé (OPEN)', '<select id="bq_cycle"><option value="">— contrôle SOP —</option></select>') +
      field('Stock RCN vérifié (kg)', '<input id="bq_rcn" type="number" min="0" step="1" placeholder="comptage physique">') +
      '</div><div id="bq_ctx" class="notice info" hidden></div><div id="bq_sop" class="notice" hidden></div>' +
      '<div class="ops-actions" style="margin-top:12px">' +
      '<button class="btn primary" type="submit" id="bq_submit">Soumettre la demande</button>' +
      '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Annuler</button></div>' +
      '<div id="bq_msg" class="muted" style="margin-top:10px"></div></form>';

    var clSel = document.getElementById('bq_cluster'), rtSel = document.getElementById('bq_rt'),
      cySel = document.getElementById('bq_cycle'), rcnIn = document.getElementById('bq_rcn'),
      qtyIn = document.getElementById('bq_qty'), ctx = document.getElementById('bq_ctx'),
      sop = document.getElementById('bq_sop');
    function syncRt() {
      var k = normName(clSel.value);
      rtSel.innerHTML = '<option value="">Choisir…</option>' + selOptions(
        c.rts.filter(function (r) { return normName(r.cluster || '') === k; })
          .map(function (r) { return [r.id, r.nom + ' · ' + (r.village_nom || '—')]; }), '');
      syncCycle(); syncCtx();
    }
    function syncCycle() {
      var open = (cash.avances || []).filter(function (a) {
        return a.rt_id === rtSel.value && a.cycle_id && String(a.cycle_statut).toUpperCase() === 'OPEN' && n(a.volume_finance_kg) > 0;
      });
      cySel.innerHTML = '<option value="">— contrôle SOP —</option>' + selOptions(
        open.map(function (a) { return [a.cycle_id, a.cycle_id + ' · ' + num(a.volume_finance_kg) + ' kg financés']; }), '');
      lastCalc = null; sop.hidden = true;
    }
    function syncCtx() {
      var k = normName(clSel.value);
      var stock = b.clusterStock.filter(function (s) { return normName(s.cluster) === k; })[0];
      var rtRow = b.rtStock.filter(function (s) { return s.rt_id === rtSel.value; })[0];
      ctx.hidden = !clSel.value;
      ctx.innerHTML = 'Stock cluster : <b>' + (stock ? num(stock.stock_cluster_vide) + ' vide(s)' : '—') + '</b>' +
        (rtRow ? ' · Sacs déjà sous responsabilité du RT : <b>' + num(rtRow.total_sous_responsabilite) + '</b>' : '');
    }
    function syncSop() {
      lastCalc = null; sop.hidden = true;
      if (!rtSel.value || !cySel.value || rcnIn.value === '') return;
      sop.hidden = false; sop.className = 'notice'; sop.textContent = 'Calcul du plafond SOP…';
      client().then(function (cl) {
        return cl.rpc('sacherie_calculer_plafond', {
          p_rt_id: rtSel.value, p_cycle_id: cySel.value, p_stock_rcn_kg: n(rcnIn.value)
        });
      }).then(function (r) {
        if (r.error) { sop.className = 'notice warn'; sop.textContent = 'Plafond SOP indisponible : ' + r.error.message; return; }
        lastCalc = r.data || null;
        var v = lastCalc || {};
        sop.className = 'notice ' + (n(qtyIn.value) > n(v.max_new_available) ? 'danger' : 'ok');
        sop.innerHTML = '<b>Plafond SOP :</b> financé ' + num(v.volume_finance_kg) + ' kg · acheté ' + num(v.volume_achete_cycle_kg) +
          ' kg · plafond système <b>' + num(v.system_max_bags) + '</b> · détenus ' + num(v.bags_already_held) +
          ' · réservés ' + num(v.reserved_approved_bags) + ' · <b>disponible : ' + num(v.max_new_available) + ' sac(s)</b>' +
          (n(qtyIn.value) > n(v.max_new_available) ? ' — <b>DÉPASSEMENT SOP</b>' : '');
      });
    }
    clSel.addEventListener('change', syncRt);
    rtSel.addEventListener('change', function () { syncCycle(); syncCtx(); });
    cySel.addEventListener('change', syncSop);
    rcnIn.addEventListener('change', syncSop);
    qtyIn.addEventListener('input', function () { if (lastCalc) syncSop(); });

    document.getElementById('bagReqForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var msg = document.getElementById('bq_msg'), btn = document.getElementById('bq_submit');
      var cluster = clSel.value, rt = c.rm[rtSel.value], qty = n(qtyIn.value);
      if (!cluster || !rt || qty <= 0) { msg.className = 'ops-danger-text'; msg.textContent = 'Cluster, RT et quantité sont obligatoires.'; return; }
      if (lastCalc && qty > n(lastCalc.max_new_available)) {
        msg.className = 'ops-danger-text';
        msg.textContent = 'DÉPASSEMENT SOP : ' + num(qty) + ' demandé(s) pour ' + num(lastCalc.max_new_available) + ' disponible(s) au plafond.';
        return;
      }
      var srcLoc = bagLoc(b, 'CLUSTER', cluster);
      if (!srcLoc) {
        msg.className = 'ops-danger-text';
        msg.textContent = 'Location cluster absente du registre (AFLP-CL) : initialisation campagne requise avant toute demande.';
        return;
      }
      btn.disabled = true; msg.className = 'muted'; msg.textContent = 'Envoi de la demande…';
      client().then(function (cl) {
        var dst = bagLoc(b, 'RT', rt.id);
        var ensure = dst ? Promise.resolve(dst.code)
          /* RPC controlee (role + perimetre + RT du referentiel) : l'appel direct
             au helper interne sacherie_ct_location est retire cote serveur. */
          : cl.rpc('sacherie_ct_location_rt', { p_rt_id: rt.id })
            .then(function (r) { if (r.error) throw new Error(r.error.message); return typeof r.data === 'string' ? r.data : (r.data && r.data.code); });
        return ensure.then(function (dstCode) {
          if (!dstCode) throw new Error('Location RT introuvable et non créable.');
          return cl.from('ops_bag_requests').insert({
            client_request_id: clientRequestId, channel: 'AFLP', campaign: BAG_CAMPAGNE,
            cluster: cluster, rt_id: rt.id,
            source_location_code: srcLoc.code,
            destination_location_code: dstCode,
            requested_qty: qty,
            notes: lastCalc ? ('SOP: plafond ' + lastCalc.system_max_bags + ', disponible ' + lastCalc.max_new_available + ', cycle ' + cySel.value) : 'SOP non calculé (cycle/stock RCN non fournis)',
            status: 'REQUESTED'
          });
        });
      }).then(function (r) {
        btn.disabled = false;
        if (r.error) {
          if (/duplicate|unique/i.test(r.error.message)) { msg.className = 'ops-ok-text'; msg.textContent = 'Demande déjà enregistrée (idempotence).'; return; }
          msg.className = 'ops-danger-text'; msg.textContent = r.error.message; return;
        }
        msg.className = 'ops-ok-text';
        msg.textContent = 'Demande soumise pour ' + rt.nom + ' : ' + num(qty) + ' sac(s). Circuit : revue → consolidation → décision BM.';
        auditLog('sacs_demande_creee', rt.id + ' · ' + qty + ' sacs · ' + cluster);
        FBStore.invalidate('bags');
        setTimeout(function () { closeForm(); render(); }, 1200);
      }).catch(function (err) {
        btn.disabled = false; msg.className = 'ops-danger-text';
        msg.textContent = err && err.message ? err.message : 'Envoi impossible.';
      });
    });
  });
}

/* --- Étapes du workflow (le trigger serveur ops_bag_request_guard arbitre). */
function bagStep(id, patch, action, okMsg) {
  return client().then(function (cl) {
    return cl.from('ops_bag_requests').update(patch).eq('id', id);
  }).then(function (r) {
    if (r.error) { alert(r.error.message); return false; }
    auditLog(action, String(id));
    FBStore.invalidate('bags'); render();
    if (okMsg) { /* le rendu rafraîchi porte le nouvel état */ }
    return true;
  });
}
function bagReview(id) { bagStep(id, { status: 'REVIEWED' }, 'sacs_demande_revue'); }
function bagConsolidate(id) { bagStep(id, { status: 'CONSOLIDATED' }, 'sacs_demande_consolidee'); }
function bagMarkExpired(id) { bagStep(id, { status: 'EXPIRED' }, 'sacs_approbation_expiree'); }

function openBagApprove(id) {
  bagsData().then(function (b) {
    var r = bagReqById(b, id); if (!r) return;
    var host = formHost();
    host.innerHTML = '<div class="card-head"><div><h2>Décision Branch Manager — ' + esc(r.request_code || r.id) + '</h2>' +
      '<p>Demandé : <b>' + num(r.requested_qty) + '</b> sac(s) · ' + esc(r.cluster || '') + '. ' +
      'L’approbation réserve les sacs 24 h (durée MVP à revalider métier) ; elle n’est pas la sortie physique.</p></div></div>' +
      '<form id="bagAppForm"><div class="ops-form-grid">' +
      field('Quantité approuvée *', '<input id="ba_qty" type="number" min="1" max="' + n(r.requested_qty) + '" value="' + n(r.requested_qty) + '" required>') +
      field('Commentaire', '<input id="ba_note" type="text" placeholder="obligatoire si quantité réduite">') +
      '</div><div class="ops-actions" style="margin-top:12px">' +
      '<button class="btn primary" type="submit">Approuver</button>' +
      '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Annuler</button></div>' +
      '<div id="ba_msg" class="muted" style="margin-top:10px"></div></form>';
    document.getElementById('bagAppForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var qty = n(document.getElementById('ba_qty').value), note = document.getElementById('ba_note').value.trim();
      var msg = document.getElementById('ba_msg');
      if (qty <= 0 || qty > n(r.requested_qty)) { msg.className = 'ops-danger-text'; msg.textContent = 'Quantité approuvée invalide.'; return; }
      if (qty < n(r.requested_qty) && !note) { msg.className = 'ops-danger-text'; msg.textContent = 'Un commentaire est obligatoire pour une approbation partielle.'; return; }
      bagStep(id, { status: 'BM_APPROVED', approved_qty: qty,
        expires_at: new Date(Date.now() + 24 * 3600000).toISOString(),
        notes: note || r.notes || null }, 'sacs_demande_approuvee').then(function (ok) { if (ok) closeForm(); });
    });
  });
}
function openBagReject(id) {
  var motif = prompt('Motif du rejet (obligatoire) :');
  if (motif === null) return;
  if (!motif.trim()) { alert('Le motif de rejet est obligatoire.'); return; }
  bagStep(id, { status: 'REJECTED', closed_reason: motif.trim() }, 'sacs_demande_rejetee');
}

function openBagRelease(id) {
  bagsData().then(function (b) {
    var r = bagReqById(b, id); if (!r) return;
    var reste = Math.max(n(r.approved_qty) - n(r.released_qty), 0);
    var clientReleaseId = 'bagrel-' + uid();
    var host = formHost();
    host.innerHTML = '<div class="card-head"><div><h2>Sortie physique — ' + esc(r.request_code || r.id) + '</h2>' +
      '<p>Approuvé <b>' + num(r.approved_qty) + '</b> · déjà libéré <b>' + num(r.released_qty) + '</b> · ' +
      'reste autorisé <b>' + num(reste) + '</b>. Multi-release : l’autorisation ne se clôt qu’au dernier sac.</p></div></div>' +
      '<form id="bagRelForm"><div class="ops-form-grid">' +
      field('Quantité sortie *', '<input id="br_qty" type="number" min="1" max="' + reste + '" required>') +
      field('Note', '<input id="br_note" type="text" placeholder="bordereau, chauffeur…">') +
      field('Preuve (photo)', '<input id="br_proof" type="file" accept="image/*" capture="environment">') +
      '</div><div class="notice info">Trajet autorisé : <span class="mono">' + esc(r.source_location_code || '—') + ' → ' + esc(r.destination_location_code || '—') + '</span></div>' +
      '<div class="ops-actions" style="margin-top:12px">' +
      '<button class="btn primary" type="submit" id="br_submit">Confirmer la sortie</button>' +
      '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Annuler</button></div>' +
      '<div id="br_msg" class="muted" style="margin-top:10px"></div></form>';
    document.getElementById('bagRelForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var msg = document.getElementById('br_msg'), btn = document.getElementById('br_submit');
      var qty = n(document.getElementById('br_qty').value);
      if (qty <= 0 || qty > reste) { msg.className = 'ops-danger-text'; msg.textContent = 'Quantité invalide ou supérieure à l’autorisation restante (' + num(reste) + ').'; return; }
      btn.disabled = true; msg.className = 'muted'; msg.textContent = 'Sortie en cours…';
      var f = document.getElementById('br_proof').files[0] || null;
      bagProofUpload(f, msg).then(function (proofPath) {
        return client().then(function (cl) {
          return cl.rpc('ops_release_bags', {
            p_request_id: r.id, p_client_release_id: clientReleaseId,
            p_source_location: r.source_location_code, p_destination_location: r.destination_location_code,
            p_qty: qty, p_proof_url: proofPath, p_note: document.getElementById('br_note').value.trim() || null
          });
        });
      }).then(function (res) {
        btn.disabled = false;
        if (res.error) { msg.className = 'ops-danger-text'; msg.textContent = res.error.message; return; }
        msg.className = 'ops-ok-text';
        msg.textContent = 'Sortie enregistrée : ' + num(qty) + ' sac(s). Reste autorisé : ' + num(reste - qty) + '.';
        auditLog('sacs_sortie_liberee', String(r.request_code || r.id) + ' · ' + qty);
        FBStore.invalidate('bags');
        setTimeout(function () { closeForm(); render(); }, 1200);
      }).catch(function (err) {
        btn.disabled = false; msg.className = 'ops-danger-text';
        msg.textContent = err && err.message ? err.message : 'Sortie impossible.';
      });
    });
  });
}

function openBagReceipt(id) {
  bagsData().then(function (b) {
    var r = bagReqById(b, id); if (!r) return;
    var attendu = Math.max(n(r.released_qty) - n(r.received_qty), 0);
    var host = formHost();
    host.innerHTML = '<div class="card-head"><div><h2>Confirmation de réception — ' + esc(r.request_code || r.id) + '</h2>' +
      '<p>Libéré <b>' + num(r.released_qty) + '</b> · déjà confirmé <b>' + num(r.received_qty) + '</b>. ' +
      'Si le compte reçu est inférieur au libéré, l’écart reste affiché et doit être investigué.</p></div></div>' +
      '<form id="bagRecForm"><div class="ops-form-grid">' +
      field('Sacs reçus maintenant *', '<input id="bc_qty" type="number" min="1" max="' + attendu + '" value="' + attendu + '" required>') +
      field('Observation', '<input id="bc_note" type="text" placeholder="obligatoire en cas d’écart">') +
      '</div><div class="ops-actions" style="margin-top:12px">' +
      '<button class="btn primary" type="submit">Je confirme la réception</button>' +
      '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Annuler</button></div>' +
      '<div id="bc_msg" class="muted" style="margin-top:10px"></div></form>';
    document.getElementById('bagRecForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var msg = document.getElementById('bc_msg');
      var qty = n(document.getElementById('bc_qty').value), note = document.getElementById('bc_note').value.trim();
      if (qty <= 0 || qty > attendu) { msg.className = 'ops-danger-text'; msg.textContent = 'Quantité invalide (maximum ' + num(attendu) + ').'; return; }
      if (qty < attendu && !note) { msg.className = 'ops-danger-text'; msg.textContent = 'Écart de ' + num(attendu - qty) + ' sac(s) : observation obligatoire.'; return; }
      var total = n(r.received_qty) + qty;
      /* Le motif d'ecart part dans sa propre colonne : le serveur le REFUSE
         vide quand recu < libere (ops_bag_request_guard). Le formulaire n'est
         plus le seul garde-fou, il ne fait que devancer le refus. */
      var payload = { received_qty: total, notes: note ? ('Réception: ' + note) : r.notes || null };
      if (total < n(r.released_qty)) payload.receipt_gap_reason = note;
      bagStep(id, payload, 'sacs_reception_confirmee')
        .then(function (ok) { if (ok) closeForm(); });
    });
  });
}

/* --- Contrôles patrimoniaux : inventaire, états, pertes (RPC sacherie_ct_*). */
var BAG_STATES = ['UTILISABLE', 'PLEIN', 'DECHIRE', 'A_REPARER', 'REPARE', 'REFORME'];
var BAG_TRANSITIONS = [['DECHIRE', 'A_REPARER'], ['DECHIRE', 'REFORME'], ['A_REPARER', 'REPARE'],
  ['A_REPARER', 'REFORME'], ['REPARE', 'UTILISABLE']];
function openBagControl(mode, lieu) {
  var host = formHost();
  host.innerHTML = '<p class="muted">Ouverture…</p>';
  Promise.all([bagsData(), loadProfile()]).then(function (rs) {
    var b = rs[0];
    if (!guardBag(host, BAG_ROLES.physique, 'réaliser un contrôle physique des sacs')) return;
    var locOpts = selOptions((b.locations || []).filter(function (l) { return l.actif; })
      .map(function (l) { return [l.code, l.code + ' · ' + (l.nom || '')]; }), '');
    var titres = { inventaire: 'Inventaire physique', etat: 'Traiter des sacs abîmés', perte: 'Déclarer une perte' };
    var notes = {
      inventaire: 'La comparaison théorique / physique est calculée par le serveur : tout écart passe en HOLD avec motif obligatoire, jamais d’ajustement silencieux.',
      etat: 'Chemin autorisé : DECHIRE → A_REPARER → REPARE → UTILISABLE, sortie REFORME (Branch Manager). Le total du parc ne change jamais.',
      perte: 'La déclaration ne diminue pas le stock : la diminution n’intervient qu’après décision du Branch Manager.'
    };
    host.innerHTML = '<div class="card-head"><div><h2>' + titres[mode] + '</h2><p>' + notes[mode] + '</p></div></div>' +
      '<form id="bagCtlForm"><div class="ops-form-grid">' +
      field('Location *', '<select id="bx_loc" required><option value="">Choisir…</option>' + locOpts + '</select>') +
      (mode === 'etat'
        ? field('Transition *', '<select id="bx_tr" required>' + BAG_TRANSITIONS.map(function (t, i) {
            return '<option value="' + i + '">' + t[0] + ' → ' + t[1] + '</option>'; }).join('') + '</select>')
        : field('État *', '<select id="bx_state" required>' + BAG_STATES.map(function (s) {
            return '<option' + (s === 'UTILISABLE' ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select>')) +
      field(mode === 'inventaire' ? 'Comptage physique *' : 'Quantité *', '<input id="bx_qty" type="number" min="0" required>') +
      field('Motif' + (mode === 'perte' ? ' *' : ''), '<input id="bx_reason" type="text"' + (mode === 'perte' ? ' required' : '') + '>') +
      field('Preuve (photo)', '<input id="bx_proof" type="file" accept="image/*" capture="environment">') +
      '</div><div class="ops-actions" style="margin-top:12px">' +
      '<button class="btn primary" type="submit" id="bx_submit">Enregistrer</button>' +
      '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Annuler</button></div>' +
      '<div id="bx_msg" class="muted" style="margin-top:10px"></div></form>';
    /* Appel depuis le tableau des inventaires dus : l'emplacement est deja connu. */
    if (lieu) { var preLoc = document.getElementById('bx_loc'); if (preLoc) preLoc.value = lieu; }
    document.getElementById('bagCtlForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var msg = document.getElementById('bx_msg'), btn = document.getElementById('bx_submit');
      var loc = document.getElementById('bx_loc').value, qty = n(document.getElementById('bx_qty').value);
      var reason = document.getElementById('bx_reason').value.trim();
      if (!loc || qty < 0 || (mode !== 'inventaire' && qty <= 0)) { msg.className = 'ops-danger-text'; msg.textContent = 'Location et quantité valides requises.'; return; }
      if (mode === 'perte' && !reason) { msg.className = 'ops-danger-text'; msg.textContent = 'Le motif de perte est obligatoire.'; return; }
      btn.disabled = true; msg.className = 'muted'; msg.textContent = 'Enregistrement…';
      var f = document.getElementById('bx_proof').files[0] || null;
      bagProofUpload(f, msg).then(function (proofPath) {
        return client().then(function (cl) {
          if (mode === 'inventaire') {
            return cl.rpc('sacherie_ct_inventorier', { p_location: loc, p_state: document.getElementById('bx_state').value, p_counted: qty, p_reason: reason || null, p_proof: proofPath });
          }
          if (mode === 'perte') {
            return cl.rpc('sacherie_ct_declarer_perte', { p_location: loc, p_state: document.getElementById('bx_state').value, p_qty: qty, p_reason: reason, p_proof: proofPath });
          }
          var t = BAG_TRANSITIONS[n(document.getElementById('bx_tr').value)];
          return cl.rpc('sacherie_ct_traiter_etat', { p_location: loc, p_from_state: t[0], p_to_state: t[1], p_qty: qty, p_reason: reason || 'Traitement du parc', p_proof: proofPath });
        });
      }).then(function (r) {
        btn.disabled = false;
        if (r.error) { msg.className = 'ops-danger-text'; msg.textContent = r.error.message; return; }
        msg.className = 'ops-ok-text';
        if (mode === 'inventaire') {
          var d = r.data || {};
          msg.textContent = 'Inventaire enregistré : ' + (d.status || '—') + ' · écart ' + num(d.difference) + ' sac(s).';
        } else if (mode === 'perte') {
          msg.textContent = 'Perte déclarée — le stock reste inchangé jusqu’à la décision du Branch Manager.';
        } else {
          msg.textContent = 'Transition enregistrée dans le registre canonique.';
        }
        auditLog('sacs_' + mode, loc + ' · ' + qty);
        FBStore.invalidate('bags');
        setTimeout(function () { closeForm(); render(); }, 1400);
      }).catch(function (err) {
        btn.disabled = false; msg.className = 'ops-danger-text';
        msg.textContent = err && err.message ? err.message : 'Enregistrement impossible.';
      });
    });
  });
}
function openBagLossDecision(id) {
  bagsData().then(function (b) {
    var p = (b.pertes || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!p) return;
    var ok = confirm('Perte ' + p.qty + ' sac(s) · ' + p.location_code + ' · motif : ' + (p.motif || '—') +
      '\n\nOK = APPROUVER (le stock canonique diminue) · Annuler = passer au refus');
    var comment = null;
    if (!ok) {
      comment = prompt('Motif du refus (obligatoire) :');
      if (comment === null) return;
      if (!comment.trim()) { alert('Le motif du refus est obligatoire.'); return; }
    }
    client().then(function (cl) {
      return cl.rpc('sacherie_ct_decider_perte', { p_id: id, p_approve: ok, p_comment: comment });
    }).then(function (r) {
      if (r.error) { alert(r.error.message); return; }
      auditLog(ok ? 'sacs_perte_approuvee' : 'sacs_perte_refusee', String(id));
      FBStore.invalidate('bags'); render();
    });
  });
}
function openBagProof(path) {
  signedUrl(path, BUCKET_SACHERIE).then(function (u) {
    if (u) window.open(u, '_blank', 'noopener');
    else alert('Preuve indisponible ou accès refusé.');
  });
}

/* --- Initialisation campagne (enveloppe GM, allocations clusters). */
function openBagEnvelope() {
  var host = formHost();
  host.innerHTML = '<div class="card-head"><div><h2>Enveloppe campagne ' + BAG_CAMPAGNE + '</h2>' +
    '<p>Volume total de sacs autorisé pour la campagne. Le serveur garde l’unicité par campagne.</p></div></div>' +
    '<form id="bagEnvForm"><div class="ops-form-grid">' +
    field('Sacs approuvés *', '<input id="be_qty" type="number" min="1" required placeholder="ex. 15000">') +
    field('Note', '<input id="be_note" type="text">') +
    '</div><div class="ops-actions" style="margin-top:12px">' +
    '<button class="btn primary" type="submit">Créer l’enveloppe</button>' +
    '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Annuler</button></div>' +
    '<div id="be_msg" class="muted" style="margin-top:10px"></div></form>';
  document.getElementById('bagEnvForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var msg = document.getElementById('be_msg'), qty = n(document.getElementById('be_qty').value);
    if (qty <= 0) { msg.className = 'ops-danger-text'; msg.textContent = 'Quantité invalide.'; return; }
    client().then(function (cl) {
      return cl.from('aflp_bag_envelopes').insert({ campaign: BAG_CAMPAGNE, approved_qty: qty, status: 'APPROVED',
        notes: document.getElementById('be_note').value.trim() || null });
    }).then(function (r) {
      if (r.error) { msg.className = 'ops-danger-text'; msg.textContent = r.error.message; return; }
      msg.className = 'ops-ok-text'; msg.textContent = 'Enveloppe ' + BAG_CAMPAGNE + ' créée : ' + num(qty) + ' sacs.';
      auditLog('sacs_enveloppe_creee', BAG_CAMPAGNE + ' · ' + qty);
      FBStore.invalidate('bags');
      setTimeout(function () { closeForm(); render(); }, 1200);
    });
  });
}
function openBagAllocation() {
  Promise.all([base(), bagsData()]).then(function (rs) {
    var c = rs[0], b = rs[1], env = bagEnv(b);
    var host = formHost();
    if (!env) { host.innerHTML = '<div class="notice danger">Créez d’abord l’enveloppe campagne.</div>'; return; }
    var allocated = b.allocations.reduce(function (t, a) { return t + n(a.allocated_qty); }, 0);
    host.innerHTML = '<div class="card-head"><div><h2>Allocation cluster — enveloppe ' + esc(env.campaign) + '</h2>' +
      '<p>Enveloppe ' + num(env.approved_qty) + ' · déjà alloué ' + num(allocated) + ' · restant ' + num(n(env.approved_qty) - allocated) + '. Le serveur refuse tout dépassement.</p></div></div>' +
      '<form id="bagAllForm"><div class="ops-form-grid">' +
      field('Cluster *', '<select id="bl_cluster" required><option value="">Choisir…</option>' +
        selOptions(c.clusters.map(function (x) { return [x.label, x.label]; }), '') + '</select>') +
      field('Sacs alloués *', '<input id="bl_qty" type="number" min="1" required>') +
      '</div><div class="ops-actions" style="margin-top:12px">' +
      '<button class="btn primary" type="submit">Allouer</button>' +
      '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.closeForm()">Annuler</button></div>' +
      '<div id="bl_msg" class="muted" style="margin-top:10px"></div></form>';
    document.getElementById('bagAllForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var msg = document.getElementById('bl_msg');
      var cluster = document.getElementById('bl_cluster').value, qty = n(document.getElementById('bl_qty').value);
      if (!cluster || qty <= 0) { msg.className = 'ops-danger-text'; msg.textContent = 'Cluster et quantité requis.'; return; }
      client().then(function (cl) {
        return cl.from('aflp_bag_cluster_allocations').insert({ envelope_id: env.id, cluster: cluster, allocated_qty: qty });
      }).then(function (r) {
        if (r.error) { msg.className = 'ops-danger-text'; msg.textContent = r.error.message; return; }
        msg.className = 'ops-ok-text'; msg.textContent = 'Allocation enregistrée : ' + esc(cluster) + ' · ' + num(qty) + ' sacs.';
        auditLog('sacs_allocation_cluster', cluster + ' · ' + qty);
        FBStore.invalidate('bags');
        setTimeout(function () { closeForm(); render(); }, 1200);
      });
    });
  });
}

/* --------------------------------------------------------------- Caisse & Avances */

function renderCash() {
  var campaign=campId(),token=renderToken;
  function live(){return token===renderToken&&routeParts()[0]==='cash'&&campId()===campaign;}
  function fallback(returnToPilot){
    if(!live())return Promise.resolve();
    var title='Caisse & Avances', subtitle='Avances, achats, preuves et solde financier RT.';
    paint(head(title,subtitle)+skeletonPage(5));
    return cashAuditData().then(function(data){if(live()){paint(head(title,subtitle)+(returnToPilot===true?'<div class="ops-actions"><button type="button" class="btn secondary" id="cashAuditOpenPilot">Retour à la caisse pilote</button></div>':'')+cashAuditTabbedView(data));cashAuditTabsBind(data);var back=document.getElementById('cashAuditOpenPilot');if(returnToPilot===true&&back)back.addEventListener('click',function(){if(live())return renderCash();});}});
  }
  // Only server capability can open the operational pilot. No client flag,
  // no cached capability, no capabilities RPC when offline or wrong role.
  function online(){return !(global.ANAGROCI_OFFLINE&&!global.ANAGROCI_OFFLINE.isOnline());}
  var role=currentRole();
  if(!campaign||!online()||['Unit Head','Branch Manager'].indexOf(role)<0||!global.ANAGROCI_RT_CASH_OPERATIONS)return fallback();
  return client().then(function(c){
    if(!c||typeof c.rpc!=='function')return fallback();
    return c.rpc('aflp_rt_cash_capabilities',{p_campaign:campaign}).then(function(r){
      if(!live())return;
      var cap=r&&r.data;
      if(r.error||!cap||cap.campaign_id!==campaign||cap.enabled!==true||!Array.isArray(cap.scopes)||!cap.scopes.length||!online()||currentRole()!==role)return fallback();
      return global.ANAGROCI_RT_CASH_OPERATIONS.render({
        campaignId:campaign,role:role,client:client,paint:paint,head:head,
        online:online,capability:cap,onCapabilityLost:function(){return fallback(false);},onDeclarations:function(){return fallback(true);}
      });
    });
  }).catch(function(){return fallback(false);});
}

/* ------------------------------------------------------- Synchronisation terrain */

function prepareOfflineMode() {
  var off=global.ANAGROCI_OFFLINE;
  if(!off) return Promise.reject(new Error('Le moteur hors ligne n’est pas chargé.'));
  if(!off.isOnline()) return Promise.reject(new Error('Une connexion Internet est nécessaire pour préparer ou actualiser les données terrain.'));
  return Promise.all([
    off.prepareShell(),
    off.requestPersistentStorage().catch(function(){return false;}),
    off.prepareDeviceLease().catch(function(e){return {authorized:false,reason:e.message};}),
    base(),
    activeFieldRule(),
    cashData(),
    bagsData(),
    global.ANAGROCI_COOP&&global.ANAGROCI_COOP.offlinePrepare ? global.ANAGROCI_COOP.offlinePrepare() : Promise.resolve(null)
  ]).then(function(rs){
    var shell=rs[0]||{},lease=rs[2]||null,b=rs[3]||{};
    if(shell.native_bundle===false||(shell.missing&&shell.missing.length)) throw new Error('Installation Android incomplète : réinstallez l’application ANAGROCI FIELD BUYING.');
    if(!(shell.native_bundle===true||(shell.service_worker&&shell.precache_confirmed===true))) throw new Error('Le shell hors ligne n’a pas pu être confirmé. Vérifiez que l’application est ouverte en HTTPS puis réessayez.');
    return off.markPrepared({
      villages:(b.villages||[]).length,rts:(b.rts||[]).length,producers:(b.farmers||[]).length,
      purchases:(b.achats||[]).length,persistent_storage:!!rs[1],
      cash_offline_authorized:!!(lease&&lease.authorized),cash_offline_rt:lease&&lease.rt_id||null
    });
  }).then(function(){return off.readiness();});
}
function renderSync() {
  var off=global.ANAGROCI_OFFLINE, J=global.ANAGROCI_SYNC_JOURNAL;
  if(!off){
    paint(head('Synchronisation & Journal','Mode terrain hors ligne.')+danger('Le moteur hors ligne n’est pas disponible sur cette page.'));
    return Promise.resolve();
  }
  var actions='<button class="btn primary" id="offSync" type="button">Synchroniser maintenant</button>'+
    '<button class="btn secondary" id="offRetryFailed" type="button">Réessayer les opérations échouées</button>'+
    '<button class="btn secondary" id="offRefresh" type="button">Actualiser le statut</button>'+
    '<button class="btn secondary" id="offExport" type="button">Exporter un diagnostic</button>';
  var title='Synchronisation & Journal', sub='Ce que ce téléphone contient, ce qui a été transmis et ce que le serveur a réellement accepté.';
  if(!renderSync._painted) paint(head(title,sub,actions)+skeletonPage(6));
  var fr=global.AFLP_FARMER_REGISTRY, regP=fr&&typeof fr.pendingCount==='function'?Promise.resolve().then(function(){return fr.pendingCount();}).catch(function(){return 0;}):Promise.resolve(0);
  return Promise.all([off.readiness(),off.summary(),off.list(),off.storageEstimate(),off.lastSyncEvent?off.lastSyncEvent():Promise.resolve(null),regP,off.getBundle('field_base').catch(function(){return null;})]).then(function(rs){
    var r=rs[0],s=rs[1],ops=rs[2],st=rs[3]||{},lastEv=rs[4],regPending=Number(rs[5]||0),base=rs[6]||{};
    var villages={};(base.villages||[]).forEach(function(v){villages[v.id]=v;});
    var last=r.last_prepared&&r.last_prepared.at?date(r.last_prepared.at):'Jamais';
    var ready=r.ready?'Prêt pour le terrain ✓':'Mode hors ligne non préparé';
    var storage=st.quota?num((st.usage||0)/1048576,1)+' / '+num(st.quota/1048576,0)+' Mo':'—';
    if(J)J.css();
    var locked=off.retentionLocked&&off.retentionLocked();
    renderSync._painted=true;
    paint(head(title,sub,actions)+
      (J?J.dashboardHtml(s,lastEv,regPending):kpis([['Opérations en attente',String(s.pending+s.failed),s.review+s.conflicts+' à vérifier','']]))+
      '<section class="card"><div class="card-head"><div><h2>Journal détaillé</h2><p>Consultable sans Internet. Touchez une opération pour voir son détail.</p></div></div>'+
      '<div id="offJournal">'+(J?J.journalHtml(ops,villages,{allowCancel:!locked}):off.journalHtml(ops))+'</div>'+
      (locked?'<div class="notice info"><b>Conservation des preuves :</b>&nbsp; dans cette version, aucune opération n’est supprimée du téléphone et aucun enrôlement local ne peut être annulé. Le bouton « Nettoyer les opérations synchronisées » est désactivé.</div>':
        '<button class="btn secondary" id="offClear" type="button">Nettoyer les opérations synchronisées</button>')+
      '</section>'+
      (!s.online?'<div class="notice warn"><b>Hors ligne :</b>&nbsp; les opérations restent sur cet appareil et seront synchronisées au retour du réseau.</div>':'')+
      '<section class="card"><div class="card-head"><div><h2>Préparation du téléphone</h2><p>Campagne '+esc(r.campaign_code||'—')+' · '+esc(ready)+' · dernière préparation : '+esc(last)+' · stockage '+esc(storage)+(st.persisted===true?' (persistant)':'')+'</p></div>'+
      '<button class="btn secondary" id="offPrepare" type="button">Préparer le mode hors ligne</button></div>'+
      table(['Donnée','Disponibilité','Volume'],[
        '<tr><td>Campagne / règles d’achat</td><td>'+badge(r.rule_cached?'Disponible':'À préparer')+'</td><td>1 campagne</td></tr>',
        '<tr><td>Villages</td><td>'+badge(r.villages?'Disponible':'À préparer')+'</td><td>'+num(r.villages)+'</td></tr>',
        '<tr><td>RT</td><td>'+badge(r.rts?'Disponible':'À préparer')+'</td><td>'+num(r.rts)+'</td></tr>',
        '<tr><td>Producteurs</td><td>'+badge(r.producers?'Disponible':'À préparer')+'</td><td>'+num(r.producers)+'</td></tr>',
        '<tr><td>Coopératives</td><td>'+badge(r.cooperatives?'Disponible':'À préparer')+'</td><td>'+num(r.cooperatives)+'</td></tr>',
        '<tr><td>Caisse / avances</td><td>'+badge(r.cash_cached?'Disponible':'À préparer')+'</td><td>snapshot</td></tr>'+
        '<tr><td>Achats financiers hors ligne</td><td>'+badge(r.cash_offline_authorized?'Appareil autorisé':'À autoriser par RT')+'</td><td>'+((r.leases||[]).length?num((r.leases||[]).length)+' RT autorisé(s)':'aucun RT autorisé')+'</td></tr>',
        '<tr><td>Sacherie</td><td>'+badge(r.bags_cached?'Disponible':'À préparer')+'</td><td>snapshot</td></tr>'
      ])+'</section>'+
      '<section class="card"><div class="card-head"><div><h2>Autoriser les achats hors ligne par RT</h2><p>Un même téléphone peut préparer plusieurs RT de son périmètre ; chaque RT ne peut être actif hors ligne que sur un seul appareil à la fois.</p></div></div>'+
      '<div class="ops-form-grid">'+
        field('RT à autoriser','<select id="offRtAuthorize"><option value="">Choisir un RT…</option>'+selOptions((r.rts_list||[]).map(function(x){return [x.id,(x.id_rt||x.id)+' · '+x.nom+' · '+(x.village_nom||x.cluster||'—')];}), '')+'</select>')+
        '<div class="ops-field"><label>&nbsp;</label><button class="btn primary" id="offAuthorizeRt" type="button">Autoriser ce RT sur cet appareil</button></div>'+
      '</div>'+
      ((r.leases||[]).length?'<div class="notice ok"><b>RT autorisés :</b> '+(r.leases||[]).map(function(l){var rr=(r.rts_list||[]).filter(function(x){return x.id===l.rt_id;})[0]||{};return esc((rr.id_rt||l.rt_id)+' · '+(rr.nom||'')+' · jusqu’au '+(l.valid_until?date(l.valid_until):'—'));}).join(' · ')+'</div>':
        '<div class="notice warn"><b>Sécurité caisse :</b>&nbsp; aucun achat financier ne sera accepté hors ligne tant qu’un RT n’est pas explicitement autorisé sur cet appareil.</div>')+
      '</section>');
    function busy(b,label){if(b){b.disabled=true;b.textContent=label;}}
    function fail(e){alert(e&&e.message?e.message:String(e));renderSync();}
    var prep=document.getElementById('offPrepare'),syn=document.getElementById('offSync'),clr=document.getElementById('offClear'),authRt=document.getElementById('offAuthorizeRt'),
      rf=document.getElementById('offRetryFailed'),rr=document.getElementById('offRefresh'),ex=document.getElementById('offExport');
    if(prep) prep.onclick=function(){
      busy(prep,'Préparation…');
      prepareOfflineMode().then(function(){FBStore.clear();renderSync();}).catch(fail);
    };
    if(syn) syn.onclick=function(){
      busy(syn,'Synchronisation…');
      (off.manualSync||off.syncNow)().then(function(){FBStore.clear();renderSync();}).catch(fail);
    };
    if(rf) rf.onclick=function(){
      if(!(s.failed>0)){alert('Aucune opération échouée à relancer.');return;}
      busy(rf,'Relance…');
      off.retryFailed().then(function(x){FBStore.clear();renderSync();if(x&&x.results&&(x.results.FAILED||x.results.NO_RESULT))alert('Certaines opérations ont de nouveau échoué : ouvrez leur détail.');}).catch(fail);
    };
    if(rr) rr.onclick=function(){renderSync();};
    if(ex) ex.onclick=function(){
      busy(ex,'Export…');
      off.diagnostic({ readiness:{campaign_code:r.campaign_code,ready:r.ready,villages:r.villages,producers:r.producers}, registry_pending:regPending }).then(function(d){
        var stamp=new Date().toISOString().replace(/[:.]/g,'-').slice(0,19);
        if(J)J.download('FBMS_diagnostic_sync_'+stamp+'.json',d);
        ex.disabled=false;ex.textContent='Exporter un diagnostic';
      }).catch(fail);
    };
    if(authRt) authRt.onclick=function(){
      var sel=document.getElementById('offRtAuthorize'),rid=sel&&sel.value;
      if(!rid){alert('Choisissez un RT.');return;}
      if(!off.isOnline()){alert('Une connexion Internet est nécessaire pour autoriser un RT sur cet appareil.');return;}
      busy(authRt,'Autorisation…');
      off.prepareDeviceLease(rid).then(function(x){
        if(!x||x.authorized!==true)throw new Error((x&&x.reason)||'Autorisation refusée.');
        return renderSync();
      }).catch(fail);
    };
    if(clr) clr.onclick=function(){off.clearSynced().then(renderSync).catch(fail);};
    [].slice.call(document.querySelectorAll('[data-sj-filter]')).forEach(function(b){b.onclick=function(){
      if(!J)return; J.setFilter(b.getAttribute('data-sj-filter'));
      var host=document.getElementById('offJournal'); if(host){host.innerHTML=J.journalHtml(ops,villages,{allowCancel:!locked});bindRows();host.scrollIntoView({block:'start'});}
    };});
    function bindRows(){
      [].slice.call(document.querySelectorAll('#offJournal [data-sj-filter]')).forEach(function(b){b.onclick=function(){J.setFilter(b.getAttribute('data-sj-filter'));var host=document.getElementById('offJournal');host.innerHTML=J.journalHtml(ops,villages,{allowCancel:!locked});bindRows();};});
      [].slice.call(document.querySelectorAll('[data-off-retry]')).forEach(function(b){b.onclick=function(ev){ev.preventDefault();busy(b,'Envoi…');off.retry(b.getAttribute('data-off-retry')).then(function(){FBStore.clear();renderSync();}).catch(fail);};});
      [].slice.call(document.querySelectorAll('[data-off-cancel]')).forEach(function(b){b.onclick=function(ev){ev.preventDefault();if(!confirm('Annuler cette opération locale ? Elle restera dans le journal avec le statut Annulée.'))return;off.cancel(b.getAttribute('data-off-cancel')).then(renderSync).catch(fail);};});
    }
    bindRows();
  }).catch(function(e){
    paint(head(title,sub,actions)+danger('Lecture du journal local impossible : '+(e&&e.message?e.message:e)+'. Aucune donnée n’a été modifiée.'));
  });
}
global.addEventListener&&global.addEventListener('anagroci:offline-status',function(){if(route()==='sync'){clearTimeout(renderSync._t);renderSync._t=setTimeout(renderSync,250);}});

/* --------------------------------------------------------------- Command Center */

var cmdFilter = { cluster: '', sev: '' };

function renderCommand() {
  paint(head('Command Center', 'Supervision Field Buying : chaque alerte renvoie vers l’objet concerné.') + skeletonPage(4));
  return Promise.all([base(),
    bagsData().catch(function () { return { clusterStock: [], rtStock: [], requests: [], envelopes: [], allocations: [], locations: [], releases: [], global: {}, pertes: [], inventaires: [], inventairesDus: [], pannes: [] }; }),
    cashData().catch(function () { return { avances: [], recons: [] }; })])
    .then(function (rs) {
      var c = rs[0], b = rs[1], cash = rs[2];
      var d = derive(c);
      var lastRecon = lastReconByRt(cash.recons);
      var avanceByRt = {};
      cash.avances.forEach(function (a) {
        if (a.statut === 'Annulee') return;
        var k = a.rt_id || normName(a.rt_nom);
        avanceByRt[k] = (avanceByRt[k] || 0) + n(a.montant);
      });
      var alerts = [];
      function add(sev, type, objet, lien, cluster) {
        alerts.push({ sev: sev, type: type, objet: objet, lien: lien, cluster: cluster || '' });
      }
      c.villages.forEach(function (v) {
        if (!(d.rtByVillage[v.id] || []).length) add('rouge', 'Village sans RT', v.village, '#rt/villages', v.cluster);
        else if (!d.byVillageBuy[v.id]) add('orange', 'Village sans achat', v.village, '#rt/villages', v.cluster);
      });
      c.rts.forEach(function (r) {
        var last = d.lastRtBuy[r.id];
        if (!last || daysSince(last) > 14) add('orange', 'RT sans activité récente', r.nom + ' · ' + (r.village_nom || '—'), '#rt/rts', r.cluster);
      });
      c.farmers.forEach(function (f) {
        if (f.possible_duplicate) add('orange', 'Producteur doublon possible', (f.farmer_id || '') + ' · ' + f.nom, '#farmers/' + encodeURIComponent(f.producteur_id), f.cluster_label);
        if (f.review_required) add('orange', 'Producteur à revoir', (f.farmer_id || '') + ' · ' + f.nom, '#farmers/' + encodeURIComponent(f.producteur_id), f.cluster_label);
      });
      /* Alertes reprises du cockpit BM historique. */
      c.achats.forEach(function (a) {
        if (!a.numero_recu) add('rouge', 'Achat sans reçu', (a.producteur_nom || '—') + ' · ' + date(a.date), '#purchases', a.cluster);
        if (a.statut_validation === 'Validation BM requise') add('orange', 'Achat prix hors barème', (a.producteur_nom || '—') + ' · ' + num(a.prix_kg) + ' F/kg', '#purchases', a.cluster);
        if (a.qualite_statut && a.qualite_statut !== 'OK') add('orange', 'Achat qualité à contrôler', (a.producteur_nom || '—') + ' · ' + a.qualite_statut, '#purchases', a.cluster);
      });
      Object.keys(avanceByRt).forEach(function (k) {
        var r = lastRecon[k];
        if (avanceByRt[k] > 0 && (!r || r.statut !== 'Réconcilié')) {
          var rt = c.rm[k] || {};
          add('rouge', 'RT en écart caisse', (rt.nom || (r && r.rt_nom) || k) + ' · avance non réconciliée', '#cash', rt.cluster);
        }
      });
      c.villages.forEach(function (v) {
        if (!villageCoords(v)) add('orange', 'Village sans GPS', v.village, '#hubs', v.cluster);
      });
      b.rtStock.forEach(function (s) {
        var age = daysSince(s.derniere_activite);
        if (n(s.total_sous_responsabilite) > 0 && age != null && age > 30)
          add('orange', 'Sacs trop longtemps chez le RT', (s.rt_nom || s.rt_id) + ' · ' + num(s.total_sous_responsabilite) + ' sac(s), ' + age + ' j', '#bags', s.cluster);
      });
      b.clusterStock.forEach(function (s) {
        if (n(s.stock_cluster_vide) < 100) add('orange', 'Stock cluster faible', s.cluster + ' · ' + num(s.stock_cluster_vide) + ' sac(s) vide(s)', '#bags', s.cluster);
      });
      b.requests.forEach(function (r) {
        if (/REQUESTED|REVIEWED|CONSOLIDATED|PENDING|SUBMITTED/i.test(String(r.status || '')))
          add('orange', 'Demande de sacs en attente', (r.request_code || r.id) + ' · ' + num(r.requested_qty) + ' sac(s)', '#bags', r.cluster);
        if (r.expires_at && new Date(r.expires_at) < new Date() && /APPROVED|PARTIAL/i.test(String(r.status || '')))
          add('rouge', 'Approbation expirée', r.request_code || r.id, '#bags', r.cluster);
        if (n(r.released_qty) > 0 && n(r.received_qty) < n(r.released_qty) && /RELEASED/i.test(String(r.status || '')))
          add('rouge', 'Écart de réception sacs', (r.request_code || r.id) + ' · libéré ' + num(r.released_qty) + ', reçu ' + num(r.received_qty), '#bags', r.cluster);
      });
      (b.pertes || []).forEach(function (p) {
        if (p.statut === 'SOUMIS')
          add('orange', 'Perte de sacs à décider (BM)', p.location_code + ' · ' + num(p.qty) + ' sac(s)', '#bags', null);
      });
      (b.inventaires || []).forEach(function (i) {
        if (i.reconciliation_status === 'HOLD')
          add('rouge', 'Écart d’inventaire sacherie en HOLD', i.location_code + ' · ' + esc(i.state) + ' · écart ' + num(n(i.counted_qty) - n(i.theoretical_qty)), '#bags', null);
      });
      b.clusterStock.forEach(function (s) {
        ['stock_cluster_vide', 'stock_chez_rt', 'stock_chez_producteur'].forEach(function (kcol) {
          if (n(s[kcol]) < 0) add('rouge', 'Stock sacherie négatif', s.cluster + ' · ' + kcol + ' = ' + num(s[kcol]), '#bags', s.cluster);
        });
      });

      var clusters = selOptions(c.clusters.map(function (x) { return [x.label, x.label]; }), cmdFilter.cluster);
      paint(head('Command Center', 'Supervision Field Buying : chaque alerte renvoie vers l’objet concerné.') +
        kpis([
          ['Alertes', String(alerts.length), 'au total'],
          ['Problèmes', String(alerts.filter(function (a) { return a.sev === 'rouge'; }).length), 'à traiter en priorité', alerts.some(function (a) { return a.sev === 'rouge'; }) ? 'danger' : ''],
          ['Attention', String(alerts.filter(function (a) { return a.sev === 'orange'; }).length), 'à surveiller', 'warn'],
          ['Périmètre', String(c.villages.length) + ' villages', c.rts.length + ' RT · ' + c.farmers.length + ' producteurs']
        ]) +
        '<section class="card"><div class="card-head"><div><h2>Filtres</h2></div></div><div class="ops-form-grid">' +
        field('Cluster', '<select id="cmdCluster"><option value="">Tous</option>' + clusters + '</select>') +
        field('Sévérité', '<select id="cmdSev"><option value="">Toutes</option>' +
          selOptions([['rouge', 'Problème'], ['orange', 'Attention']], cmdFilter.sev) + '</select>') +
        '</div></section>' +
        '<section class="card"><div class="card-head"><div><h2>Alertes</h2></div></div><div id="cmdTable"></div></section>');

      function apply() {
        var list = alerts.filter(function (a) {
          if (cmdFilter.cluster && normName(a.cluster) !== normName(cmdFilter.cluster)) return false;
          if (cmdFilter.sev && a.sev !== cmdFilter.sev) return false;
          return true;
        });
        list.sort(function (a, b) { return a.sev === b.sev ? 0 : a.sev === 'rouge' ? -1 : 1; });
        document.getElementById('cmdTable').innerHTML = table(['Sévérité', 'Alerte', 'Objet', 'Cluster', ''],
          list.slice(0, 300).map(function (a) {
            return '<tr><td>' + badge(a.sev === 'rouge' ? 'Problème' : 'Attention') + '</td>' +
              '<td>' + esc(a.type) + '</td><td><b>' + esc(a.objet) + '</b></td>' +
              '<td>' + esc(a.cluster || '—') + '</td>' +
              '<td><a class="btn secondary" href="' + a.lien + '">Ouvrir</a></td></tr>';
          }));
      }
      document.getElementById('cmdCluster').addEventListener('change', function () { cmdFilter.cluster = this.value; apply(); });
      document.getElementById('cmdSev').addEventListener('change', function () { cmdFilter.sev = this.value; apply(); });
      apply();
    });
}

/* ------------------------------------------------ Sustainability et Traceability */

function renderSustainability() {
  paint(head('Sustainability', 'Baselines, formations et actions correctives du Farmer Registry.') + skeletonPage(4));
  return sustainabilityData().then(function (rows) {
    var reg = rows.reduce(function (t, r) { return t + n(r.producers_registered); }, 0);
    var baseline = rows.reduce(function (t, r) { return t + n(r.sustainability_baseline_completed); }, 0);
    var trained = rows.reduce(function (t, r) { return t + n(r.trained_farmers); }, 0);
    var open = rows.reduce(function (t, r) { return t + n(r.open_corrective_actions); }, 0);
    paint(head('Sustainability', 'Baselines, formations et actions correctives du Farmer Registry.') +
      '<div class="notice info">La durabilité documente les pratiques : elle ne vaut pas certification automatique.</div>' +
      kpis([
        ['Producteurs couverts', num(reg), 'référentiel'],
        ['Baseline durabilité', num(baseline), reg ? num(baseline / reg * 100, 0) + ' % des producteurs' : ''],
        ['Producteurs formés', num(trained), 'formations enregistrées'],
        ['Actions correctives ouvertes', num(open), open ? 'à suivre' : 'aucune', open ? 'warn' : '']
      ]) +
      '<section class="card"><div class="card-head"><div><h2>Par village</h2></div></div>' +
      table(['Zone', 'Cluster', 'Village', 'Producteurs', 'Baseline', 'Formés', 'Actions ouvertes', 'Risque élevé'],
        rows.slice(0, 100).map(function (r) {
          return '<tr><td>' + esc(r.zone_label || r.zone_code || '—') + '</td>' +
            '<td>' + esc(r.cluster_label || r.cluster_code || '—') + '</td>' +
            '<td><b>' + esc(r.village_nom || '—') + '</b></td>' +
            '<td>' + num(r.producers_registered) + '</td><td>' + num(r.sustainability_baseline_completed) + '</td>' +
            '<td>' + num(r.trained_farmers) + '</td><td>' + num(r.open_corrective_actions) + '</td>' +
            '<td>' + num(r.high_risk_farmers) + '</td></tr>';
        })) + '</section>');
  });
}

function renderTraceability(seed) {
  paint(head('Traceability', 'Chaîne Farmer → Achat → Sacs → Lot → Warehouse → Transfer → Factory.') + skeletonRows(4));
  var html = head('Traceability', 'Chaîne Farmer → Achat → Sacs → Lot → Warehouse → Transfer → Factory.') +
    '<section class="card"><form class="searchbar" id="fbTraceForm">' +
    '<input id="fbTraceQ" type="search" placeholder="Farmer ID, producteur, RT, village, lot, sac…" value="' + esc(seed || '') + '" autocomplete="off">' +
    '<button class="btn primary" type="submit">Rechercher</button></form>' +
    '<div id="fbTraceOut">' + empty('Lancez une recherche pour suivre un élément de la chaîne.') + '</div></section>' +
    '<section class="card"><div class="card-head"><div><h2>Vue transversale</h2></div></div>' +
    '<p class="muted">La recherche complète multi-modules reste disponible dans Traceability 360.</p>' +
    '<div class="ops-actions"><a class="btn secondary" href="traceability.html">Ouvrir Traceability 360</a></div></section>';
  paint(html);
  function run(query) {
    var out = document.getElementById('fbTraceOut');
    if (!query) return;
    out.innerHTML = '<div class="empty">Recherche…</div>';
    /* Réutilise la routine de recherche E2E existante du module terrain. */
    client().then(function (cl) {
      return cl.rpc('field_traceability_search', { p_query: query });
    }).then(function (r) {
      if (r.error) throw new Error(r.error.message);
      var rows = r.data || [];
      out.innerHTML = rows.length ? table(
        ['Farmer ID', 'Producteur', 'Achat', 'Poids', 'Lot', 'Expédition', 'Camion', 'Réception', 'Sacs'],
        rows.map(function (x) {
          return '<tr><td class="mono">' + esc(x.farmer_id || '—') + '</td>' +
            '<td><b>' + esc(((x.producteur_nom || '') + ' ' + (x.producteur_prenoms || '')).trim() || '—') + '</b></td>' +
            '<td class="mono">' + esc(x.achat_local_id || x.achat_id || '—') + '</td>' +
            '<td>' + (x.achat_poids_net_kg != null ? num(x.achat_poids_net_kg) + ' kg' : '—') + '</td>' +
            '<td class="mono">' + esc(x.lot_code || '—') + '</td>' +
            '<td class="mono">' + esc(x.shipment_code || '—') + '</td>' +
            '<td>' + esc(x.vehicle_plate || '—') + '</td>' +
            '<td class="mono">' + esc(x.reception_id || '—') + '</td>' +
            '<td>' + (Array.isArray(x.bags) ? x.bags.length : '—') + '</td></tr>';
        })) : empty('Aucun élément trouvé pour « ' + query + ' ».');
    }).catch(function (e) {
      out.innerHTML = danger(e.message);
    });
  }
  var form = document.getElementById('fbTraceForm');
  if (form) form.addEventListener('submit', function (e) {
    e.preventDefault();
    run(document.getElementById('fbTraceQ').value.trim());
  });
  if (seed) run(seed);
  return Promise.resolve();
}

/* ==================== fiches 360°, photos et documents ====================
   Village, RT et Producteur deviennent des fiches individuelles consultables,
   modifiables et enrichissables, dans le shell Operations.

   Stockage des images — architecture existante réutilisée, aucune migration :
   · photo de profil RT et pièces d'identité → bucket PRIVÉ terrain-preuves
     (URL signée temporaire uniquement, jamais d'URL publique, jamais de
     base64 en table) + métadonnées dans la table preuves (entite_type='rt') ;
   · galerie village → bucket public photos (l'emplacement historique des
     photos de recensement) + métadonnées (légende, catégorie, agent, GPS)
     dans villages.data.galerie ;
   · chaque ajout est journalisé dans audit_log (lecture réservée au BM). */

var BUCKET_PRIVE = 'terrain-preuves';
var BUCKET_PHOTOS = 'photos';
var CATEGORIES_PHOTO = ['Entrée du village', 'Route d’accès', 'Pont', 'Piste', 'Zone de stockage',
  'Producteurs', 'Réunion communautaire', 'Point d’achat', 'Infrastructure', 'Autre'];

function auditLog(action, details) {
  client().then(function (c) {
    if (!c) return;
    c.from('audit_log').insert({ action: action, details: String(details || '').slice(0, 900), email: profile.nom || null })
      .then(function () {});
  });
}

/* Compression côté client. Les pièces d'identité gardent une qualité élevée :
   la lisibilité prime sur le poids. */
function compressImage(file, maxDim, quality) {
  return new Promise(function (resolve, reject) {
    var img = new Image();
    var url = URL.createObjectURL(file);
    img.onload = function () {
      var w = img.width, h = img.height;
      var k = Math.min(1, maxDim / Math.max(w, h));
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(w * k);
      canvas.height = Math.round(h * k);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob(function (blob) {
        if (blob) resolve(blob); else reject(new Error('Compression impossible'));
      }, 'image/jpeg', quality);
    };
    img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Image illisible')); };
    img.src = url;
  });
}

/* Sélecteur de photo avec aperçu avant validation : Ajouter → appareil photo
   (capture sur mobile) → APERÇU → Reprendre / Utiliser cette photo. */
function pickPhoto(opts) {
  return new Promise(function (resolve) {
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    if (opts && opts.capture) input.setAttribute('capture', 'environment');
    input.hidden = true;
    document.body.appendChild(input);
    input.addEventListener('change', function () {
      var file = input.files && input.files[0];
      input.remove();
      if (!file) return resolve(null);
      var overlay = document.createElement('div');
      overlay.className = 'ops-photo-preview';
      var url = URL.createObjectURL(file);
      overlay.innerHTML = '<div class="ops-photo-preview-box"><img alt="Aperçu de la photo" src="' + url + '">' +
        '<div class="ops-actions"><button class="btn primary" type="button" data-ok>Utiliser cette photo</button>' +
        '<button class="btn secondary" type="button" data-retry>Reprendre</button>' +
        '<button class="btn secondary" type="button" data-cancel>Annuler</button></div></div>';
      document.body.appendChild(overlay);
      overlay.querySelector('[data-ok]').onclick = function () { URL.revokeObjectURL(url); overlay.remove(); resolve(file); };
      overlay.querySelector('[data-retry]').onclick = function () { URL.revokeObjectURL(url); overlay.remove(); pickPhoto(opts).then(resolve); };
      overlay.querySelector('[data-cancel]').onclick = function () { URL.revokeObjectURL(url); overlay.remove(); resolve(null); };
    });
    input.click();
  });
}

/* Téléversement d'un document PRIVÉ (photo RT, pièce d'identité) : bucket
   terrain-preuves + ligne preuves + journal d'audit. Retourne le chemin. */
function uploadPrivateDoc(entiteType, entiteId, typePreuve, file, maxDim, quality) {
  return compressImage(file, maxDim, quality).then(function (blob) {
    return client().then(function (c) {
      var path = (profile.userId || 'agent') + '/' + entiteType + '/' + entiteId + '/' +
        typePreuve + '-' + Date.now().toString(36) + '.jpg';
      return c.storage.from(BUCKET_PRIVE).upload(path, blob, { contentType: 'image/jpeg' })
        .then(function (up) {
          if (up.error) throw new Error(up.error.message);
          return c.from('preuves').insert({
            id: (global.crypto && crypto.randomUUID) ? crypto.randomUUID() : uid(),
            entite_type: entiteType, entite_id: entiteId, type_preuve: typePreuve,
            storage_path: path, horodatage_client: new Date().toISOString(),
            created_by: profile.userId || null
          });
        }).then(function (r) {
          if (r.error) throw new Error(r.error.message);
          auditLog('document_ajoute', entiteType + ' ' + entiteId + ' · ' + typePreuve);
          FBStore.invalidate('docs:' + entiteType + ':' + entiteId);
          return path;
        });
    });
  });
}

/* URL signée temporaire (60 min) — la seule façon de voir un document privé. */
var signedCache = Object.create(null);
function signedUrl(path, bucket) {
  var key = (bucket || BUCKET_PRIVE) + '/' + path;
  var hit = signedCache[key];
  if (hit && Date.now() - hit.at < 50 * 60000) return Promise.resolve(hit.url);
  return client().then(function (c) {
    return c.storage.from(bucket || BUCKET_PRIVE).createSignedUrl(path, 3600).then(function (r) {
      if (r.error || !r.data) return null;
      signedCache[key] = { url: r.data.signedUrl, at: Date.now() };
      return r.data.signedUrl;
    });
  });
}

function docsFor(entiteType, entiteId) {
  return FBStore.get('docs:' + entiteType + ':' + entiteId, function () {
    return q('preuves', 'id,entite_type,entite_id,type_preuve,storage_path,horodatage_client,created_by', 60,
      function (r) { return r.eq('entite_type', entiteType).eq('entite_id', entiteId).order('horodatage_client', { ascending: false }); })
      .catch(function () { return []; });
  });
}
function latestDoc(docs, type) {
  return docs.filter(function (d) { return d.type_preuve === type; })[0] || null;
}

function addRtDoc(rtId, typePreuve) {
  pickPhoto({ capture: true }).then(function (file) {
    if (!file) return;
    /* Pièce d'identité : 1600 px / qualité 0,9 — la lisibilité prime.
       Photo de profil : 512 px / 0,72 comme historiquement. */
    var piece = typePreuve !== 'photo_profil';
    var host = document.getElementById('rtDocMsg');
    if (host) { host.className = 'muted'; host.textContent = 'Téléversement…'; }
    uploadPrivateDoc('rt', rtId, typePreuve, file, piece ? 1600 : 512, piece ? 0.9 : 0.72)
      .then(function () { render(); })
      .catch(function (e) {
        if (host) { host.className = 'ops-danger-text'; host.textContent = e.message; }
      });
  });
}

/* Galerie village : bucket public photos (emplacement historique) +
   métadonnées dans villages.data.galerie. */
function addVillagePhoto(villageId) {
  pickPhoto({ capture: true }).then(function (file) {
    if (!file) return;
    var legende = prompt('Légende de la photo (facultatif) :') || '';
    var cat = prompt('Catégorie (' + CATEGORIES_PHOTO.join(' / ') + ') :') || 'Autre';
    var host = document.getElementById('villageGalMsg');
    if (host) { host.className = 'muted'; host.textContent = 'Téléversement…'; }
    compressImage(file, 1280, 0.8).then(function (blob) {
      return client().then(function (c) {
        var path = villageId + '/gallery/' + Date.now().toString(36) + '.jpg';
        return c.storage.from(BUCKET_PHOTOS).upload(path, blob, { contentType: 'image/jpeg' })
          .then(function (up) {
            if (up.error) throw new Error(up.error.message);
            return base().then(function (cc) {
              var v = cc.vm[villageId];
              var data = (v && v.data) || {};
              var galerie = (data.galerie || []).concat([{
                path: path, legende: legende, categorie: cat,
                date: new Date().toISOString(), agent: profile.nom || '',
                gpsLat: null, gpsLng: null
              }]);
              data.galerie = galerie;
              return c.from('villages').update({ data: data }).eq('id', villageId);
            });
          }).then(function (r) {
            if (r.error) throw new Error(r.error.message);
            auditLog('village_photo_ajoutee', villageId + ' · ' + cat);
            FBStore.invalidate('base');
            render();
          });
      });
    }).catch(function (e) {
      if (host) { host.className = 'ops-danger-text'; host.textContent = e.message; }
    });
  });
}
/* Correctif sécurité du bucket « photos » : URL signée temporaire (1 h) dès qu'elle
   est disponible ; l'URL publique historique reste un repli tant que le bucket est
   public, ce qui permet de livrer ce code AVANT de rendre le bucket privé. */
var PHOTOS_SIGNEES = {};
function villagePhotoUrl(path) {
  var c = PHOTOS_SIGNEES[path];
  if (c && c.exp > Date.now()) return c.url;
  return (global.ANAGROCI_SUPABASE_URL || '') + '/storage/v1/object/public/' + BUCKET_PHOTOS + '/' + path;
}
function signerPhotosGalerie(paths, apres) {
  var manquants = (paths || []).filter(function (p) { var c = PHOTOS_SIGNEES[p]; return p && (!c || c.exp <= Date.now()); });
  if (!manquants.length) return;
  client().then(function (c) { return c ? c.storage.from(BUCKET_PHOTOS).createSignedUrls(manquants, 3600) : null; })
    .then(function (r) {
      if (!r || r.error || !r.data) return;
      var ajout = false;
      r.data.forEach(function (d) { if (d && d.signedUrl && d.path) { PHOTOS_SIGNEES[d.path] = { url: d.signedUrl, exp: Date.now() + 50 * 60 * 1000 }; ajout = true; } });
      if (ajout && apres) apres();
    })
    .catch(function () { /* repli silencieux : URL d'origine */ });
}
function archiveVillagePhoto(villageId, index) {
  if (!canEditTerrain()) return;
  base().then(function (cc) {
    var v = cc.vm[villageId];
    if (!v || !villageInScope(v) || !v.data || !v.data.galerie || !v.data.galerie[index]) return;
    v.data.galerie[index].archived = true;
    client().then(function (c) {
      c.from('villages').update({ data: v.data }).eq('id', villageId).then(function (r) {
        if (!r.error) { auditLog('village_photo_archivee', villageId); FBStore.invalidate('base'); render(); }
      });
    });
  });
}

/* Liens cliquables vers les fiches. */
function rtLink(r) {
  if (!r || !r.id) return '—';
  return '<a class="ops-link" href="#rt/' + encodeURIComponent(r.id) + '"><b>' + esc(r.nom || r.id) + '</b>' +
    (r.id_rt ? '<br><span class="muted mono">' + esc(r.id_rt) + '</span>' : '') + '</a>';
}
function villageLink(v) {
  if (!v || !v.id) return '—';
  return '<a class="ops-link" href="#villages/' + encodeURIComponent(v.id) + '"><b>' + esc(v.village || v.id) + '</b></a>';
}
function farmerLink(f) {
  if (!f || !f.producteur_id) return '—';
  return '<a class="ops-link" href="#farmers/' + encodeURIComponent(f.producteur_id) + '">' +
    '<span class="mono">' + esc(f.farmer_id || '—') + '</span> · <b>' + esc(f.nom) + '</b></a>';
}
function avatarHtml(url, alt) {
  return url
    ? '<img class="ops-avatar" alt="' + esc(alt) + '" src="' + esc(url) + '">'
    : '<div class="ops-avatar ops-avatar-empty" aria-label="Aucune photo">👤</div>';
}

/* --------------------------------- FICHE RT 360° ----------------------------- */

var RT_TABS = [['overview', 'Vue d’ensemble'], ['profil', 'Profil terrain'], ['producteurs', 'Producteurs'],
  ['achats', 'Achats'], ['sacherie', 'Sacherie'], ['caisse', 'Caisse'], ['documents', 'Documents & Photos'],
  ['historique', 'Historique']];

function renderRtFiche(rtId, tab) {
  tab = RT_TABS.some(function (t) { return t[0] === tab; }) ? tab : 'overview';
  paint(head('Fiche RT', 'Chargement…', '<a class="btn secondary" href="#rt/rts">← RT & Villages</a>') + skeletonPage(6));

  return Promise.all([base(), docsFor('rt', rtId), loadProfile()]).then(function (rs) {
    var c = rs[0], docs = rs[1];
    var r = c.rm[rtId];
    if (!r) {
      paint(head('Fiche RT', 'RT introuvable.', '<a class="btn secondary" href="#rt/rts">← RT & Villages</a>') +
        empty('Aucun RT ne porte cet identifiant.'));
      return;
    }
    var d = derive(c);
    var rd = r.data || {};
    var act = rd.activite || '—';
    var isProd = /producteur/i.test(String(act)) || rd.estProducteur === 'OUI';
    var t = normPhone(r.telephone), k = normName(r.nom);
    var asFarmer = c.farmers.filter(function (f) {
      return f.village_id === r.village_id && t && t.length >= 8 && normPhone(f.telephone) === t;
    })[0];
    var mesProducteurs = c.farmers.filter(function (f) { return f.rt_id === r.id; });
    var mesAchats = c.achats.filter(function (a) { return a.rt_id === r.id; });
    var photo = latestDoc(docs, 'photo_profil');
    var recto = latestDoc(docs, 'piece_recto');
    var verso = latestDoc(docs, 'piece_verso');
    var village = c.vm[r.village_id];

    var actions =
      (canEditTerrain() && villageInScope(village) ? '<button class="btn primary" type="button" onclick="ANAGROCI_FB.openRtForm(null,\'' + esc(r.id) + '\')">Modifier</button>' : '') +
      (isProd ? (asFarmer
        ? '<a class="btn secondary" href="#farmers/' + encodeURIComponent(asFarmer.producteur_id) + '">Voir sa fiche Producteur</a>'
        : '<button class="btn primary" type="button" onclick="ANAGROCI_FB.rtToFarmer(\'' + esc(r.id) + '\')">Enrôler comme producteur</button>') : '') +
      '<a class="btn secondary" href="#rt/rts">← RT & Villages</a>';

    function headerCard(photoUrl) {
      return '<section class="card ops-fiche-head"><div class="ops-fiche-id">' +
        avatarHtml(photoUrl, 'Photo de ' + r.nom) +
        '<div><h2>' + esc(r.nom) + '</h2>' +
        '<p class="mono muted">' + esc(r.id_rt || r.id) + '</p>' +
        '<p>' + (village ? villageLink(village) : esc(r.village_nom || '—')) +
        ' · ' + esc(r.cluster || '—') + ' · ' + esc(zoneOfCluster(c, r.cluster)) + '</p>' +
        '<p>' + esc(r.telephone || '—') + ' · ' + badge(r.statut) + ' ' +
        (isProd ? badge('Producteur') : '') + ' <span class="muted">' + esc(act) + '</span></p>' +
        '</div></div>' +
        (canEditTerrain() && villageInScope(village) ? '<div class="ops-actions">' +
          '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.addRtDoc(\'' + esc(r.id) + '\',\'photo_profil\')">' +
          (photo ? 'Remplacer la photo' : '📷 Ajouter une photo') + '</button>' +
          '<button class="btn secondary" type="button" onclick="location.hash=\'#rt/' + encodeURIComponent(r.id) + '/documents\'">Pièce d’identité</button>' +
          '</div>' : '') + '</section>';
    }
    function tabsBar() {
      return '<div class="ops-passport-tabs">' + RT_TABS.map(function (x) {
        return '<a class="' + (tab === x[0] ? 'active' : '') + '" href="#rt/' + encodeURIComponent(r.id) + '/' + x[0] + '">' + esc(x[1]) + '</a>';
      }).join('') + '</div>';
    }
    function defGrid(pairs) {
      return '<div class="ops-def-grid">' + pairs.map(function (x) {
        return '<div><small>' + esc(x[0]) + '</small><b>' + esc(x[1] == null || x[1] === '' ? '—' : x[1]) + '</b></div>';
      }).join('') + '</div>';
    }

    var body = '';
    if (tab === 'overview') {
      body = kpis([
        ['Producteurs rattachés', String(mesProducteurs.length), 'Farmer Registry'],
        ['Achats campagne', mt(d.byRtBuy[r.id] || 0), mesAchats.length + ' achat(s)'],
        ['Dernière activité', date(d.lastRtBuy[r.id]), 'dernier achat'],
        ['Score', rd.score != null ? rd.score + ' / 100' : '—', esc(rd.reputation || '')],
        ['Documents', String(docs.length), (recto && verso) ? 'pièce complète ✓' : 'pièce à compléter', (recto && verso) ? '' : 'warn']
      ]) + '<section class="card"><div class="card-head"><div><h2>Identité & rattachement</h2></div></div>' +
        defGrid([['Nom', r.nom], ['RT ID', r.id_rt], ['Téléphone', r.telephone],
          ['Téléphone secondaire', rd.telephoneSecondaire], ['Village', r.village_nom],
          ['Cluster', r.cluster], ['Zone', zoneOfCluster(c, r.cluster)], ['Statut', r.statut],
          ['Activité', act], ['Producteur lui-même', isProd ? 'OUI' : 'NON'],
          ['Créé le', date(rd.createdAt || r.created_at)], ['Créé par', rd.createdBy]]) + '</section>';
    } else if (tab === 'profil') {
      body = '<section class="card"><div class="card-head"><div><h2>Profil terrain</h2></div></div>' +
        defGrid([['Expérience achat RCN', rd.experienceAnnees != null ? rd.experienceAnnees + ' an(s)' : null],
          ['Producteurs mobilisables', rd.nbProducteurs],
          ['Volume potentiel', rd.volumePotentielMT != null ? num(rd.volumePotentielMT, 1) + ' MT' : null],
          ['Zone d’influence', rd.zoneInfluence], ['Disponibilité', rd.disponibilite],
          ['Moyen de déplacement', rd.deplacement], ['Instruction', rd.instruction],
          ['Smartphone', rd.smartphone ? 'Oui' : 'Non'], ['Compte bancaire', rd.compteBancaire ? 'Oui' : 'Non'],
          ['Compte Wave', rd.compteWave ? 'Oui' : 'Non'],
          ['Tonnage engagé', rd.perf && rd.perf.tonnageEngage != null ? num(rd.perf.tonnageEngage, 1) + ' MT' : null],
          ['Tonnage livré', rd.perf && rd.perf.tonnageLivre != null ? num(rd.perf.tonnageLivre, 1) + ' MT' : null],
          ['Réputation', rd.reputation], ['Observations', rd.notes]]) + '</section>';
    } else if (tab === 'producteurs') {
      body = '<section class="card">' + table(['Producteur', 'Village', 'Potentiel', 'Achats campagne', 'Dernière activité'],
        mesProducteurs.map(function (f) {
          var fa = c.achats.filter(function (a) { return a.producteur_id === f.producteur_id; });
          var kg = fa.reduce(function (s, a) { return s + n(a.poids_net); }, 0);
          return '<tr><td>' + farmerLink(f) + '</td><td>' + esc(f.village_nom || '—') + '</td>' +
            '<td>' + (f.last_purchase_kg != null ? num(f.last_purchase_kg) + ' kg' : '—') + '</td>' +
            '<td>' + mt(kg) + '</td><td>' + date(f.last_purchase_date) + '</td></tr>';
        })) + '</section>';
    } else if (tab === 'achats') {
      body = '<section class="card">' + table(['Date', 'Producteur', 'Poids net', 'Sacs', 'Montant', 'Validation', 'Stock'],
        mesAchats.map(function (a) {
          var f = c.farmers.filter(function (x) { return x.producteur_id === a.producteur_id; })[0];
          return '<tr><td>' + date(a.date) + '</td><td>' + (f ? farmerLink(f) : esc(a.producteur_nom || '—')) + '</td>' +
            '<td>' + num(a.poids_net) + ' kg</td><td>' + n(a.nb_sacs) + '</td>' +
            '<td>' + money(a.montant) + '</td><td>' + badge(a.statut_validation) + '</td>' +
            '<td>' + badge(a.stock_statut) + '</td></tr>';
        })) + '</section>';
    } else if (tab === 'sacherie') {
      return bagsData().then(function (b) {
        var stock = b.rtStock.filter(function (s) { return s.rt_id === r.id; })[0];
        var reqs = b.requests.filter(function (x) { return x.rt_id === r.id; });
        paint(headHtml(null) + tabsBar() +
          kpis([
            ['Sous responsabilité', stock ? num(stock.total_sous_responsabilite) : '0', 'sacs'],
            ['Vides', stock ? num(stock.vides) : '0', ''],
            ['Pleins', stock ? num(stock.pleins) : '0', ''],
            ['Dernier mouvement', stock ? date(stock.derniere_activite) : '—', '']
          ]) +
          '<section class="card"><div class="card-head"><div><h2>Demandes de sacs</h2></div></div>' +
          table(['Référence', 'Demandé', 'Approuvé', 'Libéré', 'Reçu', 'Statut'],
            reqs.map(function (x) {
              return '<tr><td class="mono">' + esc(x.request_code || x.id) + '</td><td>' + num(x.requested_qty) + '</td>' +
                '<td>' + num(x.approved_qty) + '</td><td>' + num(x.released_qty) + '</td>' +
                '<td>' + num(x.received_qty) + '</td><td>' + badge(x.status) + '</td></tr>';
            })) + '</section>');
      });
    } else if (tab === 'caisse') {
      return cashAuditData(r.id).then(function(data){
        paint(headHtml(null)+tabsBar()+cashAuditView(data,r.id));cashAuditBind(data,r.id);
      });
    } else if (tab === 'documents') {
      body = '<div class="notice info"><b>Documents privés :</b> les photos et pièces d’identité sont stockées dans un ' +
        'espace privé et consultées par lien signé temporaire — aucune adresse publique permanente.</div>' +
        '<div class="grid-2">' +
        '<section class="card"><div class="card-head"><div><h2>Photo de profil</h2></div></div>' +
        '<div id="rtPhotoBox" class="ops-doc-box">' + (photo ? '<div class="skeleton skeleton-row"></div>' : avatarHtml(null, '')) + '</div>' +
        (canEditTerrain() && villageInScope(village) ? '<div class="ops-actions">' +
          '<button class="btn primary" type="button" onclick="ANAGROCI_FB.addRtDoc(\'' + esc(r.id) + '\',\'photo_profil\')">📷 ' + (photo ? 'Remplacer' : 'Prendre une photo') + '</button></div>' : '') +
        '</section>' +
        '<section class="card"><div class="card-head"><div><h2>Pièce d’identité</h2></div></div>' +
        defGrid([['Type', rd.pieceType || 'CNI'], ['Recto', recto ? 'disponible ✓' : 'manquant'],
          ['Verso', verso ? 'disponible ✓' : 'manquant'],
          ['Enregistrée le', recto ? date(recto.horodatage_client) : '—']]) +
        '<div id="rtRectoBox" class="ops-doc-box">' + (recto ? '<div class="skeleton skeleton-row"></div>' : '<span class="muted">Recto non fourni</span>') + '</div>' +
        '<div id="rtVersoBox" class="ops-doc-box">' + (verso ? '<div class="skeleton skeleton-row"></div>' : '<span class="muted">Verso non fourni</span>') + '</div>' +
        (canEditTerrain() && villageInScope(village) ? '<div class="ops-actions">' +
          '<button class="btn primary" type="button" onclick="ANAGROCI_FB.addRtDoc(\'' + esc(r.id) + '\',\'piece_recto\')">📷 ' + (recto ? 'Remplacer le recto' : 'Prendre le recto') + '</button>' +
          '<button class="btn primary" type="button" onclick="ANAGROCI_FB.addRtDoc(\'' + esc(r.id) + '\',\'piece_verso\')">📷 ' + (verso ? 'Remplacer le verso' : 'Prendre le verso') + '</button></div>' : '') +
        '<div id="rtDocMsg" class="muted"></div></section></div>' +
        '<section class="card"><div class="card-head"><div><h2>Tous les documents</h2></div></div>' +
        table(['Type', 'Date', 'Chemin'], docs.map(function (x) {
          return '<tr><td>' + badge(x.type_preuve) + '</td><td>' + date(x.horodatage_client) + '</td>' +
            '<td class="mono muted">' + esc(String(x.storage_path).split('/').pop()) + '</td></tr>';
        })) + '</section>';
    } else if (tab === 'historique') {
      var evts = [];
      if (rd.createdAt) evts.push([rd.createdAt, 'Création du RT', rd.createdBy || '—']);
      (rd.historique || []).forEach(function (h) { evts.push([h.date, h.type + ' — ' + (h.note || ''), h.par || '—']); });
      docs.forEach(function (x) { evts.push([x.horodatage_client, 'Document ajouté : ' + x.type_preuve, '—']); });
      if (asFarmer) evts.push([null, 'Enrôlé comme producteur : ' + (asFarmer.farmer_id || ''), '—']);
      evts.sort(function (a, b) { return new Date(b[0] || 0) - new Date(a[0] || 0); });
      body = '<section class="card">' + table(['Date', 'Événement', 'Par'], evts.map(function (e) {
        return '<tr><td>' + date(e[0]) + '</td><td>' + esc(e[1]) + '</td><td>' + esc(e[2]) + '</td></tr>';
      })) + '</section>' +
        '<div class="notice info">Le journal détaillé (lecture Branch Manager) reste dans le registre d’audit central.</div>';
    }

    function headHtml(photoUrl) {
      return head(r.nom, 'Fiche RT 360° · consultation, modification et documents.', actions) + headerCard(photoUrl);
    }
    paint(headHtml(null) + tabsBar() + body);

    /* Chargement paresseux des images signées après le rendu. */
    if (photo) signedUrl(photo.storage_path).then(function (u) {
      var box = document.querySelector('.ops-fiche-id .ops-avatar');
      if (u && box) box.outerHTML = avatarHtml(u, 'Photo de ' + r.nom);
      var b2 = document.getElementById('rtPhotoBox');
      if (u && b2) b2.innerHTML = '<img class="ops-doc-img" alt="Photo de profil" src="' + esc(u) + '">';
    });
    if (tab === 'documents') {
      if (recto) signedUrl(recto.storage_path).then(function (u) {
        var b = document.getElementById('rtRectoBox');
        if (u && b) b.innerHTML = '<img class="ops-doc-img" alt="Pièce d’identité — recto" src="' + esc(u) + '">';
      });
      if (verso) signedUrl(verso.storage_path).then(function (u) {
        var b = document.getElementById('rtVersoBox');
        if (u && b) b.innerHTML = '<img class="ops-doc-img" alt="Pièce d’identité — verso" src="' + esc(u) + '">';
      });
    }
  });
}

/* ------------------------------- FICHE VILLAGE 360° -------------------------- */

var VILLAGE_TABS = [['overview', 'Vue d’ensemble'], ['identification', 'Identification'],
  ['organisation', 'Organisation'], ['production', 'Production'], ['concurrence', 'Concurrence'],
  ['accessibilite', 'Accessibilité'], ['paiement', 'Paiement'], ['rts', 'RT'],
  ['risques', 'Risques & Évaluation'], ['producteurs', 'Producteurs'], ['galerie', 'Galerie'],
  ['historique', 'Historique']];

function renderVillageFiche(vid, tab) {
  tab = VILLAGE_TABS.some(function (t) { return t[0] === tab; }) ? tab : 'overview';
  paint(head('Fiche Village', 'Chargement…', '<a class="btn secondary" href="#rt/villages">← Villages</a>') + skeletonPage(6));

  return Promise.all([base(), loadProfile()]).then(function (rs) {
    var c = rs[0];
    var v = c.vm[vid];
    if (!v) {
      paint(head('Fiche Village', 'Village introuvable.', '<a class="btn secondary" href="#rt/villages">← Villages</a>') +
        empty('Aucun village ne porte cet identifiant.'));
      return;
    }
    var d = derive(c);
    var vd = v.data || {};
    var s1 = vd.s1 || {}, s2 = vd.s2 || {}, s3 = vd.s3 || {}, s4 = vd.s4 || {}, s5 = vd.s5 || {},
        s6 = vd.s6 || {}, s7 = vd.s7 || {}, s8 = vd.s8 || {}, s9 = vd.s9 || {};
    var mesRts = d.rtByVillage[v.id] || [];
    var mesProducteurs = c.farmers.filter(function (f) { return f.village_id === v.id; });
    var galerie = (vd.galerie || []).filter(function (g) { return !g.archived; });

    var actions =
      (canEditTerrain() && villageInScope(v) ? '<button class="btn primary" type="button" onclick="ANAGROCI_FB.openVillageForm(\'' + esc(v.id) + '\')">Modifier</button>' +
        '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.addVillagePhoto(\'' + esc(v.id) + '\')">📷 Ajouter une photo</button>' : '') +
      '<a class="btn secondary" href="#villages/' + encodeURIComponent(v.id) + '/galerie">Galerie (' + galerie.length + ')</a>' +
      (villageCoords(v) ? '<button class="btn secondary" type="button" onclick="ANAGROCI_FB.voirSurCarte(\'' + esc(v.id) + '\')">Voir sur la carte</button>' : '') +
      '<a class="btn secondary" href="#rt/recherche">← Recherche</a>' +
      '<a class="btn secondary" href="#rt/villages">← Villages</a>';

    function tabsBar() {
      return '<div class="ops-passport-tabs">' + VILLAGE_TABS.map(function (x) {
        return '<a class="' + (tab === x[0] ? 'active' : '') + '" href="#villages/' + encodeURIComponent(v.id) + '/' + x[0] + '">' + esc(x[1]) + '</a>';
      }).join('') + '</div>';
    }
    function defGrid(pairs) {
      return '<div class="ops-def-grid">' + pairs.map(function (x) {
        return '<div><small>' + esc(x[0]) + '</small><b>' + esc(x[1] == null || x[1] === '' ? '—' : x[1]) + '</b></div>';
      }).join('') + '</div>';
    }
    function oui(b) { return b === true ? 'Oui' : b === false ? 'Non' : null; }

    var headHtml = head(v.village, 'Fiche Village 360° · recensement, RT, producteurs et galerie.', actions) +
      kpis([
        ['Cluster', esc(v.cluster || '—'), 'zone ' + esc(zoneOfCluster(c, v.cluster))],
        ['Statut', esc(v.statut || '—'), ''],
        ['Score', v.score != null ? v.score + ' / 100' : '—', 'évaluation s9'],
        ['Potentiel', s3.potentielMT != null ? num(s3.potentielMT, 1) + ' MT' : '—', 'sécurisé : ' + (s3.potentielSecuriseMT != null ? num(s3.potentielSecuriseMT, 1) + ' MT' : '—')],
        ['Producteurs', String(mesProducteurs.length), 'recensés'],
        ['RT', String(mesRts.length), mesRts.map(function (x) { return x.nom; }).join(', ') || 'aucun'],
        ['Acheté campagne', mt(d.byVillageBuy[v.id] || 0), ''],
        ['Photos', String(galerie.length), 'galerie de recensement']
      ]);

    var body = '';
    if (tab === 'overview') {
      body = '<div class="grid-2"><section class="card"><div class="card-head"><div><h2>Synthèse</h2></div></div>' +
        defGrid([['Village', v.village], ['Région', v.region || s1.region], ['Département', v.departement || s1.departement],
          ['Sous-préfecture', s1.sousPrefecture], ['GPS', v.gps_lat != null ? num(v.gps_lat, 5) + ', ' + num(v.gps_lng, 5) : null],
          ['Distance hub', s1.distanceHubRoutiere != null ? num(s1.distanceHubRoutiere, 1) + ' km (validée)' : (s1.distanceHub != null ? num(s1.distanceHub, 1) + ' km (saisie)' : null)],
          ['Enquêteur', s1.enqueteur], ['Date de visite', date(s1.dateVisite)],
          ['Décision', s9.decision]]) + '</section>' +
        '<section class="card"><div class="card-head"><div><h2>Accès rapide</h2></div></div><div class="quick-grid">' +
        '<a class="quick" href="#villages/' + encodeURIComponent(v.id) + '/producteurs"><b>Producteurs</b><span>' + mesProducteurs.length + ' recensés</span><em>Ouvrir →</em></a>' +
        '<a class="quick" href="#villages/' + encodeURIComponent(v.id) + '/rts"><b>RT</b><span>' + mesRts.length + ' affecté(s)</span><em>Ouvrir →</em></a>' +
        '<a class="quick" href="#villages/' + encodeURIComponent(v.id) + '/galerie"><b>Galerie</b><span>' + galerie.length + ' photo(s)</span><em>Ouvrir →</em></a>' +
        '<a class="quick" href="#hubs/' + encodeURIComponent(v.cluster || '') + '"><b>Cluster</b><span>' + esc(v.cluster || '—') + '</span><em>Ouvrir →</em></a>' +
        '</div></section></div>';
    } else if (tab === 'identification') {
      body = '<section class="card">' + defGrid([['Village', s1.village || v.village], ['Cluster', s1.cluster || v.cluster],
        ['Région', s1.region], ['Département', s1.departement], ['Sous-préfecture', s1.sousPrefecture],
        ['Latitude', s1.gpsLat], ['Longitude', s1.gpsLng],
        ['Distance hub (saisie)', s1.distanceHub != null ? num(s1.distanceHub, 1) + ' km' : null],
        ['Distance routière validée', s1.distanceHubRoutiere != null ? num(s1.distanceHubRoutiere, 1) + ' km' : null],
        ['Enquêteur', s1.enqueteur], ['Date de visite', date(s1.dateVisite)]]) + '</section>';
    } else if (tab === 'organisation') {
      body = '<section class="card">' + defGrid([
        ['Chef de village', s2.chef && s2.chef.nom], ['Chef — téléphone', s2.chef && s2.chef.telephone],
        ['Chef — influence', s2.chef && s2.chef.influence],
        ['Leader communautaire', s2.leader && s2.leader.nom], ['Leader — téléphone', s2.leader && s2.leader.telephone],
        ['Président coopérative', s2.president && s2.president.nom],
        ['Coopérative', s2.president && s2.president.cooperative]]) + '</section>';
    } else if (tab === 'production') {
      body = '<section class="card">' + defGrid([
        ['Producteurs estimés', s3.nbProducteurs], ['Production moyenne', s3.prodMoyenneKg != null ? num(s3.prodMoyenneKg) + ' kg' : null],
        ['Potentiel', s3.potentielMT != null ? num(s3.potentielMT, 1) + ' MT' : null],
        ['Potentiel sécurisé', s3.potentielSecuriseMT != null ? num(s3.potentielSecuriseMT, 1) + ' MT' : null],
        ['Période forte', s3.periodeForte]]) + '</section>';
    } else if (tab === 'concurrence') {
      body = '<section class="card"><div class="card-head"><div><h2>Acheteurs concurrents</h2></div></div>' +
        table(['Acheteur', 'Volume estimé'], (s4.acheteurs || []).map(function (a) {
          return '<tr><td><b>' + esc(a.nom) + '</b></td><td>' + (a.volumeEstime != null ? num(a.volumeEstime, 1) + ' MT' : '—') + '</td></tr>';
        })) + '</section>' +
        '<section class="card">' + defGrid([['Dominant', s4.dominant && s4.dominant.nom],
          ['Dominant — téléphone', s4.dominant && s4.dominant.telephone],
          ['Commentaires', s4.dominant && s4.dominant.commentaires]]) + '</section>';
    } else if (tab === 'accessibilite') {
      body = '<section class="card">' + defGrid([
        ['Type d’accès', s5.typeAcces], ['Note route', s5.noteRoute != null ? s5.noteRoute + ' / 10' : null],
        ['Route bitumée', oui(s5.routeBitumee)], ['Piste praticable', oui(s5.pistePraticable)],
        ['Accessible en saison des pluies', oui(s5.accessiblePluies)],
        ['Camion 10 T', oui(s5.camion10T)], ['Camion 30 T', oui(s5.camion30T)]]) + '</section>';
    } else if (tab === 'paiement') {
      var res = s6.reseau || {}, mm = s6.mobileMoney || {};
      body = '<section class="card">' + defGrid([
        ['Réseau Orange', oui(res.Orange)], ['Réseau MTN', oui(res.MTN)], ['Réseau Moov', oui(res.Moov)],
        ['Orange Money', oui(mm.OrangeMoney)], ['Wave', oui(mm.Wave)], ['MTN Money', oui(mm.MTNMoney)],
        ['Banque', s6.banque && s6.banque.nom],
        ['Distance banque', s6.banque && s6.banque.distance != null ? num(s6.banque.distance, 1) + ' km' : null],
        ['Préférence', typeof s6.preference === 'string' ? s6.preference : null]]) + '</section>';
    } else if (tab === 'rts') {
      body = '<section class="card"><div class="card-head"><div><h2>RT affectés</h2></div></div>' +
        table(['RT', 'Téléphone', 'Statut', 'Producteurs', 'Achats'], mesRts.map(function (r) {
          return '<tr><td>' + rtLink(r) + '</td><td>' + esc(r.telephone || '—') + '</td>' +
            '<td>' + badge(r.statut) + '</td><td>' + (d.farmersByRt[r.id] || 0) + '</td>' +
            '<td>' + mt(d.byRtBuy[r.id] || 0) + '</td></tr>';
        })) + '</section>' +
        '<section class="card"><div class="card-head"><div><h2>Candidats RT du recensement</h2>' +
        '<p class="muted">Photos et pièces migrées vers le stockage privé — servies par URL signée temporaire.</p></div></div>' +
        table(['Photo', 'Nom', 'Téléphone', 'Activité', 'Réputation', 'Pièce', 'Équipement'], (s7.candidats || []).map(function (x, ci) {
          /* Depuis la migration, les images vivent sous photoPath / pieceRectoPath /
             pieceVersoPath (bucket privé) — plus jamais en base64 dans le JSONB. */
          return '<tr><td>' + (x.photoPath
              ? '<span class="ops-avatar ops-avatar-mini" id="cdPhoto' + ci + '"><span class="ops-avatar-empty">👤</span></span>'
              : '<span class="ops-avatar ops-avatar-mini"><span class="ops-avatar-empty">👤</span></span>') + '</td>' +
            '<td><b>' + esc(x.nom) + '</b></td><td>' + esc(x.telephone || '—') + '</td>' +
            '<td>' + esc(x.activite || '—') + '</td><td>' + esc(x.reputation || '—') + '</td>' +
            '<td>' + [x.pieceRectoPath && 'recto ✓', x.pieceVersoPath && 'verso ✓'].filter(Boolean).join(' · ') + '</td>' +
            '<td>' + [x.smartphone && 'Smartphone', x.compteBancaire && 'Banque', x.compteWave && 'Wave']
              .filter(Boolean).join(' · ') + '</td></tr>';
        })) + '</section>';
    } else if (tab === 'risques') {
      body = '<section class="card"><div class="card-head"><div><h2>Conformité</h2></div></div>' + defGrid([
        ['Village dans la zone du cluster', oui(s8.zoneCluster)], ['Carte pisteur', oui(s8.cartePisteur)],
        ['Pas de conflit foncier', oui(s8.pasConflitFoncier)], ['Pas de conflit communautaire', oui(s8.pasConflitCommunautaire)],
        ['Risques signalés', s8.risques]]) + '</section>' +
        '<section class="card"><div class="card-head"><div><h2>Évaluation</h2></div></div>' + defGrid([
          ['Potentiel', s9.potentiel20 != null ? s9.potentiel20 + ' / 20' : null],
          ['Route', s9.route20 != null ? s9.route20 + ' / 20' : null],
          ['Disponibilité RT', s9.dispoRT20 != null ? s9.dispoRT20 + ' / 20' : null],
          ['Risque concurrentiel', s9.risqueConcurrentiel20 != null ? s9.risqueConcurrentiel20 + ' / 20' : null],
          ['Faisabilité paiement', s9.faisabilitePaiement20 != null ? s9.faisabilitePaiement20 + ' / 20' : null],
          ['Score', v.score != null ? v.score + ' / 100' : null], ['Décision', s9.decision]]) + '</section>';
    } else if (tab === 'producteurs') {
      body = '<section class="card">' + table(['Producteur', 'Téléphone', 'RT', 'Statut', 'Dernier achat'],
        mesProducteurs.map(function (f) {
          var r = c.rm[f.rt_id];
          return '<tr><td>' + farmerLink(f) + '</td><td>' + esc(f.telephone || '—') + '</td>' +
            '<td>' + (r ? rtLink(r) : '—') + '</td><td>' + badge(f.operational_status || 'Enrôlé') + '</td>' +
            '<td>' + date(f.last_purchase_date) + '</td></tr>';
        })) + '</section>';
    } else if (tab === 'galerie') {
      signerPhotosGalerie(galerie.map(function (g) { return g.path; }), function () {
        if (String(global.location && global.location.hash || '').indexOf('/galerie') >= 0) renderVillageFiche(vid, 'galerie');
      });
      body = '<div class="notice info">Photos de recensement — recommandées, jamais bloquantes. ' +
        'Prise directe à l’appareil photo sur mobile.</div>' +
        (canEditTerrain() && villageInScope(v) ? '<div class="ops-actions" style="margin-bottom:12px">' +
          '<button class="btn primary" type="button" onclick="ANAGROCI_FB.addVillagePhoto(\'' + esc(v.id) + '\')">📷 Prendre une photo</button>' +
          '</div><div id="villageGalMsg"></div>' : '') +
        (galerie.length ? '<div class="ops-gallery">' + galerie.map(function (g, i) {
          return '<figure class="ops-gallery-item">' +
            '<a href="' + esc(villagePhotoUrl(g.path)) + '" target="_blank" rel="noopener">' +
            '<img loading="lazy" alt="' + esc(g.legende || g.categorie || 'Photo du village') + '" src="' + esc(villagePhotoUrl(g.path)) + '"></a>' +
            '<figcaption><b>' + esc(g.categorie || 'Autre') + '</b><br>' + esc(g.legende || '') +
            '<br><span class="muted">' + date(g.date) + (g.agent ? ' · ' + esc(g.agent) : '') + '</span>' +
            (canEditTerrain() && villageInScope(v) ? '<br><button class="btn secondary" type="button" onclick="ANAGROCI_FB.archiveVillagePhoto(\'' + esc(v.id) + '\',' + i + ')">Archiver</button>' : '') +
            '</figcaption></figure>';
        }).join('') + '</div>' : empty('Aucune photo pour ce village — ajoutez la première.'));
    } else if (tab === 'historique') {
      var evts = [];
      if (vd.createdAt) evts.push([vd.createdAt, 'Recensement du village', vd.createdBy || '—']);
      if (vd.updatedAt) evts.push([vd.updatedAt, 'Fiche modifiée', vd.updatedBy || '—']);
      (vd.galerie || []).forEach(function (g) { evts.push([g.date, 'Photo ajoutée : ' + (g.categorie || 'Autre'), g.agent || '—']); });
      evts.sort(function (a, b) { return new Date(b[0] || 0) - new Date(a[0] || 0); });
      body = '<section class="card">' + table(['Date', 'Événement', 'Par'], evts.map(function (e) {
        return '<tr><td>' + date(e[0]) + '</td><td>' + esc(e[1]) + '</td><td>' + esc(e[2]) + '</td></tr>';
      })) + '</section>';
    }

    paint(headHtml + tabsBar() + body);
    if (tab === 'rts') {
      (s7.candidats || []).forEach(function (x, ci) {
        if (!x.photoPath) return;
        signedUrl(x.photoPath).then(function (u) {
          var slot = document.getElementById('cdPhoto' + ci);
          if (u && slot) slot.innerHTML = '<img loading="lazy" alt="Photo du candidat" src="' + esc(u) + '">';
        });
      });
    }
  });
}

/* ------------------------------------------------------------------- routeur */

function paint(html) { if (root) root.innerHTML = html; }

var ROUTES = {
  overview: function () { return renderOverview(); },
  purchases: function (p) { return renderPurchases(p[1], p[2]); },
  census: function () { return renderCensus(); },
  farmers: function (p) { return renderFarmers(p[1], p[2]); },
  rt: function (p) { return renderRt(p[1], p[2]); },
  villages: function (p) { return renderVillageFiche(p[1], p[2]); },
  hubs: function (p) { return renderHubs(p[1]); },
  bags: function (p) { return renderBags(p[1], p[2]); },
  cash: function () { return renderCash(); },
  sync: function () { return renderSync(); },
  command: function () { return renderCommand(); },
  sustainability: function () { return renderSustainability(); },
  traceability: function (p) { return renderTraceability(p[1]); },
  /* Coopératives AFLP : rubrique de FIELD BUYING, moteur dans aflp-cooperatives.js
     (mêmes tables producteurs/achats, aucune base parallèle). */
  cooperatives: function (p) {
    if (global.ANAGROCI_COOP && global.ANAGROCI_COOP.render) return global.ANAGROCI_COOP.render(p);
    paint(head('Coopératives AFLP', 'Module en cours de chargement…') + skeletonPage(4));
    return new Promise(function (resolve) { setTimeout(function () { resolve(global.ANAGROCI_COOP ? global.ANAGROCI_COOP.render(p) : null); }, 600); });
  },
  /* Observatoire agronomique AFLP 2027 (pilote) : rubrique de FIELD BUYING, moteur dans
     observatoire.js (tables pheno_*, file hors ligne dédiée, aucune écriture dans farmer_visits). */
  observatoire: function (p) {
    if (global.ANAGROCI_OBSERVATOIRE && global.ANAGROCI_OBSERVATOIRE.render) return global.ANAGROCI_OBSERVATOIRE.render(p);
    paint(head('Observatoire agronomique', 'Module en cours de chargement…') + skeletonPage(4));
    return new Promise(function (resolve) { setTimeout(function () { resolve(global.ANAGROCI_OBSERVATOIRE ? global.ANAGROCI_OBSERVATOIRE.render(p) : null); }, 600); });
  },
  /* Parcelles & cartographie (AFLP 2027) : rubrique de FIELD BUYING, moteur dans parcelles.js
     (table farmer_plots existante + versions de contour, file hors ligne dédiée, RPC plot_map_*). */
  parcelles: function (p) {
    if (global.ANAGROCI_PARCELLES && global.ANAGROCI_PARCELLES.render) return global.ANAGROCI_PARCELLES.render(p);
    paint(head('Parcelles & cartographie', 'Module en cours de chargement…') + skeletonPage(4));
    /* Réseau lent : on attend le module jusqu'à 30 s (une seule tentative à 600 ms laissait l'écran bloqué
       sur « chargement », constaté le 20/11/2026), tant que l'utilisateur reste sur la rubrique. */
    return new Promise(function (resolve) {
      var debut = Date.now();
      (function attendre() {
        if (!/^#parcelles/.test(location.hash || '')) return resolve(null);
        if (global.ANAGROCI_PARCELLES && global.ANAGROCI_PARCELLES.render) return resolve(global.ANAGROCI_PARCELLES.render(p));
        if (Date.now() - debut > 30000) { paint(head('Parcelles & cartographie', '') + '<div class="notice warn">Le module n\'a pas pu être chargé. Vérifiez le réseau puis rouvrez la rubrique.</div>'); return resolve(null); }
        setTimeout(attendre, 300);
      })();
    });
  },
  /* Repères GPS (AFLP 2027) : coordonnées capturées ou saisies à la main pour une parcelle, un bloc ou
     un arbre suivi. Moteur dans reperes-gps.js (table geo_reperes, base locale et file dédiées). */
  reperes: function (p) {
    if (global.ANAGROCI_REPERES && global.ANAGROCI_REPERES.render) return global.ANAGROCI_REPERES.render(p);
    paint(head('Repères GPS', 'Module en cours de chargement…') + skeletonPage(4));
    return new Promise(function (resolve) {
      var debut = Date.now();
      (function attendre() {
        if (!/^#reperes/.test(location.hash || '')) return resolve(null);
        if (global.ANAGROCI_REPERES && global.ANAGROCI_REPERES.render) return resolve(global.ANAGROCI_REPERES.render(p));
        if (Date.now() - debut > 30000) { paint(head('Repères GPS', '') + '<div class="notice warn">Module non chargé. Rouvrez la rubrique.</div>'); return resolve(null); }
        setTimeout(attendre, 300);
      })();
    });
  },
  /* Suivi des mises à jour des téléphones (Branch Manager) : moteur dans ../shared/ota-suivi.js.
     Lecture seule ; ce que les téléphones ont réellement signalé, jamais une supposition. */
  'mises-a-jour': function (p) {
    if (global.ANAGROCI_OTA_SUIVI && global.ANAGROCI_OTA_SUIVI.render) return global.ANAGROCI_OTA_SUIVI.render(p);
    paint(head('Mises à jour des téléphones', '') + '<div class="notice warn">Module de suivi non chargé. Rechargez la page.</div>');
    return null;
  }
};

var renderToken = 0;
function render() {
  root = root || document.getElementById('opsRouteView');
  if (!root) return Promise.resolve();
  var p = routeParts();
  var r = ROUTES[p[0]] ? p[0] : 'overview';
  var token = ++renderToken;
  return Promise.resolve()
    .then(function () { return ROUTES[r](p); })
    .catch(function (e) {
      if (token !== renderToken) return;
      console.error('[FIELD BUYING]', e);
      paint(head('Rubrique indisponible', 'Cette rubrique n’a pas pu être affichée.') +
        danger(e && e.message ? e.message : 'Erreur inconnue') +
        '<div class="ops-actions"><button class="btn secondary" type="button" onclick="ANAGROCI_FB.reload()">Réessayer</button></div>');
    });
}
function reload() { FBStore.clear(); render(); }

function preload() {
  var idle = global.requestIdleCallback || function (fn) { return setTimeout(fn, 400); };
  idle(function () {
    base().then(function () {
      idle(function () { bagsData().catch(function () {}); });
    }).catch(function () {});
  });
}

function boot() {
  root = document.getElementById('opsRouteView');
  makeClient();
  loadProfile();
  render().then(preload);
}

/* Publication synchrone du routeur, avant tout appel réseau — la leçon du
   défaut LBA : le dernier init() asynchrone ne doit jamais pouvoir écraser
   un routeur enveloppé par un autre script. */
global.ANAGROCI_OPS_ROUTE = render;
global.ANAGROCI_FB = {
  render: render,
  reload: reload,
  /* Navigation sacherie unique : le module P1 la consomme au lieu de definir
     sa propre barre d'onglets. Une seule source, un seul routeur. */
  bagNav: bagNav,
  bagDecorate: bagDecorate,
  openVillageForm: openVillageForm,
  voirSurCarte: voirSurCarte,
  openRtForm: openRtForm,
  openFarmerForm: openFarmerForm,
  openBuyForm: openBuyForm,
  openBagRequest: openBagRequest,
  bagReview: bagReview,
  bagConsolidate: bagConsolidate,
  bagMarkExpired: bagMarkExpired,
  openBagApprove: openBagApprove,
  openBagReject: openBagReject,
  openBagRelease: openBagRelease,
  openBagReceipt: openBagReceipt,
  openBagControl: openBagControl,
  openBagLossDecision: openBagLossDecision,
  openBagProof: openBagProof,
  openBagEnvelope: openBagEnvelope,
  openBagAllocation: openBagAllocation,
  prepareOffline: prepareOfflineMode,
  renderSync: renderSync,
  rtToFarmer: rtToFarmer,
  addRtDoc: addRtDoc,
  addVillagePhoto: addVillagePhoto,
  archiveVillagePhoto: archiveVillagePhoto,
  closeForm: closeForm,
  fillGps: fillGps,
  addAcheteur: addAcheteur,
  calcPotentiel: calcPotentiel,
  store: FBStore,
  refreshFarmerPassport: function (pid, tab) {
    if (pid) FBStore.invalidate('passport:' + pid);
    FBStore.invalidate('base');
    return renderFarmerPassport(pid, tab);
  }
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

})(window);
