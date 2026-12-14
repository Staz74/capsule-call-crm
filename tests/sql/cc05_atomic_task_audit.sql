\set ON_ERROR_STOP on
create extension if not exists pgcrypto;
create schema auth;
create role anon;
create role authenticated;
create role service_role;

create function auth.uid() returns uuid
language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create table public.crm_manager_tasks (
  id uuid primary key default gen_random_uuid(),
  task_type text not null,
  title text not null,
  description text not null default '',
  creator_id uuid not null,
  assigned_to_profile_id uuid,
  assigned_to_role text,
  participant_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  due_at date,
  priority text not null default 'normal',
  status text not null default 'todo',
  origin text not null default 'manual',
  employee_id bigint,
  related_entity_type text,
  related_entity_id text,
  source_key text,
  recurrence_root_id uuid,
  quest_id uuid,
  recurrence_rule jsonb,
  checklist jsonb not null default '[]',
  metadata jsonb not null default '{}',
  outcome text not null default '',
  cancelled_reason text not null default '',
  completed_at timestamptz,
  completed_by uuid,
  updated_at timestamptz not null default now(),
  version integer not null default 1
);
create table public.crm_manager_task_events (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.crm_manager_tasks(id),
  actor_id uuid not null,
  event_type text not null,
  body text not null default '',
  payload jsonb not null default '{}',
  created_at timestamptz not null default now()
);

\ir ../../supabase/migrations/20261214122000_cc05_atomic_task_audit.sql

create function public.cc_test_fail_audit_event() returns trigger
language plpgsql
as $$
begin
  if current_setting('cc.test_fail_audit_event', true) = 'on' and new.event_type = 'updated' then
    raise exception 'Injected audit write failure';
  end if;
  return new;
end $$;
create trigger cc_test_fail_audit_event
before insert on public.crm_manager_task_events
for each row execute function public.cc_test_fail_audit_event();

do $test$
declare
  v_task_id uuid;
  actor_id uuid := gen_random_uuid();
  create_request uuid := gen_random_uuid();
  update_request uuid := gen_random_uuid();
  failed_request uuid := gen_random_uuid();
  inserted_count integer;
  event_count integer;
  current_title text;
  failed boolean;
begin
  insert into public.crm_manager_tasks(task_type,title,creator_id,client_request_id)
  values ('operations','fixture task',actor_id,create_request)
  returning id into v_task_id;

  insert into public.crm_manager_tasks(task_type,title,creator_id,client_request_id)
  values ('operations','duplicate fixture',actor_id,create_request)
  on conflict do nothing;
  get diagnostics inserted_count = row_count;
  if inserted_count <> 0 then raise exception 'Duplicate task creation was not idempotent'; end if;

  select count(*) into event_count from public.crm_manager_task_events e
  where e.task_id = v_task_id and e.request_id = create_request and e.event_type = 'created';
  if event_count <> 1 then raise exception 'Creation and audit event were not atomic/idempotent'; end if;

  update public.crm_manager_tasks
  set status='done', version=version+1, audit_request_id=update_request
  where id=v_task_id;
  select count(*) into event_count from public.crm_manager_task_events e
  where e.task_id = v_task_id and e.request_id = update_request and e.event_type = 'completed';
  if event_count <> 1 then raise exception 'Completion event missing or duplicated'; end if;

  failed := false;
  begin
    update public.crm_manager_tasks
    set title='duplicate retry', version=version+1, audit_request_id=update_request
    where id=v_task_id;
  exception when unique_violation then
    failed := true;
  end;
  if not failed then raise exception 'A repeated task mutation was not stopped by its request id'; end if;
  select title into current_title from public.crm_manager_tasks where id=v_task_id;
  if current_title <> 'fixture task' then raise exception 'Repeated task mutation changed state twice'; end if;

  update public.crm_manager_tasks
  set title='stale write', version=version+1, audit_request_id=gen_random_uuid()
  where id=v_task_id and version=1;
  get diagnostics inserted_count = row_count;
  if inserted_count <> 0 then raise exception 'Stale concurrent task write was not rejected'; end if;

  failed := false;
  perform set_config('cc.test_fail_audit_event','on',true);
  begin
    update public.crm_manager_tasks
    set title='must roll back', version=version+1, audit_request_id=failed_request
    where id=v_task_id;
  exception when others then
    failed := true;
  end;
  perform set_config('cc.test_fail_audit_event','off',true);
  if not failed then raise exception 'Injected audit failure did not abort task update'; end if;
  select title into current_title from public.crm_manager_tasks where id=v_task_id;
  if current_title <> 'fixture task' then raise exception 'Task update partially committed without audit event'; end if;
  if exists(select 1 from public.crm_manager_task_events where request_id=failed_request) then
    raise exception 'Failed audit event partially committed';
  end if;

  insert into public.crm_manager_task_events(task_id,actor_id,event_type,payload)
  values (v_task_id,actor_id,'checklist','{"appointment_id":"fixture-1"}')
  on conflict do nothing;
  insert into public.crm_manager_task_events(task_id,actor_id,event_type,payload)
  values (v_task_id,actor_id,'checklist','{"appointment_id":"fixture-1"}')
  on conflict do nothing;
  select count(*) into event_count from public.crm_manager_task_events e
  where e.task_id=v_task_id and e.event_type='checklist' and e.payload->>'appointment_id'='fixture-1';
  if event_count <> 1 then raise exception 'Checklist validation duplicated'; end if;
end
$test$;

select 'cc05_atomic_task_audit_tests_passed' as result;
