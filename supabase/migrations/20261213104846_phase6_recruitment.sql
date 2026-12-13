-- Phase 6: recruitment records are separate from the selected-candidate handoff.
-- The existing crm_state.candidates integration flow remains untouched.

create or replace function public.crm_role_has_module(p_role text, p_module text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare saved_permissions jsonb; configured_modules jsonb; defaults jsonb;
begin
  if p_role is distinct from ((select auth.jwt())->'app_metadata'->>'role') then return false; end if;
  if not exists(select 1 from public.crm_profiles self where self.id=(select auth.uid()) and self.is_active and self.role=p_role) then return false; end if;
  if p_role='admin' then return true; end if;
  if p_role not in ('rh','chef_plateau','directeur_operationnel','imperator','responsable_formation') then return false; end if;
  select payload into saved_permissions from public.crm_state where state_key='appPermissions';
  configured_modules:=saved_permissions #> array['moduleAccess',p_role];
  if jsonb_typeof(configured_modules)='array' then return configured_modules @> jsonb_build_array(p_module); end if;
  if p_role='rh' then defaults:=jsonb_build_array('candidates','contracts','formationAgenda','tasks','quests','recruitment');
  elsif p_role='chef_plateau' then defaults:=jsonb_build_array('dashboard','candidates','employees','profile','onboarding','performance','quality','tasks','reports','synthesis','formationAgenda','quests');
  elsif p_role in ('directeur_operationnel','imperator') then defaults:=jsonb_build_array('dashboard','candidates','employees','employee-archive','profile','onboarding','performance','quality','tasks','reports','synthesis','formationAgenda','quests','recruitment');
  else defaults:=jsonb_build_array('dashboard','employees','profile','onboarding','performance','quality','tasks','formationAgenda','quests'); end if;
  return defaults @> jsonb_build_array(p_module);
end $$;

create or replace function public.crm_recruitment_can_manage()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.crm_profiles p
    where p.id=(select auth.uid()) and p.is_active
      and p.role=((select auth.jwt())->'app_metadata'->>'role')
      and p.role in ('admin','rh','imperator')
      and public.crm_role_has_module(p.role,'recruitment'))
$$;

create table if not exists public.crm_recruitment_campaigns (
  id uuid primary key default gen_random_uuid(),
  title text not null check(length(btrim(title)) between 1 and 180),
  job_title text not null default '', platform text not null default '',
  published_on date, ad_text text not null default '', ad_url text not null default '',
  cost numeric(12,2) check(cost is null or cost>=0), currency text not null default 'CHF',
  status text not null default 'active' check(status in ('active','ended')),
  created_by uuid not null references auth.users(id), created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);

create table if not exists public.crm_recruitment_intake_daily (
  id uuid primary key default gen_random_uuid(),
  intake_date date not null, platform text not null, campaign_id uuid references public.crm_recruitment_campaigns(id) on delete set null,
  job_title text not null default '', applications_received integer not null check(applications_received>=0),
  entered_by uuid not null references auth.users(id), created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(intake_date,platform,campaign_id,job_title)
);
create unique index if not exists crm_recruitment_intake_without_campaign_idx
  on public.crm_recruitment_intake_daily(intake_date,platform,job_title) where campaign_id is null;

create table if not exists public.crm_recruitment_candidates (
  id uuid primary key default gen_random_uuid(),
  first_name text not null default '', last_name text not null default '', email text not null default '', phone text not null default '',
  job_title text not null default '', source_platform text not null default '', campaign_id uuid references public.crm_recruitment_campaigns(id) on delete set null,
  experience text not null default '', availability text not null default '', notes text not null default '', cv_storage_path text not null default '',
  status text not null default 'preselected' check(status in ('preselected','interview_scheduled','interview_done','awaiting_decision','retained','refused')),
  status_updated_at timestamptz not null default now(), refused_at timestamptz, stages_recorded text[] not null default '{}',
  legacy_candidate_id bigint unique, employee_id bigint,
  created_by uuid not null references auth.users(id), created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check(status='refused' or refused_at is null),
  check(cv_storage_path='' or cv_storage_path ~* ('^'||id::text||'/[^/]{1,220}$'))
);
create index if not exists crm_recruitment_candidates_status_idx on public.crm_recruitment_candidates(status,created_at desc);
create index if not exists crm_recruitment_candidates_source_idx on public.crm_recruitment_candidates(source_platform,campaign_id,created_at desc);
create index if not exists crm_recruitment_candidates_retention_idx on public.crm_recruitment_candidates(refused_at) where status='refused';

