# Brokerlink V1.2 — audit de travail

État au 16 décembre 2026. Analyse du code et des documents fournis. Les classifications ci-dessous décrivent le code local. Les données et droits du CRM hébergé n’ont pas été vérifiés.

## Flux et périmètres

Brokerlink → `brokerlink-sync` (secret serveur) → `crm_state` pour les statistiques existantes et `crm_brokerlink_appointments` pour les rendez-vous → RPC et modules CRM. Les composants de lecture V1.2 utilisent `brokerlink-analytics.mjs`. Les calculs historiques de paie et les objectifs restent inchangés. Le pilote Dot est séparé du CRM.

| Besoin et source | Champ / liaison / période | Traitement et affichage | Classe / limite |
|---|---|---|---|
| Identités, `collaborators` | `email`, `name`, `active` ; email normalisé vers ID CRM stable | Aucune fusion par nom. Ambiguïtés rejetées avant écriture. Actifs et archivés pris en compte pour les liens. | A/B. Changement d’adresse à confirmer dans le CRM. |
| Production, `daily-stats` | `fiches_traitees`, `appels_passes`, `appels_repondus`, `rdv_pris`, `ouvertures_lpp`, `signatures_lca` ; email + jour | Statistiques existantes, résultats comptabilisés à leur date. Ouvertures attribuées au caller. | A. Ne pas additionner aux rendez-vous détaillés. |
| Activité et assiduité | `premiere_connexion`, `secondes_en_ligne`, `alertes_plus_10min`, `fuseau` ; jour Zurich | Première activité téléphonique et temps en ligne séparés du planning, des corrections et des absences CRM. | A/B. Pas de temps en ligne avant le 03/06/2026. Une alerte +10 min concerne une fiche. |
| Rendez-vous, `appointments` | `id`, `email`, `conseiller_email`, `conseiller`, `pris_le`, `date_rdv`, `heure`, `type`, `campagne`, `statut` | ID stable, rattachements séparés, dates de prise et de rendez-vous, campagne brute. Journal et agenda en lecture seule. | B corrigé localement. Le nom du client est volontairement exclu du stockage et de l’interface. |
| Feedback structuré | `contact`, `argumentation`, `argumentation_non_raison`, `resultat`, `raison_non_signe`, `motif`, `impossible_precision`, `deplace_par/date/heure`, `delai_date/heure`, `submitted_at`, `source` | Dernier débriefing uniquement, codes stables, valeurs inconnues conservées. Motifs filtrables et fréquences. | B corrigé localement. Les partenaires peuvent ne renseigner qu’une partie des champs. |
| Objectifs, rémunération, présence au travail | Configuration, plannings, absences, corrections et règles CRM | Conserver les calculs et exclusions existants. La présence RDV et la présence au travail sont distinctes. | A. Aucune nouvelle règle salariale. |
| Attribution des ouvertures effectives aux conseillers | `ouvertures_lpp` est attribué au caller. Un feedback signé ne garantit pas l’ouverture. | Ne pas déduire une ouverture individuelle du conseiller. | C si ce suivi est requis. Demander à Brokerlink un identifiant stable d’ouverture effective, date de comptabilisation et identifiant du conseiller, et confirmation du périmètre. |
| LCA et campagnes | `campagne` est un libellé, non une nomenclature produit garantie | Afficher le libellé brut. Ne pas inférer LPP/LCA à partir d’un nom ambigu. | C pour une ventilation produit certifiée. Demander un code produit stable et la couverture des conseillers. |
| Commentaire libre et historique des feedbacks | V1.2 transmet le dernier débriefing, sans commentaire libre ni `updated_at` | Relecture régulière par date de RDV et date de prise. | D pour commentaire/historique exhaustif. Les changements anciens ne sont pas détectés instantanément. |

## Dictionnaire de calcul

Les ratios sont affichés à une décimale, les calculs restent non arrondis. Un dénominateur nul donne une valeur indisponible. Ne pas interpréter une ligne absente comme zéro.

| Indicateur | Numérateur / dénominateur | Source et exclusions |
|---|---|---|
| Taux de réponse | appels répondus / appels passés | `daily-stats`, mêmes collaborateurs et jours. Règles historiques à vérifier dans chaque module. |
| Taux de prise | RDV pris / appels répondus | `daily-stats`, même période. |
| RDV par jour / heure | RDV pris / jours réellement travaillés ; RDV pris / (`secondes_en_ligne` / 3600) | Planning et corrections internes pour les jours. Temps en ligne distinct du temps de travail. |
| Présence RDV | honorés / (honorés + lapins) | Honorés = `effectue_*` et `non_argumente`. Exclure reports, annulations et attente. |
| Argumentation éligible | argumentés éligibles / honorés éligibles | Projection analytique proposée, exige contact oui et argumentation connue, exclut hors cible et AI. À valider métier avant réutilisation pour les objectifs. |
| Transformation éligible | signés éligibles / argumentés éligibles | Même cohorte et exclusions. Le taux sur honorés a un autre dénominateur et doit être nommé séparément. Aucun remplacement du calcul historique. |
| Couverture feedback | feedbacks reçus / RDV du périmètre | Inconnue si les lignes historiques n’ont pas de marqueur fiable. |
| Ouvertures comptabilisées | somme de `ouvertures_lpp` | Jour officiel de comptabilisation, attribution caller. Ne pas additionner les signatures des feedbacks. |

