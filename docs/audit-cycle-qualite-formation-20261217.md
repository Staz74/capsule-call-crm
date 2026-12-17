# Audit du cycle qualité et formation

## Périmètre

Travail hors production, sur la version du dépôt vérifiée pour les fichiers modifiés. Aucun compte, écoute, session ou message de test créé dans le CRM de production. Aucune migration appliquée à Supabase hébergé.

## Constat

* Qualité et Journal de quêtes possèdent déjà les règles de regroupement et les liens d’écoute. Le catalogue de catégories était codé dans le navigateur et la clé dépendait du libellé.
* La bibliothèque existante se trouve dans **Qualité & coaching → Bibliothèque**, accessible depuis Documents. Les supports sont privés. Une séance est conservée séparément dans **Formations & agenda**.
* Les formations non archivées étaient proposées sans validation explicite. Le suivi d’efficacité était une tâche collective par séance.
* La lecture agrégée de production a trouvé 168 anciennes écoutes et 5 entrées d’agenda de formation dans l’état historique, mais aucune ligne dans les tables normalisées de bibliothèque, cas qualité et associations de catégories. Cela ne prouve pas que les anciennes entrées sont mal reliées. Leur reprise exige une vérification des correspondances, sans inventer d’associations.

## Corrections proposées

* La table existante de catégories reçoit un identifiant stable. Les clés historiques restent immuables. Les associations de formation utilisent également cet identifiant et les catégories inconnues ou archivées ne peuvent plus être ajoutées à une nouvelle formation.
* Validation explicite de la préparation par les rôles responsable formation et administrateur, avec auteur et date. Modifier le contenu ou les supports invalide l’approbation.
* Une seule formation validée est présélectionnée. Plusieurs formations imposent un choix. Une validation en cours de préparation réévalue les tâches ouvertes et conserve la tâche de préparation remplacée dans l’historique.
* La confirmation de présence ouvre une tâche de contrôle par participant présent. Les anciennes tâches collectives sont conservées. La clôture d’un nouveau contrôle exige un résultat documenté et, hors résultat non concluant, une écoute ultérieure du même participant liée à la quête.
* Le résultat comportemental est transmis séparément de la comparaison statistique existante. Aucun KPI ni aucune quête ne sont automatiquement marqués résolus.

## Vérifications

* 9 contrôles SQL sur PostgreSQL embarqué avec données fictives, dont le cas D, le choix multiple, la conservation de l’identifiant, la révocation de validation et le contrôle individuel.
* Suite locale avec PGlite activé, 151 réussites, 1 test ignoré. Vérification des frontières de sécurité réussie.
* Chromium/Edge sur une page de recette locale utilisant le composant réel et un service simulé. Ouverture des problématiques et de la bibliothèque, sélection unique et absence d’erreur JavaScript vérifiées. Les captures de recette sont disponibles localement dans tests/fixtures.
* Les scénarios complets avec les vrais comptes Anna et Myriam, l’Agenda et la persistance Supabase n’ont pas été exécutés. Le cloud de Dot n’a pas été utilisé pour lire les nouveaux champs. Le dernier échange documenté confirme le lecteur privé et les périmètres synthétiques, pas ce nouveau cycle.

## Limites et mise en service

La comparaison statistique existante couvre présence, hors cible et transformation. La validation des téléprospecteurs reste non concluante tant qu’une source de compteurs validée n’est pas raccordée. Les seuils approuvés restent nécessaires. Le contrôle des anciens dossiers et la prise en charge réelle de chaque scénario par Anna et Myriam restent à valider en environnement isolé.

Ne pas fusionner ni déployer avant validation du parcours complet. Appliquer la migration et le front ensemble dans un environnement de recette. Sauvegarder le schéma et les données avant toute mise en service. En cas de retour arrière, rétablir le front et les fonctions précédentes après examen des nouvelles écritures, désactiver les nouveaux déclencheurs et conserver les associations, validations et historiques pour analyse. Ne supprimer aucune donnée métier. La restauration de l’ancien catalogue doit tenir compte des lignes ajoutées sans quête principale.
