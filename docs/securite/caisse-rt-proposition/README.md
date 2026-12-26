# Caisse RT — proposition soumise à revue humaine

Aucun SQL de ce dossier n'est appliqué automatiquement : les fichiers sont en `.sql.proposed`, hors de `supabase/`. L'installation n'ouvre aucun compte et ne crée aucun report.

**Commencer par [MISE_EN_SERVICE.md](MISE_EN_SERVICE.md)**, puis [CONTRE_EXPERTISE.md](CONTRE_EXPERTISE.md).

| Fichier | Rôle |
|---|---|
| `INSTALL_ATOMIC_REVIEW_ONLY` | Seul fichier à installer : les huit modules, en une transaction |
| `20261226000000` à `20261226070000` | Modules pour la relecture ; ne pas exécuter séparément |
| `exploitation/1` à `9` | Contrôles, activation d'un RT, suspension, reprise, annulation |
| `DESINSTALLATION_SI_AUCUNE_ECRITURE` | Retour à l'état d'origine tant qu'aucun compte n'existe |
| `ROLLBACK_aflp_rt_cash_scope_STAGE_ONLY` | Arrêt d'urgence : suspend tout, conserve l'historique |
| `ROLLBACK_aflp_rt_cash`, `_guard`, `_manual_finance` | **Périmés, ne pas utiliser** |

## Règles

- Solde de caisse = avances confirmées − achats payés − restitutions confirmées. Disponible = solde − achats engagés non payés.
- L'écriture dépend uniquement du serveur : RT activé, chef d'unité du cluster, connexion active. Sinon, les cinq onglets historiques restent en lecture seule.
- Le chef d'unité atteste avoir vu le justificatif Finance ; Wave n'est pas interrogé automatiquement. Le RT n'a pas d'accès FBMS. La signature papier est complémentaire.
- Paiement partiel : preuve conservée, compte suspendu, traitement humain.
- Le Branch Manager consulte tous les clusters sans pouvoir écrire.
- Une saisie erronée est annulée par l'administrateur seul, compte suspendu, avec motif ; elle reste archivée.
- Une restitution réellement reçue par Finance s'enregistre même au-delà du disponible : le compte devient négatif et tout nouvel achat est refusé.
- Un enlèvement ne débite jamais le compte.
