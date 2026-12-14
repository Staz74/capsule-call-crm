-- Keep a 30-day history without requesting the recent 9 days twice:
-- the 10-minute sync covers today-8..today; this daily refresh covers today-29..today-9.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table if not exists private.crm_brokerlink_sync_lock (
  lock_key text primary key check (lock_key = 'scheduled'),
  token uuid not null,
  locked_until timestamptz not null,
  updated_at timestamptz not null default now()
);
alter table private.crm_brokerlink_sync_lock enable row level security;
alter table private.crm_brokerlink_sync_lock force row level security;
revoke all on table private.crm_brokerlink_sync_lock from public, anon, authenticated;
grant usage on schema private to service_role;
grant select, insert, update on table private.crm_brokerlink_sync_lock to service_role;

create or replace function public.crm_brokerlink_sync_claim(p_lease_seconds integer default 1200)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_token uuid := gen_random_uuid();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required';
  end if;
  if p_lease_seconds < 60 or p_lease_seconds > 3600 then
    raise exception 'Invalid lease duration';
  end if;
  insert into private.crm_brokerlink_sync_lock(lock_key, token, locked_until, updated_at)
  values ('scheduled', v_token, now() + make_interval(secs => p_lease_seconds), now())
  on conflict (lock_key) do update
    set token = excluded.token, locked_until = excluded.locked_until, updated_at = now()
    where private.crm_brokerlink_sync_lock.locked_until <= now()
  returning token into v_token;
  return v_token;
end;
$function$;

create or replace function public.crm_brokerlink_sync_release(p_token uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  released boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required';
  end if;
  update private.crm_brokerlink_sync_lock
     set locked_until = now(), updated_at = now()
   where lock_key = 'scheduled' and token = p_token;
  released := found;
  return released;
end;
$function$;
revoke all on function public.crm_brokerlink_sync_claim(integer) from public, anon, authenticated;
revoke all on function public.crm_brokerlink_sync_release(uuid) from public, anon, authenticated;
grant execute on function public.crm_brokerlink_sync_claim(integer) to service_role;
grant execute on function public.crm_brokerlink_sync_release(uuid) to service_role;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'capsule_brokerlink_cron_token')
     or not exists (select 1 from vault.secrets where name = 'capsule_brokerlink_project_url')
     or not exists (select 1 from vault.secrets where name = 'capsule_brokerlink_publishable_key') then
    raise exception 'Brokerlink cron credentials are not configured in Vault';
  end if;
end;
$;

do $phase11$
declare
  existing_job_id bigint;
begin
  select jobid into existing_job_id from cron.job
  where jobname = 'capsule-brokerlink-30day-refresh' limit 1;
  if existing_job_id is not null then perform cron.unschedule(existing_job_id); end if;

  perform cron.schedule(
    'capsule-brokerlink-30day-refresh',
    '15 2 * * *',
    $job$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'capsule_brokerlink_project_url') || '/functions/v1/brokerlink-sync',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'capsule_brokerlink_publishable_key'),
          'x-brokerlink-sync-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'capsule_brokerlink_cron_token')
        ),
        body := jsonb_build_object(
          'from', to_char((now() at time zone 'Europe/Zurich')::date - 29, 'YYYY-MM-DD'),
          'to', to_char((now() at time zone 'Europe/Zurich')::date - 9, 'YYYY-MM-DD')
        )
      );
    $job$
  );
end;
$phase11$;
