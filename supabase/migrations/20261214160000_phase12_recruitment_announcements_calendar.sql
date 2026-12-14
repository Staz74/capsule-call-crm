-- Phase 12: cumulative recruitment announcements, a shared recruitment calendar,
-- and a read-only agenda boundary for Imperator (Ghazi). Existing records remain.

alter table public.crm_recruitment_campaigns
  add column if not exists creation_request_id uuid,
  add column if not exists applications_received_total integer not null default 0,
  add column if not exists applications_counter_version bigint not null default 0,
  add column if not exists applications_last_observed_at timestamptz,
  add column if not exists applications_last_observed_by uuid references auth.users(id),
  add column if not exists published_timezone text,
  add column if not exists deactivated_at timestamptz,
  add column if not exists version integer not null default 1,
  add column if not exists status_updated_at timestamptz,
  add column if not exists updated_by uuid references auth.users(id);

-- Preserve the exact historical totals previously displayed, without copying or
-- adding the old daily records to the new snapshots table.
update public.crm_recruitment_campaigns c
set applications_received_total = coalesce((
  select sum(i.applications_received)::integer
  from public.crm_recruitment_intake_daily i
  where i.campaign_id = c.id
), 0),
applications_last_observed_at = (
  select max(i.updated_at)
  from public.crm_recruitment_intake_daily i
  where i.campaign_id = c.id
)
where c.applications_counter_version = 0 and c.applications_last_observed_at is null;

create unique index if not exists crm_recruitment_campaigns_creation_request_id_key
  on public.crm_recruitment_campaigns(creation_request_id)
  where creation_request_id is not null;

alter table public.crm_recruitment_candidates
  add column if not exists submission_request_id uuid;
create unique index if not exists crm_recruitment_candidates_submission_request_id_key
  on public.crm_recruitment_candidates(submission_request_id)
  where submission_request_id is not null;

create table if not exists public.crm_recruitment_application_snapshots (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.crm_recruitment_campaigns(id) on delete restrict,
  previous_total integer not null check (previous_total >= 0),
  new_total integer not null check (new_total >= 0),
  delta integer not null,
  observed_from timestamptz,
  observed_at timestamptz not null default now(),
  recorded_by uuid not null references auth.users(id),
  request_id uuid not null unique,
  check (delta = new_total - previous_total)
);
create index if not exists crm_recruitment_application_snapshots_campaign_idx
  on public.crm_recruitment_application_snapshots(campaign_id, observed_at desc);

create table if not exists public.crm_recruitment_campaign_status_events (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.crm_recruitment_campaigns(id) on delete restrict,
  previous_status text not null,
  new_status text not null,
  changed_by uuid references auth.users(id),
  changed_at timestamptz not null default now()
);
create index if not exists crm_recruitment_campaign_status_events_idx
  on public.crm_recruitment_campaign_status_events(campaign_id, changed_at desc);

create or replace function public.crm_recruitment_campaign_audit()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.updated_at := now();
  new.version := old.version + 1;
  new.updated_by := (select auth.uid());
  if old.status is distinct from new.status then
    new.status_updated_at := now();
    new.deactivated_at := case when new.status = 'ended' then now() else null end;
    insert into public.crm_recruitment_campaign_status_events
      (campaign_id, previous_status, new_status, changed_by)
    values (new.id, old.status, new.status, (select auth.uid()));
  end if;
  return new;
end $$;
drop trigger if exists crm_recruitment_campaign_audit on public.crm_recruitment_campaigns;
create trigger crm_recruitment_campaign_audit
before update on public.crm_recruitment_campaigns
for each row execute function public.crm_recruitment_campaign_audit();

create or replace function public.crm_recruitment_record_application_total(
  p_campaign_id uuid, p_new_total integer, p_expected_version bigint, p_request_id uuid
)
returns table(campaign_id uuid, previous_total integer, new_total integer, delta integer,
  counter_version bigint, observed_from timestamptz, observed_at timestamptz, replayed boolean)
