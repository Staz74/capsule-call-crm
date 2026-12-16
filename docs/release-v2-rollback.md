# Consolidation V2 — retour arrière

Le code de production précédent est conservé dans
`restore/pre-consolidation-20261216` (`7c42739da424b2aa7a2541b7a30378298ea146cb`).

En cas de régression critique, republier ce commit via le workflow GitHub Pages.
Les changements de schéma sont conservés pour éviter toute perte de données.
Ne pas réinitialiser la base ni supprimer les fichiers Storage.

La génération quotidienne peut être suspendue avec
`select cron.unschedule('capsule-daily-task-generation');`
dans l'éditeur SQL Supabase. Suspendre aussi le job historique Brokerlink
`capsule-brokerlink-appointments-history`
si cette nouvelle synchronisation est en cause. Redéployer au besoin
`brokerlink-sync` depuis le commit de restauration.

La sauvegarde physique Supabase du 16 décembre à 01:10 UTC est visible dans
Database → Backups. Elle exclut les objets Storage. Une restauration complète
perdrait les écritures postérieures à cette sauvegarde : réserver cette opération
aux incidents de données avérés et préserver d'abord les écritures récentes.
La désactivation des tâches ne supprime aucune tâche créée.