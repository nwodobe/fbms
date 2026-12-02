# AFLP FLEET — modifier les affectations et les documents, trouver le permis (02/12/2026)

## 1. Prompt d'exécution

> Agis sur le dépôt `nwodobe/fbms`, module AFLP FLEET (`moto/`). Objectifs :
> 1. permettre au Branch Manager de **modifier une affectation** de moto : changer le bénéficiaire d'une
>    préaffectation erronée en une seule opération, corriger le cluster, la date de début et les équipements
>    de l'affectation en cours ; le changement de conducteur d'une moto déjà remise reste un « Transférer » ;
> 2. permettre au BM, à l'ABM et au coordinateur logistique de **modifier un document** de moto (type, numéro,
>    dates, fichier scanné), avec motif obligatoire, trace au journal immuable et règle de revérification ;
> 3. rendre **la rubrique du permis de conduire** trouvable en un geste, quel que soit le rôle.
> Contraintes : aucune règle seulement côté navigateur (la clé Supabase est publique) — toute écriture passe
> par une fonction `SECURITY DEFINER` ; SQL additif dans `docs/migrations/`, jamais appliqué par l'agent ;
> interface inerte et explicite tant que la migration n'est pas appliquée ; preuves par exécution
> (banc SQL réel + navigateur réel, mobile et bureau) ; aucune donnée réelle ; rien poussé sans accord.

## 2. Ce qui manquait (vérifié en lecture seule sur la production le 02/12/2026)

- **Documents** : aucune fonction de modification ; les tables n'accordent que `SELECT`. 12 documents
  « Autre » (6 en vérification) ne pouvaient être ni reclassés ni corrigés : seul un nouveau dépôt était possible.
- **Affectations** : seulement préaffecter (moto non affectée), transférer (moto remise), retirer. Ces boutons
  n'existaient que dans l'onglet Synthèse ; l'onglet Affectations était un tableau sans action ni nom de bénéficiaire.
- **Permis** : la rubrique s'appelait « Conducteurs », et le menu interne d'AFLP FLEET est **masqué** par le menu
  unifié « Modules » (`operations/fbms-unified-nav-v22.css`). Un Chef de zone ou d'unité n'avait aucune entrée de menu.

## 3. Ce qui change

| Où | Changement |
|---|---|
| Passeport › **Documents** | Bouton **Modifier** sur chaque document en vigueur (pas sur un document remplacé ni sur un permis). Formulaire prérempli ; remplacement du fichier facultatif ; motif obligatoire. |
| Passeport › **Affectations** | Bloc **Affectation en cours** : bénéficiaire nommé, cluster, date, état du permis + lien vers son permis, et tous les boutons : Préaffecter · **Changer le bénéficiaire** · Transférer · **Corriger l'affectation** · Retirer. Historique avec le nom du bénéficiaire. |
| Menu **Modules** | « Conducteurs » devient **Permis de conduire** ; nouvelle entrée **Mon permis** pour le Chef de zone et le Chef d'unité. |
| Accueil (BM, ABM, coordinateur) | Bouton **Enregistrer un permis de conduire**. |
| Rubrique Permis de conduire | En tête : **Enregistrer le permis d'un conducteur** (liste + bouton) ; recherche dans la liste ; « Mon permis » intégré pour l'ABM et le coordinateur. |
| Remise, transfert, préaffectation | Si le bénéficiaire n'a pas de permis : lien **Enregistrer son permis maintenant**, qui ouvre directement son formulaire (`#/conducteurs/<id>`). |

### Règles appliquées par le serveur
- `moto_document_modifier` (BM, ABM, coordinateur, dans leur périmètre) : motif ≥ 5 caractères ; refus d'un
  document remplacé, d'une conversion en permis, d'un fichier d'une autre moto ou absent du stockage, d'une
  expiration antérieure à l'émission. Document déjà vérifié : **revalidé au nom du BM/ABM** qui le corrige
  (refusé si la nouvelle date d'expiration est passée), ou **repasse en vérification** s'il est corrigé par le coordinateur.
- `moto_affectation_modifier` (BM seul, motif ≥ 10) : changement de bénéficiaire **uniquement** pour une
  préaffectation (ancienne annulée, nouvelle créée par `moto_preaffecter`, même transaction) ; corrections du
  cluster (la moto suit), de la date de début (pas dans le futur) et des équipements. Le compteur se corrige
  dans l'onglet Kilométrage.
- Toute modification est au **journal immuable** (ancienne valeur, nouvelle valeur, auteur, motif).

## 4. Preuves
- `node .github/agent-tests/fleet-edition/banc-sql.mjs` → **34/34** (PGlite : rôles, refus, atomicité, journal, droits, retour arrière).
- `node tests/moto/fleet-edition-ui.mjs` → **30/30** (Chromium, 390 px et 1440 px, BM / Chef d'unité / coordinateur,
  contrat RPC, migration absente, aucune erreur JS, aucune sortie réseau).
- Portes du dépôt : `verifier-js`, `verifier-html` → 0 nouvel écart.
- `tests/moto/modifier-fiche-ui.mjs` : 9 échecs **identiques sur `main`** (banc antérieur qui compte des appels
  annexes) — non causés par ce changement.

## 5. Mise en service (humain)
1. SQL Editor, projet `jmbdgpdthzpszfnddwzi` : `00_PRECHECK.sql` → `01_…sql` → `02_VERIFY.sql`
   (`docs/migrations/fleet_edition_20261202/`). Retour arrière : `03_ROLLBACK.sql`.
2. Fusion de la PR puis publication OTA stable pour l'application Android.
Tant que l'étape 1 n'est pas faite, les boutons s'affichent mais renvoient : « Cette modification n'est pas
encore activée sur le serveur ». Les libellés nouveaux ne sont pas encore traduits en anglais.
