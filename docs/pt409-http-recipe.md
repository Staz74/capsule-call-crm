# Recette HTTP de la mitigation

La recette initialise PostgreSQL dans un répertoire temporaire, sur 127.0.0.1 uniquement, puis lance PostgREST sur une adresse locale. Aucun accès Supabase n’est utilisé. Les fonctions d’identité et les données sont fictives.

Fournir `PG_BIN` (répertoire PostgreSQL), `PG_MODULE` (URL du module Node pg) et `POSTGREST_BIN` (exécutable PostgREST), puis exécuter `node scripts/test-pt409-http-local.mjs`.

Recette réalisée avec PostgreSQL 17.12 et PostgREST 14.0. Sous Windows, ajouter le répertoire des bibliothèques PostgreSQL au PATH si nécessaire. L’archive officielle Windows de PostgREST 14.0 avait le SHA256 `3ad205eb1ab18de85b4acd60e0bf4420792579220a75f47d6ce9e0d95936bf56`, conforme au digest publié par GitHub.

Le conflit réel de fusion renvoie HTTP 409, code PT409. Une séquence PostgreSQL non transactionnelle compte une seule invocation. Un témoin 40001, borné à deux échecs, est invoqué trois fois par PostgREST 14. La fiche reste inchangée. Aucun test ne touche une session de production.

## Plan proposé pour la production

1. Obtenir l’autorisation d’application. Sauvegarder dans un emplacement protégé les définitions et droits actuels des trois fonctions, le déclencheur lié et les versions de migration. Conserver les brouillons locaux des utilisateurs, sans effacer leurs profils.
2. Vérifier les définitions contre le schéma réellement en ligne, puis appliquer uniquement la migration 1000 validée. Elle ne réécrit aucune fiche. Préparer le retour des définitions avec les codes métier PT409 conservés afin d’éviter la boucle.
3. Vérifier sur un ancien client isolé que le conflit revient en 409 et que la modification reste récupérable. Les anciens clients peuvent afficher une erreur générique et leurs brouillons demandent une vérification manuelle.
4. Relever les erreurs récentes dans les journaux PostgreSQL et rapprocher les identifiants de processus de `pg_stat_activity` avec utilisateur authenticator, requête, état et heure de début. Refaire le contrôle juste avant toute intervention.
5. Après autorisation explicite, faire arrêter uniquement les processus encore bloqués et identifiés par cette corrélation. Aucun redémarrage global. Si l’identité d’un processus est ambiguë, ne pas l’arrêter.
6. Comparer les erreurs, le CPU, les connexions et les latences sur des fenêtres identiques. Vérifier une modification métier légitime entre deux sessions autorisées et l’absence de perte de brouillons. Conserver le suivi ouvert si les mesures restent mauvaises.
