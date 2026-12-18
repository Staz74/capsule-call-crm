-- Autorise des capacités optionnelles. Aucune identité ne reçoit de nouveau droit.
alter table public.crm_dot_identities drop constraint crm_dot_identity_scopes_allowlist;
alter table public.crm_dot_identities add constraint crm_dot_identity_scopes_allowlist check (
  scopes <@ array['metrics.lpp.read','metrics.read','threads.publish','threads.read','threads.reply',
    'alerts.publish','signals.read','followups.read','followups.relaunch',
    'analytics.read','analytics.quality.read','analytics.people.read']::text[]
);
