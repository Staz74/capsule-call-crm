# Vérification locale du relais DEV

Ce document sert de témoin pour vérifier qu’une modification documentaire
préserve les résultats des tests du CRM.

Avant et après la modification, exécuter `node --test tests/*.test.mjs`
et `node scripts/check-security-boundaries.mjs` depuis la racine du dépôt.
Comparer les noms, les statuts et les erreurs de chaque test.

Si la sandbox refuse la création de processus avec `spawn EPERM`, consigner
cet échec et lancer aussi `node --test --test-isolation=none tests/*.test.mjs`
avec Node 26. Ce diagnostic complémentaire ne valide pas la publication.