language plpgsql security definer set search_path = '' as $$
declare c public.crm_recruitment_campaigns; prior public.crm_recruitment_application_snapshots;
begin
  if (select auth.role()) <> 'authenticated'
    or not public.crm_recruitment_can_manage()
    or p_new_total is null or p_new_total < 0
    or p_request_id is null then raise exception 'not_allowed_or_invalid'; end if;

  select * into c from public.crm_recruitment_campaigns where id = p_campaign_id for update;
  if not found then raise exception 'campaign_not_found'; end if;

  select * into prior from public.crm_recruitment_application_snapshots
  where request_id = p_request_id;
  if found then
    if prior.campaign_id <> p_campaign_id then raise exception 'request_id_conflict'; end if;
    return query select prior.campaign_id, prior.previous_total, prior.new_total, prior.delta,
      c.applications_counter_version, prior.observed_from, prior.observed_at, true;
    return;
  end if;

  if c.applications_counter_version <> p_expected_version then
    raise exception using errcode = '40001', message = 'counter_conflict';
  end if;

  insert into public.crm_recruitment_application_snapshots
    (campaign_id, previous_total, new_total, delta, observed_from, recorded_by, request_id)
  values (c.id, c.applications_received_total, p_new_total,
    p_new_total - c.applications_received_total,
    c.applications_last_observed_at, (select auth.uid()), p_request_id)
  returning * into prior;

  update public.crm_recruitment_campaigns
  set applications_received_total = p_new_total,
      applications_counter_version = applications_counter_version + 1,
      applications_last_observed_at = prior.observed_at,
      applications_last_observed_by = (select auth.uid())
  where id = c.id
  returning * into c;

  return query select prior.campaign_id, prior.previous_total, prior.new_total, prior.delta,
    c.applications_counter_version, prior.observed_from, prior.observed_at, false;
end $$;

alter table public.crm_recruitment_interviews
  add column if not exists time_zone text not null default 'UTC',
  add column if not exists candidate_time_zone text not null default '',
  add column if not exists google_conference_request_id text not null default '',
  add column if not exists google_sync_started_at timestamptz,
  add column if not exists google_sync_status text not null default 'not_connected'
    check (google_sync_status in ('not_connected','manual','pending','synced','meet_pending','action_required','failed')),
  add column if not exists google_sync_error_code text not null default '';

create or replace function public.crm_recruitment_can_manage_calendar()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.crm_profiles p
    where p.id = (select auth.uid()) and p.is_active
      and p.role = ((select auth.jwt())->'app_metadata'->>'role')
      and p.role in ('admin','rh')
      and public.crm_role_has_module(p.role, 'recruitment')
  )
$$;

-- Recruitment is still readable by Ghazi, but interview and calendar writes are
-- reserved for Sahra and administrators. Other recruitment rights stay intact.
drop policy if exists crm_recruitment_interviews_access on public.crm_recruitment_interviews;
create policy crm_recruitment_interviews_read on public.crm_recruitment_interviews
  for select to authenticated using (public.crm_recruitment_can_manage());
create policy crm_recruitment_interviews_insert on public.crm_recruitment_interviews
  for insert to authenticated with check (public.crm_recruitment_can_manage_calendar());
create policy crm_recruitment_interviews_update on public.crm_recruitment_interviews
  for update to authenticated using (public.crm_recruitment_can_manage_calendar())
  with check (public.crm_recruitment_can_manage_calendar());
create policy crm_recruitment_interviews_delete on public.crm_recruitment_interviews
  for delete to authenticated using (public.crm_recruitment_can_manage_calendar());

create table if not exists public.crm_recruitment_agenda_activities (
  id uuid primary key default gen_random_uuid(),
  activity_type text not null check (activity_type in ('research','publication','follow_up','analysis','meeting','other','task')),
  title text,
  task_id uuid,
  starts_at timestamptz not null,
  duration_minutes integer not null default 30 check (duration_minutes between 5 and 1440),
  time_zone text not null default 'UTC',
  candidate_time_zone text not null default '',
  notes text not null default '',
  status text not null default 'scheduled' check (status in ('scheduled','cancelled')),
  google_event_id text not null default '',
  google_sync_status text not null default 'not_connected'
    check (google_sync_status in ('not_connected','manual','pending','synced','action_required','failed')),
  google_sync_error_code text not null default '',
  google_sync_started_at timestamptz,
  request_id uuid not null unique,
  version integer not null default 1,
  created_by uuid not null references auth.users(id),
  updated_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((activity_type = 'task' and task_id is not null)
    or (activity_type <> 'task' and task_id is null)),
  check (length(btrim(coalesce(title,''))) between 1 and 180)
);
create index if not exists crm_recruitment_agenda_activities_start_idx
  on public.crm_recruitment_agenda_activities(starts_at, status);
create unique index if not exists crm_recruitment_agenda_activities_active_task_key
  on public.crm_recruitment_agenda_activities(task_id)
  where activity_type = 'task' and status = 'scheduled';

create or replace function public.crm_recruitment_agenda_activity_audit()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' then new.version := old.version + 1; end if;
  new.updated_by := (select auth.uid());
  return new;
end $$;
drop trigger if exists crm_recruitment_agenda_activity_audit on public.crm_recruitment_agenda_activities;
create trigger crm_recruitment_agenda_activity_audit
before update on public.crm_recruitment_agenda_activities
for each row execute function public.crm_recruitment_agenda_activity_audit();