create table if not exists public.crm_recruitment_interviews (
  id uuid primary key default gen_random_uuid(), candidate_id uuid not null references public.crm_recruitment_candidates(id) on delete cascade,
  starts_at timestamptz not null, duration_minutes integer not null default 45 check(duration_minutes between 15 and 240),
  status text not null default 'scheduled' check(status in ('scheduled','completed','no_show','postponed','cancelled')),
  meet_url text not null default '', calendar_event_id text not null default '', calendar_source text not null default 'manual',
  participants text not null default '', notes text not null default '', shared_agenda_id text not null default '',
  created_by uuid not null references auth.users(id), created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists crm_recruitment_interviews_date_idx on public.crm_recruitment_interviews(starts_at,status);
create unique index if not exists crm_recruitment_one_scheduled_interview_idx
  on public.crm_recruitment_interviews(candidate_id) where status='scheduled';

create table if not exists public.crm_recruitment_evaluations (
  id uuid primary key default gen_random_uuid(), candidate_id uuid not null references public.crm_recruitment_candidates(id) on delete cascade,
  reviewer_id uuid not null references auth.users(id), criteria jsonb not null default '[]'::jsonb check(jsonb_typeof(criteria)='array'),
  total_score integer not null default 0 check(total_score between 0 and 100), notes text not null default '',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique(candidate_id,reviewer_id)
);

create table if not exists public.crm_recruitment_score_criteria (
  criterion_key text primary key, label text not null check(length(btrim(label)) between 1 and 140), max_points integer not null check(max_points between 1 and 100),
  sort_order integer not null default 0, updated_by uuid references auth.users(id), updated_at timestamptz not null default now()
);
insert into public.crm_recruitment_score_criteria(criterion_key,label,max_points,sort_order) values
  ('french','Maîtrise du français',25,1),('clarity','Prononciation, fluidité et intelligibilité',20,2),
  ('sales','Expérience commerciale ou téléprospection',20,3),('argument','Argumentation et persuasion',15,4),
  ('relation','Qualités relationnelles',10,5),('motivation','Motivation et sérieux',10,6)
on conflict(criterion_key) do nothing;

-- Anonymous counters survive the 72-hour destruction of refused candidate files and personal data.
create table if not exists public.crm_recruitment_daily_metrics (
  cohort_date date not null, campaign_id text not null default '', source_platform text not null default '', job_title text not null default '',
  metric_key text not null check(metric_key in ('preselected','interview_scheduled','interview_done','no_show','awaiting_decision','retained','refused','interviews_scheduled','interviews_done','interviews_no_show')),
  value integer not null default 0 check(value>=0), updated_at timestamptz not null default now(),
  primary key(cohort_date,campaign_id,source_platform,job_title,metric_key)
);

create or replace function public.crm_recruitment_can_access_candidate_file(p_candidate_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.crm_recruitment_can_manage() and exists(select 1 from public.crm_recruitment_candidates c where c.id=p_candidate_id)
$$;

alter table public.crm_recruitment_campaigns enable row level security;
alter table public.crm_recruitment_intake_daily enable row level security;
alter table public.crm_recruitment_candidates enable row level security;
alter table public.crm_recruitment_interviews enable row level security;
alter table public.crm_recruitment_evaluations enable row level security;
alter table public.crm_recruitment_score_criteria enable row level security;
alter table public.crm_recruitment_daily_metrics enable row level security;
revoke all on public.crm_recruitment_campaigns,public.crm_recruitment_intake_daily,public.crm_recruitment_candidates,
  public.crm_recruitment_interviews,public.crm_recruitment_evaluations,public.crm_recruitment_score_criteria,
  public.crm_recruitment_daily_metrics from public,anon,authenticated;
grant select,insert,update,delete on public.crm_recruitment_campaigns,public.crm_recruitment_intake_daily,
  public.crm_recruitment_candidates,public.crm_recruitment_interviews,public.crm_recruitment_evaluations to authenticated;
grant select on public.crm_recruitment_score_criteria to authenticated;
grant select on public.crm_recruitment_daily_metrics to authenticated;

do $$ declare t text; begin
  foreach t in array array['crm_recruitment_campaigns','crm_recruitment_intake_daily','crm_recruitment_candidates','crm_recruitment_interviews','crm_recruitment_evaluations'] loop
    execute format('drop policy if exists %I on public.%I',t||'_access',t);
    execute format('create policy %I on public.%I for all to authenticated using (public.crm_recruitment_can_manage()) with check (public.crm_recruitment_can_manage())',t||'_access',t);
  end loop;
end $$;
create policy crm_recruitment_metrics_read on public.crm_recruitment_daily_metrics for select to authenticated using(public.crm_recruitment_can_manage());
drop policy if exists crm_recruitment_score_criteria_read on public.crm_recruitment_score_criteria;
create policy crm_recruitment_score_criteria_read on public.crm_recruitment_score_criteria for select to authenticated using(public.crm_recruitment_can_manage());
drop policy if exists crm_recruitment_score_criteria_write on public.crm_recruitment_score_criteria;

create or replace function public.crm_recruitment_save_score_criteria(p_criteria jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_item jsonb; v_total integer; v_count integer;
begin
  if not public.crm_recruitment_can_manage() or (select auth.jwt())->'app_metadata'->>'role' not in ('admin','imperator') then
    raise exception 'Not allowed';
  end if;
  if jsonb_typeof(p_criteria)<>'array' then raise exception 'Criteria must be an array'; end if;
  v_count:=jsonb_array_length(p_criteria);
  if v_count<1 or v_count>20 then raise exception 'Use between 1 and 20 criteria'; end if;
  if exists(select 1 from jsonb_array_elements(p_criteria) x where
    coalesce(x->>'key','') !~ '^[a-z0-9_-]{1,40}$' or length(btrim(coalesce(x->>'label','')))=0
    or length(coalesce(x->>'label',''))>140 or coalesce((x->>'max')::integer,0) not between 1 and 100) then
    raise exception 'Invalid criterion';
  end if;
  if (select count(distinct x->>'key') from jsonb_array_elements(p_criteria) x)<>v_count then raise exception 'Criterion keys must be unique'; end if;
  select sum((x->>'max')::integer) into v_total from jsonb_array_elements(p_criteria) x;
  if v_total<>100 then raise exception 'Criterion weights must total 100'; end if;
  delete from public.crm_recruitment_score_criteria;
  insert into public.crm_recruitment_score_criteria(criterion_key,label,max_points,sort_order,updated_by,updated_at)
  select x->>'key',btrim(x->>'label'),(x->>'max')::integer,ord,(select auth.uid()),now()
  from jsonb_array_elements(p_criteria) with ordinality as e(x,ord);
end $$;

create or replace function public.crm_recruitment_bump_metric(p_candidate public.crm_recruitment_candidates,p_metric text,p_delta integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_metric is null or p_delta=0 then return; end if;
  if p_delta>0 then
    insert into public.crm_recruitment_daily_metrics(cohort_date,campaign_id,source_platform,job_title,metric_key,value)
    values((p_candidate.created_at at time zone 'Europe/Zurich')::date,coalesce(p_candidate.campaign_id::text,''),p_candidate.source_platform,p_candidate.job_title,p_metric,p_delta)
    on conflict(cohort_date,campaign_id,source_platform,job_title,metric_key)
    do update set value=public.crm_recruitment_daily_metrics.value+excluded.value,updated_at=now();
  else
    update public.crm_recruitment_daily_metrics set value=greatest(0,value+p_delta),updated_at=now()
    where cohort_date=(p_candidate.created_at at time zone 'Europe/Zurich')::date
      and campaign_id=coalesce(p_candidate.campaign_id::text,'') and source_platform=p_candidate.source_platform
      and job_title=p_candidate.job_title and metric_key=p_metric;
  end if;
end $$;

create or replace function public.crm_recruitment_candidate_metrics_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op='INSERT' then
    if new.status='refused' then new.refused_at:=coalesce(new.refused_at,now()); end if;
    if not (new.status=any(new.stages_recorded)) then
      new.stages_recorded:=array_append(new.stages_recorded,new.status);
      perform public.crm_recruitment_bump_metric(new,new.status,1);
    end if;
    return new;
  end if;
  if tg_op='UPDATE' and old.status is distinct from new.status then
    new.status_updated_at:=now();
    if old.status='refused' and new.status<>'refused' then
      perform public.crm_recruitment_bump_metric(old,'refused',-1);
      new.stages_recorded:=array_remove(new.stages_recorded,'refused');
    end if;
    if new.status='refused' then new.refused_at:=coalesce(new.refused_at,now()); else new.refused_at:=null; end if;
    if not (new.status=any(new.stages_recorded)) then
      new.stages_recorded:=array_append(new.stages_recorded,new.status);
      perform public.crm_recruitment_bump_metric(new,new.status,1);
    end if;
  end if;
  new.updated_at:=now(); return new;
end $$;
drop trigger if exists crm_recruitment_candidate_metrics on public.crm_recruitment_candidates;
create trigger crm_recruitment_candidate_metrics before insert or update on public.crm_recruitment_candidates
for each row execute function public.crm_recruitment_candidate_metrics_trigger();

create or replace function public.crm_recruitment_interview_metrics_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_candidate public.crm_recruitment_candidates; v_key text;
begin
  if tg_op='DELETE' or (tg_op='UPDATE' and old.status is distinct from new.status) then
    select * into v_candidate from public.crm_recruitment_candidates where id=old.candidate_id;
    if found then
      v_key:=case old.status when 'scheduled' then 'interviews_scheduled' when 'completed' then 'interviews_done' when 'no_show' then 'interviews_no_show' else null end;
      perform public.crm_recruitment_bump_metric(v_candidate,v_key,-1);
    end if;
  end if;
  if tg_op<>'DELETE' and (tg_op='INSERT' or old.status is distinct from new.status) then
    select * into v_candidate from public.crm_recruitment_candidates where id=new.candidate_id;
    if found then
      v_key:=case new.status when 'scheduled' then 'interviews_scheduled' when 'completed' then 'interviews_done' when 'no_show' then 'interviews_no_show' else null end;
      perform public.crm_recruitment_bump_metric(v_candidate,v_key,1);
    end if;
    return new;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
drop trigger if exists crm_recruitment_interview_metrics on public.crm_recruitment_interviews;
create trigger crm_recruitment_interview_metrics after insert or update or delete on public.crm_recruitment_interviews
for each row execute function public.crm_recruitment_interview_metrics_trigger();

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('crm-recruitment-private','crm-recruitment-private',false,10485760,
  array['application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.oasis.opendocument.text'])
on conflict(id) do update set public=false,file_size_limit=10485760,
  allowed_mime_types=array['application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.oasis.opendocument.text'];
drop policy if exists crm_recruitment_files_read on storage.objects;
drop policy if exists crm_recruitment_files_insert on storage.objects;
drop policy if exists crm_recruitment_files_update on storage.objects;
drop policy if exists crm_recruitment_files_delete on storage.objects;
create policy crm_recruitment_files_read on storage.objects for select to authenticated using(
  bucket_id='crm-recruitment-private' and coalesce(array_length(storage.foldername(name),1),0)=1
  and case when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then public.crm_recruitment_can_access_candidate_file(((storage.foldername(name))[1])::uuid) else false end);
create policy crm_recruitment_files_insert on storage.objects for insert to authenticated with check(
  bucket_id='crm-recruitment-private' and coalesce(array_length(storage.foldername(name),1),0)=1
  and case when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then public.crm_recruitment_can_access_candidate_file(((storage.foldername(name))[1])::uuid) else false end);
create policy crm_recruitment_files_update on storage.objects for update to authenticated using(
  bucket_id='crm-recruitment-private' and coalesce(array_length(storage.foldername(name),1),0)=1
  and case when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then public.crm_recruitment_can_access_candidate_file(((storage.foldername(name))[1])::uuid) else false end) with check(
  bucket_id='crm-recruitment-private' and coalesce(array_length(storage.foldername(name),1),0)=1
  and case when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then public.crm_recruitment_can_access_candidate_file(((storage.foldername(name))[1])::uuid) else false end);
create policy crm_recruitment_files_delete on storage.objects for delete to authenticated using(
  bucket_id='crm-recruitment-private' and coalesce(array_length(storage.foldername(name),1),0)=1
  and case when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then public.crm_recruitment_can_access_candidate_file(((storage.foldername(name))[1])::uuid) else false end);

-- Add the recruitment navigation only for RH and direction roles; keep all sensitive tables server-guarded.
update public.crm_state s set payload=jsonb_set(s.payload,'{moduleAccess}',
  coalesce(s.payload->'moduleAccess','{}'::jsonb)||jsonb_build_object(
    'rh',case when coalesce(s.payload#>'{moduleAccess,rh}','[]'::jsonb) @> '["recruitment"]'::jsonb then coalesce(s.payload#>'{moduleAccess,rh}','[]'::jsonb) else coalesce(s.payload#>'{moduleAccess,rh}','[]'::jsonb)||'["recruitment"]'::jsonb end,
    'imperator',case when coalesce(s.payload#>'{moduleAccess,imperator}','[]'::jsonb) @> '["recruitment"]'::jsonb then coalesce(s.payload#>'{moduleAccess,imperator}','[]'::jsonb) else coalesce(s.payload#>'{moduleAccess,imperator}','[]'::jsonb)||'["recruitment"]'::jsonb end,
    'chef_plateau',case when coalesce(s.payload#>'{moduleAccess,chef_plateau}','[]'::jsonb) @> '["candidates"]'::jsonb then coalesce(s.payload#>'{moduleAccess,chef_plateau}','[]'::jsonb) else coalesce(s.payload#>'{moduleAccess,chef_plateau}','[]'::jsonb)||'["candidates"]'::jsonb end),true),updated_at=now()
where s.state_key='appPermissions' and jsonb_typeof(s.payload)='object';

revoke all on function public.crm_recruitment_can_manage() from public,anon;
revoke all on function public.crm_recruitment_can_access_candidate_file(uuid) from public,anon;
revoke all on function public.crm_recruitment_bump_metric(public.crm_recruitment_candidates,text,integer) from public,anon,authenticated;
revoke all on function public.crm_recruitment_candidate_metrics_trigger() from public,anon,authenticated;
revoke all on function public.crm_recruitment_interview_metrics_trigger() from public,anon,authenticated;
grant execute on function public.crm_recruitment_can_manage() to authenticated;
grant execute on function public.crm_recruitment_can_access_candidate_file(uuid) to authenticated;
revoke all on function public.crm_recruitment_save_score_criteria(jsonb) from public,anon;
grant execute on function public.crm_recruitment_save_score_criteria(jsonb) to authenticated;

create or replace function public.crm_recruitment_reviewers()
returns table(profile_id uuid,display_name text,role text)
language sql stable security definer set search_path = '' as $$
  select p.id,coalesce(nullif(p.display_name,''),p.username),p.role from public.crm_profiles p
  where p.is_active and p.role in ('admin','rh','imperator') and public.crm_recruitment_can_manage()
$$;
revoke all on function public.crm_recruitment_reviewers() from public,anon;
grant execute on function public.crm_recruitment_reviewers() to authenticated;

alter table public.crm_recruitment_candidates add column if not exists purge_started_at timestamptz;

create or replace function public.crm_recruitment_block_purging_edit()
returns trigger language plpgsql set search_path = '' as $$
begin
  -- A failed Storage deletion must release the claim so the idempotent job can retry.
  if old.purge_started_at is not null and new.purge_started_at is null
    and (to_jsonb(new)-'purge_started_at'-'updated_at')=(to_jsonb(old)-'purge_started_at'-'updated_at') then return new; end if;
  if old.purge_started_at is not null and new is distinct from old then raise exception 'This expired refused application is being securely removed'; end if;
  return new;
end $$;
drop trigger if exists crm_recruitment_block_purging_edit on public.crm_recruitment_candidates;
create trigger crm_recruitment_block_purging_edit before update on public.crm_recruitment_candidates
for each row execute function public.crm_recruitment_block_purging_edit();

-- The scheduled Edge Function removes Storage bytes through the Storage API first, then deletes the PII rows.
do $$ begin
  if not exists(select 1 from vault.secrets where name='capsule_recruitment_retention_token') then
    perform vault.create_secret(encode(gen_random_bytes(32),'hex'),'capsule_recruitment_retention_token','Internal token for the recruitment refusal retention job');
  end if;
end $$;

create or replace function public.crm_recruitment_retention_claim(p_token text)
returns table(candidate_id uuid,storage_path text)
language plpgsql security definer set search_path = '' as $$
declare v_secret text;
begin
  if (select auth.role())<>'service_role' then raise exception 'Not allowed'; end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets where name='capsule_recruitment_retention_token';
  if v_secret is null or p_token is distinct from v_secret then raise exception 'Not allowed'; end if;
  return query with due as (
    select c.id from public.crm_recruitment_candidates c
    where c.status='refused' and c.refused_at<=now()-interval '72 hours'
      and c.legacy_candidate_id is null and c.employee_id is null
      and (c.purge_started_at is null or c.purge_started_at<now()-interval '15 minutes')
    order by c.refused_at limit 100 for update skip locked
  ), claimed as (
    update public.crm_recruitment_candidates c set purge_started_at=now()
    from due where c.id=due.id returning c.id,c.cv_storage_path
  ) select claimed.id,claimed.cv_storage_path from claimed;
end $$;

create or replace function public.crm_recruitment_retention_finish(p_token text,p_candidate_ids uuid[],p_success boolean)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_secret text; v_count integer;
begin
  if (select auth.role())<>'service_role' then raise exception 'Not allowed'; end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets where name='capsule_recruitment_retention_token';
  if v_secret is null or p_token is distinct from v_secret then raise exception 'Not allowed'; end if;
  if coalesce(array_length(p_candidate_ids,1),0)=0 then return 0; end if;
  if p_success then
    delete from public.crm_recruitment_candidates c where c.id=any(p_candidate_ids) and c.purge_started_at is not null
      and c.status='refused' and c.refused_at<=now()-interval '72 hours' and c.legacy_candidate_id is null and c.employee_id is null;
    get diagnostics v_count=row_count; return v_count;
  end if;
  update public.crm_recruitment_candidates set purge_started_at=null where id=any(p_candidate_ids) and purge_started_at is not null;
  get diagnostics v_count=row_count; return v_count;
end $$;

create or replace function public.crm_recruitment_schedule_cleanup()
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_url text; v_token text; v_request bigint;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name='capsule_brokerlink_project_url';
  select decrypted_secret into v_token from vault.decrypted_secrets where name='capsule_recruitment_retention_token';
  if v_url is null or v_token is null then raise exception 'Recruitment cleanup secret configuration missing'; end if;
  select net.http_post(url:=rtrim(v_url,'/')||'/functions/v1/recruitment-retention-cleanup',
    headers:=jsonb_build_object('Content-Type','application/json','x-recruitment-cron-token',v_token),body:='{}'::jsonb)
  into v_request;
  return v_request;
end $$;

revoke all on function public.crm_recruitment_retention_claim(text) from public,anon,authenticated;
revoke all on function public.crm_recruitment_retention_finish(text,uuid[],boolean) from public,anon,authenticated;
revoke all on function public.crm_recruitment_schedule_cleanup() from public,anon,authenticated;
revoke all on function public.crm_recruitment_block_purging_edit() from public,anon,authenticated;
grant execute on function public.crm_recruitment_retention_claim(text) to service_role;
grant execute on function public.crm_recruitment_retention_finish(text,uuid[],boolean) to service_role;
grant execute on function public.crm_recruitment_schedule_cleanup() to postgres;

do $$ declare existing_job bigint; begin
  select jobid into existing_job from cron.job where jobname='crm-recruitment-refusal-retention';
  if existing_job is not null then perform cron.unschedule(existing_job); end if;
  perform cron.schedule('crm-recruitment-refusal-retention','*/15 * * * *','select public.crm_recruitment_schedule_cleanup();');
end $$;

do $$ begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') then
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='crm_recruitment_candidates') then alter publication supabase_realtime add table public.crm_recruitment_candidates; end if;
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='crm_recruitment_campaigns') then alter publication supabase_realtime add table public.crm_recruitment_campaigns; end if;
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='crm_recruitment_interviews') then alter publication supabase_realtime add table public.crm_recruitment_interviews; end if;
  end if;
end $$;
