# Recette Capsule Call — 18 décembre 2026

## État de la mission

La recette authentifiée a parcouru les écrans de la session administrateur en production. Voir [les observations et limites](production-recipe.md). Deux corrections sont préparées localement. Aucune écriture de test ni notification n’a été envoyée en production. Une deuxième session autorisée reste nécessaire pour prouver la synchronisation entre utilisateurs.

Référence source `e054914c0e4c530b90f74114c71ccf1d9dda40c7` sur `main`. Le HTML public et deux scripts ont été comparés à cette référence. Les métadonnées Supabase indiquent `dot-api` v23, `brokerlink-sync` v25 et `google-calendar` v3.

## Méthode et preuves

`source-inventory.json` recense les contrôles HTML statiques et les attributs d’interaction présents dans les scripts. Régénérer avec `node scripts/audit-inventory.mjs`. Les contrôles générés à l’exécution, les états conditionnels et les droits nécessitent encore une inspection navigateur. Les nombres ne représentent donc pas une couverture exhaustive.

`recipe-matrix.csv` fournit 414 entrées de reprise pour les contrôles statiques et les attributs dynamiques. Les rôles et preuves individuels restent à renseigner. Le fichier se régénère avec `node scripts/audit-recipe-matrix.mjs` et écrase la matrice générée. Les observations effectuées figurent dans `production-recipe.md`.

La suite locale `node --test tests/*.test.mjs tests/*.test.cjs` utilise PGlite pour les tests SQL. Les scripts `check-security-boundaries.mjs` et `check-supabase-performance.mjs` passent. Une partie des tests vérifie le code statiquement ou simule le serveur. Les observations en production sont décrites séparément.

## Matrice de reprise

| Module | Parcours à vérifier | Preuve disponible | Parcours complet en production |
|---|---|---|---|
| Vue d’ensemble | Compteurs, filtres, raccourcis vers sources | Tests tableau de bord et tâches | Non vérifié |
| Candidats et recrutement | Annonce, présélection, entretien, validation, agenda et envoi | Tests recrutement et calendrier SQL en CI | Non vérifié |
| Collaborateurs et archives | Métier, niveau, archivage, restauration, visibilité | Tests état collaborateur et droits | Non vérifié |
| Onboarding | Progression et passage en autonomie partagés | Tests synchronisation des statuts | Non vérifié |
| Rendez-vous et Brokerlink | Liaison, présence, reports, débriefs, fraîcheur | Tests analytics et règles de synchronisation ; jobs actifs | Non vérifié |
| Performance et assiduité | Dénominateurs, périodes, absence et planning | Tests intégrité LPP et présentation | Non vérifié |
| Qualité et coaching | Écoute, constat, regroupement, tâches | Tests cycle qualité et clôture | Non vérifié |
| Documents et formations | PDF privé, association, validation, réutilisation | Tests association et cycle qualité | Non vérifié |
| Formations et agenda | Présences réelles, réécoutes et bilan | Tests cycle qualité et agenda | Non vérifié |
| Tâches et actions | Affectation, reprise, récurrence, clôture | Tests espace tâches et abonnements | Non vérifié |
| Journal de quêtes | Visibilité, liens, clôture et progression | Tests quêtes et contrôles qualité | Non vérifié |
| Synthèse opérationnelle | Filtres, chiffres et liens | Tests synthèse | Non vérifié |
| Rapports et réunions | Création, lecture, agrégats et droits | Tests rapports et SQL en CI | Non vérifié |
| Salaires | Calcul et accès par rôle | Tests calculs isolés et garde serveur | Non vérifié |
| Paramètres et règles | Comptes, permissions, sessions et persistance | Tests sécurité et rôles | Non vérifié |
| Dot | Panneau, fil privé, recommandations, suivi et déduplication | Tests lecteur et permissions simulés ; v23 active | Non vérifié |

## Base de données en production, lecture des métadonnées

Les requêtes de catalogue ont identifié 55 tables publiques, 2 privées et 10 de stockage. Les 122 clés étrangères sont validées. Taille de la base observée proche de 51 MB, sans rapport direct avec l’egress facturé. Sept tâches planifiées sont actives et aucun échec de planificateur n’a été relevé sur 24 heures. Le succès du planificateur ne prouve pas le succès métier de chaque appel distant. Les compteurs PostgreSQL sont cumulatifs depuis le 29 octobre et ne décrivent pas la consommation de cette journée.

L’advisor signale la vue `crm_state_secure` en mode défini par le propriétaire. Ce mode est intentionnel dans les migrations, avec barrière de sécurité, projection par rôle et droit de lecture retiré à `anon`. Le signal mérite une revue ciblée des fonctions de rôle et des projections. Il ne démontre pas une fuite. Des fonctions à droits du propriétaire exécutables et des clés étrangères sans index sont aussi signalées. Leur présence ne suffit pas à conclure à une exposition ou à une lenteur.

Les quotas facturés et le détail des octets transférés par session restent non mesurés. Les accès à l’usage du compte et une session authentifiée sont nécessaires pour les mesurer. Aucun seuil de facturation ni gain de coût n’est affirmé.

## Vérifications suivantes

1. Compléter les fenêtres conditionnelles et tester les autres rôles depuis leurs propres sessions autorisées.
2. Observer une modification métier normale et sa propagation dans une deuxième session autorisée. Relever l’heure et le délai, vérifier l’absence de visibilité dans un troisième rôle. Ne provoquer aucune écriture de test en production.
3. Rejouer les écritures, pannes, scénarios concurrents et volumes en environnement isolé. Contrôler la cohérence entre modules et les restrictions serveur.
4. Mesurer les requêtes et octets d’une session connectée et l’usage du compte Supabase. Vérifier un import Brokerlink autorisé et un délai Dot réel. Ne pas envoyer d’alerte ni de courriel de test en production.
5. Demander une contre-vérification indépendante à Dot dans le fil de coordination. La présence du lecteur ne prouve pas une lecture effective depuis son cloud.

## Limites et retour arrière

Aucune migration, modification de permissions ou livraison en production dans cette passe. Aucun dossier fictif créé en production. Les corrections locales sont réversibles depuis la référence. Les résultats de recette restent à compléter avant de déclarer l’ensemble validé.
