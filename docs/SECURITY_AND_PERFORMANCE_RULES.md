# CRM security and performance rules

Use these checks for every CRM change:

- Reuse the singleton Supabase client in `src/auth.js`; do not create a client per module.
- Enforce module permissions in RLS and server functions, not only by hiding navigation.
- For `SECURITY DEFINER` functions, pin `search_path`, validate the authenticated profile and role, and keep `EXECUTE` away from `anon` unless public access is intentional.
- Keep payroll, identity, task, and candidate data out of client source, public static assets, logs, fixtures, and migrations.
- Keep private payroll records behind the authorized Edge Function and service-only database access.
- Load module data on demand, select only required columns, deduplicate concurrent reads, and invalidate affected cache entries after writes.
- Do not add broad Realtime subscriptions or full-state refreshes to module actions.
- Make retried writes idempotent using a stable key or a transactional RPC; append audit events in the same transaction as the corresponding state change.
- Preserve optimistic version checks, RLS, and existing history; do not silently generate historical tasks or quests.
- Use synthetic test records only. Never commit production credentials or personal records.
- Run `node --test tests/*.test.mjs` and `node scripts/check-security-boundaries.mjs` before deployment.
