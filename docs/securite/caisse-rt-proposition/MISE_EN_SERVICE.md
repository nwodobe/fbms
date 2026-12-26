# Achat et Compte RT — dossier de mise en service

Campagne visée : **code `0002`, « RCN / AFLP 2027 »**, ouverte et courante, début **25/10/2026**.
Attention : le code `2027` est une campagne de **simulation**. Ne jamais y activer de compte.

## 1. Deux décisions séparées

| Étape | Effet | Qui |
|---|---|---|
| A. Publier le code (fusion de la PR) | Les écrans existent. Sans l'installation SQL, ils restent en lecture seule. | Relecteur humain |
| B. Installer le SQL | Les outils existent dans la base. **Aucun compte n'est ouvert, aucune saisie n'est possible.** | Administrateur |
| C. Activer un RT | Les saisies deviennent possibles pour ce seul RT. | Administrateur, après attestation Finance |

Ordre : sauvegarde → A → B → contrôle → C, RT par RT. Les téléphones équipés de l'APK reçoivent l'écran après la publication OTA habituelle.

## 2. Sauvegarde (condition bloquante de l'étape B)

La base est sur l'offre gratuite : pas de restauration automatique proposée. Il faut une copie locale privée.

1. L'administrateur doit disposer du mot de passe de la base. S'il ne l'a plus, il le réinitialise lui-même dans Supabase : *Project Settings → Database → Reset database password*. L'application n'utilise pas ce mot de passe. Vérifier auparavant qu'aucun autre outil ne se connecte directement avec lui.
2. Ouvrir PowerShell, puis lancer la sauvegarde. Le mot de passe se tape uniquement dans cette fenêtre :
   `powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\FBMS_Backup_2026\Sauvegarde-FBMS-PRODUCTION-Verifiee.ps1"`
3. Lancer l'essai de restauration (local, sans mot de passe) :
   `powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\FBMS_Backup_2026\Verifier-Restauration-Locale.ps1"`
4. Continuer seulement si la dernière ligne est `RESULTAT : RESTAURATION PROUVEE`.

En cas d'échec du mot de passe, ne pas insister : dix échecs rapprochés bloquent la connexion quelques minutes.
L'archive contient des données personnelles : ne pas la publier ni l'envoyer. Les photos et documents (Storage) n'y figurent pas ; l'installation n'y touche pas.

## 3. Installation (étape B)

Hors heures d'achat, dans *Supabase → SQL Editor*, un fichier à la fois :

1. `exploitation/1_PRECONTROLE_LECTURE_SEULE` : toutes les lignes `OK`, sinon arrêter.
2. `INSTALL_ATOMIC_REVIEW_ONLY` : contenu entier, une seule fois. En cas d'erreur, rien n'est installé.
3. `exploitation/2_VERIFICATION_APRES_INSTALLATION` : sept lignes `OK`.

**Retour arrière**
- Aucun compte ouvert : `DESINSTALLATION_SI_AUCUNE_ECRITURE` remet la base dans son état d'origine.
- Au moins une écriture : ne jamais désinstaller. Suspendre le RT (`exploitation/5`) ou tout arrêter (`ROLLBACK_aflp_rt_cash_scope_STAGE_ONLY`). L'historique est conservé.
- L'arrêt général bloque aussi les **achats** des RT ouverts. Prévoir la consigne terrain.
- Reprise : `exploitation/7`, puis `exploitation/6` pour chaque RT.
- Les trois autres fichiers `ROLLBACK_*` sont **périmés** : ne pas les utiliser.

## 4. Attestation d'ouverture, RT par RT

`exploitation/3_RT_ADMISSIBLES_LECTURE_SEULE` donne la liste nominative. Relevé du 26/12/2026 :

| Cluster | RT de la campagne | Conditions techniques réunies |
|---|---|---|
| Béoumi | 24 | 24 |
| Botro | 16 | 16 |
| Brobo | 17 | 17 |
| Diabo | 26 | 26 |
| Djébonoua | 18 | 18 |
| Sakassou | 15 | **0** : tous « Pressenti » |
| **Total** | **116** | **101** |

Les RT de Sakassou exigent d'abord leur confirmation par la procédure métier normale. Aucun script ne change leur statut.

FBMS ne contient aujourd'hui aucune avance ni aucun achat. **Cela ne prouve pas que les RT n'ont rien reçu.** Pour chaque RT, Finance complète et signe :

> RT : ______ Cluster : ______ N° de dossier : ______
> ☐ Relevé Wave et caisse vérifié depuis le début de campagne, y compris les fonds remis avant le 25/10/2026
> ☐ Téléphone(s) du chef d'unité synchronisé(s), file hors connexion vide
> ☐ Aucun achat ou paiement en attente hors FBMS
> Solde détenu par le RT au 25/10/2026 : ______ FCFA (0 seulement si vérifié)
> Avances, achats et restitutions depuis cette date, à saisir ensuite avec leurs preuves : ______
> Finance (nom, fonction, signature) : ______ Chef d'unité : ______ Date : ______