Les analyses par date de prise et date de RDV sont des cohortes différentes. La date du feedback n’est pas la date d’ouverture. Le RPC d’exclusion alimente la nouvelle vue avec les refus qualité du même historique que le RPC historique. Les volumes bruts et la couverture restent affichables séparément des résultats opérationnels excluant ces refus.

## Cartographie des modules

| Module | Dépendance / contrôle | État |
|---|---|---|
| Vue d’ensemble | `phase9-dashboard.js`, statistiques et RPC LPP | Périmètre historique préservé par filtre LPP du RPC. Comparaison sur données réelles à faire. |
| Tâches & actions | `task-manager.js`, rendez-vous LPP et historiques | Filtre LPP ajouté aux lectures directes. |
| Journal de quêtes | `quest-operational-progress.js`, sources opérationnelles | Seuils inchangés. Vérifier les résultats réels après import. |
| Synthèse opérationnelle | Observations et groupes qualité internes | Aucune création de lacune à partir d’un feedback seul. |
| Rapports & réunions | `phase8-reporting.js`, RPC LPP et instantanés | Les anciens instantanés restent intacts. |
| Collaborateurs | Profil, identifiant interne, Brokerlink email | Fiche existante conservée, lien depuis le journal. |
| Onboarding | Statut et étapes internes | Aucun besoin de nouvelle source. |
| Performance & assiduité | Statistiques, rendez-vous, plannings internes | Anciennes formules conservées. Attribution conseiller distincte. |
| Qualité & coaching | Rapports d’écoute, refus et problématiques internes | Les enregistrements restent manuels. Association directe depuis le nouveau journal à compléter. |
| Formations & agenda | Formations, participants et contrôles internes | Ne pas assimiler formation terminée à correction vérifiée. Liaison depuis journal à compléter. |
| Candidats validés, Recrutement | Processus de recrutement interne | Pas de KPI Brokerlink ajouté. |
| Gestion des salaires | `my-salary`, `payroll-overview`, règles existantes | Lectures rendez-vous explicitement limitées à LPP. Aucun coefficient modifié. Tests réels requis. |
| Documents, Contrôle & règles, Paramètres, Contrats | Ressources et configuration internes | Pas de nouveau calcul Brokerlink. Vérifier les accès et parcours sur CRM hébergé avant livraison. |
| Rendez-vous & Feedbacks | Nouvelle vue, synchronisation et politiques de lecture | Fonctionne sur aperçu fictif. Client exclu. Données hébergées non vérifiées. |

## API et exploitation

V1.0 conservée pour `collaborators` et `daily-stats`. V1.2 ajoute `appointments`. Le backend utilise le secret existant, des fenêtres de 92 jours maximum, 1 000 lignes par page et la pagination complète. Il rapproche les deux dates par ID, sans suppression des absents d’une fenêtre. Le rafraîchissement historique proposé réutilise le même service et relit une fenêtre ancienne par jour. Les 30 derniers jours restent traités par les jobs existants. Une première importation complète doit être planifiée par fenêtres avant d’annoncer une couverture historique.

La nouvelle migration ajoute des colonnes, une politique restrictive pour les campagnes non LPP, un marqueur de couverture et un job historique. Elle suppose les extensions cron/net et les secrets Vault existants. Aucun déploiement CRM effectué. Les fonctions d’écriture restent réservées au service serveur. Tester le débit réel et les limites d’exécution Edge avant activation.

## Validation et retour arrière

Tests Node du CRM, tests SQL PostgreSQL en mémoire avec rôles simulés, aperçu navigateur sur données fictives. Les tests ne remplacent pas un contrat API réel, un test RLS hébergé ni la validation des rémunérations sur un environnement de recette. Les captures sont dans `work/brokerlink-preview` hors dépôt CRM.

Avant migration, sauvegarder le schéma, les données et la configuration des jobs. Déployer d’abord la migration de recette, puis la fonction Edge, importer des fenêtres contrôlées et comparer les résultats. En cas de problème, suspendre le nouveau job historique et revenir à la version précédente de la fonction et de l’interface. Conserver les colonnes et données ajoutées pendant l’investigation. Retirer la politique restrictive et les objets ajoutés uniquement après sauvegarde et revue des accès, sans supprimer les données historiques. Ne pas activer en production sans autorisation de Wael.
