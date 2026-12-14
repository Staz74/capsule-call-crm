\set ON_ERROR_STOP on
create extension if not exists pgcrypto;
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
do $$ begin create role service_role; exception when duplicate_object then null; end $$;

begin;
create schema if not exists auth;
create schema if not exists vault;
create table if not exists auth.users(id uuid primary key);
create or replace function auth.uid() returns uuid language sql stable
as $$ select nullif(coalesce(current_setting('request.jwt.claims',true)::jsonb->>'sub',current_setting('request.jwt.claim.sub',true)),'')::uuid $$;
create or replace function auth.role() returns text language sql stable
as $$ select nullif(current_setting('request.jwt.claim.role',true),'') $$;
create or replace function auth.jwt() returns jsonb language sql stable
as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;

create table if not exists vault.secrets(id uuid primary key default gen_random_uuid(),name text unique,secret text,description text);
create or replace view vault.decrypted_secrets as select id,name,secret as decrypted_secret from vault.secrets;
create or replace function vault.create_secret(text,text,text,uuid default null) returns uuid language plpgsql as $$
declare v uuid; begin insert into vault.secrets(secret,name,description) values($1,$2,$3) returning id into v; return v; end $$;
create or replace function vault.update_secret(uuid,text,text,text,uuid) returns uuid language plpgsql as $$
begin update vault.secrets set secret=$2,name=coalesce($3,name),description=coalesce($4,description) where id=$1; return $1; end $$;

create table public.crm_profiles(id uuid primary key references auth.users(id),role text not null,is_active boolean not null default true);
create or replace function public.crm_role_has_module(p_role text,p_module text) returns boolean language sql stable as $$
  select p_module='recruitment' and p_role in ('admin','rh','imperator')
$$;
create or replace function public.crm_recruitment_can_manage() returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.crm_profiles p where p.id=(select auth.uid()) and p.is_active
    and p.role=((select auth.jwt())->'app_metadata'->>'role')
    and public.crm_role_has_module(p.role,'recruitment'))
$$;
grant execute on function public.crm_recruitment_can_manage() to authenticated;

create table public.crm_recruitment_campaigns(
  id uuid primary key default gen_random_uuid(),title text not null,job_title text not null default '',platform text not null default '',published_on date,
  ad_text text not null default '',ad_url text not null default '',cost numeric,currency text not null default 'CHF',status text not null default 'active',
  created_by uuid not null references auth.users(id),created_at timestamptz not null default now(),updated_at timestamptz not null default now());
create table public.crm_recruitment_candidates(
  id uuid primary key default gen_random_uuid(),first_name text not null default '',last_name text not null default '',email text not null default '',phone text not null default '',
  job_title text not null default '',source_platform text not null default '',campaign_id uuid references public.crm_recruitment_campaigns(id),experience text not null default '',
  availability text not null default '',notes text not null default '',cv_storage_path text not null default '',status text not null default 'preselected',
  status_updated_at timestamptz not null default now(),refused_at timestamptz,stages_recorded text[] not null default '{}',legacy_candidate_id bigint unique,
  employee_id bigint,created_by uuid not null references auth.users(id),created_at timestamptz not null default now(),updated_at timestamptz not null default now(),purge_started_at timestamptz);
create table public.crm_recruitment_intake_daily(
 id uuid primary key default gen_random_uuid(),intake_date date not null,platform text not null,campaign_id uuid references public.crm_recruitment_campaigns(id),
 job_title text not null default '',applications_received integer not null,entered_by uuid not null references auth.users(id),created_at timestamptz not null default now(),updated_at timestamptz not null default now());
create table public.crm_recruitment_daily_metrics(
 cohort_date date not null,campaign_id text not null default '',source_platform text not null default '',job_title text not null default '',metric_key text not null,value integer not null default 0,updated_at timestamptz not null default now(),
 unique(cohort_date,campaign_id,source_platform,job_title,metric_key));
create table public.crm_recruitment_interviews(
 id uuid primary key default gen_random_uuid(),candidate_id uuid not null references public.crm_recruitment_candidates(id) on delete cascade,
 starts_at timestamptz not null,duration_minutes integer not null default 45,status text not null default 'scheduled',meet_url text not null default '',
 calendar_event_id text not null default '',calendar_source text not null default 'manual',participants text not null default '',notes text not null default '',shared_agenda_id text not null default '',
 created_by uuid not null references auth.users(id),created_at timestamptz not null default now(),updated_at timestamptz not null default now());
