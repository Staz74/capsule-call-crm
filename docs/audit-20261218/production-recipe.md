# Recette navigateur en production — 18 décembre 2026

## Périmètre et preuves

Session administrateur autorisée sur https://capsule-call.com/. Les 18 entrées suivantes ont été ouvertes dans le navigateur et leur écran observé.

| Écrans | Vérification réelle | Limite |
|---|---|---|
| Vue d’ensemble | Compteurs et onglets visibles | Comparaison complète des KPI à leur source non réalisée |
| Tâches & actions | Affichage, filtre équipe, ouverture et annulation de création | Aucune tâche validée pour le test |
| Journal de quêtes | Affichage et ouverture/annulation de création d’une quête annexe | Clôture et persistance non testées en production |
| Synthèse opérationnelle, rapports & réunions | Navigation et affichage | Édition et exports non vérifiés |
| Collaborateurs, onboarding | Affichage des listes et compteurs | Aucun changement de fiche provoqué |
| Performance & assiduité | Navigation et onglet assiduité | Calculs et saisies non vérifiés de bout en bout |
| Qualité & coaching | Onglet coaching, ouverture/annulation de création d’écoute | Aucun rapport enregistré pour le test |
| Formations & agenda | Affichage et ouverture/annulation de planification | Session et validation non créées |
| Candidats validés, recrutement | Navigation, annonces et agenda partagé visibles | Aucun envoi Gmail ou Meet de test |
| Rendez-vous & débriefs, documents | Navigation et affichage | Pièces et rapprochements non vérifiés individuellement |
| Contrôle & règles, paramètres, contrats, gestion des salaires | Navigation, onglet droits des paramètres visible | Aucun changement, export ou vérification d’un autre rôle |
| Dot | Panneau et historique ouverts sans envoi | Ouverture observée en environ 1,34 s avec l’outil navigateur, mesure unique incluant son coût ; réponse cloud non mesurée |

L’ouverture d’un écran ou d’une fenêtre ne prouve pas l’enregistrement. Aucun faux dossier, message, alerte, courriel ou changement métier n’a été créé en production. Les autres rôles et une deuxième session autorisée restent nécessaires pour observer une modification réelle et sa propagation. Les appareils et navigateurs non disponibles n’ont pas été testés.

## Anomalies reproduites et corrections locales

* À largeur compacte, le bouton de navigation modifiait l’état annoncé sans ouvrir le menu latéral. La correction locale synchronise l’ouverture, la fermeture, le focus et la préférence de bureau. Un navigateur a vérifié l’ouverture et la fermeture sur une page de recette locale.
* La synthèse comptait des personnes archivées dans son effectif courant. La lecture agrégée a trouvé 23 entrées dans la liste et 11 identifiants également présents dans les archives. Le menu Collaborateurs affichait 12 actifs. La synthèse locale réutilise désormais le prédicat de visibilité existant. Aucune donnée de production n’a été modifiée.

Ces corrections restent locales à cette date.

## Versions et services

Le HTML servi correspond à `e054914c` après retrait des paramètres de cache. Les deux scripts contrôlés, navigation et tableau de bord, correspondent octet par octet après normalisation des fins de ligne. Le script `scripts/check-live-audit-version.mjs` reproduit ce contrôle. Les versions de fonctions constatées dans Supabase sont dot-api 23, brokerlink-sync 25 et google-calendar 3.

Le dernier import Brokerlink LPP indiqué comme réussi contenait 145 rendez-vous, dont 134 avec appelant rapproché. Les 11 autres demandent une vérification du périmètre et de la source. Aucun conseiller n’était rapproché dans cet import ; cela peut correspondre à l’absence d’activité éligible. Les métadonnées ne prouvent pas la réception d’une nouvelle invitation ni la réussite d’un échange Dot depuis son cloud.

## Sécurité et consommation

Les métadonnées donnent 55 tables publiques, 122 clés étrangères validées, environ 51 MB de base et sept tâches planifiées actives. Aucun échec du planificateur n’était enregistré sur les dernières 24 heures lors du contrôle. Les avis de sécurité signalent notamment des fonctions à droits du propriétaire et une vue protégée exécutée avec ces droits. Une revue ciblée reste nécessaire ; ces avis ne démontrent pas une fuite.

Les statistiques SQL cumulées depuis le 29 octobre comprennent environ 2,84 millions d’appels de `realtime_internal`. Elles ne permettent pas d’attribuer ce volume à la journée ou à une session. L’egress facturé, les quotas du forfait, les octets par session et les p95 de bout en bout n’ont pas été mesurés. Accès aux métriques de facturation et traces réseau de sessions autorisées nécessaires.

## Simulation locale

La suite locale a donné 169 réussites, 0 échec et 1 test ignoré sur 170. Les contrôles statiques des frontières de sécurité et de performance passent également. Ces tests incluent les deux corrections locales et ne prouvent pas leur déploiement.

`scripts/benchmark-audit-analytics.mjs` mesure trois fonctions d’analyse de rendez-vous sur trois années synthétiques. Ce test ne mesure ni Supabase ni le CRM complet.

| Collaborateurs | Lignes | Médiane locale indicative |
|---:|---:|---:|
| 10 | 3 600 | 6 ms |
| 30 | 10 800 | 12 ms |
| 50 | 18 000 | 22 ms |
| 100 | 36 000 | 39 ms |

`runtime-hooks.json` recense 7 occurrences de `setInterval`, 76 de `setTimeout`, 6 de `fetch` et 16 références à des méthodes de souscription ou de désabonnement. Ce repérage textuel ne mesure pas leur activité réelle. Le script `scripts/audit-runtime-hooks.mjs` le régénère.

## Vérifications restantes

* Rejouer les écritures, les validations, les conflits simultanés, les intégrations et pannes en recette isolée.
* Observer une modification métier réelle dans deux sessions autorisées et une session sans droit. Mesurer le délai de propagation.
* Vérifier les vrais rôles Anna, Myriam, RH et collaborateur, les accès directs interdits, les pièces privées et la séparation paie/Dot.
* Faire vérifier par Dot depuis son cloud la lecture des suivis et les délais d’un échange privé autorisé, sans message de test non demandé.
* Compléter les clics conditionnels, appareils, exports, mesures réseau, projections sur huit heures, sauvegardes et restauration. Aucun de ces points n’est déclaré validé.
