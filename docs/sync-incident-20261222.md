# Incident de synchronisation — recette du correctif

## Périmètre et état

Correctif global en recette. La mitigation PT409 seule a déjà été appliquée en production sous la version 20261222070332. Les autres migrations et le front restent hors production. La file de conflits est conservée sur l’appareil, par compte. Le bouton « Examiner les modifications » compare les intentions avec la version serveur après vérification des droits. Les conflits de champs exigent un choix. Les suppressions, nouvelles fiches et champs absents de la projection doivent être traités dans leur module d’origine. Les intentions originales restent archivées localement avant validation. Une résolution humaine reste nécessaire. La revue graphique a été exécutée dans Edge isolé avec un serveur simulé.

## Anciens navigateurs

- Les erreurs métier utilisent `PT409`. Les anciens clients peuvent afficher une erreur générique ou retenter à la connexion, mais le serveur ne reçoit plus un `40001` métier susceptible de provoquer les retries PostgREST.
- Le déclencheur interdit les nouvelles tâches automatiques d’écoute/coaching pour une fiche archivée, même si un ancien navigateur possède encore la fiche active. Une écriture refusée doit rester visible comme non synchronisée.
- Le filtre des tâches à revoir normalise les espaces, la casse et les formes Unicode de « À faire » et accepte aussi « A faire ». Les tâches en cours, annulées et terminées restent inchangées.
- Les tâches déjà présentes ne sont pas supprimées. Examiner les candidats de `crm_review_archived_daily_tasks()` avec un compte de service et vérifier les fiches contradictoires. L’application exige une liste explicite d’identifiants et `p_apply=true`. Elle exclut les tâches manuelles, commencées, terminées et celles avec un historique correspondant. Une restauration permet de réouvrir une tâche annulée par cette procédure pour le jour courant.
- Vérifier aussi une ancienne version avec un onglet réellement ouvert avant déploiement. La protection serveur ne répare pas les brouillons locaux des anciennes versions. Ne pas effacer leur stockage.

## Autres modules

L’inventaire des fonctions publiques contenant `40001` en production a identifié la fusion des collaborateurs, le garde d’archivage et le compteur de recrutement. Le brouillon remplace les codes métier dans ces trois fonctions. Les vraies erreurs de sérialisation restent distinctes. Rechercher aussi `40P01` et les retries d’écriture à chaque évolution.

## Permissions

La lecture générale des archives reste inchangée. L’action d’archivage vérifie les droits d’écriture configurés et ne renvoie pas les archives si le rôle ne peut pas les lire. Les tests isolés comparent sept rôles avant et après, avec identités et permissions simulées. Vérifier également les comptes réels autorisés et refusés après livraison.

## Mesures et déploiement

Relevé en lecture seule du 22 décembre, 05:25–05:40 UTC. 682 erreurs PostgreSQL `40001` observées, toutes liées à `crm_merge_employees`. Trois appels actifs à l’instant du contrôle. Ces chiffres dépendent du délai d’ingestion des journaux. CPU non mesuré directement.

1. Sauvegarder les définitions SQL et préserver les brouillons de chaque appareil. Examiner les onze identifiants présents dans les deux listes avec un responsable avant toute réconciliation.
2. Tester les migrations dans une recette compatible, puis appliquer le serveur avant le front si la publication est autorisée. Contrôler les sessions PostgREST bloquées avec Supabase et ne traiter que les sessions identifiées après validation. Aucun arrêt global.
3. Comparer des fenêtres de 15 minutes avant/après dans les journaux `postgres_logs`, attribut `parsed.sql_state_code`, et filtrer `parsed.query` sur `crm_merge_employees`. Vérifier aussi les autres erreurs et le retour effectif des requêtes.
4. Relever CPU et connexions dans les métriques Supabase sur les mêmes fenêtres. Mesurer les latences HTTP p50/p95 du chargement et d’une vraie sauvegarde autorisée. Les moyennes cumulées de `pg_stat_statements` ne remplacent pas les latences HTTP.
5. Vérifier une modification réelle entre deux sessions et les droits des rôles. Contrôler les tâches annulées et l’historique avant de clôturer l’incident.

En cas de régression, suspendre les écritures concernées et revenir au front précédent. Restaurer les définitions SQL sauvegardées en conservant les codes d’erreur non réessayables. Ne pas restaurer des données ou réactiver des tâches sans revue.

