# Caisse RT — proposition soumise à revue humaine

Aucun SQL de ce dossier n'est appliqué automatiquement : les fichiers sont en `.sql.proposed`, hors de `supabase/`. L'installation n'ouvre aucun compte et ne crée aucun report.

**Commencer par [MISE_EN_SERVICE.md](MISE_EN_SERVICE.md)**, puis [CONTRE_EXPERTISE.md](CONTRE_EXPERTISE.md).

| Fichier | Rôle |
|---|---|
| `INSTALL_ATOMIC_REVIEW_ONLY` | Seul fichier à installer : les sept modules, en une transaction |
| `20261226000000` à `20261226060000` | Modules pour la relecture ; ne pas exécuter séparément |
| `exploitation/1` à `8` | Contrôles, activation d'un RT, suspension, reprise |
| `DESINSTALLATION_SI_AUCUNE_ECRITURE` | Retour à l'état d'origine tant qu'aucun compte n'existe |
| `ROLLBACK_aflp_rt_cash_scope_STAGE_ONLY` | Arrêt d'urgence : suspend tout, conserve l'historique |
| `OPTION_ANNULATION_SAISIE_A_APPROUVER` | Optionnel, décision du responsable requise |
| `ROLLBACK_aflp_rt_cash`, `_guard`, `_manual_finance` | **Périmés, ne pas utiliser** |

## Règles

- Solde de caisse = avances confirmées − achats payés − restitutions confirmées. Disponible = solde − achats engagés non payés.
- L'écriture dépend uniquement du serveur : RT activé, chef d'unité du cluster, connexion active. Sinon, les cinq onglets historiques restent en lecture seule.
- Le chef d'unité atteste avoir vu le justificatif Finance ; Wave n'est pas interrogé automatiquement. Le RT n'a pas d'accès FBMS. La signature papier est complémentaire.
- Paiement partiel : preuve conservée, compte suspendu, traitement humain.
- Le Branch Manager consulte tous les clusters sans pouvoir écrire.
- Un enlèvement ne débite jamais le compte.