create table if not exists public.crm_recruitment_google_connection (
  singleton boolean primary key default true check (singleton),
  connected_email text not null default '',
  connected_by uuid references auth.users(id),
  connected_at timestamptz,
  status text not null default 'disconnected'
    check (status in ('disconnected','connected','reauthorization_required')),
  updated_at timestamptz not null default now()
);
insert into public.crm_recruitment_google_connection(singleton)
values (true) on conflict (singleton) do nothing;

create table if not exists public.crm_recruitment_google_oauth_states (
  state_hash text primary key,
  profile_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.crm_recruitment_google_oauth_states enable row level security;
revoke all on public.crm_recruitment_google_oauth_states from public, anon, authenticated;

alter table public.crm_recruitment_application_snapshots enable row level security;
alter table public.crm_recruitment_campaign_status_events enable row level security;
alter table public.crm_recruitment_agenda_activities enable row level security;
alter table public.crm_recruitment_google_connection enable row level security;

revoke all on public.crm_recruitment_application_snapshots,
  public.crm_recruitment_campaign_status_events, public.crm_recruitment_agenda_activities,
  public.crm_recruitment_google_connection from public, anon, authenticated;
grant select on public.crm_recruitment_application_snapshots,
  public.crm_recruitment_campaign_status_events, public.crm_recruitment_google_connection
  to authenticated;
grant select, insert, update on public.crm_recruitment_agenda_activities to authenticated;

drop policy if exists crm_recruitment_application_snapshots_read on public.crm_recruitment_application_snapshots;
create policy crm_recruitment_application_snapshots_read on public.crm_recruitment_application_snapshots
  for select to authenticated using (public.crm_recruitment_can_manage());
drop policy if exists crm_recruitment_campaign_status_events_read on public.crm_recruitment_campaign_status_events;
create policy crm_recruitment_campaign_status_events_read on public.crm_recruitment_campaign_status_events
  for select to authenticated using (public.crm_recruitment_can_manage());
drop policy if exists crm_recruitment_agenda_activities_read on public.crm_recruitment_agenda_activities;
create policy crm_recruitment_agenda_activities_read on public.crm_recruitment_agenda_activities
  for select to authenticated using (public.crm_recruitment_can_manage());
drop policy if exists crm_recruitment_agenda_activities_insert on public.crm_recruitment_agenda_activities;
create policy crm_recruitment_agenda_activities_insert on public.crm_recruitment_agenda_activities
  for insert to authenticated with check (public.crm_recruitment_can_manage_calendar());
drop policy if exists crm_recruitment_agenda_activities_update on public.crm_recruitment_agenda_activities;
create policy crm_recruitment_agenda_activities_update on public.crm_recruitment_agenda_activities
  for update to authenticated using (public.crm_recruitment_can_manage_calendar())
  with check (public.crm_recruitment_can_manage_calendar());
drop policy if exists crm_recruitment_google_connection_read on public.crm_recruitment_google_connection;
create policy crm_recruitment_google_connection_read on public.crm_recruitment_google_connection
  for select to authenticated using (public.crm_recruitment_can_manage());

-- Column grants prevent clients from bypassing the atomic cumulative counter RPC.
revoke update on public.crm_recruitment_campaigns from authenticated;
grant update (title, job_title, platform, published_on, ad_text, ad_url, cost, currency,
  status, published_timezone) on public.crm_recruitment_campaigns to authenticated;

create or replace function public.crm_recruitment_google_save_state(p_hash text, p_profile_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.role()) <> 'service_role'
    or length(coalesce(p_hash,'')) <> 64
    or not exists(select 1 from public.crm_profiles p where p.id=p_profile_id and p.is_active and p.role in ('admin','rh'))
  then raise exception 'not_allowed'; end if;
  insert into public.crm_recruitment_google_oauth_states(state_hash,profile_id,expires_at)
  values(p_hash,p_profile_id,now()+interval '10 minutes');
  delete from public.crm_recruitment_google_oauth_states where expires_at < now()-interval '1 day';
end $$;

create or replace function public.crm_recruitment_google_consume_state(p_hash text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_profile uuid;
begin
  if (select auth.role()) <> 'service_role' then raise exception 'not_allowed'; end if;
  delete from public.crm_recruitment_google_oauth_states
  where state_hash=p_hash and expires_at>now()
  returning profile_id into v_profile;
  return v_profile;
end $$;

create or replace function public.crm_recruitment_google_store_refresh_token(p_refresh_token text,p_email text,p_profile_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_secret_id uuid;
begin
  if (select auth.role()) <> 'service_role' or length(coalesce(p_refresh_token,'')) < 20
    or length(coalesce(p_email,'')) > 320
    or not exists(select 1 from public.crm_profiles p where p.id=p_profile_id and p.is_active and p.role in ('admin','rh'))
  then raise exception 'not_allowed'; end if;
  select id into v_secret_id from vault.secrets where name='capsule_recruitment_google_refresh_token';
  if v_secret_id is null then
    perform vault.create_secret(p_refresh_token,'capsule_recruitment_google_refresh_token',
      'OAuth refresh token for the Capsule Call recruitment Google calendar',null);
  else
    perform vault.update_secret(v_secret_id,p_refresh_token,null,
      'OAuth refresh token for the Capsule Call recruitment Google calendar',null);
  end if;
  insert into public.crm_recruitment_google_connection(singleton,connected_email,connected_by,connected_at,status,updated_at)
  values(true,p_email,p_profile_id,now(),'connected',now())
  on conflict(singleton) do update set connected_email=excluded.connected_email,
    connected_by=excluded.connected_by,connected_at=coalesce(public.crm_recruitment_google_connection.connected_at,excluded.connected_at),
    status='connected',updated_at=now();
end $$;

create or replace function public.crm_recruitment_google_get_refresh_token()
returns text language plpgsql security definer set search_path = '' as $$
declare v_token text;
begin
  if (select auth.role()) <> 'service_role' then raise exception 'not_allowed'; end if;
  select decrypted_secret into v_token from vault.decrypted_secrets
  where name='capsule_recruitment_google_refresh_token';
  return v_token;
end $$;

create or replace function public.crm_recruitment_google_set_status(p_status text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.role()) <> 'service_role'
    or p_status not in ('disconnected','connected','reauthorization_required')
  then raise exception 'not_allowed'; end if;
  update public.crm_recruitment_google_connection set status=p_status,updated_at=now()
  where singleton=true;
end $$;

create or replace function public.crm_recruitment_interview_metrics_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_candidate public.crm_recruitment_candidates; v_key text;
begin
  if tg_op='DELETE' or (tg_op='UPDATE' and old.status is distinct from new.status) then
    select * into v_candidate from public.crm_recruitment_candidates where id=old.candidate_id;
    -- Refused candidates are purged after 72 hours; preserve their anonymous
    -- interview aggregates when their personal rows cascade away.
    if found and v_candidate.status <> 'refused' then
      v_key:=case old.status when 'scheduled' then 'interviews_scheduled'
        when 'completed' then 'interviews_done' when 'no_show' then 'interviews_no_show' else null end;
      perform public.crm_recruitment_bump_metric(v_candidate,v_key,-1);
    end if;
  end if;
  if tg_op<>'DELETE' and (tg_op='INSERT' or old.status is distinct from new.status) then
    select * into v_candidate from public.crm_recruitment_candidates where id=new.candidate_id;
    if found then
      v_key:=case new.status when 'scheduled' then 'interviews_scheduled'
        when 'completed' then 'interviews_done' when 'no_show' then 'interviews_no_show' else null end;
      perform public.crm_recruitment_bump_metric(v_candidate,v_key,1);
    end if;
    return new;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;

revoke all on function public.crm_recruitment_campaign_audit() from public,anon,authenticated;
revoke all on function public.crm_recruitment_agenda_activity_audit() from public,anon,authenticated;
revoke all on function public.crm_recruitment_interview_metrics_trigger() from public,anon,authenticated;
revoke all on function public.crm_recruitment_can_manage_calendar() from public,anon;
revoke all on function public.crm_recruitment_record_application_total(uuid,integer,bigint,uuid) from public,anon;
revoke all on function public.crm_recruitment_google_save_state(text,uuid),
  public.crm_recruitment_google_consume_state(text),
  public.crm_recruitment_google_store_refresh_token(text,text,uuid),
  public.crm_recruitment_google_get_refresh_token(),
  public.crm_recruitment_google_set_status(text)
  from public,anon,authenticated;
grant execute on function public.crm_recruitment_can_manage_calendar() to authenticated;
grant execute on function public.crm_recruitment_record_application_total(uuid,integer,bigint,uuid) to authenticated;
grant execute on function public.crm_recruitment_google_save_state(text,uuid),
  public.crm_recruitment_google_consume_state(text),
  public.crm_recruitment_google_store_refresh_token(text,text,uuid),
  public.crm_recruitment_google_get_refresh_token(),
  public.crm_recruitment_google_set_status(text)
  to service_role;
grant execute on function public.crm_recruitment_campaign_audit(),
  public.crm_recruitment_agenda_activity_audit(),
  public.crm_recruitment_interview_metrics_trigger() to service_role;

do $$ begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') then
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime'
      and schemaname='public' and tablename='crm_recruitment_application_snapshots')
      then alter publication supabase_realtime add table public.crm_recruitment_application_snapshots; end if;
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime'
      and schemaname='public' and tablename='crm_recruitment_agenda_activities')
      then alter publication supabase_realtime add table public.crm_recruitment_agenda_activities; end if;
  end if;
end $$;