## Revue complémentaire et ordre de mitigation

1. Après validation et sauvegarde des définitions, traiter séparément les changements de codes métier vers PT409 de la migration 1000. Confirmer leur compatibilité avec les anciens clients avant application. Faire identifier les transactions PostgREST déjà bloquées par Supabase et ne les interrompre que de façon ciblée, après autorisation. Ne pas arrêter toutes les sessions.
2. Mesurer les erreurs, le CPU et les latences avant de poursuivre. Installer ensuite les protections 1001 et 1003, puis la fonction de revue 1002 et le front, après validation en recette PostgreSQL et navigateur. Aucune réconciliation automatique des onze fiches ambiguës ni des tâches historiques.
3. La revue des tâches exige les trois historiques disponibles et des identifiants explicitement approuvés. Les anciens onglets ne peuvent pas rouvrir une tâche automatique terminale d’une fiche archivée par une simple modification de texte. Une restauration métier explicite reste possible.
4. Les intentions locales sont conservées séparément. Les conflits et suppressions imbriquées exigent une décision explicite. La récupération remet un brouillon en revue sans l’envoyer. Une perte de stockage navigateur reste possible, conserver les profils concernés jusqu’à récupération.

Les tests PGlite exécutent la fusion SQL réelle dans une seule session. Les tests PostgreSQL 17 locaux vérifient également les verrous entre connexions indépendantes. Les tests navigateur utilisent Edge avec un serveur local simulé et des données fictives.

## Recette PostgreSQL 17 locale

Le lanceur `scripts/test-sync-postgres-local.mjs` initialise un serveur temporaire sur 127.0.0.1, crée une base vide dédiée, exécute `tests/sync-concurrency.test.mjs` et arrête le serveur. Fournir `PG_BIN` (répertoire des exécutables PostgreSQL) et `PG_MODULE` (URL du module Node pg). Aucune connexion au CRM n’est utilisée.

La recette vérifie une fusion concurrente avec rejet PT409 après attente du verrou, l’archivage concurrent avec la génération quotidienne et les verrous réciproques de revue et d’historique. Elle ne reproduit pas PostgREST ni les permissions réelles des comptes Supabase. Le navigateur isolé vérifie aussi le rejeu de deux intentions concurrentes et la confirmation explicite d’une suppression complète.

## Droits et déploiement global — état de recette

Les instantanés SQL et de politiques de tests proviennent des définitions et configurations de production lues sans écriture. Les identités et JWT sont fictifs. La vue sécurisée et les gardes sont exécutés dans PostgreSQL 17 avec RLS. Le chef de plateau peut archiver sans recevoir les archives, et la lecture brute reste filtrée. Les rôles non autorisés, les profils inactifs, les rôles révoqués et les permissions retirées sont contrôlés. Les onze identifiants ambigus sont représentés par des cas fictifs bloqués à l’archivage et à la restauration.

Exécuter scripts/test-sync-postgres-local.mjs avec les arguments sync-access puis sync-concurrency, et scripts/test-cloud-conflict-browser.mjs dans un navigateur local. Les variables PG_BIN, PG_MODULE et CHROME_BIN permettent de sélectionner les exécutables et le module. Aucun compte réel n’est connecté par ces tests.

La migration 20261222070332 est déjà appliquée. Son SQL est identique à la mitigation validée. Ne pas la rejouer. Plusieurs versions historiques du dépôt diffèrent du registre distant. Ne pas lancer un db push global ni réparer le registre automatiquement.

Après nouvel accord de Wael, reprendre un relevé frais des migrations, fonctions, propriétaires, ACL, déclencheurs et politiques. Sauvegarder leurs définitions et conserver les brouillons locaux. Appliquer uniquement les migrations globales revues, individuellement, avec contrôle du contenu et du numéro effectivement enregistré après chacune. Arrêter en cas de divergence. Déployer ensuite le front validé et vérifier les droits et la synchronisation sur une opération métier légitime. Laisser les onze fiches et les tâches historiques sans réconciliation automatique. Le registre de livraison doit refléter les versions réellement appliquées.

En cas de régression, revenir au front précédent et restaurer uniquement les définitions sauvegardées nécessaires, en conservant PT409. Ne pas restaurer des données ou réactiver des tâches sans décision explicite. Comparer les erreurs, le CPU et les latences avant et après. Les comptes réels et les mesures de production restent à vérifier après autorisation.