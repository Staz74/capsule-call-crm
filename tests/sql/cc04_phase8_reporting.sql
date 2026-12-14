\set ON_ERROR_STOP on
begin;
create extension if not exists pgcrypto;

create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
create or replace function auth.uid() returns uuid
language sql stable
as $$ select nullif(coalesce(current_setting('request.jwt.claims',true)::jsonb->>'sub',current_setting('request.jwt.claim.sub',true)),'')::uuid $$;
create or replace function auth.jwt() returns jsonb
language sql stable
as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;

create table public.crm_state (
  state_key text primary key,
  payload jsonb not null default '{}'::jsonb
);
insert into public.crm_state(state_key,payload) values('appPermissions','{}'::jsonb)
on conflict(state_key) do nothing;

create table public.crm_profiles (
  id uuid primary key references auth.users(id),
  role text not null,
  is_active boolean not null default true,
  display_name text not null default '',
  username text not null default ''
);
create table public.crm_quests (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'open',
  result text not null default '',
  due_at date
);
create or replace function public.crm_role_has_module(p_role text,p_module text)
returns boolean language sql stable
as $$ select true $$;

alter table public.crm_manager_tasks
  add constraint crm_manager_tasks_test_source_key_unique unique(source_key);

\ir ../../supabase/migrations/20261213120000_phase8_meetings_reporting.sql

create temp table cc04_test_ctx (
  admin_id uuid,
  chef_id uuid,
  formation_id uuid,
  rh_id uuid,
  meeting_id uuid,
  cancelled_meeting_id uuid,
  prep_count integer,
  first_init integer,
  second_init integer,
  shared_visible integer,
  submitted_count integer,
  completed_events integer,
  created_events integer,
  commitment_id uuid,
  immutable_guard_caught boolean default false,
  cancelled_count integer,
  cancelled_events integer
) on commit drop;

insert into pg_temp.cc04_test_ctx(admin_id,chef_id,formation_id,rh_id)
values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid());
insert into auth.users(id) select admin_id from pg_temp.cc04_test_ctx
union all select chef_id from pg_temp.cc04_test_ctx
union all select formation_id from pg_temp.cc04_test_ctx
union all select rh_id from pg_temp.cc04_test_ctx;
insert into public.crm_profiles(id,role,is_active,display_name,username)
select admin_id,'admin',true,'Test direction','test-admin' from pg_temp.cc04_test_ctx
union all select chef_id,'chef_plateau',true,'Test chef','test-chef' from pg_temp.cc04_test_ctx
union all select formation_id,'responsable_formation',true,'Test formation','test-formation' from pg_temp.cc04_test_ctx
union all select rh_id,'rh',true,'Test RH','test-rh' from pg_temp.cc04_test_ctx;
grant select,update on pg_temp.cc04_test_ctx to authenticated;
-- Match the existing profile read grant required by Phase 8 RLS predicates.
grant select on public.crm_profiles, public.crm_manager_tasks, public.crm_manager_task_events to authenticated;

select set_config('request.jwt.claims',
  jsonb_build_object('sub',admin_id::text,'role','authenticated','app_metadata',jsonb_build_object('role','admin'))::text,true)
from pg_temp.cc04_test_ctx;
set local role authenticated;

with inserted as (
  insert into public.crm_phase8_meetings(
    series_key,occurrence_no,scheduled_at,time_zone,status,attendance,kpi_snapshot,minutes,agenda_event_id,created_by,updated_by
  )
  select gen_random_uuid(),1,now()+interval '6 days','Europe/Zurich','scheduled','{}','{}','{}',
    'cc04-test-main-'||gen_random_uuid()::text,admin_id,admin_id
  from pg_temp.cc04_test_ctx
  returning id
)
update pg_temp.cc04_test_ctx set meeting_id=(select id from inserted);

update pg_temp.cc04_test_ctx set first_init=public.crm_phase8_initialize_preparations(meeting_id);
update pg_temp.cc04_test_ctx set second_init=public.crm_phase8_initialize_preparations(meeting_id);
update pg_temp.cc04_test_ctx set
  prep_count=(select count(*) from public.crm_phase8_preparations p where p.meeting_id=cc04_test_ctx.meeting_id),
  created_events=(select count(*) from public.crm_manager_task_events e join public.crm_manager_tasks t on t.id=e.task_id
    where t.related_entity_type='meeting_preparation' and t.related_entity_id=cc04_test_ctx.meeting_id::text and e.event_type='created');

select set_config('request.jwt.claims',
  jsonb_build_object('sub',formation_id::text,'role','authenticated','app_metadata',jsonb_build_object('role','responsable_formation'))::text,true)
from pg_temp.cc04_test_ctx;

