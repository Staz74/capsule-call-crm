-- Dot private assistant: additive, deny-by-default schema.
-- Dot never receives direct access to crm_state, payroll tables, or employee tables.

create table if not exists public.crm_dot_identities (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  revoked_at timestamptz,
  scopes text[] not null default '{}'::text[],
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_dot_identity_scopes_allowlist check (
    scopes <@ array['metrics.lpp.read','metrics.read','threads.read','threads.reply','alerts.publish']::text[]
  ),
  constraint crm_dot_identity_revoked_disabled check (revoked_at is null or enabled = false)
);

create table if not exists public.crm_dot_recipients (
  profile_id uuid primary key references public.crm_profiles(id) on delete cascade,
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.crm_dot_threads (
  id uuid primary key default gen_random_uuid(),
  dedupe_key text not null unique check (length(dedupe_key) between 8 and 180),
  source_code text not null check (length(source_code) between 2 and 80),
  title text not null check (length(title) between 1 and 180),
  summary text not null check (length(summary) between 1 and 1800),
  period_start date,
  period_end date,
  metrics jsonb not null default '{}'::jsonb check (jsonb_typeof(metrics) = 'object'),
  suggested_action text not null check (length(suggested_action) between 1 and 800),
  related_path text check (related_path is null or (length(related_path) <= 240 and related_path like '/%')),
  status text not null default 'open' check (status in ('open','claimed','resolved')),
  claimed_by uuid references public.crm_profiles(id) on delete set null,
  claimed_at timestamptz,
  published_by_dot uuid references public.crm_dot_identities(auth_user_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_dot_thread_period_valid check (period_start is null or period_end is null or period_start <= period_end)
);

create table if not exists public.crm_dot_thread_recipients (
  thread_id uuid not null references public.crm_dot_threads(id) on delete cascade,
  profile_id uuid not null references public.crm_profiles(id) on delete cascade,
  last_read_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (thread_id, profile_id)
);

create table if not exists public.crm_dot_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.crm_dot_threads(id) on delete cascade,
  sender_kind text not null check (sender_kind in ('dot','crm_user')),
  sender_auth_user_id uuid not null,
  idempotency_key text not null unique check (length(idempotency_key) between 8 and 180),
  body text not null check (length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);

create table if not exists public.crm_dot_audit (
  id bigint generated always as identity primary key,
  actor_auth_user_id uuid,
  action text not null check (action in ('thread_published','thread_read','thread_claimed','message_sent')),
  thread_id uuid references public.crm_dot_threads(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists crm_dot_threads_status_created_idx on public.crm_dot_threads(status, created_at desc);
create index if not exists crm_dot_thread_recipients_profile_idx on public.crm_dot_thread_recipients(profile_id, thread_id);
create index if not exists crm_dot_messages_thread_created_idx on public.crm_dot_messages(thread_id, created_at);

alter table public.crm_dot_identities enable row level security;
alter table public.crm_dot_recipients enable row level security;
alter table public.crm_dot_threads enable row level security;
alter table public.crm_dot_thread_recipients enable row level security;
alter table public.crm_dot_messages enable row level security;
alter table public.crm_dot_audit enable row level security;

revoke all on public.crm_dot_identities, public.crm_dot_recipients, public.crm_dot_threads,
  public.crm_dot_thread_recipients, public.crm_dot_messages, public.crm_dot_audit
from public, anon, authenticated;
grant all on public.crm_dot_identities, public.crm_dot_recipients, public.crm_dot_threads,
  public.crm_dot_thread_recipients, public.crm_dot_messages, public.crm_dot_audit to service_role;
grant usage, select on sequence public.crm_dot_audit_id_seq to service_role;

-- This narrowly scoped SECURITY INVOKER projection is executable only by the Edge Function's
-- server-side service role. It returns period aggregates and source freshness, never raw rows.
create or replace function public.crm_dot_state_metrics(p_from date, p_to date)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  result jsonb;
begin
  if p_from is null or p_to is null or p_to < p_from or (p_to - p_from) > 30 then
    raise exception 'invalid_period' using errcode = '22023';
  end if;

  with state as (
    select state_key, payload, updated_at
    from public.crm_state
    where state_key in ('kpiRows','qualityHistory','coachingHistory','trainingAgenda','tasks')
       or state_key like 'local:cc_attendance_%'
  ),
  kpi_rows as (
    select item, s.updated_at
    from state s
    cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) item
    where s.state_key='kpiRows'
      and item->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and item->>'date' between p_from::text and p_to::text
  ),
  source_freshness as (
    select
      max(updated_at) filter (where state_key='kpiRows') as kpi_at,
      max(updated_at) filter (where state_key='qualityHistory') as quality_at,
      max(updated_at) filter (where state_key='coachingHistory') as coaching_at,
      max(updated_at) filter (where state_key='trainingAgenda') as training_at,
      max(updated_at) filter (where state_key='tasks') as tasks_at,
      max(updated_at) filter (where state_key like 'local:cc_attendance_%') as attendance_at
    from state
  ),
  kpi as (
    select count(*) as rows,
      count(*) filter (where item->>'ouvertures_lpp' ~ '^[0-9]+([.][0-9]+)?$') as openings_present,
      sum(case when item->>'ouvertures_lpp' ~ '^[0-9]+([.][0-9]+)?$' then (item->>'ouvertures_lpp')::numeric end) as openings,
      count(*) filter (where item->>'signatures_confirmees' ~ '^[0-9]+([.][0-9]+)?$') as signatures_present,
      sum(case when item->>'signatures_confirmees' ~ '^[0-9]+([.][0-9]+)?$' then (item->>'signatures_confirmees')::numeric end) as signatures,
      count(*) filter (where item->>'signatures_lca' ~ '^[0-9]+([.][0-9]+)?$') as lca_present,
      sum(case when item->>'signatures_lca' ~ '^[0-9]+([.][0-9]+)?$' then (item->>'signatures_lca')::numeric end) as lca_signatures,
      max(updated_at) as fresh_at
    from kpi_rows
  ),
  quality_rows as (
    select item, s.updated_at
    from state s cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) item
    where s.state_key='qualityHistory'
      and item->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and item->>'date' between p_from::text and p_to::text
  ),
  quality as (
    select count(*) as listens,
      count(*) filter (where item->>'score' ~ '^[0-9]+([.][0-9]+)?$') as scored,
      avg(case when item->>'score' ~ '^[0-9]+([.][0-9]+)?$' then (item->>'score')::numeric end) as avg_score,
      max(updated_at) as fresh_at from quality_rows
  ),
  coaching_rows as (
    select item, s.updated_at
    from state s cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) item
    where s.state_key='coachingHistory'
      and item->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and item->>'date' between p_from::text and p_to::text
  ),
  coaching as (select count(*) as sessions, max(updated_at) as fresh_at from coaching_rows),
  training_rows as (
    select item, s.updated_at
    from state s cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) item
    where s.state_key='trainingAgenda'
      and item->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and item->>'date' between p_from::text and p_to::text
  ),
  training as (
    select count(*) as sessions,
      count(*) filter (where lower(coalesce(item->>'status','')) in ('completed','done','realisee','réalisée')) as completed,
      count(*) filter (where lower(coalesce(item->>'status','')) in ('planned','planifiee','planifiée')) as planned,
      count(*) filter (where lower(coalesce(item->>'status',''))='not_done') as not_done,
      max(updated_at) as fresh_at from training_rows
  ),
  task_rows as (
    select item, s.updated_at
    from state s cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) item
    where s.state_key='tasks'
  ),
  task_summary as (
    select count(*) filter (where item->>'status' in ('À faire','En cours')) as open_tasks,
      count(*) filter (where item->>'status' in ('À faire','En cours') and item->>'due' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and item->>'due' < p_to::text) as overdue_tasks,
      max(updated_at) as fresh_at from task_rows
  ),
  attendance_lates as (
    select item, s.updated_at
    from state s cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload->'lates')='array' then s.payload->'lates' else '[]'::jsonb end) item
    where s.state_key like 'local:cc_attendance_%'
      and item->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and item->>'date' between p_from::text and p_to::text
  ),
  attendance_absences as (
    select item, s.updated_at
    from state s cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload->'absences')='array' then s.payload->'absences' else '[]'::jsonb end) item
    where s.state_key like 'local:cc_attendance_%'
      and item->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and item->>'date' between p_from::text and p_to::text
  ),
  attendance as (
    select
      (select count(*) from attendance_lates) as late_records,
      (select count(*) from attendance_lates where item->>'justified'='false') as unjustified_records,
      (select count(*) from attendance_lates where item->>'justified'='true') as justified_records,
      (select count(*) from attendance_lates where item->>'justified' is null) as unknown_justification,
      (select count(*) from attendance_absences) as recorded_absences,
      (select max(updated_at) from state where state_key like 'local:cc_attendance_%') as fresh_at
  )
  select jsonb_build_object(
    'period', jsonb_build_object('from',p_from,'to',p_to),
    'lppOpenings', jsonb_build_object('available',kpi.rows>0 and kpi.openings_present=kpi.rows,'value',case when kpi.rows>0 and kpi.openings_present=kpi.rows then kpi.openings end,'rows',kpi.rows,'measuredRows',kpi.openings_present,'freshAt',source_freshness.kpi_at),
    'confirmedSignatures', jsonb_build_object('available',kpi.rows>0 and kpi.signatures_present=kpi.rows,'value',case when kpi.rows>0 and kpi.signatures_present=kpi.rows then kpi.signatures end,'rows',kpi.rows,'measuredRows',kpi.signatures_present,'freshAt',source_freshness.kpi_at),
    'lcaSignatures', jsonb_build_object('available',kpi.rows>0 and kpi.lca_present=kpi.rows,'value',case when kpi.rows>0 and kpi.lca_present=kpi.rows then kpi.lca_signatures end,'rows',kpi.rows,'measuredRows',kpi.lca_present,'freshAt',source_freshness.kpi_at),
    'quality', jsonb_build_object('available',source_freshness.quality_at is not null,'listenRecords',quality.listens,'scoreSample',quality.scored,'averageScore',quality.avg_score,'freshAt',source_freshness.quality_at),
    'coaching', jsonb_build_object('available',source_freshness.coaching_at is not null,'sessionRecords',coaching.sessions,'freshAt',source_freshness.coaching_at),
    'training', jsonb_build_object('available',source_freshness.training_at is not null,'sessionRecords',training.sessions,'completedRecords',training.completed,'plannedRecords',training.planned,'notDoneRecords',training.not_done,'freshAt',source_freshness.training_at),
    'tasks', jsonb_build_object('available',source_freshness.tasks_at is not null,'openRecords',task_summary.open_tasks,'overdueRecordsAsOfPeriodEnd',task_summary.overdue_tasks,'freshAt',source_freshness.tasks_at),
    'attendance', jsonb_build_object('available',source_freshness.attendance_at is not null,'lateRecords',attendance.late_records,'unjustifiedRecords',attendance.unjustified_records,'justifiedRecords',attendance.justified_records,'unknownJustificationRecords',attendance.unknown_justification,'absenceRecords',attendance.recorded_absences,'freshAt',source_freshness.attendance_at,'presenceVerificationAvailable',false,'consecutiveWorkdayDetectionAvailable',false)
  ) into result
  from kpi, quality, coaching, training, task_summary, attendance, source_freshness;

  return result;
