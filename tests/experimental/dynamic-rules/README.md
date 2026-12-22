# Recette isolée des règles quotidiennes

Branche de revue uniquement. Les fichiers SQL de ce dossier sont des prototypes et ne doivent pas être appliqués automatiquement. Aucun accès Supabase n’est requis par les tests.

## PostgreSQL

Node.js, PostgreSQL 17 (binaires initdb et pg_ctl) et le module Node pg sont nécessaires. Définir PG_BIN vers le dossier bin et PG_MODULE vers l’URL file: du point d’entrée de pg, puis lancer depuis la racine :

```sh
node tests/experimental/dynamic-rules/dynamic-rules-recipe.mjs
```

Le script crée un cluster temporaire sur 127.0.0.1, utilise des données fictives et le ferme à la fin. Il teste la modification du calendrier, les archives, les anciens onglets, les historiques et la récupération réservée.

## Navigateur

Définir CHROME_BIN vers Chrome ou Chromium, puis lancer :

```sh
node tests/experimental/dynamic-rules/dynamic-rules-browser.mjs
```

Le navigateur ouvre deux contextes isolés sur un serveur local simulé et utilise les composants du front de la branche. Cette recette ne valide pas une authentification Supabase réelle ni le déploiement.

## Mise en service

Une revue indépendante et un accord explicite sont nécessaires. Vérifier les définitions et droits actuels, sauvegarder les définitions, préparer un retour ciblé, vérifier le schéma privé et tester les conflits et le coût des déclencheurs avant toute migration. Ne pas modifier les réglages réels ni les historiques pendant la recette.
