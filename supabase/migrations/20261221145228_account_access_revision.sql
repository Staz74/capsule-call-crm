-- Safe, non-sensitive revision used to invalidate account and module caches.
create table public.crm_access_revision (
  id boolean primary key default true check (id),
  revision bigint not null default 0
);
insert into public.crm_access_revision(id) values (true);
alter table public.crm_profiles add column if not exists credentials_updated_at timestamptz;
alter table public.crm_access_revision enable row level security;
revoke all on public.crm_access_revision from public, anon, authenticated;
grant select on public.crm_access_revision to authenticated;
create policy crm_access_revision_active_read on public.crm_access_revision
  for select to authenticated using (
    exists (select 1 from public.crm_profiles p
      where p.id = (select auth.uid()) and p.is_active
      and p.role = ((select auth.jwt()) -> 'app_metadata' ->> 'role'))
  );

create function public.crm_bump_access_revision() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'crm_state' then
    if new.state_key <> 'appPermissions' then return new; end if;
    if tg_op = 'UPDATE' then
      if new.payload is not distinct from old.payload then return new; end if;
    end if;
  else
    if tg_op = 'UPDATE' then
      if new.role is not distinct from old.role
        and new.is_active is not distinct from old.is_active
        and new.credentials_updated_at is not distinct from old.credentials_updated_at
      then return new; end if;
    end if;
  end if;
  update public.crm_access_revision set revision = revision + 1 where id;
  return new;
end;
$$;
revoke all on function public.crm_bump_access_revision() from public, anon, authenticated;
create trigger crm_permissions_revision after insert or update of payload on public.crm_state
  for each row execute function public.crm_bump_access_revision();
create trigger crm_profile_access_revision after update of role, is_active, credentials_updated_at on public.crm_profiles
  for each row execute function public.crm_bump_access_revision();
alter publication supabase_realtime add table public.crm_access_revision;
