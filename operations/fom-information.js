/*
 * Field Operations Monitoring — page d'information de l'agent (16/12/2026).
 * Affiche la situation de l'agent (collecte active ou non, mission du jour)
 * et SES PROPRES points (RLS : un agent ne lit que ses lignes).
 */
(function (global) {
  'use strict';
  var doc = global.document, demarre = false;
  var LIB = { OUVERTURE: 'Ouverture de FBMS', ACTIVITE: 'Activité', OK: 'Position mesurée', INDISPONIBLE: 'Position non disponible', REFUSE: 'Localisation refusée' };

  function cellule(tr, titre, texte) { var td = doc.createElement('td'); td.setAttribute('data-l', titre); td.textContent = texte; tr.appendChild(td); }
  function dh(v) { var d = new Date(v); return d.toLocaleDateString('fr-FR') + ' ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }); }

  function demarrer(auth) {
    if (demarre || !auth || !auth.profile) return;
    demarre = true;
    var uid = auth.profile.user_id;
    var etat = doc.getElementById('fomEtatAgent'), zone = doc.getElementById('fomMesPoints'), attente = doc.getElementById('fomAttente');
    try {
      var f = JSON.parse(global.localStorage.getItem('fbms_fom_file_v1:' + uid) || '[]');
      attente.textContent = f.length ? f.length + ' position(s) en attente d’envoi sur ce téléphone.' : '';
    } catch (e) {}
    var sb = global.supabase.createClient(global.ANAGROCI_SUPABASE_URL, global.ANAGROCI_SUPABASE_ANON);
    sb.rpc('fom_mon_etat').then(function (r) {
      if (r.error) {
        etat.textContent = r.error.code === 'PGRST202' ? 'La géolocalisation des missions n’est pas installée : aucune position n’est enregistrée.' : 'Situation indisponible pour le moment.';
        return;
      }
      var e = r.data || {}, m = (e.missions || [])[0];
      if (!e.collecte_active) { etat.textContent = 'La géolocalisation n’est pas activée pour votre cluster : aucune position n’est enregistrée.'; return; }
      etat.className = 'fom-bandeau actif';
      etat.textContent = m
        ? 'Mission du ' + m.date_mission + ' : ' + m.objet + ' · villages prévus : ' + (m.villages || []).map(function (v) { return v.nom; }).join(', ') + '. Les positions sont enregistrées ce jour-là uniquement.'
        : 'La géolocalisation est activée pour votre cluster, mais vous n’avez pas de mission aujourd’hui ni demain : aucune position n’est enregistrée.';
    }, function () { etat.textContent = 'Hors ligne : situation indisponible.'; });

    var depuis = new Date(Date.now() - 30 * 86400000).toISOString();
    sb.from('fom_points').select('releve_le,evenement,activite_type,statut_gps,precision_m,dans_village')
      .gte('releve_le', depuis).order('releve_le', { ascending: false }).limit(300).then(function (r) {
        zone.textContent = '';
        if (r.error || !r.data || !r.data.length) {
          var p = doc.createElement('p'); p.className = 'fom-note';
          p.textContent = r.error ? 'Liste indisponible pour le moment.' : 'Aucune position enregistrée.';
          zone.appendChild(p); return;
        }
        var cols = ['Date', 'Événement', 'Position', 'Dans un village prévu'];
        var t = doc.createElement('table'); t.className = 'stack';
        var th = t.createTHead().insertRow();
        cols.forEach(function (c) { var x = doc.createElement('th'); x.scope = 'col'; x.textContent = c; th.appendChild(x); });
        var tb = t.createTBody();
        r.data.forEach(function (p) {
          var tr = tb.insertRow();
          cellule(tr, cols[0], dh(p.releve_le));
          cellule(tr, cols[1], (LIB[p.evenement] || p.evenement) + (p.activite_type ? ' · ' + p.activite_type : ''));
          cellule(tr, cols[2], p.statut_gps === 'OK' ? 'Mesurée (±' + Math.round(p.precision_m) + ' m)' : (LIB[p.statut_gps] || p.statut_gps));
          cellule(tr, cols[3], p.dans_village == null ? '—' : (p.dans_village ? 'Oui' : 'Non'));
        });
        var s = doc.createElement('div'); s.className = 'scroll'; s.appendChild(t); zone.appendChild(s);
      });
  }
  doc.addEventListener('anagroci:authenticated', function (ev) { demarrer(ev.detail); });
  if (global.ANAGROCI_AUTH) demarrer(global.ANAGROCI_AUTH);
})(window);
