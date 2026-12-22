# Formations et écoutes qualité

## Parcours

Formations propose les vues jour et semaine, la programmation, les supports
réutilisables et les validations individuelles. Une séance conserve la version
du support utilisée. Les présents reçoivent une tâche de réécoute dans
Tâches & actions. Les absents restent à former. Le suivi se documente depuis
la tâche ou depuis Formations · À valider. Un résultat à retravailler ne crée
aucune quête automatiquement. Le compteur quotidien indique le nombre de
séances réalisées sur l’objectif indicatif de trois.

Écoutes qualité conserve la saisie et l’historique. Une écoute permet de
préremplir une programmation. Les nouvelles séances ne créent plus de quête.
Les anciennes quêtes et séances restent dans leur historique.

## Parcours anciens et Synthèse

La Synthèse opérationnelle reste disponible pendant la contre-revue. Elle
contient encore le classement des observations et la planification de réunions.
Avant de retirer cette entrée, reporter ces actions vers leurs écrans métier
et vérifier les liens historiques et les permissions.

Pour les anciens parcours ouverts, inventorier les identifiants de séance,
de tâche, de quête et les présences. Rapprocher uniquement les liens explicites.
Réutiliser une tâche existante si son participant et sa séance sont établis.
Soumettre les cas ambigus à Anna et Myriam. Ne pas clôturer ni supprimer les
anciennes quêtes automatiquement. Une conversion éventuelle exige une recette
et une validation distinctes, avec sauvegarde et retour conditionnel par ID.

## Sécurité et concurrence

La programmation et les validations passent par les RPC dédiées. Elles
vérifient le profil actif, le rôle et les modules. Les conflits de créneaux
et les versions périmées sont refusés côté serveur. Les identifiants de demande
et les clés uniques des tâches rendent les rejeux sans doublon. Une ancienne
interface ne peut pas écraser l’agenda partagé ni les tâches protégées.
Les PDF privés existants passent par le contrôle de document du CRM.
Les droits de lecture du stockage restent appliqués.
Le support et les références aux vocaux sélectionnés sont figés pour chaque
séance dans un état serveur protégé. Les droits d’accès aux vocaux sont
revérifiés lors de la consultation. Une modification explicite du support
dans la programmation actualise la copie de cette séance.

## Recette isolée

`tests/training-simplified-postgres.mjs` crée un PostgreSQL temporaire.
Définir `PG_BIN` et `PG_MODULE` (module pg). Pour le navigateur, définir aussi
`TRAINING_BROWSER=1`, `POSTGREST_BIN`, `PLAYWRIGHT_MODULE` et `CHROME_BIN`.
Le test navigateur utilise des identités JWT fictives avec PostgREST local.
La fixture simplifie le schéma et ne remplace pas un contrôle d’intégration
sur une copie complète du schéma de production.

## Livraison et retour arrière

Faire valider la migration et le front avant toute application en production.
Sauvegarder les définitions, ACL et données concernées avant livraison.
Appliquer la migration avant le front et vérifier les rôles et les tâches.
En cas d’incident, retirer d’abord le nouveau front. Conserver les données,
les tâches et le garde d’écriture pendant le diagnostic. Ne retirer les RPC
et les gardes qu’après vérification de l’absence de séances gérées ou après
préparation d’une récupération ciblée et validée. Ne jamais effacer les
séances ou les historiques pour effectuer un retour arrière.
