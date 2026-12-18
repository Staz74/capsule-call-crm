# Phase 2 — preuves et limites, 18 décembre 2026

Référence de production observée : `e054914c`, dot-api v23. Branche de travail `audit/recette-20261218`. Les corrections de cette branche restent hors production. La matrice initiale de 414 contrôles reste dans `recipe-matrix.csv` ; ce relevé précise les preuves obtenues sans transformer les contrôles non exécutés en réussites.

## Observations réelles

La session administrateur autorisée a ouvert Performance & KPI et ses filtres sur le CRM publié. La période initiale affichée était du 1er septembre au 18 décembre. La liste affichait 23 éléments sélectionnés ; les compteurs indiquaient 2 796 lignes, une personne sans lignes et trois sans adresse de rapprochement. Les totaux incomplets étaient masqués. Ces nombres décrivent cette session, pas un effectif actif vérifié.

Sur la période du 17 décembre, une lecture SQL agrégée de la source LPP a donné 16 honorés, 3 lapins et 2 statuts signés, dont une partie sans rapprochement. L’agrégat des lignes appelants rapprochées donne 15 honorés, 1 lapin et 1 statut signé. Ces deux populations diffèrent. La couverture et les exclusions qualité empêchent de présenter ces chiffres comme un total définitif du tableau. Le contrôle historique du lecteur Dot rapportait 16/19 ; le rapprochement et la définition doivent accompagner toute comparaison. Les ouvertures LPP quotidiennes et les statuts signés par date de rendez-vous sont des mesures distinctes. La date effective de signature n’est pas fournie par cette table. Les compteurs internes validés/refusés ne sont pas disponibles dans les lignes inspectées. Ne pas les déduire des rendez-vous pris ou des contrôles qualité.

Les métadonnées de l’identité Dot indiquent les droits de lecture LPP, signaux et suivis et les droits du fil privé existant. Aucun accès paie n’a été ajouté. Une requête SQL administrateur ne prouve pas un appel effectué par l’identité cloud de Dot. Aucun nouveau message réel ni notification de test n’a été envoyé.

## Correction préparée en recette

L’option `dashboard-v1` prépare une projection analytique en lecture seule pour un fil autorisé d’un administrateur disposant du périmètre performance. Les champs qualité sont retirés si le droit qualité manque. La fonction SQL proposée est réservée au rôle serveur, filtre la période et projette seulement les champs nécessaires, avec empreintes de rapprochement. Le lecteur n’expose ni dossier client brut ni paie. Aucun droit d’identité existant n’est modifié. Période précédente de même longueur, définitions distinctes et valeurs indisponibles explicites. Les réponses ne constituent pas une preuve de parité pour tous les filtres individuels ou toutes les sources. Le lecteur demande par défaut les sept derniers jours complets ; des bornes ISO peuvent être fournies à l’API, jusqu’à 31 jours.

Cette migration et cette version de l’API ne sont pas déployées. Le test de bout en bout avec la vraie identité cloud Dot reste bloqué sur leur mise à disposition dans un environnement autorisé. Le chemin d’accès existant reste inchangé pour les anciens appels. Avant une éventuelle publication, vérifier les écarts sur plusieurs périodes et filtres avec les responsables, puis tester lecture et refus avec l’identité réelle. Retour arrière proposé après validation : revenir au front et à la fonction précédents, retirer la nouvelle fonction SQL lorsqu’aucun appel ne l’utilise. Aucune migration n’a été appliquée en production pendant cette passe.

## Preuves de recette

- `tests/dot-dashboard-analytics.test.mjs` vérifie les dénominateurs, les sources, les données absentes, la fraîcheur, les doublons et les périodes.
- `tests/dot-dashboard-sql.test.mjs` exécute la migration dans PostgreSQL embarqué isolé, teste la projection, la pseudonymisation et le refus des rôles navigateur.
- `tests/task-realtime-lifecycle.test.mjs` simule huit heures de navigation et de visibilité pour les abonnements des tâches, sans accumulation de canaux. Il ne mesure pas le réseau ni l’ensemble des onglets.
- `tests/employee-status-sync.test.mjs` couvre l’attente de sauvegarde et l’échec de validation d’autonomie. La propagation réelle entre comptes demeure à observer.
- Les suites de qualité, formation, quêtes, recrutement, paie, Brokerlink, tâches et permissions sont exécutées dans la suite Node. Plusieurs contrôles sont statiques ou simulés. La vérification Deno du code Edge et les garde-fous de sécurité et de performance passent.
- Mesure locale synthétique des fonctions d’analyse des rendez-vous, sur trois années, sans trafic Supabase : 10 personnes / 3 600 lignes, médiane 7,6 ms ; 30 / 10 800, 12,5 ms ; 50 / 18 000, 18,9 ms ; 100 / 36 000, 40 ms. Mesure ponctuelle, sans garantie de latence en production.

