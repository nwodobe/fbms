/*
 * Field Operations Monitoring — capture des positions sur le téléphone (16/12/2026).
 *
 * Capture UN point GPS :
 *   - à l'ouverture de FBMS (au plus une fois toutes les 15 minutes) ;
 *   - à chaque activité enregistrée (achat, enrôlement, mouvement de sacs, coopérative),
 *     en ligne comme hors ligne.
 * …et seulement si le serveur a dit, à la dernière lecture, que :
 *   1. la collecte est activée pour le cluster de l'agent (décision du Branch Manager) ;
 *   2. l'agent a une mission planifiée AUJOURD'HUI.
 * Sinon : rien n'est mesuré, rien n'est stocké.
 *
 * INERTE tant que la migration n'est pas appliquée : si public.fom_mon_etat()
 * n'existe pas, le module ne fait strictement rien.
 *
 * Une position introuvable (GPS coupé, refus, délai) est enregistrée comme
 * « INDISPONIBLE » ou « REFUSE », sans coordonnées. L'activité de l'agent
 * n'est JAMAIS bloquée par la géolocalisation.
 *
 * Hors ligne : les points restent dans le stockage local du téléphone et partent
 * au retour du réseau, avec leur heure de relevé d'origine.
 */
(function (global) {
  'use strict';

  var CLE_ETAT = 'fbms_fom_etat_v1:';
  var CLE_FILE = 'fbms_fom_file_v1:';
  var CLE_OUVERTURE = 'fbms_fom_ouverture_v1:';
  var CLE_APPAREIL = 'fbms_fom_appareil_v1';
  var ETAT_MAX_AGE_MS = 36 * 3600 * 1000;
  var OUVERTURE_INTERVALLE_MS = 15 * 60 * 1000;
  var FILE_MAX = 500;

  var sb = null, uid = null, syncEnCours = false, inerte = false, pret = false;
  var attente = [];

  function lire(cle, defaut) {
    try { var v = global.localStorage.getItem(cle); return v ? JSON.parse(v) : defaut; } catch (e) { return defaut; }
  }
  function ecrire(cle, val) {
    try { global.localStorage.setItem(cle, JSON.stringify(val)); return true; } catch (e) { return false; }
  }
  function enLigne() { return global.navigator.onLine !== false; }
  function uuid() {
    if (global.crypto && global.crypto.randomUUID) return global.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }
  function aujourdhui() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function appareil() {
    var id = lire(CLE_APPAREIL, null);
    if (!id) { id = uuid(); ecrire(CLE_APPAREIL, id); }
    return id;
  }
  function client() {
    if (sb) return sb;
    if (global.supabase && global.ANAGROCI_SUPABASE_URL && global.ANAGROCI_SUPABASE_ANON) {
      sb = global.supabase.createClient(global.ANAGROCI_SUPABASE_URL, global.ANAGROCI_SUPABASE_ANON);
    }
    return sb;
  }
  function fonctionAbsente(err) {
    if (!err) return false;
    var c = String(err.code || ''), m = String(err.message || '');
    return c === 'PGRST202' || c === '42883' || /Could not find the function/i.test(m);
  }

  /* ------------------------------------------------------------ état serveur */
  function etatLocal() {
    var e = uid ? lire(CLE_ETAT + uid, null) : null;
    if (!e || !e.lu_le || Date.now() - e.lu_le > ETAT_MAX_AGE_MS) return null;
    return e.etat || null;
  }
  function missionDuJour() {
    var e = etatLocal();
    if (!e || !e.collecte_active || !Array.isArray(e.missions)) return null;
    var j = aujourdhui();
    for (var i = 0; i < e.missions.length; i++) if (e.missions[i].date_mission === j) return e.missions[i];
    return null;
  }
  function rafraichirEtat() {
    var cl = client();
    if (!cl || !enLigne()) return Promise.resolve(etatLocal());
    return cl.rpc('fom_mon_etat').then(function (r) {
      if (r.error) {
        if (fonctionAbsente(r.error)) { inerte = true; try { global.localStorage.removeItem(CLE_ETAT + uid); } catch (e) {} }
        return etatLocal();
      }
      ecrire(CLE_ETAT + uid, { lu_le: Date.now(), etat: r.data });
      if (!r.data || !r.data.collecte_active) viderFile('collecte inactive');
      return r.data;
    }, function () { return etatLocal(); });
  }

  /* ------------------------------------------------------------ mesure GPS */
  function mesurer() {
    return new Promise(function (resolve) {
      var geo = global.navigator.geolocation;
      if (!geo || !geo.getCurrentPosition) return resolve({ statut_gps: 'INDISPONIBLE', releve_le: new Date().toISOString() });
      var fini = false;
      var garde = setTimeout(function () {
        if (fini) return; fini = true; resolve({ statut_gps: 'INDISPONIBLE', releve_le: new Date().toISOString() });
      }, 25000);
      geo.getCurrentPosition(function (pos) {
        if (fini) return; fini = true; clearTimeout(garde);
        var c = pos.coords || {};
        if (!isFinite(c.latitude) || !isFinite(c.longitude) || !(c.accuracy > 0)) {
          return resolve({ statut_gps: 'INDISPONIBLE', releve_le: new Date().toISOString() });
        }
        resolve({
          statut_gps: 'OK', latitude: Number(c.latitude.toFixed(7)), longitude: Number(c.longitude.toFixed(7)),
          precision_m: Math.round(c.accuracy * 10) / 10,
          releve_le: new Date(pos.timestamp || Date.now()).toISOString()
        });
      }, function (err) {
        if (fini) return; fini = true; clearTimeout(garde);
        resolve({ statut_gps: err && err.code === 1 ? 'REFUSE' : 'INDISPONIBLE', releve_le: new Date().toISOString() });
      }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 });
    });
  }

  /* ------------------------------------------------------------ file locale */
  function file() { return uid ? lire(CLE_FILE + uid, []) : []; }
  function poserFile(f) { if (uid) ecrire(CLE_FILE + uid, f.slice(-FILE_MAX)); }
  function viderFile(raison) {
    if (!uid) return;
    var n = file().length;
    if (n) { poserFile([]); try { console.info('[FOM] ' + n + ' point(s) local(aux) supprimé(s) : ' + raison + '.'); } catch (e) {} }
  }

  function capturer(evenement, activiteType, villageId) {
    if (inerte || !uid) return Promise.resolve(null);
    var m = missionDuJour();
    if (!m) {
      // La mission peut venir d'être créée par un départ Fleet AFLP : relire l'état
      // (au plus une fois toutes les 2 minutes) avant de conclure qu'il n'y en a pas.
      var lu = lire(CLE_ETAT + uid, null);
      if (!enLigne() || (lu && lu.lu_le && Date.now() - lu.lu_le < 120000)) return Promise.resolve(null);
      return rafraichirEtat().then(function () { return missionDuJour() ? capturer(evenement, activiteType, villageId) : null; });
    }
    if (evenement === 'OUVERTURE') {
      var derniere = lire(CLE_OUVERTURE + uid, 0);
      if (Date.now() - derniere < OUVERTURE_INTERVALLE_MS) return Promise.resolve(null);
      ecrire(CLE_OUVERTURE + uid, Date.now());
    }
    return mesurer().then(function (pos) {
      var point = {
        client_operation_id: uuid(), mission_id: m.id, evenement: evenement,
        activite_type: evenement === 'ACTIVITE' ? activiteType : null,
        activite_village_id: villageId || null, device_id: appareil(),
        statut_gps: pos.statut_gps, latitude: pos.latitude == null ? null : pos.latitude,
        longitude: pos.longitude == null ? null : pos.longitude,
        precision_m: pos.precision_m == null ? null : pos.precision_m, releve_le: pos.releve_le
      };
      var f = file(); f.push(point); poserFile(f);
      avertir(point);
      synchroniser();
      return point;
    });
  }

  function synchroniser() {
    var cl = client();
    if (syncEnCours || inerte || !cl || !uid || !enLigne()) return Promise.resolve();
    var f = file();
    if (!f.length) return Promise.resolve();
    syncEnCours = true;
    var lot = f.slice(0, 100);
    return cl.rpc('fom_points_sync', { p_points: lot }).then(function (r) {
      if (r.error) {
        if (fonctionAbsente(r.error)) { inerte = true; viderFile('module absent du serveur'); }
        else if (String(r.error.code) === 'FOM01') viderFile('collecte non activée pour ce cluster');
        return;
      }
      var traites = {};
      ((r.data && r.data.resultats) || []).forEach(function (x) { traites[x.client_operation_id] = true; });
      poserFile(file().filter(function (p) { return !traites[p.client_operation_id]; }));
    }, function () { /* réseau : on garde la file */ }).then(function () {
      syncEnCours = false;
      if (file().length && enLigne()) setTimeout(synchroniser, 2000);
    });
  }

  /* ------------------------------------------------------------ information agent */
  function avertir(point) {
    var doc = global.document;
    if (!doc || !doc.body) return;
    var el = doc.getElementById('fomAvis');
    if (!el) {
      el = doc.createElement('div');
      el.id = 'fomAvis'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
      el.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:9999;max-width:520px;margin:0 auto;' +
        'background:#053B23;color:#fff;border-radius:10px;padding:12px 14px;font:15px/1.4 system-ui,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.25)';
      doc.body.appendChild(el);
    }
    var texte = point.statut_gps === 'OK'
      ? 'Position enregistrée pour votre mission (précision ' + Math.round(point.precision_m) + ' m).'
      : 'Position non disponible. Ce n’est pas une faute : votre activité est bien enregistrée.';
    el.textContent = '';
    el.appendChild(doc.createTextNode(texte + ' '));
    var a = doc.createElement('a');
    a.href = (global.location.pathname.indexOf('/operations/') >= 0 ? '' : '../operations/') + 'fom-information.html';
    a.textContent = 'En savoir plus';
    a.style.cssText = 'color:#fff;text-decoration:underline';
    el.appendChild(a);
    el.hidden = false;
    clearTimeout(avertir._t);
    avertir._t = setTimeout(function () { el.hidden = true; }, 5000);
  }

  /* ------------------------------------------------------------ branchements */
  function villageDe(payload) {
    if (!payload) return null;
    if (payload.row && payload.row.village_id) return payload.row.village_id;
    return payload.village_id || null;
  }
  function brancherFileHorsLigne() {
    var off = global.ANAGROCI_OFFLINE;
    if (!off || typeof off.queue !== 'function' || off.queue.__fom) return;
    var origine = off.queue;
    var enveloppe = function (type, payload) {
      return origine.apply(this, arguments).then(function (op) {
        try { API.activite(type, villageDe(payload)); } catch (e) {}
        return op;
      });
    };
    enveloppe.__fom = true;
    off.queue = enveloppe;
  }

  function demarrer(profil) {
    if (pret || !profil || !profil.user_id) return;
    pret = true;
    uid = profil.user_id;
    rafraichirEtat().then(function () {
      attente.splice(0).forEach(function (a) { capturer('ACTIVITE', a[0], a[1]); });
      capturer('OUVERTURE');
      synchroniser();
    });
    global.addEventListener('online', function () { rafraichirEtat().then(synchroniser); });
    setInterval(synchroniser, 60000);
  }

  var API = {
    version: '20261216-fom-fleet-1',
    /** À appeler après une activité enregistrée EN LIGNE (les opérations hors ligne sont captées seules). */
    activite: function (type, villageId) {
      var t = String(type || '').toUpperCase().replace(/[^A-Z_]/g, '').slice(0, 40);
      if (t.length < 3) return;
      if (!pret) { attente.push([t, villageId || null]); return; }
      capturer('ACTIVITE', t, villageId || null);
    },
    synchroniser: synchroniser,
    enAttente: function () { return file().length; },
    missionDuJour: missionDuJour,
    estInerte: function () { return inerte; }
  };
  global.FBMS_FOM = API;

  brancherFileHorsLigne();
  if (global.document) {
    global.document.addEventListener('DOMContentLoaded', brancherFileHorsLigne);
    global.document.addEventListener('anagroci:authenticated', function (ev) {
      demarrer(ev && ev.detail && ev.detail.profile);
    });
  }
  if (global.ANAGROCI_AUTH && global.ANAGROCI_AUTH.profile) demarrer(global.ANAGROCI_AUTH.profile);
})(window);
