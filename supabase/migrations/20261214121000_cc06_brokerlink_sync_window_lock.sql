-- Keep a 30-day history without requesting the recent 9 days twice:
-- the 10-minute sync covers today-8..today; this daily refresh covers today-29..today-9.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table if not exists private.crm_brokerlink_sync_lock (
  lock_key text primary key,
  token uuid not null,
  locked_until timestamptz not null,
  updated_at timestamptz not null default now()
);

-- Upgrade safely if an older single-lock table was created by a partial deployment.
do $constraints$
begin
  if exists (
    select 1 from private.crm_brokerlink_sync_lock
    where lock_key = 'scheduled' and locked_until > now()
  ) then
    raise exception 'A legacy scheduled Brokerlink sync is still holding the lock; retry after its lease expires';
  end if;
  delete from private.crm_brokerlink_sync_lock where lock_key = 'scheduled';
  alter table private.crm_brokerlink_sync_lock
    drop constraint if exists crm_brokerlink_sync_lock_lock_key_check;
  alter table private.crm_brokerlink_sync_lock
    add constraint crm_brokerlink_sync_lock_lock_key_check
    check (lock_key in ('recent','history'));
end;
$constraints$;

alter table private.crm_brokerlink_sync_lock enable row level security;
alter table private.crm_brokerlink_sync_lock force row level security;
revoke all on table private.crm_brokerlink_sync_lock from public, anon, authenticated;
grant usage on schema private to service_role;
grant select, insert, update on table private.crm_brokerlink_sync_lock to service_role;

create or replace function public.crm_brokerlink_sync_claim(p_lease_seconds integer default 1200, p_lock_key text default 'recent')
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_token uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required';
  end if;
  if p_lease_seconds < 60 or p_lease_seconds > 3600 then
    raise exception 'Invalid lease duration';
  end if;
  if p_lock_key not in ('recent','history') then
    raise exception 'Invalid sync window';
  end if;
  insert into private.crm_brokerlink_sync_lock(lock_key, token, locked_until, updated_at)
  values (p_lock_key, gen_random_uuid(), now() + make_interval(secs => p_lease_seconds), now())
  on conflict (lock_key) do update
    set token = excluded.token, locked_until = excluded.locked_until, updated_at = now()
    where private.crm_brokerlink_sync_lock.locked_until <= now()
  returning token into v_token;
  if not found then return null; end if;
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
   where token = p_token;
  released := found;
  return released;
end;
$function$;
revoke all on function public.crm_brokerlink_sync_claim(integer,text) from public, anon, authenticated;
revoke all on function public.crm_brokerlink_sync_release(uuid) from public, anon, authenticated;
grant execute on function public.crm_brokerlink_sync_claim(integer,text) to service_role;
grant execute on function public.crm_brokerlink_sync_release(uuid) to service_role;

create or replace function public.crm_brokerlink_appointment_sync_merge(
  p_from date, p_to date, p_appointment_count integer,
  p_mapped_callers integer, p_unmapped_callers integer,
  p_mapped_counselors integer, p_unmapped_counselors integer
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare sync_row public.crm_brokerlink_appointment_sync%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'Invalid appointment sync range';
  end if;
  insert into public.crm_brokerlink_appointment_sync(
    scope,covered_from,covered_to,last_success_at,last_attempt_at,last_failure_at,last_failure_code,
    appointment_count,mapped_callers,unmapped_callers,mapped_counselors,unmapped_counselors
  ) values (
    'LPP',p_from,p_to,now(),now(),null,null,
    greatest(p_appointment_count,0),greatest(p_mapped_callers,0),greatest(p_unmapped_callers,0),
    greatest(p_mapped_counselors,0),greatest(p_unmapped_counselors,0)
  )
  on conflict(scope) do update set
    covered_from=least(public.crm_brokerlink_appointment_sync.covered_from,excluded.covered_from),
    covered_to=greatest(public.crm_brokerlink_appointment_sync.covered_to,excluded.covered_to),
    last_success_at=greatest(public.crm_brokerlink_appointment_sync.last_success_at,excluded.last_success_at),
    last_attempt_at=greatest(public.crm_brokerlink_appointment_sync.last_attempt_at,excluded.last_attempt_at),
    last_failure_at=case
      when public.crm_brokerlink_appointment_sync.last_failure_at > excluded.last_success_at
      then public.crm_brokerlink_appointment_sync.last_failure_at else null end,
    last_failure_code=case
      when public.crm_brokerlink_appointment_sync.last_failure_at > excluded.last_success_at
      then public.crm_brokerlink_appointment_sync.last_failure_code else null end,
    appointment_count=excluded.appointment_count,
    mapped_callers=excluded.mapped_callers,unmapped_callers=excluded.unmapped_callers,
    mapped_counselors=excluded.mapped_counselors,unmapped_counselors=excluded.unmapped_counselors
  returning * into sync_row;
  return jsonb_build_object(
    'covered_from',sync_row.covered_from,'covered_to',sync_row.covered_to,
    'last_success_at',sync_row.last_success_at,'appointment_count',sync_row.appointment_count
  );
end;
$function$;
revoke all on function public.crm_brokerlink_appointment_sync_merge(date,date,integer,integer,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.crm_brokerlink_appointment_sync_merge(date,date,integer,integer,integer,integer,integer) to service_role;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'capsule_brokerlink_cron_token')
     or not exists (select 1 from vault.secrets where name = 'capsule_brokerlink_project_url')
     or not exists (select 1 from vault.secrets where name = 'capsule_brokerlink_publishable_key') then
    raise exception 'Brokerlink cron credentials are not configured in Vault';
  end if;
end;
$$;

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
