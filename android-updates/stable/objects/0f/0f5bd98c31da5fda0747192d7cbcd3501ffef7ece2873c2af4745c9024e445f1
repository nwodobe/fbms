/*
 * Field Operations Monitoring — tableau de bord de supervision (16/12/2026).
 *
 * Toutes les données viennent de fonctions serveur qui vérifient le rôle
 * (Branch Manager / Assistant Branch Manager ; chef de zone limité aux clusters de sa
 * zone depuis la migration 2) et journalisent la consultation.
 * Le contrôle fait ici n'est qu'un confort d'affichage : il ne protège rien.
 *
 * Règle d'affichage : une absence de position n'est jamais présentée comme
 * une faute. Les écarts sont des éléments « à vérifier » avec l'agent.
 */
(function (global) {
  'use strict';
  var doc = global.document;
  var SUPERVISEURS = ['Branch Manager', 'Assistant Branch Manager'];
  var CHEFS_DE_ZONE = ['Zonal Head', 'Chef de Zone'];
  var LIBELLES = {
    MISSION_SANS_ACTIVITE_ENREGISTREE: 'Mission sans activité enregistrée',
    VILLAGE_PREVU_NON_CONSTATE: 'Village prévu non constaté',
    ACTIVITE_LOIN_DES_VILLAGES_PREVUS: 'Activité loin des villages prévus',
    OUVERTURE: 'Ouverture de FBMS', ACTIVITE: 'Activité',
    FIELD_PURCHASE_CREATE: 'Achat bord champ', FARMER_ENROLL: 'Enrôlement producteur', FARMER_UPDATE: 'Mise à jour producteur',
    BAG_MOVEMENT_CREATE: 'Mouvement de sacs', COOP_FARMER_LINK: 'Lien coopérative', COOP_FARMER_ENROLL: 'Enrôlement coopérative',
    OK: 'Position mesurée', INDISPONIBLE: 'Position non disponible', REFUSE: 'Localisation refusée sur le téléphone'
  };
  var sb = null, profil = null, agents = [], villages = [], carte = null, coucheCarte = null;

  /* ------------------------------------------------------------ outils */
  function h(tag, attrs, enfants) {
    var el = doc.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'texte') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    (enfants || []).forEach(function (c) { if (c != null) el.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c); });
    return el;
  }
  function lib(code) { return LIBELLES[code] || code || '—'; }
  function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function decaler(jours) { var d = new Date(); d.setDate(d.getDate() + jours); return iso(d); }
  function dateHeure(v) { if (!v) return '—'; var d = new Date(v); return d.toLocaleDateString('fr-FR') + ' ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }); }
  function anciennete(min) {
    min = Number(min);
    if (!isFinite(min)) return '—';
    if (min < 60) return 'il y a ' + Math.max(0, Math.round(min)) + ' min';
    if (min < 1440) return 'il y a ' + Math.round(min / 60) + ' h';
    return 'il y a ' + Math.round(min / 1440) + ' j';
  }
  function nomVillage(id) { for (var i = 0; i < villages.length; i++) if (villages[i].id === id) return villages[i].village || id; return id; }
  function nomAgent(id) { for (var i = 0; i < agents.length; i++) if (agents[i].user_id === id) return agents[i].nom || '—'; return '—'; }
  function message(el, texte, type) { el.textContent = texte || ''; el.className = 'fom-msg ' + (type || ''); }
  function rpc(nom, args) {
    return sb.rpc(nom, args || {}).then(function (r) {
      if (r.error) {
        var m = r.error.message || 'Erreur serveur.';
        if (r.error.code === 'PGRST202') m = 'Le module n’est pas encore installé sur le serveur (migration non appliquée).';
        throw new Error(m);
      }
      return r.data;
    });
  }
  function tableau(colonnes, lignes) {
    var thead = h('thead', {}, [h('tr', {}, colonnes.map(function (c) { return h('th', { scope: 'col', texte: c }); }))]);
    var tbody = h('tbody', {}, lignes.map(function (l) {
      return h('tr', {}, l.map(function (cell, i) {
        var td = h('td', { 'data-l': colonnes[i] });
        if (cell instanceof Node) td.appendChild(cell); else td.textContent = cell == null ? '' : String(cell);
        return td;
      }));
    }));
    return h('div', { class: 'scroll' }, [h('table', { class: 'stack' }, [thead, tbody])]);
  }
  function periode(prefixe, surChange) {
    var choix = h('select', { id: prefixe + 'Per', 'aria-label': 'Période' }, [
      h('option', { value: 'jour', texte: 'Aujourd’hui' }), h('option', { value: 'semaine', texte: '7 derniers jours' }),
      h('option', { value: 'mois', texte: '30 derniers jours' }), h('option', { value: 'libre', texte: 'Dates choisies' })]);
    var debut = h('input', { type: 'date', id: prefixe + 'Deb', value: decaler(0) });
    var fin = h('input', { type: 'date', id: prefixe + 'Fin', value: decaler(0) });
    choix.addEventListener('change', function () {
      var v = choix.value;
      if (v === 'jour') { debut.value = decaler(0); fin.value = decaler(0); }
      if (v === 'semaine') { debut.value = decaler(-6); fin.value = decaler(0); }
      if (v === 'mois') { debut.value = decaler(-29); fin.value = decaler(0); }
      surChange();
    });
    [debut, fin].forEach(function (x) { x.addEventListener('change', function () { choix.value = 'libre'; surChange(); }); });
    return {
      el: h('div', { class: 'fom-champs' }, [
        h('label', { for: prefixe + 'Per' }, ['Période', choix]),
        h('label', { for: prefixe + 'Deb' }, ['Du', debut]), h('label', { for: prefixe + 'Fin' }, ['Au', fin])]),
      debut: function () { return debut.value; }, fin: function () { return fin.value; }
    };
  }

  /* ------------------------------------------------------------ état de la collecte */
  function blocEtat() {
    var bloc = h('div', { class: 'fom-bandeau inactif', id: 'fomEtat' }, ['Lecture de l’état de la collecte…']);
    rpc('fom_etat_collecte').then(function (e) {
      bloc.textContent = '';
      if (e && e.collecte_active) {
        bloc.className = 'fom-bandeau actif';
        bloc.appendChild(h('b', { texte: 'Collecte ACTIVE' }));
        bloc.appendChild(doc.createTextNode(' pour : ' + (e.clusters_actifs || []).join(', ') + ' · autorisation : ' + (e.reference_autorisation || '—') + ' · depuis le ' + dateHeure(e.active_le) + '.'));
      } else {
        bloc.className = 'fom-bandeau inactif';
        bloc.appendChild(h('b', { texte: 'Collecte DÉSACTIVÉE.' }));
        bloc.appendChild(doc.createTextNode(' Aucune position n’est enregistrée. Les missions peuvent être planifiées dès maintenant ; les téléphones ne mesurent rien tant que le Branch Manager n’a pas activé la collecte avec la référence de l’autorisation.'));
      }
    }).catch(function (err) { bloc.textContent = err.message; });
    return bloc;
  }

  /* ------------------------------------------------------------ onglets */
  function vueCarte(zone) {
    zone.appendChild(h('h2', { texte: 'Dernière position connue de chaque agent' }));
    zone.appendChild(h('p', { class: 'fom-note', texte: 'Une position ancienne ou absente signifie seulement qu’aucun point n’a été reçu (réseau, GPS, pas de mission) : ce n’est pas une preuve d’inactivité. Le cercle montre la précision annoncée par le téléphone.' }));
    var div = h('div', { class: 'fom-carte', id: 'fomCarte', role: 'region', 'aria-label': 'Carte des dernières positions' });
    var liste = h('div');
    var msg = h('p', { class: 'fom-msg' });
    zone.appendChild(div); zone.appendChild(msg); zone.appendChild(liste);
    if (!global.L) { message(msg, 'La carte n’a pas pu se charger (réseau). La liste reste disponible.', 'err'); }
    else {
      carte = L.map(div, { zoomAnimation: false, fadeAnimation: false }).setView([7.69, -5.03], 9);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap' }).addTo(carte);
      coucheCarte = L.layerGroup().addTo(carte);
      villages.forEach(function (v) {
        if (v.gps_lat == null || v.gps_lng == null) return;
        L.circleMarker([v.gps_lat, v.gps_lng], { radius: 3, color: '#5A5C5B', weight: 1 }).bindTooltip(v.village || v.id).addTo(carte);
      });
    }
    rpc('fom_dernieres_positions').then(function (pts) {
      if (!pts.length) { message(msg, 'Aucune position reçue pour l’instant.'); return; }
      var limites = [];
      pts.forEach(function (p) {
        if (!coucheCarte) return;
        var ll = [Number(p.latitude), Number(p.longitude)]; limites.push(ll);
        var vieux = Number(p.age_minutes) > 240;
        L.circle(ll, { radius: Number(p.precision_m) || 10, color: vieux ? '#9C9A93' : '#0B6B3A', weight: 1, fillOpacity: .12 }).addTo(coucheCarte);
        var mk = L.circleMarker(ll, { radius: 7, color: '#fff', weight: 2, fillColor: vieux ? '#9C9A93' : '#0B6B3A', fillOpacity: 1 });
        var bulle = doc.createElement('div');
        bulle.appendChild(h('b', { texte: p.nom || 'Agent' }));
        bulle.appendChild(h('div', { texte: (p.cluster || '') + ' · ' + anciennete(p.age_minutes) + ' · ±' + Math.round(p.precision_m) + ' m' }));
        bulle.appendChild(h('div', { texte: lib(p.evenement) + (p.activite_type ? ' : ' + lib(p.activite_type) : '') }));
        mk.bindPopup(bulle).addTo(coucheCarte);
      });
      if (carte && limites.length) carte.fitBounds(limites, { padding: [30, 30], maxZoom: 13, animate: false });
      liste.appendChild(tableau(['Agent', 'Cluster', 'Dernière position', 'Précision', 'Événement', 'Près du village'],
        pts.map(function (p) {
          return [p.nom || '—', p.cluster || '—', anciennete(p.age_minutes) + ' (' + dateHeure(p.releve_le) + ')', '±' + Math.round(p.precision_m) + ' m',
            lib(p.evenement) + (p.activite_type ? ' : ' + lib(p.activite_type) : ''),
            p.village_proche_id ? nomVillage(p.village_proche_id) + (p.dans_village ? '' : ' (hors rayon)') : '—'];
        })));
    }).catch(function (err) { message(msg, err.message, 'err'); });
  }

  function vueMissions(zone) {
    zone.appendChild(h('h2', { texte: 'Villages programmés et villages constatés' }));
    zone.appendChild(h('p', { class: 'fom-note', texte: 'Un village est « constaté » quand une position mesurée tombe dans son rayon (rayon du village + précision du téléphone, plafonnée à 500 m). Chaque élément « à vérifier » est une question à poser à l’agent, pas une conclusion.' }));
    var res = h('div'), msg = h('p', { class: 'fom-msg' });
    var per = periode('mis', charger);
    zone.appendChild(per.el); zone.appendChild(msg); zone.appendChild(res);
    function charger() {
      res.textContent = ''; message(msg, 'Chargement…');
      rpc('fom_missions_rapprochement', { p_debut: per.debut(), p_fin: per.fin() }).then(function (rows) {
        message(msg, rows.length ? rows.length + ' mission(s).' : 'Aucune mission sur cette période.');
        if (!rows.length) return;
        res.appendChild(tableau(['Date', 'Agent', 'Objet', 'Prévus', 'Constatés', 'Points', 'À vérifier', ''],
          rows.map(function (m) {
            var aV = h('div', {}, (m.a_verifier || []).map(function (c) { return h('span', { class: 'puce', texte: lib(c) }); }));
            if (m.statut === 'ANNULEE') aV = h('span', { class: 'puce neutre', texte: 'Annulée' });
            else if (!(m.a_verifier || []).length) aV = h('span', { class: 'puce neutre', texte: 'Rien à signaler' });
            var action = null;
            if (m.statut === 'PLANIFIEE') {
              action = h('button', { class: 'fom-btn second', type: 'button', texte: 'Annuler', onclick: function () { annuler(m, charger, msg); } });
            }
            return [m.date_mission, (m.nom || '—') + ' · ' + (m.cluster || ''), (m.origine === 'FLEET' ? '[Déclarée dans Fleet] ' : '') + m.objet,
              (m.villages_prevus || []).map(function (v) { return v.nom; }).join(', '),
              (m.villages_visites || []).map(nomVillage).join(', ') || '—',
              m.nb_points + ' (' + m.nb_activites + ' activité(s), ' + m.nb_sans_position + ' sans position)', aV, action];
          })));
      }).catch(function (err) { message(msg, err.message, 'err'); });
    }
    charger();
  }

  function annuler(m, ensuite, msg) {
    var zone = h('div', { class: 'fom-bloc', role: 'dialog', 'aria-label': 'Annuler la mission' });
    var motif = h('input', { id: 'fomMotif', type: 'text', maxlength: '300' });
    var err = h('p', { class: 'fom-msg' });
    zone.appendChild(h('h2', { texte: 'Annuler la mission du ' + m.date_mission + ' (' + (m.nom || '') + ')' }));
    zone.appendChild(h('label', { for: 'fomMotif' }, ['Motif (obligatoire)', motif]));
    zone.appendChild(h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' }, [
      h('button', { class: 'fom-btn danger', type: 'button', texte: 'Confirmer l’annulation', onclick: function () {
        rpc('fom_mission_annuler', { p_id: m.mission_id, p_motif: motif.value }).then(function () {
          zone.remove(); message(msg, 'Mission annulée.', 'ok'); ensuite();
        }).catch(function (e) { message(err, e.message, 'err'); });
      } }),
      h('button', { class: 'fom-btn second', type: 'button', texte: 'Fermer', onclick: function () { zone.remove(); } })]));
    zone.appendChild(err);
    msg.parentNode.insertBefore(zone, msg.nextSibling);
    motif.focus();
  }

  function vuePlanifier(zone) {
    zone.appendChild(h('h2', { texte: 'Planifier une mission' }));
    zone.appendChild(h('p', { class: 'fom-note', texte: 'Les missions déclarées par l’agent dans Fleet AFLP au départ de la moto sont créées automatiquement : rien à saisir ici. Ce formulaire sert à préparer une mission à l’avance ou pour un agent sans moto. Une mission couvre un agent et un jour ; un départ Fleet le même jour s’y rattache.' }));
    var agent = h('select', { id: 'fomAgent' }, [h('option', { value: '', texte: 'Choisir un agent' })].concat(agents.map(function (a) {
      return h('option', { value: a.user_id, texte: (a.nom || '—') + ' · ' + (a.role || '') + ' · ' + (a.cluster || '') });
    })));
    var date = h('input', { id: 'fomDate', type: 'date', value: decaler(1), min: decaler(-1), max: decaler(60) });
    var objet = h('input', { id: 'fomObjet', type: 'text', maxlength: '300', placeholder: 'Ex. achats bord champ et enrôlement' });
    var listeV = h('div', { class: 'villages', role: 'group', 'aria-label': 'Villages prévus' }, [h('p', { class: 'fom-note', texte: 'Choisissez d’abord un agent.' })]);
    var msg = h('p', { class: 'fom-msg' });
    agent.addEventListener('change', function () {
      listeV.textContent = '';
      var a = agents.filter(function (x) { return x.user_id === agent.value; })[0];
      if (!a) return;
      var vs = villages.filter(function (v) { return String(v.cluster_code || '').toUpperCase() === a.cluster; });
      if (!vs.length) { listeV.appendChild(h('p', { class: 'fom-note', texte: 'Aucun village pour le cluster ' + a.cluster + '.' })); return; }
      vs.forEach(function (v) {
        var id = 'fomV_' + v.id.replace(/[^A-Za-z0-9_-]/g, '_');
        listeV.appendChild(h('label', { for: id }, [h('input', { type: 'checkbox', id: id, value: v.id }), v.village || v.id]));
      });
    });
    var bouton = h('button', { class: 'fom-btn', type: 'button', texte: 'Enregistrer la mission' });
    bouton.addEventListener('click', function () {
      var choix = Array.prototype.map.call(listeV.querySelectorAll('input:checked'), function (c) { return c.value; });
      bouton.disabled = true; message(msg, 'Enregistrement…');
      rpc('fom_mission_enregistrer', { p: { agent_id: agent.value || null, date_mission: date.value, villages_prevus: choix, objet: objet.value } })
        .then(function () { message(msg, 'Mission enregistrée pour ' + nomAgent(agent.value) + ' le ' + date.value + '.', 'ok'); objet.value = ''; })
        .catch(function (e) { message(msg, e.message, 'err'); })
        .then(function () { bouton.disabled = false; });
    });
    zone.appendChild(h('div', { class: 'fom-champs' }, [
      h('label', { for: 'fomAgent' }, ['Agent', agent]), h('label', { for: 'fomDate' }, ['Date', date]),
      h('label', { for: 'fomObjet' }, ['Objet de la mission', objet])]));
    zone.appendChild(h('p', { style: 'margin:0 0 6px;font-weight:600;font-size:14px', texte: 'Villages prévus' }));
    zone.appendChild(listeV);
    zone.appendChild(h('div', { style: 'margin-top:12px' }, [bouton]));
    zone.appendChild(msg);
  }

  function vueHistorique(zone) {
    zone.appendChild(h('h2', { texte: 'Historique des déplacements professionnels' }));
    zone.appendChild(h('p', { class: 'fom-note', texte: 'Points enregistrés pendant les missions uniquement (ouvertures de FBMS et activités). Ce n’est pas un tracé continu : entre deux points, FBMS ne sait pas où se trouvait l’agent.' }));
    var agent = h('select', { id: 'fomHAgent' }, [h('option', { value: '', texte: 'Choisir un agent' })].concat(agents.map(function (a) {
      return h('option', { value: a.user_id, texte: (a.nom || '—') + ' · ' + (a.cluster || '') });
    })));
    var res = h('div'), msg = h('p', { class: 'fom-msg' });
    var per = periode('his', charger);
    zone.appendChild(h('div', { class: 'fom-champs' }, [h('label', { for: 'fomHAgent' }, ['Agent', agent])]));
    zone.appendChild(per.el); zone.appendChild(msg); zone.appendChild(res);
    agent.addEventListener('change', charger);
    function charger() {
      res.textContent = '';
      if (!agent.value) { message(msg, 'Choisissez un agent.'); return; }
      message(msg, 'Chargement…');
      rpc('fom_historique_agent', { p_agent: agent.value, p_debut: per.debut(), p_fin: per.fin() }).then(function (rows) {
        message(msg, rows.length ? rows.length + ' point(s).' : 'Aucun point sur cette période.');
        if (!rows.length) return;
        res.appendChild(tableau(['Relevé', 'Événement', 'Position', 'Village prévu le plus proche', 'Reçu au serveur'],
          rows.map(function (p) {
            var pos = p.statut_gps === 'OK' ? (Number(p.latitude).toFixed(5) + ', ' + Number(p.longitude).toFixed(5) + ' (±' + Math.round(p.precision_m) + ' m)') : lib(p.statut_gps);
            var vil = p.village_proche_id ? nomVillage(p.village_proche_id) + ' · ' + Math.round(p.distance_village_m) + ' m' + (p.dans_village ? '' : ' (hors rayon)') : '—';
            return [dateHeure(p.releve_le), lib(p.evenement) + (p.activite_type ? ' : ' + lib(p.activite_type) : ''), pos, vil, dateHeure(p.recu_le)];
          })));
      }).catch(function (err) { message(msg, err.message, 'err'); });
    }
  }

  function vueRapport(zone) {
    zone.appendChild(h('h2', { texte: 'Rapport par agent' }));
    zone.appendChild(h('p', { class: 'fom-note', texte: 'Choisissez « Aujourd’hui », « 7 derniers jours » ou « 30 derniers jours » pour un rapport journalier, hebdomadaire ou mensuel. Les missions annulées sont exclues.' }));
    var res = h('div'), msg = h('p', { class: 'fom-msg' }), csv = '';
    var per = periode('rap', charger);
    var copier = h('button', { class: 'fom-btn second', type: 'button', texte: 'Copier pour Excel', disabled: true });
    copier.addEventListener('click', function () {
      if (!global.navigator.clipboard) { message(msg, 'Copie non disponible sur ce navigateur.', 'err'); return; }
      global.navigator.clipboard.writeText(csv).then(function () { message(msg, 'Tableau copié : collez-le dans Excel.', 'ok'); },
        function () { message(msg, 'Copie refusée par le navigateur.', 'err'); });
    });
    zone.appendChild(per.el); zone.appendChild(h('div', {}, [copier])); zone.appendChild(msg); zone.appendChild(res);
    function charger() {
      res.textContent = ''; copier.disabled = true; message(msg, 'Chargement…');
      rpc('fom_rapport', { p_debut: per.debut(), p_fin: per.fin() }).then(function (rows) {
        message(msg, rows.length ? 'Période du ' + per.debut() + ' au ' + per.fin() + '.' : 'Aucune mission sur cette période.');
        if (!rows.length) return;
        var cols = ['Cluster', 'Agent', 'Missions', 'Villages prévus', 'Villages constatés', 'Activités', 'Points sans position', 'Points hors village', 'Missions sans activité'];
        var lignes = rows.map(function (r) {
          return [r.cluster || '—', r.nom || '—', r.missions, r.villages_prevus, r.villages_constates, r.activites, r.points_sans_position, r.points_hors_village, r.missions_sans_activite];
        });
        csv = [cols].concat(lignes).map(function (l) { return l.join('\t'); }).join('\n');
        copier.disabled = false;
        res.appendChild(tableau(cols, lignes));
        res.appendChild(h('p', { class: 'fom-note', texte: '« Points sans position » : le téléphone n’a pas pu se localiser (réseau, bâtiment, GPS coupé). Ce chiffre ne mesure pas l’activité de l’agent.' }));
      }).catch(function (err) { message(msg, err.message, 'err'); });
    }
    charger();
  }

  function vueParametres(zone) {
    zone.appendChild(h('h2', { texte: 'Activation de la collecte' }));
    var estBM = profil.role === 'Branch Manager';
    zone.appendChild(h('p', { class: 'fom-note', texte: 'L’activation n’est possible qu’après l’autorisation écrite (formalité ARTCI confirmée par le juriste, politique interne signée, agents du cluster informés). Seul le Branch Manager peut activer ; le BM ou l’ABM peut désactiver à tout moment.' }));
    var msg = h('p', { class: 'fom-msg' });
    var clusters = [];
    agents.forEach(function (a) { if (a.cluster && clusters.indexOf(a.cluster) < 0) clusters.push(a.cluster); });
    clusters.sort();
    var boites = h('div', { class: 'villages', role: 'group', 'aria-label': 'Clusters à activer' }, clusters.map(function (c) {
      return h('label', { for: 'fomC_' + c }, [h('input', { type: 'checkbox', id: 'fomC_' + c, value: c }), c]);
    }));
    var ref = h('input', { id: 'fomRef', type: 'text', maxlength: '200', placeholder: 'Ex. récépissé ARTCI n° … du …' });
    var activer = h('button', { class: 'fom-btn', type: 'button', texte: 'Activer la collecte pour ces clusters', disabled: !estBM });
    activer.addEventListener('click', function () {
      var choix = Array.prototype.map.call(boites.querySelectorAll('input:checked'), function (c) { return c.value; });
      activer.disabled = true;
      rpc('fom_activer', { p_clusters: choix, p_reference: ref.value }).then(function () {
        message(msg, 'Collecte activée pour : ' + choix.join(', ') + '.', 'ok'); rafraichirEtat();
      }).catch(function (e) { message(msg, e.message, 'err'); }).then(function () { activer.disabled = !estBM; });
    });
    var motif = h('input', { id: 'fomMotifD', type: 'text', maxlength: '200', placeholder: 'Ex. fin du pilote' });
    var desactiver = h('button', { class: 'fom-btn danger', type: 'button', texte: 'Désactiver toute la collecte' });
    desactiver.addEventListener('click', function () {
      desactiver.disabled = true;
      rpc('fom_desactiver', { p_motif: motif.value }).then(function () {
        message(msg, 'Collecte désactivée. Les téléphones cessent de mesurer à leur prochaine lecture de l’état et suppriment leurs points en attente.', 'ok'); rafraichirEtat();
      }).catch(function (e) { message(msg, e.message, 'err'); }).then(function () { desactiver.disabled = false; });
    });
    if (!estBM) zone.appendChild(h('p', { class: 'fom-bandeau inactif', texte: 'Votre rôle (Assistant Branch Manager) permet de désactiver, pas d’activer.' }));
    zone.appendChild(h('p', { style: 'margin:0 0 6px;font-weight:600;font-size:14px', texte: 'Clusters' }));
    zone.appendChild(boites);
    zone.appendChild(h('div', { class: 'fom-champs', style: 'margin-top:12px' }, [h('label', { for: 'fomRef' }, ['Référence écrite de l’autorisation', ref])]));
    zone.appendChild(activer);
    zone.appendChild(h('div', { class: 'fom-champs', style: 'margin-top:20px' }, [h('label', { for: 'fomMotifD' }, ['Motif de la désactivation', motif])]));
    zone.appendChild(desactiver);
    zone.appendChild(msg);

    zone.appendChild(h('h2', { style: 'margin-top:28px', texte: 'Conservation des données' }));
    zone.appendChild(h('p', { class: 'fom-note', texte: 'Supprime les points de plus de 90 jours, les missions de plus d’un an sans point et le journal de plus d’un an (durées proposées, à valider).' }));
    var msgP = h('p', { class: 'fom-msg' });
    zone.appendChild(h('button', { class: 'fom-btn second', type: 'button', texte: 'Appliquer la conservation maintenant', onclick: function () {
      rpc('fom_purger').then(function (r) { message(msgP, r.points_supprimes + ' point(s), ' + r.missions_supprimees + ' mission(s) et ' + r.journal_supprime + ' ligne(s) de journal supprimés.', 'ok'); })
        .catch(function (e) { message(msgP, e.message, 'err'); });
    } }));
    zone.appendChild(msgP);

    zone.appendChild(h('h2', { style: 'margin-top:28px', texte: 'Journal des consultations (30 jours)' }));
    var j = h('div');
    zone.appendChild(j);
    rpc('fom_journal_consultations', { p_jours: 30 }).then(function (rows) {
      if (!rows.length) { j.appendChild(h('p', { class: 'fom-note', texte: 'Aucune entrée.' })); return; }
      j.appendChild(tableau(['Quand', 'Qui', 'Rôle', 'Action'], rows.slice(0, 200).map(function (r) { return [dateHeure(r.quand), r.nom || '—', r.role || '—', r.action]; })));
    }).catch(function (e) { j.appendChild(h('p', { class: 'fom-msg err', texte: e.message })); });
  }

  /* ------------------------------------------------------------ assemblage */
  var ONGLETS = [
    ['carte', 'Carte', vueCarte], ['missions', 'Missions et écarts', vueMissions], ['planifier', 'Planifier', vuePlanifier],
    ['historique', 'Historique', vueHistorique], ['rapport', 'Rapports', vueRapport], ['parametres', 'Activation et journal', vueParametres]];
  var racine, zoneEtat;

  function rafraichirEtat() { var n = blocEtat(); zoneEtat.replaceWith(n); zoneEtat = n; }

  function afficher(cle) {
    var o = ONGLETS.filter(function (x) { return x[0] === cle; })[0] || ONGLETS[0];
    Array.prototype.forEach.call(racine.querySelectorAll('.fom-onglets button'), function (b) {
      b.setAttribute('aria-selected', b.getAttribute('data-o') === o[0] ? 'true' : 'false');
    });
    var zone = doc.getElementById('fomZone');
    if (carte) { carte.stop(); carte.remove(); carte = null; coucheCarte = null; }
    zone.textContent = '';
    o[2](zone);
  }

  var demarre = false;
  function demarrer(auth) {
    if (demarre) return;
    demarre = true;
    profil = auth && auth.profile;
    racine = doc.getElementById('fomRacine');
    racine.textContent = '';
    var chefZone = !!profil && CHEFS_DE_ZONE.indexOf(profil.role) >= 0;
    if (!profil || (SUPERVISEURS.indexOf(profil.role) < 0 && !chefZone)) {
      racine.appendChild(h('div', { class: 'fom-bloc fom-refus' }, [
        h('h2', { texte: 'Accès réservé' }),
        h('p', { texte: 'Ce tableau de bord est réservé au Branch Manager, à l’Assistant Branch Manager et aux chefs de zone.' }),
        h('p', {}, [h('a', { href: './fom-information.html', texte: 'Voir comment fonctionne la géolocalisation des missions' })])]));
      return;
    }
    sb = global.supabase.createClient(global.ANAGROCI_SUPABASE_URL, global.ANAGROCI_SUPABASE_ANON);
    zoneEtat = blocEtat();
    racine.appendChild(zoneEtat);
    // Chef de zone : activation, conservation et journal restent au BM et à l'ABM (le serveur refuse aussi).
    if (chefZone) {
      ONGLETS = ONGLETS.filter(function (o) { return o[0] !== 'parametres'; });
      racine.appendChild(h('p', { class: 'fom-note', texte: 'Vous voyez et planifiez les missions des agents de votre zone uniquement.' }));
    }
    var nav = h('div', { class: 'fom-onglets', role: 'tablist', 'aria-label': 'Sections' }, ONGLETS.map(function (o) {
      return h('button', { type: 'button', role: 'tab', 'data-o': o[0], texte: o[1], onclick: function () { location.hash = o[0]; } });
    }));
    racine.appendChild(nav);
    racine.appendChild(h('section', { class: 'fom-bloc', id: 'fomZone' }));
    Promise.all([
      rpc('fom_agents').catch(function () { return []; }),
      sb.from('villages').select('id,village,cluster_code,gps_lat,gps_lng').eq('deleted', false).then(function (r) { return r.data || []; })
    ]).then(function (x) {
      agents = x[0] || []; villages = x[1] || [];
      villages.sort(function (a, b) { return String(a.village).localeCompare(String(b.village), 'fr'); });
      afficher(location.hash.slice(1));
      global.addEventListener('hashchange', function () { afficher(location.hash.slice(1)); });
    });
  }

  doc.addEventListener('anagroci:authenticated', function (ev) { demarrer(ev.detail); });
  if (global.ANAGROCI_AUTH) demarrer(global.ANAGROCI_AUTH);
})(window);
