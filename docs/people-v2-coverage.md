# Couverture de la refonte des collaborateurs

Les écrans utilisent les données, événements et validations du CRM existant. Les illustrations sont locales et ne contiennent aucune donnée métier.

| Surface | Avant | Présentation V2 et source conservée | Contrôle local |
| --- | --- | --- | --- |
| Collaborateurs | Liste, recherche, statut, rôle, export CSV, ajout, fiche | Bannière, filtres et tableau ; même collection et mêmes actions | Recherche, ouverture et dialogue avec données fictives |
| Fiche | Identité, édition, archivage, indicateurs, parcours, qualité, assiduité | Synthèse puis formulaire existant ; onglets et contrôles existants | Ouverture, édition et sauvegarde locale |
| Fiche, accès | Liaison Brokerlink, horaires, accès Mon salaire | Sections injectées par le module d’authentification existant | Parcours réels à vérifier avec un compte autorisé |
| Onboarding | Liste et détail séparé, cinq étapes | Accordéon sous la ligne, frise et contrôles existants | Sélection, rechargement, formation, entrée en production, autonomie sur données fictives |
| Performance & assiduité | Période, collaborateurs, CSV, contrôle des données, tableaux, assiduité | Bannière et surfaces harmonisées ; calculs et formulaires existants | Navigation entre les deux vues ; données absentes conservées |
| Qualité & coaching | Filtre, quatre indicateurs, écoutes, coaching, problématiques, bibliothèque | Bannière, cartes, onglets et dialogues harmonisés | Dialogue et quatre onglets dans un navigateur hors ligne |

Les données et permissions Supabase, la persistance distante, les imports réels et les parcours d’administration nécessitent des sessions autorisées. Les contrôles hors ligne ne constituent pas une recette de production.
