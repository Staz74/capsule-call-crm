# Optimisations en recette — 18 décembre 2026

## Périmètre

Branche de recette uniquement. Aucune migration, fonction Edge ni version du front n’a été déployée en production pendant cette passe.

- Brokerlink compare des empreintes SHA-256 des lignes KPI déjà présentes sur la plage demandée, puis transmet seulement les lignes différentes au moteur de fusion existant. En cas d’indisponibilité de la nouvelle RPC ou de format non comparable, l’import conserve le chemin complet.
- Le navigateur envoie les différences pour certaines listes et certains objets lors des sauvegardes. Les cas sans identifiants fiables et les réordonnancements gardent le chemin complet. Une lecture ciblée récupère ensuite le résultat serveur.
- Les onglets d’un même compte peuvent partager les versions de l’état via BroadcastChannel et Web Locks. Sans ces capacités, chaque onglet garde sa lecture habituelle. Les réponses ne contiennent que les clés et horodatages. Le cache des responsables expire après 30 secondes.
- Le panneau Dot lance sa lecture dès le début de l’animation et évite de remplacer un fil déjà ouvert.

## Écoutes et statuts

Le générateur quotidien avait réussi au moment planifié, avant la dernière modification des règles observée. L’état actuel permet de calculer les obligations du jeudi, mais ne prouve pas à lui seul le contenu historique au moment du premier passage.

La migration prépare un rattrapage des obligations du jour et relance le générateur existant après changement des règles qualité, du statut ou du responsable. Les identifiants déterministes empêchent de recréer les mêmes tâches. Lors d’un changement de responsable, seules les écoutes automatiques du jour encore à faire, attribuées à l’ancien responsable et sans observation liée, suivent le nouveau responsable. Une réattribution explicite ou à une autre personne, une tâche en cours ou terminée et les jours passés sont conservés. Le changement automatique est historisé. Le rattrapage ne répare pas le jeudi passé. La fréquence hebdomadaire et les jours choisis restent ceux du paramétrage.

Une autonomie explicite dans l’historique peut réaligner une fiche encore marquée Débutant lors de la synchronisation par un rôle habilité. Un pourcentage seul ne suffit pas. Une modification explicite plus récente du statut prévaut. Aucun statut réel n’a été modifié pendant cette recette.

## Vérifications

- Tests SQL locaux PGlite et tests JavaScript, avec scénario jeudi, rejeu et changement de responsable après création, empreintes Unicode, accès refusé au rôle navigateur, fusion concurrente et partage entre onglets.
- Vérification TypeScript de la fonction Brokerlink par Deno.
- Mesure synthétique reproductible avec `node scripts/recette-transfer-benchmark.mjs`. Sur 900 lignes, 255 601 octets pour la liste complète, 114 901 octets d’empreintes et 283 octets pour une ligne modifiée. Sur 1 000 tâches, la requête JSON base/suite passe de 165 803 à 201 octets pour une modification.
- Ces chiffres sont des tailles JSON locales, pas des mesures de facturation. Le coût SQL du calcul des empreintes, les transferts réels, le délai de synchronisation et les quotas restent à mesurer en recette connectée. Le moteur de fusion serveur parcourt encore les données.

## Ordre de livraison éventuel

Appliquer la migration, puis la fonction Edge Brokerlink, puis le front après validation explicite de la mise en production. Vérifier les règles d’Anna et le statut confirmé dans l’historique, puis la visibilité dans deux sessions. Observer un import Brokerlink réel autorisé et mesurer requêtes, egress et latence.

Retour arrière avant toute modification des données métier existantes. Le front et la fonction Edge précédents restent compatibles avec les RPC existantes. Pour retirer le nouveau déclencheur et les nouvelles fonctions, préparer une migration inverse après vérification des dépendances. Les tâches déjà générées sont conservées et doivent être examinées avant toute suppression.