## Contrôles encore ouverts

- Observer une vraie modification entre deux sessions autorisées puis un rôle sans droit, avec délai et reconnexion. Les comptes de ces rôles ne sont pas disponibles dans la session de contrôle.
- Tester les écritures simultanées, pannes des intégrations, reprise et restauration complète dans un environnement isolé représentatif. Les tests existants ne prouvent pas le comportement réel des fournisseurs.
- Mesurer dans le navigateur le trafic et les délais complets de Dot sur un échange authentique autorisé ; aucun échange artificiel n’a été envoyé. La lecture cloud de la nouvelle projection reste à vérifier.
- Obtenir les métriques d’usage et d’egress facturé du compte Supabase. Les compteurs SQL cumulés ne sont pas une facture. Une journée complète multi-utilisateurs et les coûts mensuels ne sont pas mesurés.
- Vérifier les PDF privés, exports, accès RH/paie et opérations métier de chaque rôle dans une recette dédiée. Aucun accès supplémentaire ni rôle n’a été activé pour ce contrôle.

## Intégrité observée en production

Trois contrôles agrégés en lecture seule ont donné zéro référence de tâche vers une quête absente, zéro clé source de tâche dupliquée et zéro identifiant de rendez-vous Brokerlink dupliqué. Requête reproductible dans `tests/sql/phase2_integrity_readonly.sql`. Ce contrôle ne couvre pas toutes les associations applicatives ni les conflits d’écriture.

## Budget de synchronisation simulé

Le test `tests/state-sync-budget.test.mjs` exécute la fonction de repli réelle avec une horloge virtuelle et un client réseau simulé. Sur huit heures, avec un rappel toutes les deux minutes et la limite de cinq minutes, il compte 80 lectures de métadonnées par onglet visible. Un onglet masqué en produit zéro dans ce scénario. Dix onglets visibles donneraient 800 lectures pour ce seul mécanisme. Le contrôle est exécuté même si Realtime est connecté. Ce sont des projections du code, pas des octets ni une facturation mesurés. Les événements de focus et les autres services peuvent augmenter le total. Une réduction de fréquence doit préserver la récupération des événements manqués ; elle reste à valider en recette avant publication.

## Lecture autonome préparée après la contre-vérification de Dot

La route `POST /functions/v1/dot-api` accepte `{"action":"dot-analytics","from":"2026-12-10","to":"2026-12-16"}` avec la session de l’identité de service Dot et la clé publique du projet. Aucun identifiant de message ou de fil n’est nécessaire. La réponse contient les deux périodes de même longueur, les mesures, leur fraîcheur, leur couverture et les écarts disponibles. Une période de 31 jours au plus est acceptée. Aucun jeton ne doit être transmis dans le fil de coordination.

Le droit explicite `analytics.read` est requis. `analytics.quality.read` ajoute les agrégats qualité et le filtre `source` (interne, partenaire ou inconnu, valeurs API `interne`, `partenaire`, `unknown`). `analytics.people.read` permet les détails des conseillers et les filtres `callerId` ou `counselorId`. Le croisement simultané des deux identités est refusé. Une sélection de source ou de conseiller masque les indicateurs qui ne peuvent pas être attribués à ce périmètre. Les filtres individuels et les données qualité sont refusés sans droit correspondant. Les dates de signature et l’assiduité restent indisponibles dans cette projection tant que leurs sources ne sont pas établies.

La migration étend uniquement la liste des capacités possibles. Elle n’attribue aucun droit à une identité. La session CRM par message garde son contrôle propre. Les tests locaux couvrent les identités désactivées ou révoquées, les droits manquants, les filtres invalides, les données absentes et la contrainte SQL. Aucun appel cloud réel de cette nouvelle route n’a été effectué. Sa mise à disposition en recette et l’attribution explicitement autorisée des seuls droits nécessaires restent indispensables à la réception par Dot. Aucun changement de production n’a été effectué.

## Signatures confirmées : contrôle de la définition métier

Wael a précisé que chaque signature est comptée une seule fois à la date de réception de sa confirmation par l’équipe, y compris si la saisie intervient plus tard. La date du rendez-vous et la date de saisie ne déterminent pas le jour du comptage. La même référence de date est attendue pour les statistiques et la paie. Aucun accès paie n’a été donné à Dot et aucun calcul de paie n’a été modifié.

