-- Phase 3: normalized task manager for manually assigned and collaborative tasks.
-- Existing task arrays and histories are intentionally preserved as the source
-- of truth for the already-operational automatic obligations.

create table if not exists public.crm_manager_tasks (
  id uuid primary key default gen_random_uuid(),
  task_type text not null check (task_type in ('operations','recruitment')),
  title text not null check (length(btrim(title)) between 1 and 200),
  description text not null default '',
  creator_id uuid not null references auth.users(id),
  assigned_to_profile_id uuid references auth.users(id),
  assigned_to_role text,
  participant_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  due_at date,
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  status text not null default 'todo' check (status in ('todo','in_progress','done','cancelled')),
  origin text not null default 'manual',
  employee_id bigint,
  related_entity_type text,
  related_entity_id text,
  source_key text unique,
  recurrence_root_id uuid,
  quest_id uuid,
  recurrence_rule jsonb,
  checklist jsonb not null default '[]'::jsonb check (jsonb_typeof(checklist)='array'),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata)='object'),
  outcome text not null default '',
  cancelled_reason text not null default '',
  completed_at timestamptz,
  completed_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  version integer not null default 1 check (version > 0)
);

create index if not exists crm_manager_tasks_due_status_idx on public.crm_manager_tasks (due_at, status);
create index if not exists crm_manager_tasks_creator_idx on public.crm_manager_tasks (creator_id, created_at desc);
create index if not exists crm_manager_tasks_assignee_idx on public.crm_manager_tasks (assigned_to_profile_id, status, due_at);
create index if not exists crm_manager_tasks_origin_idx on public.crm_manager_tasks (origin, related_entity_type, related_entity_id);
create unique index if not exists crm_manager_tasks_recurrence_day_idx on public.crm_manager_tasks (recurrence_root_id,due_at) where recurrence_root_id is not null;

create table if not exists public.crm_manager_task_events (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.crm_manager_tasks(id) on delete cascade,
  actor_id uuid not null references auth.users(id),
  event_type text not null check (event_type in ('comment','created','assigned','transferred','status','due_date','priority','completed','reopened','cancelled','checklist','attachment')),
  body text not null default '',
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload)='object'),
  created_at timestamptz not null default now()
);
create index if not exists crm_manager_task_events_task_idx on public.crm_manager_task_events (task_id, created_at desc);

do $$
declare table_name text;
begin
  if exists (select 1 from pg_publication where pubname='supabase_realtime') then
    foreach table_name in array array['crm_manager_tasks','crm_brokerlink_appointments','crm_brokerlink_appointment_sync'] loop
      if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=table_name) then
        execute format('alter publication supabase_realtime add table public.%I',table_name);
      end if;
    end loop;
  end if;
end;
$$;

create or replace function public.crm_manager_task_can_read(p_task_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.crm_manager_tasks t
    join public.crm_profiles p on p.id=(select auth.uid()) and p.is_active
      and p.role=((select auth.jwt())->'app_metadata'->>'role')
    where t.id=p_task_id and (
      p.role in ('admin','directeur_operationnel','imperator')
      or (t.task_type='operations' and p.role in ('chef_plateau','responsable_formation')
        and ((t.creator_id=p.id or t.assigned_to_profile_id=p.id or p.id=any(t.participant_ids))
          or t.assigned_to_role in ('chef_plateau','responsable_formation')))
      or (t.task_type='recruitment' and p.role='rh'
        and (t.creator_id=p.id or t.assigned_to_profile_id=p.id or p.id=any(t.participant_ids)))
    )
  );
$$;

create or replace function public.crm_manager_task_can_write(p_task_id uuid, p_task_type text default null)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.crm_profiles p
    where p.id=(select auth.uid()) and p.is_active
      and p.role=((select auth.jwt())->'app_metadata'->>'role')
      and (
        p.role in ('admin','directeur_operationnel','imperator')
        or (p.role in ('chef_plateau','responsable_formation') and coalesce(p_task_type, (select t.task_type from public.crm_manager_tasks t where t.id=p_task_id))='operations')
        or (p.role='rh' and coalesce(p_task_type, (select t.task_type from public.crm_manager_tasks t where t.id=p_task_id))='recruitment')
      )
  );
$$;