create unique index crm_recruitment_one_scheduled_interview_idx on public.crm_recruitment_interviews(candidate_id) where status='scheduled';
create or replace function public.crm_recruitment_bump_metric(p_candidate public.crm_recruitment_candidates,p_key text,p_delta integer) returns void
language plpgsql security definer set search_path='' as $$
begin if p_key is null then return; end if;
  insert into public.crm_recruitment_daily_metrics(cohort_date,campaign_id,source_platform,job_title,metric_key,value)
  values((p_candidate.created_at at time zone 'Europe/Zurich')::date,coalesce(p_candidate.campaign_id::text,''),p_candidate.source_platform,p_candidate.job_title,p_key,p_delta)
  on conflict(cohort_date,campaign_id,source_platform,job_title,metric_key) do update set value=public.crm_recruitment_daily_metrics.value+excluded.value;
end $$;
create or replace function public.crm_recruitment_interview_metrics_trigger() returns trigger language plpgsql as $$ begin if tg_op='DELETE' then return old; else return new; end if; end $$;
create trigger crm_recruitment_interview_metrics after insert or update or delete on public.crm_recruitment_interviews
for each row execute function public.crm_recruitment_interview_metrics_trigger();

alter table public.crm_recruitment_campaigns enable row level security;
alter table public.crm_recruitment_candidates enable row level security;
alter table public.crm_recruitment_intake_daily enable row level security;
alter table public.crm_recruitment_interviews enable row level security;
alter table public.crm_recruitment_daily_metrics enable row level security;
create policy crm_recruitment_campaigns_access on public.crm_recruitment_campaigns for all to authenticated using(public.crm_recruitment_can_manage()) with check(public.crm_recruitment_can_manage());
create policy crm_recruitment_candidates_access on public.crm_recruitment_candidates for all to authenticated using(public.crm_recruitment_can_manage()) with check(public.crm_recruitment_can_manage());
create policy crm_recruitment_intake_daily_access on public.crm_recruitment_intake_daily for all to authenticated using(public.crm_recruitment_can_manage()) with check(public.crm_recruitment_can_manage());
create policy crm_recruitment_interviews_access on public.crm_recruitment_interviews for all to authenticated using(public.crm_recruitment_can_manage()) with check(public.crm_recruitment_can_manage());
create policy crm_recruitment_metrics_read on public.crm_recruitment_daily_metrics for select to authenticated using(public.crm_recruitment_can_manage());
grant usage on schema public,auth,vault to authenticated,service_role;
grant select,insert,update,delete on public.crm_recruitment_campaigns,public.crm_recruitment_candidates,
 public.crm_recruitment_intake_daily,public.crm_recruitment_interviews,public.crm_recruitment_daily_metrics to authenticated;

insert into auth.users(id) values
 ('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002') on conflict do nothing;
insert into public.crm_profiles(id,role) values
 ('00000000-0000-0000-0000-000000000001','rh'),('00000000-0000-0000-0000-000000000002','imperator');
insert into public.crm_recruitment_campaigns(id,title,created_by)
 values('10000000-0000-0000-0000-000000000001','Annonce fictive','00000000-0000-0000-0000-000000000001');
insert into public.crm_recruitment_intake_daily(id,intake_date,platform,campaign_id,applications_received,entered_by,updated_at) values
 ('20000000-0000-0000-0000-000000000001','2026-12-01','test','10000000-0000-0000-0000-000000000001',35,'00000000-0000-0000-0000-000000000001','2026-12-01T12:00:00Z'),
 ('20000000-0000-0000-0000-000000000002','2026-12-02','test','10000000-0000-0000-0000-000000000001',23,'00000000-0000-0000-0000-000000000001','2026-12-02T12:00:00Z');

\ir ../../supabase/migrations/20261214160000_phase12_recruitment_announcements_calendar.sql

do $$ begin
 if (select applications_received_total from public.crm_recruitment_campaigns where id='10000000-0000-0000-0000-000000000001')<>58 then raise exception 'historical cumulative backfill is incorrect'; end if;
 if (select count(*) from public.crm_recruitment_intake_daily where campaign_id='10000000-0000-0000-0000-000000000001')<>2 then raise exception 'legacy intake history was modified'; end if;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated","app_metadata":{"role":"rh"}}',true);
set local role authenticated;

do $$ declare first_call record; repeat_call record; begin
 select * into first_call from public.crm_recruitment_record_application_total('10000000-0000-0000-0000-000000000001',70,0,'30000000-0000-0000-0000-000000000001');
 if first_call.previous_total<>58 or first_call.new_total<>70 or first_call.delta<>12 or first_call.replayed then raise exception 'atomic counter update is incorrect'; end if;
 select * into repeat_call from public.crm_recruitment_record_application_total('10000000-0000-0000-0000-000000000001',120,0,'30000000-0000-0000-0000-000000000001');
 if repeat_call.new_total<>70 or not repeat_call.replayed then raise exception 'counter retry was not idempotent'; end if;
 if (select count(*) from public.crm_recruitment_application_snapshots where request_id='30000000-0000-0000-0000-000000000001')<>1 then raise exception 'counter retry created a duplicate snapshot'; end if;
 begin
  perform * from public.crm_recruitment_record_application_total('10000000-0000-0000-0000-000000000001',90,0,'30000000-0000-0000-0000-000000000002');
  raise exception 'stale counter version was accepted';
 exception when serialization_failure then null; end;