end;
$$;

revoke all on function public.crm_dot_state_metrics(date,date) from public, anon, authenticated;
grant execute on function public.crm_dot_state_metrics(date,date) to service_role;

-- Alert creation and recipient binding are atomic and idempotent.
create or replace function public.crm_dot_publish_alert(
  p_actor_id uuid,
  p_dedupe_key text,
  p_source_code text,
  p_title text,
  p_summary text,
  p_period_start date,
  p_period_end date,
  p_metrics jsonb,
  p_suggested_action text,
  p_related_path text,
  p_recipient_ids uuid[]
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_thread_id uuid;
  v_inserted boolean := false;
begin
  if not exists (
    select 1 from public.crm_dot_identities
    where auth_user_id = p_actor_id and enabled = true and revoked_at is null and scopes @> array['alerts.publish']::text[]
  ) then
    raise exception 'dot_identity_not_allowed' using errcode = '42501';
  end if;
  if p_dedupe_key is null or length(p_dedupe_key) not between 8 and 180
    or p_source_code is null or length(p_source_code) not between 2 and 80
    or p_title is null or length(p_title) not between 1 and 180
    or p_summary is null or length(p_summary) not between 1 and 1800
    or p_suggested_action is null or length(p_suggested_action) not between 1 and 800
    or p_metrics is null or jsonb_typeof(p_metrics) <> 'object'
    or (p_period_start is not null and p_period_end is not null and p_period_start > p_period_end)
    or (p_related_path is not null and (length(p_related_path) > 240 or p_related_path not like '/%' or p_related_path like '//%'))
    or coalesce(cardinality(p_recipient_ids),0) not between 1 and 5
    or (select count(distinct recipient_id) from unnest(p_recipient_ids) recipient_id) <> cardinality(p_recipient_ids)
    or exists (
      select 1 from unnest(p_recipient_ids) requested(profile_id)
      left join public.crm_dot_recipients r on r.profile_id = requested.profile_id and r.enabled = true
      where r.profile_id is null
    ) then
    raise exception 'invalid_dot_alert' using errcode = '22023';
  end if;

  insert into public.crm_dot_threads(dedupe_key,source_code,title,summary,period_start,period_end,metrics,suggested_action,related_path,published_by_dot)
  values (p_dedupe_key,p_source_code,p_title,p_summary,p_period_start,p_period_end,p_metrics,p_suggested_action,p_related_path,p_actor_id)
  on conflict (dedupe_key) do nothing
  returning id into v_thread_id;

  if v_thread_id is null then
    select id into v_thread_id from public.crm_dot_threads where dedupe_key = p_dedupe_key;
    return jsonb_build_object('created',false,'threadId',v_thread_id);
  end if;

  v_inserted := true;
  insert into public.crm_dot_thread_recipients(thread_id,profile_id)
  select v_thread_id, requested.profile_id from unnest(p_recipient_ids) requested(profile_id);
  insert into public.crm_dot_audit(actor_auth_user_id,action,thread_id) values (p_actor_id,'thread_published',v_thread_id);
  return jsonb_build_object('created',v_inserted,'threadId',v_thread_id);
end;
$$;

revoke all on function public.crm_dot_publish_alert(uuid,text,text,text,text,date,date,jsonb,text,text,uuid[]) from public, anon, authenticated;
grant execute on function public.crm_dot_publish_alert(uuid,text,text,text,text,date,date,jsonb,text,text,uuid[]) to service_role;


