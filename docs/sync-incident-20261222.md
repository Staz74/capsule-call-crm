# Incident de synchronisation — recette du correctif

## Périmètre et état

Brouillon en recette. Aucune migration appliquée en production. La file de conflits est conservée sur l’appareil, par compte. Le bouton « Examiner les modifications » compare les intentions avec la version serveur après vérification des droits. Les conflits de champs exigent un choix. Les suppressions, nouvelles fiches et champs absents de la projection doivent être traités dans leur module d’origine. Les intentions originales restent archivées localement avant validation. Une résolution humaine reste nécessaire. La revue graphique sur un navigateur réel reste à effectuer.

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
