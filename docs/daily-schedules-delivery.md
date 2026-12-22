# Règles quotidiennes — livraison de recette

Base de main vérifiée 28191a167d2d33707bd59bdf1ca88847b4ae51d5. Périmètre limité aux règles, tâches et synchronisation. Aucune opération de production effectuée.

## Contenu

La migration 20261222114057 remplace les fonctions ciblées, ajoute les contrôles de calendrier et de réconciliation transactionnelle et protège les tâches annulées. Les preuves qualité et coaching déterminent les états. Une observation qualité seule laisse la tâche en cours. Les tâches manuelles et les historiques restent distincts.

Le front conserve les jours sélectionnés après enregistrement et réouverture, calcule les compteurs à partir des jours et affiche les erreurs de synchronisation. L’actualisation des tâches passe par la vue sécurisée et préserve les écritures locales en attente.

## Recette

Lancer tests/experimental/daily-schedules/dynamic-rules-api.mjs avec PG_BIN, PG_MODULE et POSTGREST_BIN configurés. CHROME_BIN active les deux sessions Chromium. PostgreSQL 17 et PostgREST 14 ont été utilisés localement avec données fictives. Les définitions et permissions de référence sont reproduites par les fichiers SQL de recette. La couche navigateur utilise un adaptateur local vers PostgREST et des substituts pour les autres composants du CRM.

Le scénario de 5 autonomes et 9 débutants passe de 28 à 18 obligations du jour. Dix tâches sont annulées sans suppression. Les tests couvrent également les règles concurrentes, les états liés aux sources, les anciennes écritures, les rôles, la lecture intersession et les erreurs de sauvegarde.

## Livraison après accord explicite

1. Vérifier la tête de main, les versions de migration, les définitions et ACL de production. Conserver une sauvegarde privée des définitions et des états concernés. Le précontrôle SQL refuse les définitions ou droits inattendus.
2. Examiner en lecture seule le nombre de tâches concernées, les conflits et les éléments commencés. Faire valider séparément toute réconciliation initiale des données. La migration elle-même ne lance aucune réconciliation.
3. Appliquer uniquement cette migration, puis publier le front correspondant après contrôle des droits et des fonctions. Utiliser les outils habituels de migration et conserver le registre cohérent. Ne pas réappliquer les migrations antérieures.
4. Contrôler les erreurs, latences et compteurs entre sessions sur des opérations légitimes. Vérifier le réglage sans le modifier pour les besoins du test.

## Retour arrière

En cas d’écart, suspendre la livraison. Le script rollback/daily-schedules.sql restaure les définitions ciblées et retire uniquement les objets ajoutés. Il a été testé en recette avec comparaison des définitions et ACL. Le conserver pour une migration corrective contrôlée et remettre le front précédent. Les données et historiques ne sont pas effacés par ce script. Les transitions métier déjà effectuées nécessitent une revue ciblée à partir de la sauvegarde, sans restauration globale.