Dans le code actuel de `brokerlink-sync`, la valeur `signatures_confirmees` est construite à partir de `ouvertures_lpp` dans les statistiques quotidiennes. Sur les 2 796 lignes de cache Brokerlink inspectées, 3 diffèrent entre ces deux champs. Ce constat ne permet pas d’identifier les signatures individuelles ni leur date de confirmation. Les dates de retour de débrief et de synchronisation ne prouvent pas la réception d’une confirmation. Les champs inspectés ne fournissent pas de date et d’identifiant de confirmation vérifiés. La route de statistiques quotidiennes ne suffit donc pas à reconstruire l’historique. Les trois écarts ne sont pas corrigés automatiquement.

Le contrat de référence isolé est dans `scripts/preview-signature-confirmations.mjs`. Il exige une clé stable de signature et une date de réception explicite, refuse les doublons et conserve les corrections datées. Une période de couverture inconnue retourne une valeur indisponible. Les tests couvrent le rendez-vous le 17, la confirmation le 19 et la saisie le 20, le rejeu, la correction et le refus d’une version périmée. Ce modèle en mémoire ne démontre ni une transaction de base de données ni une concurrence réelle.

Avant raccordement, vérifier auprès de la source l’identifiant stable, la date métier de réception, la provenance et la gestion des corrections. À défaut, prévoir une saisie autorisée et traçable de ces éléments. Ne pas inventer les dates historiques. Prévoir une contrainte d’unicité et des écritures transactionnelles pour les reprises simultanées. Les effets sur la paie et les données de production demandent une validation séparée.

La liste des projets accessibles ne présentait que la production et aucune branche de recette existante. Les tests de la projection Dot et de ce contrat restent locaux. Aucun nouvel environnement payant n’a été créé. La vérification cloud de l’identité Dot et des écritures concurrentes reste ouverte en attente d’un environnement isolé autorisé. Aucun changement de production n’a été effectué.

## Consommation observée le 17 décembre 2026

Fenêtre Europe/Paris du 17 à 00 h au 18 à 00 h. Journaux Supabase du projet, toutes origines confondues. Impossible d’isoler avec certitude la première connexion des agents de l’activité automatique à partir de ces seuls compteurs.

| Journaux | 16 décembre | 17 décembre |
| --- | ---: | ---: |
| Requêtes edge | 26 610 | 15 114 |
| Appels Edge Functions | 6 720 | 1 568 |
| HTTP 429, edge et fonctions | 0 | 0 |
| HTTP 5xx, fonctions | 13 | 19 |
| Octets entrants déclarés par les en-têtes disponibles, edge | 22,7 Mo | 33,7 Mo |
| Octets sortants déclarés par les en-têtes disponibles, edge | 0,52 Mo | 1,39 Mo |

Ce ne sont pas les volumes facturés. Les en-têtes de taille sont absents sur une partie des réponses et des requêtes. Le trafic Realtime et la mesure de facturation ne sont pas couverts par ces sommes. Les sources de journaux peuvent se recouper et ne doivent pas être additionnées.

Le 17, `crm_merge_state` représente 262 appels et environ 15,2 Mo de corps de requête déclarés. `crm_sync_brokerlink_rows` représente 144 appels et environ 15,7 Mo. Les appels à `crm_manager_task_assignees`, `crm_dot_observed_alerts` et `crm_brokerlink_appointment_kpis` représentent respectivement 559, 465 et 374 appels. La synchronisation Brokerlink est planifiée toutes les dix minutes et produit une partie importante du trafic indépendamment des connexions humaines. Les journaux ne suffisent pas à attribuer chaque appel à une personne.

Les erreurs des fonctions le 17 comprennent 13 réponses 500 de my-salary, 5 réponses 503 de google-calendar, 1 réponse 500 de brokerlink-sync et 18 réponses 401 de dot-api. Les 401 sont des refus d’authentification et ne font pas partie des 19 erreurs 5xx.

Priorité proposée en recette : mesurer les changements effectifs avant d’envoyer les gros états, préparer des mises à jour différentielles et éviter les lectures répétées des mêmes données en conservant la synchronisation multi-utilisateur. Tester les corrections tardives, la reprise et les écritures concurrentes avant toute mise en production. Vérifier séparément les erreurs des fonctions et consulter l’usage facturé du compte Supabase pour mesurer l’egress réel. Aucun réglage de production n’a été modifié.
