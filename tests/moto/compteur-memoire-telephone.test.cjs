/* AFLP FLEET — un compteur corrigé sur le serveur ne doit plus bloquer le téléphone.
   Cas du 15/12/2026 : arrivée saisie 3798 au lieu de 3198, corrigée ensuite ; l'appareil
   gardait 3798 et refusait tout départ inférieur. Exécution : node tests/moto/compteur-memoire-telephone.test.cjs */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '../../moto/moto-mission.js'), 'utf8');
const debut = src.indexOf('async function derniereArriveeLocale'), fin = src.indexOf('async function missionOuverte');
assert(debut > 0 && fin > debut, 'fonction derniereArriveeLocale introuvable');
const creer = (ops, memoire) => new Function('OFF', src.slice(debut, fin) + '; return derniereArriveeLocale;')(
  { lister: async () => ops, relire: async () => (memoire == null ? null : { valeur: memoire }) });
const op = (statut, km, moto = 'M', type = 'MISSION_ARRIVEE') => ({ type, moto_id: moto, statut, payload: { compteur_km: km } });
(async () => {
  const cas = [
    ['valeur corrigée : ancienne mémoire du téléphone ignorée', [op('SYNCHRONISE', 3798)], 3798, null],
    ['arrivée refusée par le serveur ignorée', [op('REJETE', 3798)], null, null],
    ['arrivée en attente (hors réseau) prise en compte', [op('EN_ATTENTE', 3850), op('SYNCHRONISE', 3900)], null, 3850],
    ['arrivée bloquée prise en compte', [op('BLOQUE', 3850)], null, 3850],
    ['autre moto et autre type ignorés', [op('EN_ATTENTE', 9000, 'X'), op('EN_ATTENTE', 9000, 'M', 'CARBURANT')], null, null],
    ['file vide', [], null, null]
  ];
  for (const [nom, ops, memoire, attendu] of cas) { assert.strictEqual(await creer(ops, memoire)('M'), attendu, nom); console.log('OK ' + nom); }
  console.log('VALIDÉ : ' + cas.length + ' tests.');
})().catch(e => { console.error('ÉCHEC : ' + e.message); process.exit(1); });
