-- Keep the shared module configuration aligned with the reports access required by Phase 8.
-- Preserve every existing role permission; grant only the reports module to RH and Formation/Qualité.
update public.crm_state
set payload = jsonb_set(
  coalesce(payload, '{}'::jsonb),
  '{moduleAccess}',
  coalesce(payload->'moduleAccess', '{}'::jsonb) || jsonb_build_object(
    'rh', case
      when jsonb_typeof(payload #> '{moduleAccess,rh}')='array' then
        case when (payload #> '{moduleAccess,rh}') ? 'reports'
          then payload #> '{moduleAccess,rh}'
          else (payload #> '{moduleAccess,rh}') || '["reports"]'::jsonb end
      else '["candidates","recruitment","contracts","formationAgenda","tasks","quests","reports"]'::jsonb
    end,
    'responsable_formation', case
      when jsonb_typeof(payload #> '{moduleAccess,responsable_formation}')='array' then
        case when (payload #> '{moduleAccess,responsable_formation}') ? 'reports'
          then payload #> '{moduleAccess,responsable_formation}'
          else (payload #> '{moduleAccess,responsable_formation}') || '["reports"]'::jsonb end
      else '["dashboard","employees","profile","onboarding","performance","quality","tasks","formationAgenda","quests","reports"]'::jsonb
    end
  ),
  true
)
where state_key='appPermissions';

create table if not exists public.crm_phase8_meetings (
  id uuid primary key default gen_random_uuid(),
  series_key uuid not null,
  occurrence_no integer not null check (occurrence_no > 0),
  scheduled_at timestamptz not null,
  time_zone text not null default 'Europe/Zurich',
  status text not null default 'scheduled' check (status in ('scheduled','rescheduled','cancelled','completed')),
  attendance jsonb not null default '{}'::jsonb check (jsonb_typeof(attendance)='object'),
  kpi_snapshot jsonb not null default '{}'::jsonb check (jsonb_typeof(kpi_snapshot)='object'),
  minutes jsonb not null default '{}'::jsonb check (jsonb_typeof(minutes)='object'),
  agenda_event_id text not null unique,
  created_by uuid not null references auth.users(id),
  updated_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (series_key, occurrence_no)
);
create index if not exists crm_phase8_meetings_scheduled_idx on public.crm_phase8_meetings (scheduled_at desc);

create table if not exists public.crm_phase8_preparations (
  id uuid primary key default gen_random_uuid(),
  meeting_id uuid not null references public.crm_phase8_meetings(id) on delete restrict,
  author_profile_id uuid not null references public.crm_profiles(id) on delete restrict,
  author_role text not null check (author_role in ('chef_plateau','responsable_formation','rh')),
  due_at timestamptz not null,
  status text not null default 'expected' check (status in ('expected','in_progress','submitted')),
  answers jsonb not null default '{}'::jsonb check (jsonb_typeof(answers)='object'),
  kpi_snapshot jsonb not null default '{}'::jsonb check (jsonb_typeof(kpi_snapshot)='object'),
  task_id uuid references public.crm_manager_tasks(id) on delete set null,
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (meeting_id, author_profile_id)
);
create index if not exists crm_phase8_preparations_meeting_idx on public.crm_phase8_preparations (meeting_id, due_at);
create index if not exists crm_phase8_preparations_owner_idx on public.crm_phase8_preparations (author_profile_id, due_at desc);

create table if not exists public.crm_phase8_commitments (
  id uuid primary key default gen_random_uuid(),
  meeting_id uuid not null references public.crm_phase8_meetings(id) on delete restrict,
  decision_snapshot text not null check (length(trim(decision_snapshot)) between 1 and 2000),
  owner_profile_id uuid references public.crm_profiles(id) on delete set null,
  owner_name_snapshot text not null default '',
  due_on date,
  action_kind text not null default 'none' check (action_kind in ('none','task','quest')),
  source_key text not null unique,
  linked_task_id uuid references public.crm_manager_tasks(id) on delete set null,
  linked_quest_id uuid references public.crm_quests(id) on delete set null,
  status_at_decision text not null default 'open',
  result_at_decision text not null default '',
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((action_kind <> 'task' or linked_task_id is not null) and (action_kind <> 'quest' or linked_quest_id is not null))
);
create index if not exists crm_phase8_commitments_meeting_idx on public.crm_phase8_commitments (meeting_id, created_at);
create index if not exists crm_phase8_commitments_owner_idx on public.crm_phase8_commitments (owner_profile_id, due_on);

do $$
declare table_name text;
begin
  if exists (select 1 from pg_publication where pubname='supabase_realtime') then
    foreach table_name in array array['crm_phase8_meetings','crm_phase8_preparations','crm_phase8_commitments'] loop
      if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=table_name) then
        execute format('alter publication supabase_realtime add table public.%I',table_name);
      end if;
    end loop;
  end if;
end;
$$;

alter table public.crm_phase8_meetings enable row level security;
alter table public.crm_phase8_preparations enable row level security;
alter table public.crm_phase8_commitments enable row level security;

drop policy if exists crm_phase8_meetings_read on public.crm_phase8_meetings;
create policy crm_phase8_meetings_read on public.crm_phase8_meetings for select to authenticated using (
  exists (select 1 from public.crm_profiles p where p.id=(select auth.uid()) and p.is_active
    and p.role=((select auth.jwt())->'app_metadata'->>'role')
    and p.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation','rh'))
);
drop policy if exists crm_phase8_meetings_insert on public.crm_phase8_meetings;
create policy crm_phase8_meetings_insert on public.crm_phase8_meetings for insert to authenticated with check (
  created_by=(select auth.uid()) and updated_by=(select auth.uid())
  and exists (select 1 from public.crm_profiles p where p.id=(select auth.uid()) and p.is_active
    and p.role=((select auth.jwt())->'app_metadata'->>'role')
    and p.role in ('admin','directeur_operationnel','imperator'))
);
drop policy if exists crm_phase8_meetings_update on public.crm_phase8_meetings;
create policy crm_phase8_meetings_update on public.crm_phase8_meetings for update to authenticated using (
  exists (select 1 from public.crm_profiles p where p.id=(select auth.uid()) and p.is_active
    and p.role=((select auth.jwt())->'app_metadata'->>'role')
    and p.role in ('admin','directeur_operationnel','imperator'))
) with check (updated_by=(select auth.uid()) and exists (
  select 1 from public.crm_profiles p where p.id=(select auth.uid()) and p.is_active
    and p.role=((select auth.jwt())->'app_metadata'->>'role')
    and p.role in ('admin','directeur_operationnel','imperator'))
);

drop policy if exists crm_phase8_preparations_read on public.crm_phase8_preparations;
create policy crm_phase8_preparations_read on public.crm_phase8_preparations for select to authenticated using (
  exists (select 1 from public.crm_profiles self where self.id=(select auth.uid()) and self.is_active
    and self.role=((select auth.jwt())->'app_metadata'->>'role') and (
      self.role in ('admin','directeur_operationnel','imperator')
      or author_profile_id=self.id
      or (self.role in ('chef_plateau','responsable_formation') and author_role in ('chef_plateau','responsable_formation'))
    ))
);
drop policy if exists crm_phase8_preparations_insert on public.crm_phase8_preparations;
create policy crm_phase8_preparations_insert on public.crm_phase8_preparations for insert to authenticated with check (
  author_profile_id=(select auth.uid()) and author_role=((select auth.jwt())->'app_metadata'->>'role')
  and exists (select 1 from public.crm_profiles self where self.id=(select auth.uid()) and self.is_active
    and self.role=author_role and self.role in ('chef_plateau','responsable_formation','rh'))
);
drop policy if exists crm_phase8_preparations_update on public.crm_phase8_preparations;
create policy crm_phase8_preparations_update on public.crm_phase8_preparations for update to authenticated using (
  author_profile_id=(select auth.uid()) and author_role=((select auth.jwt())->'app_metadata'->>'role')
  and exists (select 1 from public.crm_profiles self where self.id=(select auth.uid()) and self.is_active
    and self.role=author_role and self.role in ('chef_plateau','responsable_formation','rh'))
  and exists (select 1 from public.crm_phase8_meetings m where m.id=meeting_id and m.scheduled_at>now() and m.status not in ('cancelled','completed'))
) with check (author_profile_id=(select auth.uid()) and author_role=((select auth.jwt())->'app_metadata'->>'role')
  and exists (select 1 from public.crm_phase8_meetings m where m.id=meeting_id and m.scheduled_at>now() and m.status not in ('cancelled','completed')));

drop policy if exists crm_phase8_commitments_read on public.crm_phase8_commitments;
create policy crm_phase8_commitments_read on public.crm_phase8_commitments for select to authenticated using (
  exists (select 1 from public.crm_profiles p where p.id=(select auth.uid()) and p.is_active
    and p.role=((select auth.jwt())->'app_metadata'->>'role')
    and p.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation','rh'))
);
drop policy if exists crm_phase8_commitments_insert on public.crm_phase8_commitments;
create policy crm_phase8_commitments_insert on public.crm_phase8_commitments for insert to authenticated with check (
  created_by=(select auth.uid()) and exists (select 1 from public.crm_profiles p where p.id=(select auth.uid()) and p.is_active
    and p.role=((select auth.jwt())->'app_metadata'->>'role') and p.role in ('admin','directeur_operationnel','imperator'))
);
drop policy if exists crm_phase8_commitments_update on public.crm_phase8_commitments;

revoke all on public.crm_phase8_meetings, public.crm_phase8_preparations, public.crm_phase8_commitments from anon, public;
grant select, insert, update on public.crm_phase8_meetings to authenticated;
grant select, insert, update on public.crm_phase8_preparations to authenticated;
grant select, insert on public.crm_phase8_commitments to authenticated;

create or replace function public.crm_phase8_initialize_preparations(p_meeting_id uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare actor uuid := (select auth.uid()); actor_role text := (select auth.jwt()->'app_metadata'->>'role');
  meeting_row public.crm_phase8_meetings%rowtype; person record; preparation_id uuid; linked_task_id uuid; inserted_count integer := 0;
begin
  if actor is null or actor_role not in ('admin','directeur_operationnel','imperator')
    or not exists(select 1 from public.crm_profiles p where p.id=actor and p.is_active and p.role=actor_role) then
    raise exception 'Not authorized to prepare a meeting';
  end if;
  select * into meeting_row from public.crm_phase8_meetings where id=p_meeting_id;
  if not found then raise exception 'Meeting not found'; end if;
  if meeting_row.scheduled_at<=now() or meeting_row.status in ('cancelled','completed') then
    raise exception 'Preparations can only be initialized for an upcoming meeting';
  end if;
  for person in select p.id,p.role,coalesce(nullif(p.display_name,''),p.username) as display_name
    from public.crm_profiles p where p.is_active and p.role in ('chef_plateau','responsable_formation','rh')
  loop
    insert into public.crm_phase8_preparations(meeting_id,author_profile_id,author_role,due_at)
    values(p_meeting_id,person.id,person.role,meeting_row.scheduled_at-interval '24 hours')
    on conflict(meeting_id,author_profile_id) do update set due_at=excluded.due_at
      where public.crm_phase8_preparations.due_at is distinct from excluded.due_at;
    select p.id,p.task_id into preparation_id,linked_task_id from public.crm_phase8_preparations p
      where p.meeting_id=p_meeting_id and p.author_profile_id=person.id;
    linked_task_id:=null;
    insert into public.crm_manager_tasks(task_type,title,description,creator_id,assigned_to_profile_id,assigned_to_role,
      participant_ids,due_at,priority,status,origin,related_entity_type,related_entity_id,source_key,metadata)
    values(case when person.role='rh' then 'recruitment' else 'operations' end,
      'Préparer la réunion hebdomadaire',
      'Prépare les sept points de ton intervention dans Rapports & réunions. Les indicateurs disponibles sont préremplis à partir des modules existants.',
      actor,person.id,person.role,'{}'::uuid[],(meeting_row.scheduled_at at time zone meeting_row.time_zone)::date - 1,'normal','todo',
      'Réunion hebdomadaire','meeting_preparation',p_meeting_id::text,'phase8-prep:'||preparation_id::text,
      jsonb_build_object('meetingId',p_meeting_id,'preparationId',preparation_id))
    on conflict(source_key) do nothing returning id into linked_task_id;
    if linked_task_id is null then
      select t.id into linked_task_id from public.crm_manager_tasks t where t.source_key='phase8-prep:'||preparation_id::text;
    else
      insert into public.crm_manager_task_events(task_id,actor_id,event_type,body)
      values(linked_task_id,actor,'created','Préparation personnelle liée à la réunion hebdomadaire.') on conflict do nothing;
      inserted_count:=inserted_count+1;
    end if;
    update public.crm_manager_tasks t set due_at=(meeting_row.scheduled_at at time zone meeting_row.time_zone)::date - 1
      where t.id=linked_task_id and t.status in ('todo','in_progress')
        and t.due_at is distinct from (meeting_row.scheduled_at at time zone meeting_row.time_zone)::date - 1;
    update public.crm_phase8_preparations set task_id=coalesce(public.crm_phase8_preparations.task_id,linked_task_id),
      due_at=meeting_row.scheduled_at-interval '24 hours'
      where id=preparation_id and (task_id is null or due_at is distinct from meeting_row.scheduled_at-interval '24 hours');
  end loop;
  return inserted_count;
end;
$$;
revoke all on function public.crm_phase8_initialize_preparations(uuid) from public, anon;
grant execute on function public.crm_phase8_initialize_preparations(uuid) to authenticated;

create or replace function public.crm_phase8_participants()
returns table(profile_id uuid, display_name text, role text)
language sql stable security definer set search_path = '' as $$
  select p.id,coalesce(nullif(p.display_name,''),p.username),p.role
  from public.crm_profiles actor join public.crm_profiles p on p.is_active
  where actor.id=(select auth.uid()) and actor.is_active
    and actor.role=((select auth.jwt())->'app_metadata'->>'role')
    and actor.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation','rh')
    and p.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation','rh')
  order by p.role,coalesce(nullif(p.display_name,''),p.username);
$$;
revoke all on function public.crm_phase8_participants() from public, anon;
grant execute on function public.crm_phase8_participants() to authenticated;

create or replace function public.crm_phase8_sync_meeting_changes()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.scheduled_at is distinct from old.scheduled_at then
    update public.crm_phase8_preparations set due_at=(new.scheduled_at at time zone new.time_zone)::date - 1,updated_at=now()
      where meeting_id=new.id;
    update public.crm_manager_tasks t set due_at=(new.scheduled_at at time zone new.time_zone)::date - 1
      from public.crm_phase8_preparations p
      where p.meeting_id=new.id and p.task_id=t.id and t.status in ('todo','in_progress');
  end if;
  if new.status='cancelled' and old.status<>'cancelled' then
    update public.crm_manager_tasks t set status='cancelled',cancelled_reason='Séance annulée; préparation conservée dans l’historique.'
      from public.crm_phase8_preparations p
      where p.meeting_id=new.id and p.task_id=t.id and t.status in ('todo','in_progress');
    insert into public.crm_manager_task_events(task_id,actor_id,event_type,body)
    select p.task_id,new.updated_by,'cancelled','Réunion hebdomadaire annulée; la trace de préparation est conservée.'
    from public.crm_phase8_preparations p join public.crm_manager_tasks t on t.id=p.task_id
    where p.meeting_id=new.id and t.status='cancelled';
  end if;
  return new;
end;
$$;
revoke all on function public.crm_phase8_sync_meeting_changes() from public, anon, authenticated;
drop trigger if exists crm_phase8_sync_meeting_changes on public.crm_phase8_meetings;
create trigger crm_phase8_sync_meeting_changes after update of scheduled_at,status on public.crm_phase8_meetings
for each row execute function public.crm_phase8_sync_meeting_changes();

create or replace function public.crm_phase8_guard_completed_meeting()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.status='completed' and (
    new.scheduled_at is distinct from old.scheduled_at or new.status is distinct from old.status or
    new.attendance is distinct from old.attendance or new.kpi_snapshot is distinct from old.kpi_snapshot or
    new.minutes is distinct from old.minutes
  ) then
    raise exception 'Completed meeting reports are immutable';
  end if;
  return new;
end;
$$;
revoke all on function public.crm_phase8_guard_completed_meeting() from public, anon, authenticated;
drop trigger if exists crm_phase8_guard_completed_meeting on public.crm_phase8_meetings;
create trigger crm_phase8_guard_completed_meeting before update on public.crm_phase8_meetings
for each row execute function public.crm_phase8_guard_completed_meeting();

create or replace function public.crm_phase8_guard_prep_task_done()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.related_entity_type='meeting_preparation' and new.status='done'
    and old.status is distinct from new.status
    and not exists(select 1 from public.crm_phase8_preparations p where p.task_id=new.id and p.status='submitted') then
    raise exception 'Transmit the meeting preparation before completing its task';
  end if;
  return new;
end;
$$;
revoke all on function public.crm_phase8_guard_prep_task_done() from public, anon, authenticated;
drop trigger if exists crm_phase8_guard_prep_task_done on public.crm_manager_tasks;
create trigger crm_phase8_guard_prep_task_done before update of status on public.crm_manager_tasks
for each row execute function public.crm_phase8_guard_prep_task_done();

create or replace function public.crm_phase8_complete_prep_task()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status='submitted' and old.status is distinct from new.status and new.task_id is not null then
    update public.crm_manager_tasks set status='done',completed_at=coalesce(new.submitted_at,now()),
      completed_by=new.author_profile_id,outcome='Préparation transmise dans Rapports & réunions.'
      where id=new.task_id and status in ('todo','in_progress');
    insert into public.crm_manager_task_events(task_id,actor_id,event_type,body)
    select new.task_id,new.author_profile_id,'completed','Préparation transmise; la tâche a été terminée automatiquement.'
    where exists(select 1 from public.crm_manager_tasks t where t.id=new.task_id and t.status='done');
  end if;
  return new;
end;
$$;
revoke all on function public.crm_phase8_complete_prep_task() from public, anon, authenticated;
drop trigger if exists crm_phase8_complete_prep_task on public.crm_phase8_preparations;
create trigger crm_phase8_complete_prep_task after update of status on public.crm_phase8_preparations
for each row execute function public.crm_phase8_complete_prep_task();

create or replace function public.crm_phase8_touch_linked_commitment()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is distinct from old.status or new.outcome is distinct from old.outcome or new.due_at is distinct from old.due_at then
    update public.crm_phase8_commitments set updated_at=now() where linked_task_id=new.id;
  end if;
  return new;
end;
$$;
revoke all on function public.crm_phase8_touch_linked_commitment() from public, anon, authenticated;
drop trigger if exists crm_phase8_touch_linked_task on public.crm_manager_tasks;
create trigger crm_phase8_touch_linked_task after update of status,outcome,due_at on public.crm_manager_tasks
for each row execute function public.crm_phase8_touch_linked_commitment();

create or replace function public.crm_phase8_touch_linked_quest()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is distinct from old.status or new.result is distinct from old.result or new.due_at is distinct from old.due_at then
    update public.crm_phase8_commitments set updated_at=now() where linked_quest_id=new.id;
  end if;
  return new;
end;
$$;
revoke all on function public.crm_phase8_touch_linked_quest() from public, anon, authenticated;
drop trigger if exists crm_phase8_touch_linked_quest on public.crm_quests;
create trigger crm_phase8_touch_linked_quest after update of status,result,due_at on public.crm_quests
for each row execute function public.crm_phase8_touch_linked_quest();