Un doute = le RT n'est pas activé.

## 5. Activation progressive (étape C)

| Vague | Périmètre | Passage à la suite |
|---|---|---|
| 1 | 1 RT d'un cluster, vraie avance à venir | Recette § 6 conforme |
| 2 | 1 RT dans chacun des 4 autres clusters prêts | 3 jours ouvrés sans écart |
| 3 | Reste des RT attestés, cluster par cluster | Contrôle quotidien sans anomalie |
| 4 | Sakassou | Après confirmation des RT |

Pour chaque RT : compléter les cinq valeurs de `exploitation/4_ACTIVER_UN_RT` et l'exécuter. Contrôle chaque jour : `exploitation/8`.

**Arrêter et suspendre si** : solde différent du relevé Finance, doublon accepté, achat accepté au-delà du disponible, RT d'un autre cluster visible, paiement partiel, ligne « À EXAMINER ».

## 6. Recette avec de vraies opérations

Aucune opération fictive en production. Les refus se vérifient sur la copie locale ; ils ne sont observés en production que s'ils surviennent naturellement.

| N° | Situation | Résultat attendu | Copie locale | Production |
|---|---|---|---|---|
| 1 | Avance Wave réussie, montant reçu hors frais | Solde et disponible augmentent | ✔ | Première vraie avance |
| 2 | Même référence, même écrite autrement (espaces, tirets, casse) | Refus, une seule avance | ✔ | Ne pas provoquer |
| 3 | Achat payé intégralement avec preuve | Solde diminue une seule fois | ✔ | Premier vrai paiement |
| 4 | Restitution à Finance | Solde diminue ; au-delà du disponible, acceptée et compte signalé négatif | ✔ | Première vraie restitution |
| 5 | Deux achats simultanés dépassant le disponible | Un seul accepté | ✔ (12 simultanés) | Ne pas provoquer |
| 6 | Achat enregistré, non payé | Solde inchangé, disponible réduit | ✔ | Premier vrai achat |
| 7 | Chef d'un autre cluster | Compte invisible, écriture refusée | ✔ | Lecture seule, avec deux chefs |
| 8 | Coupure de réseau | Refus clair, rien d'envoyé au retour du réseau | ✔ | Couper le réseau, ouvrir l'écran, ne rien saisir |
| 9 | Branch Manager | Voit tout, ne saisit rien | ✔ | Lecture seule |

Fiche par opération : date, RT, montant, référence, solde avant/après dans FBMS, solde Finance, écart, visa.

## 7. Règles d'usage à transmettre aux chefs d'unité

- Synchroniser tous les téléphones avant une restitution ou une suspension : l'estimation hors connexion ne déduit pas les restitutions. Le serveur, lui, refusera l'achat en trop.
- Un paiement en espèces exige le numéro du reçu d'achat signé. Seuls les modes Wave et espèces peuvent être portés au compte.
- Après une erreur de réseau, consulter l'Historique avant de ressaisir. Une même référence ne peut pas être comptée deux fois.
- Une saisie erronée ne s'efface pas : appeler l'administrateur, qui suspend le RT puis l'annule (§ 8). Ne pas ressaisir avant son accord.

- Relire le montant avant d'enregistrer une restitution : FBMS n'en refuse plus aucune pour dépassement (§ 9).

## 8. Corriger une saisie erronée

L'annulation est incluse dans l'installation, sur décision du responsable (26/12/2026). Elle n'est pas accessible depuis les écrans.

1. Suspendre le RT : `exploitation/5`.
2. Vérifier l'erreur avec Finance et ouvrir un numéro de dossier.
3. Annuler : `exploitation/9`, avec le type, la référence, le montant erroné, le dossier et le motif. Si la saisie n'est pas retrouvée exactement, rien n'est modifié.
4. Reprendre le RT : `exploitation/6`.
5. Le chef d'unité ressaisit l'opération exacte. La même référence redevient utilisable.

La saisie d'origine reste archivée avec la date, le dossier et le motif ; l'archive ne peut être ni modifiée ni effacée. Après une annulation, la désinstallation complète est interdite.

Annuler une avance déjà dépensée peut rendre le compte négatif : ressaisir aussitôt le montant exact.

## 9. Restitution supérieure au disponible

Décision du responsable (26/12/2026) : elle est acceptée, car elle constate un argent réellement reçu par Finance.

- Le disponible devient négatif et aucun nouvel achat n'est accepté pour ce RT.
- Le contrôle quotidien (`exploitation/8`) affiche « À EXAMINER » dès que le disponible est négatif. L'accueil de la caisse affiche ce disponible ; il compte le RT parmi les « comptes négatifs » seulement si le solde de caisse l'est aussi.
- Un achat déjà engagé et réellement payé peut encore être enregistré ; il ne change pas le disponible, mais réduit le solde.

Conduite à tenir : comparer avec Finance le jour même. S'il manque une avance, l'enregistrer avec sa preuve. Si le montant est faux, suivre le § 8. Les achats redeviennent possibles dès que le disponible est positif.
