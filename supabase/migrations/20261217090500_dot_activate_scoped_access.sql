-- Apply only after the scoped Edge Function is deployed and verified.
do $$
declare actor uuid;
begin
  select auth_user_id into strict actor from public.crm_dot_identities
    where enabled and revoked_at is null
      and scopes @> array['metrics.lpp.read','threads.read','threads.reply','threads.publish']::text[];
  update public.crm_dot_identities set scopes=array[
    'metrics.lpp.read','threads.publish','threads.read','threads.reply',
    'signals.read','followups.read','alerts.publish'
  ]::text[] where auth_user_id=actor;
  insert into public.crm_dot_recipients(profile_id,enabled)
    select profile_id,true from public.crm_dot_access where enabled
    on conflict(profile_id) do update set enabled=true,updated_at=now();
end $$;
