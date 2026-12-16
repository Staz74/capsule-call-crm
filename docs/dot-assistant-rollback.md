# Retour arrière Dot — désactivation sans suppression

Cette procédure neutralise l’accès Dot sans supprimer les fils, messages ni journaux, et sans modifier les données métier. Ne pas supprimer les tables.

1. Dans Supabase Dashboard → Edge Functions → Secrets, régler `DOT_ALERT_PUBLISH_ENABLED=false` et `DOT_REPLY_CHANNEL_ENABLED=false`.
2. Supabase Dashboard → SQL Editor, vérifier que le projet sélectionné est `capsule-call-crm`, puis exécuter :

~~~sql
begin;
update public.crm_dot_identities
set enabled = false, revoked_at = coalesce(revoked_at, now()), scopes = '{}'::text[], updated_at = now();
update public.crm_dot_recipients
set enabled = false, updated_at = now();
commit;
~~~

Après cela, les JWT déjà émis ne passent plus les contrôles d’identité et les comptes CRM ne sont plus destinataires. Les fils, messages et audits restent conservés pour une reprise contrôlée.
