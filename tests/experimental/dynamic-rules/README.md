# Recette isolée des règles quotidiennes

Branche de revue uniquement. Les SQL de ce dossier sont des prototypes, hors migrations automatiques. Ne pas les appliquer en production sans revue et autorisation explicite.

## PostgreSQL et navigateur

Node.js, PostgreSQL 17 (initdb et pg_ctl), le module Node pg et Chrome/Chromium sont nécessaires. Définir PG_BIN vers le dossier bin, PG_MODULE vers l’URL file: du point d’entrée de pg, CHROME_BIN vers le navigateur.

```sh
node tests/experimental/dynamic-rules/dynamic-rules-recipe.mjs
node tests/experimental/dynamic-rules/dynamic-rules-browser.mjs
```

Le navigateur utilise les composants de la branche dans deux contextes isolés et un serveur simulé. Le test SQL utilise un cluster temporaire sur 127.0.0.1 et des données fictives.

## API réelle locale

Définir aussi POSTGREST_BIN vers PostgREST 14. Sous Windows, ajouter les bibliothèques PostgreSQL au PATH si nécessaire.

```sh
node tests/experimental/dynamic-rules/dynamic-rules-api.mjs
```

Le script démarre PostgreSQL et PostgREST sur 127.0.0.1. Il reproduit les politiques et gardes existants avec des identités fictives, teste les refus et les sessions concurrentes, puis ferme les processus. BENCHMARK=1 ajoute 100 collaborateurs, 5 000 tâches historiques et 10 000 observations anciennes. La mesure locale ne prédit pas le coût en production.

## Avant livraison

Comparer les définitions, propriétaires, ACL, politiques et déclencheurs en ligne aux références. Vérifier la compatibilité des anciens clients et l’exposition des schémas privés. Le garde d’archivage existant est conservé avec retrait du verrou partagé sur les archives pour éviter l’inversion tâches/archives. Les sources et tâches restent traitées dans une transaction. Préparer une sauvegarde et un retour ciblé des définitions et du front. Déployer le serveur avant le front uniquement après accord. Aucune réconciliation de données réelles n’est incluse dans cette recette.
