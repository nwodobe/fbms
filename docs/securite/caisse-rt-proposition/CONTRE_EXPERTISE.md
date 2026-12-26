# Contre-expertise du 26/12/2026

Base relue : PR 406, commit `a91ff3d`. Production consultée en lecture seule. Essais sur PostgreSQL 17.12 local, avec le schéma de production et des données fictives.

**Avis : l'architecture est solide. Six points ont été corrigés et une procédure d'annulation a été ajoutée ; l'installation reste conditionnée à une sauvegarde restaurable et aux attestations Finance.**

## Défauts trouvés et corrigés (module `20261226060000`)

| Constat | Correction |
|---|---|
| Une même référence Wave passait si elle était écrite avec un espace, un tiret différent ou un caractère invisible | Comparaison sur une forme unique, avec verrou d'unicité |
| Dès un achat non payé, le solde devenait « non renseigné » et l'engagement valait 0 | Solde et engagement calculés selon la règle métier |
| Cycles Sacherie impossibles à configurer ou clôturer pour un RT activé | Seules les colonnes de cycle sont de nouveau modifiables |
| Aucune reprise possible après suspension | Procédure de reprise tracée |
| Activations et suspensions sans journal | Journal non modifiable |
| Compteur technique des preuves accessible sans nécessité | Droits retirés |

Module `20261226070000` : annulation d'une saisie erronée, archivée et réservée à l'administrateur, incluse sur décision du responsable.

Restitution au-delà du disponible : le refus proposé d'abord a été retiré sur décision du responsable (26/12/2026). Le comportement initial est conservé : enregistrement, compte négatif signalé, nouveaux achats refusés. Risque accepté : un montant saisi trop grand n'est pas bloqué, mais seulement signalé après coup.

À l'écran : l'achat non payé affiche « Engagé, non payé » au lieu de « Non renseigné », et deux boutons atteignent 44 px sur téléphone.

## Essais

| Essai | Résultat |
|---|---|
| Installation sur le schéma de production : seules deux fonctions existantes changent, aucun droit ni compte ouvert | 6/6 |
| Règles métier et droits, version initiale | 81 conformes, 13 écarts (dont 1 attente d'essai trop stricte) |
| Règles métier et droits, version corrigée | 105/105 |
| Concurrence, vraie file hors connexion, suspension, retours arrière | 43/43 |
| Scripts d'exploitation 1 à 9 et arrêt d'urgence | 29/29 |
| Parcours réel dans Chromium, écran relié au SQL local, en 390, 768 et 1440 px | 26/26 en 1440 px ; 25/26 en 390 et 768 px (voir Limites) |
| Tests du dépôt liés à la caisse, au terrain et à la sacherie ; portes html, js et liens | 17 commandes, 17 succès |

Les 155 assertions SQL et 37 assertions route/RPC annoncées dans la version initiale n'étaient pas jointes : elles n'ont pas pu être rejouées. Les résultats ci-dessus les remplacent.

## Limites

- Le bouton commun « Exporter Excel », antérieur à cette PR, mesure 42 px au lieu de 44 sur téléphone et tablette. Non modifié ici, car il sert à tout FBMS.
- L'essai de restauration a été validé sur une archive fictive saine, une tronquée et une altérée ; il reste à l'exécuter sur la vraie sauvegarde.
- Les scripts d'essai restent hors du dépôt public : ils dépendent du schéma complet de production.
- Non testés : connexion Supabase hébergée réelle, plusieurs téléphones réels, APK mise à jour.
- Copie locale sans PostGIS ni deux déclencheurs d'audit IA, étrangers à la caisse.
- Un paiement et une modification du même achat par le Branch Manager au même instant peuvent s'interbloquer (8 cas sur 25 en essai volontairement agressif). PostgreSQL annule proprement l'une des deux opérations : il suffit de recommencer.
- Règle préexistante, inchangée : tout utilisateur actif peut lire les achats et avances déclarés de tous les clusters. Le cloisonnement strict porte sur les comptes caisse et leurs écritures.
