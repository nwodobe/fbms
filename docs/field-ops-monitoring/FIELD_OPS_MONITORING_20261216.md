# Field Operations Monitoring — mise en œuvre (16/12/2026)

Demande du Branch Manager : mettre en application la proposition « FBMS Field
Operations Monitoring » (géolocalisation des activités pendant une mission autorisée).

## Ce qui est livré (branche `feat/field-ops-monitoring`, non poussée)

| Élément | Fichier |
|---|---|
| Migration serveur (non appliquée) | `docs/migrations/field_ops_monitoring_20261216/01_field_ops_monitoring.sql` |
| Retour arrière | `docs/migrations/field_ops_monitoring_20261216/03_rollback.sql` |
| Capture sur le téléphone | `shared/fom-capture.js`, chargé par `operations/field-buying.html` |
| Branchement des activités en ligne | `operations/field-buying.js` (2 lignes : achat, producteur) |
| Tableau de bord BM / ABM | `operations/fom-supervision.html` + `.js` |
| Information des agents | `operations/fom-information.html` + `.js` |
| Banc SQL (PGlite, RLS réelle) | `.github/agent-tests/field-ops-monitoring/banc-sql.mjs` → **55/55** |
| Banc navigateur (Chromium, 3 largeurs) | `tests/field-ops-monitoring/fom-ui.mjs` → **15/15** |

## Les deux verrous

1. **Déployer le code ne collecte rien.** Tant que la migration n'est pas appliquée,
   `fom-capture.js` reçoit `PGRST202` et reste inerte (vérifié au banc).
2. **Appliquer la migration ne collecte rien non plus.** La collecte naît désactivée.
   Seul le Branch Manager l'active, cluster par cluster, en saisissant la référence
   écrite de l'autorisation (`fom_activer`). Le serveur refuse tout point d'un cluster
   non activé, même envoyé par appel direct.

## Fonctionnement

- Une **mission** (agent, jour, villages prévus, objet) est créée par le BM ou l'ABM.
  Sans mission du jour, le téléphone ne mesure rien.
- Le téléphone mesure un point à l'**ouverture** de FBMS (au plus une fois par
  15 minutes) et à chaque **activité** : achat, enrôlement, mise à jour producteur,
  mouvement de sacs, coopérative. Hors ligne, les points restent sur le téléphone
  et partent au retour du réseau avec leur heure d'origine.
- GPS refusé ou introuvable : point « REFUSE » / « INDISPONIBLE » sans coordonnées.
  L'activité n'est jamais bloquée. **Une absence de position n'est jamais un écart.**
- Le serveur calcule la distance au village prévu le plus proche : « dans le village »
  si distance ≤ rayon du village (1 500 m en base) + précision (plafonnée à 500 m).
- Éléments « à vérifier » : mission passée sans activité, village prévu non constaté,
  activité loin des villages prévus. Ce sont des questions, pas des sanctions.

## Accès

- `fom_points` / `fom_missions` : un utilisateur ne lit **que ses lignes** (RLS).
  Aucune écriture directe ; `anon` n'a aucun droit.
- Le BM et l'ABM lisent les données des autres **uniquement** par les fonctions
  `fom_dernieres_positions`, `fom_missions_rapprochement`, `fom_historique_agent`,
  `fom_rapport` ; chaque appel est inscrit dans `private.fom_journal`.
- Activation : Branch Manager seul. Désactivation : BM ou ABM.

## Conservation (proposition à valider)

`fom_purger()` : points > 90 jours, missions > 365 jours sans point, journal > 365 jours.
`pg_cron` n'est pas installé sur le projet : la purge est lancée depuis l'onglet
« Activation et journal » jusqu'à décision d'une planification.

## Ce qui n'est PAS fait, et pourquoi

| Point | Raison |
|---|---|
| Migration non appliquée en production | La proposition sépare l'autorisation de développer de celle de collecter ; aucune autorisation de la Direction ni formalité ARTCI à ce jour |
| Branche non poussée, aucune PR | Le dépôt est public ; publication à confirmer par le Branch Manager |
| Pas de lien dans le menu « Modules » | `fbms-unified-nav-v22.js` est épinglé dans 9 pages ; à faire dans la PR de mise en service. URL : `operations/fom-supervision.html` |
| Détection des positions simulées (« fake GPS ») | Impossible depuis une page web ; nécessiterait une évolution de l'APK native |
| Essai sur un vrai téléphone | Non fait ; à mener sur l'émulateur pilote puis sur le cluster pilote |
| Traduction anglaise des écrans | Non faite |

## Mise en service, dans l'ordre

1. Décision 1 de la Direction (développer et tester) → pousser la branche, PR, revue.
2. Formalité ARTCI confirmée par le juriste, politique interne signée, agents du cluster pilote informés.
3. Appliquer `01_field_ops_monitoring.sql` (puis relancer le banc SQL sur une copie si le schéma a changé).
4. Publier le frontend (PR + OTA), planifier les missions du cluster pilote.
5. Le Branch Manager active la collecte pour le seul cluster pilote, avec la référence de l'autorisation.

## Relancer les bancs

```
node .github/agent-tests/field-ops-monitoring/banc-sql.mjs
FBMS_PLAYWRIGHT_MODULE=C:/Dev/fbms/node_modules/playwright node tests/field-ops-monitoring/fom-ui.mjs
```

## Chefs de zone et menu Modules (16/12/2026, demande du Branch Manager)

- **Menu « Modules » → Pilotage & administration → « Supervision des missions (GPS) »** : l'entrée n'apparaît que pour le Branch Manager, l'Assistant Branch Manager et les chefs de zone. Le menu n'est qu'un confort : la page et chaque fonction serveur vérifient le rôle.
- **Chef de zone (Zonal Head)** : migration `02_chefs_de_zone.sql`. Il planifie et annule les missions des agents des clusters de sa zone (`profils.zone` → `aflp_clusters.zone_code`), et voit carte, écarts, historique et rapports de ces seuls agents. Ses consultations sont journalisées.
- **Inchangé** : activation de la collecte (Branch Manager seul), désactivation, conservation et journal des consultations (BM et ABM). L'onglet « Activation et journal » n'est pas affiché au chef de zone.
- Banc SQL : 71/71 (16 cas chef de zone). Banc navigateur : 20/20.

## Missions issues de Fleet AFLP (16/12/2026, décision du Branch Manager)

- La mission que l'agent déclare dans Fleet AFLP au départ de la moto crée **automatiquement** sa mission de suivi du jour (`04_missions_fleet.sql`, déclencheur sur `moto_missions`). Plus de double saisie.
- Villages reconnus dans la destination saisie (accents et ponctuation ignorés). Sur les 189 missions Fleet existantes, 135 contiennent au moins un village du référentiel ; les autres vont en ville, au garage ou à la station : la mission est créée sans village prévu, les points sont enregistrés sans écart « village non constaté ».
- Un second départ le même jour, ou une mission déjà planifiée par le BM, l'ABM ou le chef de zone, est **complété**, jamais remplacé. Une mission Fleet annulée est retirée ; si plus aucune ne reste, la mission de suivi est annulée.
- Fleet n'est jamais bloqué : toute erreur du déclencheur est journalisée (`MISSION_FLEET_ERREUR`) et le départ moto passe.
- Limite voulue par la décision : un agent qui ne déclare pas sa mission dans Fleet n'est pas suivi, sauf si son chef de zone la planifie.
- Le téléphone relit l'état au plus toutes les 2 minutes quand il n'a pas de mission, pour prendre en compte un départ Fleet récent.
- Banc SQL : 84/84 (13 cas Fleet).
