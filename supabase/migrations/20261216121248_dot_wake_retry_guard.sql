-- The retry credential is generated in Vault and never returned to clients.
create function public.crm_dot_wake_retry_allowed(p_secret text) returns boolean
language sql security definer set search_path=pg_catalog,vault as $$
  select length(coalesce(p_secret,''))=64 and exists (
    select 1 from vault.decrypted_secrets
    where name='dot_wake_retry_secret' and decrypted_secret=p_secret
  )
$$;
revoke all on function public.crm_dot_wake_retry_allowed(text) from public,anon,authenticated;
grant execute on function public.crm_dot_wake_retry_allowed(text) to service_role;
