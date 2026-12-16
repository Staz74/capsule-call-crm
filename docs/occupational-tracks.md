# Téléprospection et Conseillers

## Données et parcours

Le métier `teleprospection` ou `conseiller` est indépendant du rôle CRM et du statut d’autonomie. Une valeur absente reste autorisée pour les profils non opérationnels ou à préciser. La migration ne renseigne que les anciens intitulés exacts de téléprospection explicitement reconnus. Elle conserve les autres champs et les métiers déjà renseignés.

Le métier d’une annonce renseignée est repris par la candidature liée. La transmission existante vers le candidat validé puis le collaborateur conserve ce métier et son identifiant d’origine.

Les vues conseillers utilisent les rendez-vous LPP dont la source est explicitement interne. Les sources partenaires ou inconnues ne sont pas assimilées à des conseillers internes. La transformation utilise les rendez-vous éligibles argumentés et les signatures éligibles. La période et le dénominateur accompagnent le résultat. Les données incomplètes empêchent d’afficher un taux fiable.

La référence de deux ouvertures par jour travaillé est affichée pour les conseillers. Le calcul individuel des ouvertures exige une source confirmant l’ouverture, sa date et son attribution au conseiller. Une signature ne suffit pas. Aucune règle de paie n’est modifiée.

## Assiduité et alertes

L’onglet Assiduité continue d’utiliser les saisies existantes. Un pointage absent ne crée aucun retard ni aucune absence. Les règles de seuils par métier sont configurables dans Contrôle & règles et restent non validées par défaut.

Le modèle de garde exige une activité commencée, des jours travaillés, une ancienneté validée, des périodes comparables, une couverture suffisante et des seuils approuvés. Aucun nouveau droit Dot ni déclencheur d’alerte nominative n’est activé par ce lot. Le compte Dot conserve son périmètre LPP en lecture seule.

## Vérification et mise en service

Les tests Node couvrent la transmission des deux métiers, les reprises sans doublon, les profils non classés, les garde-fous et les sources internes/partenaires. Un contrôle navigateur local avec des profils fictifs vérifie les onglets et les réglages.

La migration SQL doit être validée sur PostgreSQL avant application. Déployer le schéma avant le client qui lit les nouvelles colonnes. Les champs d’attribution et la fraîcheur doivent être confirmés sur les données de recette avant d’activer les alertes. Aucun déploiement ni changement de droits Dot n’est effectué par ces tests.