end $$;

insert into public.crm_recruitment_candidates(id,first_name,campaign_id,source_platform,job_title,created_by,submission_request_id)
 values('40000000-0000-0000-0000-000000000001','Fixture','10000000-0000-0000-0000-000000000001','test','Fixture job',auth.uid(),'50000000-0000-0000-0000-000000000001');
do $$ begin
 begin
  insert into public.crm_recruitment_candidates(first_name,created_by,submission_request_id)
  values('Fixture duplicate',auth.uid(),'50000000-0000-0000-0000-000000000001');
  raise exception 'duplicate candidate submission was accepted';
 exception when unique_violation then null; end;
 if (select count(*) from public.crm_recruitment_candidates where submission_request_id='50000000-0000-0000-0000-000000000001')<>1 then raise exception 'candidate idempotency did not preserve one row'; end if;
end $$;

insert into public.crm_recruitment_interviews(candidate_id,starts_at,created_by)
 values('40000000-0000-0000-0000-000000000001','2026-12-15T09:00:00Z',auth.uid());
update public.crm_recruitment_candidates set status='refused' where id='40000000-0000-0000-0000-000000000001';
delete from public.crm_recruitment_interviews where candidate_id='40000000-0000-0000-0000-000000000001';
do $$ begin
 if (select value from public.crm_recruitment_daily_metrics where metric_key='interviews_scheduled')<>1 then raise exception 'anonymous interview metric was lost after refusal'; end if;
end $$;

insert into public.crm_recruitment_agenda_activities(activity_type,title,starts_at,request_id,created_by,updated_by)
 values('meeting','Fixture meeting','2026-12-15T10:00:00Z','60000000-0000-0000-0000-000000000001',auth.uid(),auth.uid());
insert into public.crm_recruitment_agenda_activities(activity_type,title,task_id,starts_at,request_id,created_by,updated_by)
 values('task','Fixture task','70000000-0000-0000-0000-000000000001','2026-12-15T11:00:00Z','60000000-0000-0000-0000-000000000003',auth.uid(),auth.uid());
update public.crm_recruitment_agenda_activities set status='cancelled'
 where task_id='70000000-0000-0000-0000-000000000001';
insert into public.crm_recruitment_agenda_activities(activity_type,title,task_id,starts_at,request_id,created_by,updated_by)
 values('task','Fixture task rescheduled','70000000-0000-0000-0000-000000000001','2026-12-16T11:00:00Z','60000000-0000-0000-0000-000000000004',auth.uid(),auth.uid());
do $$ begin
 if (select count(*) from public.crm_recruitment_agenda_activities where task_id='70000000-0000-0000-0000-000000000001')<>2 then raise exception 'cancelled task plan did not preserve history for rescheduling'; end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","role":"authenticated","app_metadata":{"role":"imperator"}}',true);
do $$ declare n integer; begin
 select count(*) into n from public.crm_recruitment_agenda_activities where title='Fixture meeting';
 if n<>1 then raise exception 'imperator cannot read shared agenda'; end if;
 begin
  insert into public.crm_recruitment_agenda_activities(activity_type,title,starts_at,request_id,created_by,updated_by)
  values('meeting','Forbidden fixture','2026-12-16T10:00:00Z','60000000-0000-0000-0000-000000000002',auth.uid(),auth.uid());
  raise exception 'imperator inserted a shared agenda activity';
 exception when insufficient_privilege then null; end;
 update public.crm_recruitment_agenda_activities set title='Forbidden update' where title='Fixture meeting';
 get diagnostics n = row_count;
 if n<>0 then raise exception 'imperator updated a shared agenda activity'; end if;
 begin
  update public.crm_recruitment_campaigns set applications_received_total=999 where id='10000000-0000-0000-0000-000000000001';
  raise exception 'direct counter write bypassed protected RPC';
 exception when insufficient_privilege then null; end;
end $$;

reset role;
do $$ begin
 if (select applications_received_total from public.crm_recruitment_campaigns where id='10000000-0000-0000-0000-000000000001')<>70 then raise exception 'retry or forbidden update changed campaign total'; end if;
end $$;
rollback;
select 'cc12_recruitment_calendar_tests_passed' as result;