create or replace function public.crm_manager_task_assignment_ok(
  p_task_type text, p_assignee_id uuid, p_assignee_role text, p_participants uuid[]
) returns boolean language sql stable security definer set search_path = '' as $$
  select
    case when p_task_type='operations' then
      (p_assignee_role is null or p_assignee_role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation'))
      and (p_assignee_id is null or exists(select 1 from public.crm_profiles p where p.id=p_assignee_id and p.is_active and p.role=p_assignee_role and p.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation')))
      and not exists(select 1 from unnest(coalesce(p_participants,'{}'::uuid[])) as participants(participant_id) left join public.crm_profiles p on p.id=participants.participant_id and p.is_active where p.id is null or p.role not in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation'))
    when p_task_type='recruitment' then
      (p_assignee_role is null or p_assignee_role in ('rh','admin','directeur_operationnel','imperator'))
      and (p_assignee_id is null or exists(select 1 from public.crm_profiles p where p.id=p_assignee_id and p.is_active and p.role=p_assignee_role and p.role in ('rh','admin','directeur_operationnel','imperator')))
      and not exists(select 1 from unnest(coalesce(p_participants,'{}'::uuid[])) as participants(participant_id) left join public.crm_profiles p on p.id=participants.participant_id and p.is_active where p.id is null or p.role not in ('admin','directeur_operationnel','imperator','rh'))
    else false end;
$$;

create or replace function public.crm_manager_task_stamp()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status='done' and new.origin='Brokerlink'
    and new.related_entity_type in ('brokerlink_appointment_group','brokerlink_suspect_group') then
    if coalesce(jsonb_typeof(new.metadata->'appointmentIds'),'null') <> 'array'
      or jsonb_array_length(coalesce(new.metadata->'appointmentIds','[]'::jsonb)) = 0
      or (select count(distinct e.payload->>'appointment_id')
          from public.crm_manager_task_events e
          where e.task_id=new.id and e.event_type='checklist'
            and e.payload->>'appointment_id' = any (
              array(select jsonb_array_elements_text(coalesce(new.metadata->'appointmentIds','[]'::jsonb)))
            )) < jsonb_array_length(coalesce(new.metadata->'appointmentIds','[]'::jsonb)) then
      raise exception 'A Brokerlink review task can only be completed after every listed appointment has been checked';
    end if;
  end if;
  new.updated_at := now();
  if tg_op='UPDATE' then new.version := old.version + 1; end if;
  return new;
end;
$$;
drop trigger if exists crm_manager_task_stamp on public.crm_manager_tasks;
create trigger crm_manager_task_stamp before insert or update on public.crm_manager_tasks
for each row execute function public.crm_manager_task_stamp();

alter table public.crm_manager_tasks enable row level security;
alter table public.crm_manager_task_events enable row level security;
revoke all on public.crm_manager_tasks, public.crm_manager_task_events from public, anon, authenticated;
grant select, insert, update on public.crm_manager_tasks to authenticated;
grant select, insert on public.crm_manager_task_events to authenticated;

drop policy if exists crm_manager_tasks_select on public.crm_manager_tasks;
create policy crm_manager_tasks_select on public.crm_manager_tasks for select to authenticated
using (public.crm_manager_task_can_read(id));
drop policy if exists crm_manager_tasks_insert on public.crm_manager_tasks;
create policy crm_manager_tasks_insert on public.crm_manager_tasks for insert to authenticated
with check (
  creator_id=(select auth.uid())
  and public.crm_manager_task_can_write(id,task_type)
  and public.crm_manager_task_assignment_ok(task_type,assigned_to_profile_id,assigned_to_role,participant_ids)
);
drop policy if exists crm_manager_tasks_update on public.crm_manager_tasks;
create policy crm_manager_tasks_update on public.crm_manager_tasks for update to authenticated
using (public.crm_manager_task_can_read(id) and public.crm_manager_task_can_write(id,task_type))
with check (public.crm_manager_task_can_read(id) and public.crm_manager_task_can_write(id,task_type)
  and public.crm_manager_task_assignment_ok(task_type,assigned_to_profile_id,assigned_to_role,participant_ids));

drop policy if exists crm_manager_task_events_select on public.crm_manager_task_events;
create policy crm_manager_task_events_select on public.crm_manager_task_events for select to authenticated
using (public.crm_manager_task_can_read(task_id));
drop policy if exists crm_manager_task_events_insert on public.crm_manager_task_events;
create policy crm_manager_task_events_insert on public.crm_manager_task_events for insert to authenticated
with check (actor_id=(select auth.uid()) and public.crm_manager_task_can_read(task_id)
  and public.crm_manager_task_can_write(task_id,null));

revoke all on function public.crm_manager_task_can_read(uuid) from public, anon;
revoke all on function public.crm_manager_task_can_write(uuid,text) from public, anon;
revoke all on function public.crm_manager_task_stamp() from public, anon, authenticated;
grant execute on function public.crm_manager_task_can_read(uuid) to authenticated;
grant execute on function public.crm_manager_task_can_write(uuid,text) to authenticated;
revoke all on function public.crm_manager_task_assignment_ok(text,uuid,text,uuid[]) from public, anon;
grant execute on function public.crm_manager_task_assignment_ok(text,uuid,text,uuid[]) to authenticated;

create or replace function public.crm_manager_task_assignees(p_task_type text)
returns table(profile_id uuid, display_name text, role text)
language sql stable security definer set search_path = '' as $$
  select p.id, coalesce(nullif(p.display_name,''),p.username), p.role
  from public.crm_profiles actor
  join public.crm_profiles p on p.is_active
  where actor.id=(select auth.uid()) and actor.is_active
    and actor.role=((select auth.jwt())->'app_metadata'->>'role')
    and p.role <> 'caller'
    and (
      (actor.role in ('admin','directeur_operationnel','imperator') and p.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation'))
      or (p_task_type='operations' and actor.role in ('chef_plateau','responsable_formation') and p.role in ('chef_plateau','responsable_formation'))
      or (p_task_type='recruitment' and actor.role='rh' and p.id=actor.id)
      or (p_task_type='recruitment' and actor.role in ('admin','directeur_operationnel','imperator') and p.role in ('admin','directeur_operationnel','imperator','rh'))
    )
  order by coalesce(nullif(p.display_name,''),p.username);
$$;
revoke all on function public.crm_manager_task_assignees(text) from public, anon;
grant execute on function public.crm_manager_task_assignees(text) to authenticated;

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('crm-task-files','crm-task-files',false,52428800,
  array['audio/mpeg','audio/mp4','audio/wav','audio/x-wav','audio/ogg','audio/webm','application/pdf','image/jpeg','image/png','text/plain','application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do update set public=false, file_size_limit=excluded.file_size_limit, allowed_mime_types=excluded.allowed_mime_types;

drop policy if exists crm_task_files_select on storage.objects;
create policy crm_task_files_select on storage.objects for select to authenticated
using (bucket_id='crm-task-files' and public.crm_manager_task_can_read(((storage.foldername(name))[1])::uuid));
drop policy if exists crm_task_files_insert on storage.objects;
create policy crm_task_files_insert on storage.objects for insert to authenticated
with check (bucket_id='crm-task-files'
  and public.crm_manager_task_can_read(((storage.foldername(name))[1])::uuid)
  and public.crm_manager_task_can_write(((storage.foldername(name))[1])::uuid,null));
drop policy if exists crm_task_files_delete on storage.objects;
create policy crm_task_files_delete on storage.objects for delete to authenticated
using (bucket_id='crm-task-files'
  and public.crm_manager_task_can_read(((storage.foldername(name))[1])::uuid)
  and public.crm_manager_task_can_write(((storage.foldername(name))[1])::uuid,null));

-- Recruiter access is scoped to the new task table only. The RH role never gets
-- read access to the legacy all-team JSON task arrays.
-- Keep the existing Phase 1 role helpers intact. RH gets access to the shared
-- task screen, but legacy JSON task arrays stay hidden behind a restrictive RLS
-- policy; only recruitment-scoped rows in crm_manager_tasks are visible to RH.
drop policy if exists crm_state_restrict_rh_task_arrays on public.crm_state;
create policy crm_state_restrict_rh_task_arrays on public.crm_state as restrictive
for all to authenticated
using (
  ((select auth.jwt())->'app_metadata'->>'role') <> 'rh'
  or state_key not in ('tasks','taskHistory')
)
with check (
  ((select auth.jwt())->'app_metadata'->>'role') <> 'rh'
  or state_key not in ('tasks','taskHistory')
);

drop policy if exists crm_state_restrict_rh_quality_payloads on public.crm_state;
create policy crm_state_restrict_rh_quality_payloads on public.crm_state as restrictive
for all to authenticated
using (
  ((select auth.jwt())->'app_metadata'->>'role') <> 'rh'
  or state_key not in ('qualityHistory','coachingHistory','appointmentReviewHistory','kpiRows')
)
with check (
  ((select auth.jwt())->'app_metadata'->>'role') <> 'rh'
  or state_key not in ('qualityHistory','coachingHistory','appointmentReviewHistory','kpiRows')
);

-- The Phase 2 appointment table is not part of Sahra's recruitment task scope.
drop policy if exists crm_brokerlink_appointments_restrict_rh on public.crm_brokerlink_appointments;
create policy crm_brokerlink_appointments_restrict_rh on public.crm_brokerlink_appointments as restrictive
for select to authenticated
using (((select auth.jwt())->'app_metadata'->>'role') <> 'rh');

update public.crm_state
set payload = jsonb_set(
  coalesce(payload,'{}'::jsonb),
  '{moduleAccess,rh}',
  coalesce(payload #> '{moduleAccess,rh}', '[]'::jsonb) || '"tasks"'::jsonb,
  true
), updated_at=now()
where state_key='appPermissions'
  and jsonb_typeof(coalesce(payload #> '{moduleAccess,rh}','[]'::jsonb))='array'
  and not coalesce(payload #> '{moduleAccess,rh}','[]'::jsonb) @> '["tasks"]'::jsonb;
