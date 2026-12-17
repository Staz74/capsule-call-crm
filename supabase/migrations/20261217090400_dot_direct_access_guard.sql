-- Dot uses the authenticated Edge interface exclusively. A dedicated Dot
-- identity must never inherit direct access to CRM tables, even after revocation.
create function public.crm_dot_block_direct() returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select exists(select 1 from public.crm_dot_identities where auth_user_id=auth.uid());
$$;
revoke all on function public.crm_dot_block_direct() from public,anon;
grant execute on function public.crm_dot_block_direct() to authenticated,service_role;

do $$
declare t record;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind='r' and c.relrowsecurity and c.relname like 'crm\_%' escape '\'
      and has_table_privilege('authenticated',c.oid,'SELECT')
  loop
    execute format('create policy dot_no_direct_access on public.%I as restrictive for all to authenticated using (not public.crm_dot_block_direct()) with check (not public.crm_dot_block_direct())',t.relname);
  end loop;
end $$;