update pg_temp.cc04_test_ctx set shared_visible=(
  select count(*) from public.crm_phase8_preparations p where p.meeting_id=cc04_test_ctx.meeting_id
);
update public.crm_phase8_preparations p
set status='submitted',answers='{"fixture":"isolated"}'::jsonb,submitted_at=now()
from pg_temp.cc04_test_ctx c
where p.meeting_id=c.meeting_id and p.author_profile_id=c.formation_id;
update pg_temp.cc04_test_ctx set submitted_count=(
  select count(*) from public.crm_phase8_preparations p
  where p.meeting_id=cc04_test_ctx.meeting_id and p.author_profile_id=cc04_test_ctx.formation_id and p.status='submitted'
);

select set_config('request.jwt.claims',
  jsonb_build_object('sub',admin_id::text,'role','authenticated','app_metadata',jsonb_build_object('role','admin'))::text,true)
from pg_temp.cc04_test_ctx;

update pg_temp.cc04_test_ctx set completed_events=(
  select count(*) from public.crm_manager_task_events e
  join public.crm_phase8_preparations p on p.task_id=e.task_id
  where p.meeting_id=cc04_test_ctx.meeting_id and p.author_profile_id=cc04_test_ctx.formation_id and e.event_type='completed'
);

insert into public.crm_phase8_commitments(
  meeting_id,decision_snapshot,owner_profile_id,owner_name_snapshot,due_on,action_kind,source_key,
  status_at_decision,result_at_decision,created_by
)
select meeting_id,'CC04 isolated decision',formation_id,'Test formation',current_date+7,'none',
  'cc04-test:'||meeting_id::text,'open','',admin_id
from pg_temp.cc04_test_ctx
returning id;

update pg_temp.cc04_test_ctx set commitment_id=(
  select id from public.crm_phase8_commitments where source_key='cc04-test:'||meeting_id::text
);

update public.crm_phase8_meetings
set status='completed',attendance='{"fixture":true}'::jsonb,
    minutes='{"issues":"fixture","proposals":"fixture"}'::jsonb,updated_by=(select admin_id from pg_temp.cc04_test_ctx)
where id=(select meeting_id from pg_temp.cc04_test_ctx);

do $test$
declare caught boolean:=false; meeting uuid; actor uuid;
begin
  select meeting_id,admin_id into meeting,actor from pg_temp.cc04_test_ctx;
  begin
    update public.crm_phase8_meetings set minutes='{"changed":true}'::jsonb,updated_by=actor where id=meeting;
  exception when others then caught:=true;
  end;
  if not caught then raise exception 'Completed meeting report was mutable'; end if;
  update pg_temp.cc04_test_ctx set immutable_guard_caught=caught;
end
$test$;

with inserted as (
  insert into public.crm_phase8_meetings(
    series_key,occurrence_no,scheduled_at,time_zone,status,attendance,kpi_snapshot,minutes,agenda_event_id,created_by,updated_by
  )
  select gen_random_uuid(),1,now()+interval '8 days','Europe/Zurich','scheduled','{}','{}','{}',
    'cc04-test-cancel-'||gen_random_uuid()::text,admin_id,admin_id
  from pg_temp.cc04_test_ctx
  returning id
)
update pg_temp.cc04_test_ctx set cancelled_meeting_id=(select id from inserted);
update pg_temp.cc04_test_ctx set first_init=first_init+public.crm_phase8_initialize_preparations(cancelled_meeting_id);
update public.crm_phase8_meetings set status='cancelled',updated_by=(select admin_id from pg_temp.cc04_test_ctx)
where id=(select cancelled_meeting_id from pg_temp.cc04_test_ctx);
update pg_temp.cc04_test_ctx set
  cancelled_count=(select count(*) from public.crm_manager_tasks t where t.related_entity_type='meeting_preparation' and t.related_entity_id=cancelled_meeting_id::text and t.status='cancelled'),
  cancelled_events=(select count(*) from public.crm_manager_task_events e join public.crm_manager_tasks t on t.id=e.task_id
    where t.related_entity_type='meeting_preparation' and t.related_entity_id=cancelled_meeting_id::text and e.event_type='cancelled');

select prep_count,first_init,second_init,created_events,shared_visible,submitted_count,completed_events,commitment_id is not null as has_commitment,immutable_guard_caught,cancelled_count,cancelled_events from pg_temp.cc04_test_ctx;

do $test$
declare ok boolean;
begin
  select admin_id is not null and chef_id is not null and formation_id is not null and rh_id is not null
    and meeting_id is not null
    and prep_count=4 and first_init=4 and second_init=0
    and created_events=4 and shared_visible=2 and submitted_count=1 and completed_events=1
    and commitment_id is not null and immutable_guard_caught
    and cancelled_count=4 and cancelled_events=4
  into ok from pg_temp.cc04_test_ctx;
  if not ok then raise exception 'Phase 8 isolated lifecycle invariant failed'; end if;
end
$test$;

select 'cc04_phase8_isolated_lifecycle_tests_passed' as result;

rollback;
