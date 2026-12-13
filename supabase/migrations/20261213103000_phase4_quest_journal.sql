-- Phase 4: shared quest journal. Existing task, quality, KPI, and training
-- records remain the source of truth and are linked by their existing IDs.
create table if not exists public.crm_quests (
  id uuid primary key default gen_random_uuid(),
  stable_key text unique,
  quest_type text not null check (quest_type in ('main','side')),
  scope text not null check (scope in ('operations','recruitment')),
  parent_quest_id uuid references public.crm_quests(id) on delete restrict,
  title text not null check (length(btrim(title)) between 1 and 200),
  description text not null default '', objective text not null default '', success_criteria text not null default '',
  objective_keys text[] not null default '{}', metric_key text,
  category text check (category is null or category in ('individual_correction','method_optimization','collective_problem','new_method','structural_problem')),
  xp_reward integer not null default 0 check (xp_reward in (0,50,100,125,250,500)),
  xp_total integer not null default 0 check (xp_total >= 0),
  creator_id uuid references auth.users(id), owner_profile_ids uuid[] not null default '{}', participant_profile_ids uuid[] not null default '{}',
  affected_employee_ids text[] not null default '{}',
  status text not null default 'active' check (status in ('active','completed','abandoned','archived')),
  origin text not null default 'manual' check (origin in ('manual','collaborative','direction','listen','meeting')),
  taxonomy_key text, taxonomy_label text, automatic_key text,
  first_observation_at timestamptz, first_action_at timestamptz, due_at timestamptz, intervention_due_at timestamptz,
  result text not null default '', actions_summary text not null default '', success_evidence text not null default '',
  completion_period_start date, completion_period_end date,
  completed_by uuid references auth.users(id), completed_at timestamptz, abandoned_reason text not null default '',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), version integer not null default 1 check (version>0),
  check ((quest_type='main' and parent_quest_id is null and category is null and xp_reward=0)
      or (quest_type='side' and parent_quest_id is not null and category is not null and xp_reward>0))
);
create index if not exists crm_quests_scope_status_due_idx on public.crm_quests(scope,status,due_at);
create index if not exists crm_quests_parent_idx on public.crm_quests(parent_quest_id,status,created_at desc);
create index if not exists crm_quests_participants_idx on public.crm_quests using gin(participant_profile_ids);
create unique index if not exists crm_quests_active_auto_problem_idx on public.crm_quests(scope,taxonomy_key)
  where quest_type='side' and origin='listen' and status='active';

create table if not exists public.crm_quest_taxonomy_links (
  taxonomy_key text primary key, taxonomy_group text not null, taxonomy_label text not null,
  parent_quest_id uuid not null references public.crm_quests(id) on delete restrict,
  created_by uuid not null references auth.users(id), created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.crm_quest_links (
  id uuid primary key default gen_random_uuid(), quest_id uuid not null references public.crm_quests(id) on delete cascade,
  link_type text not null check (link_type in ('task','quality_observation','training','meeting','report','employee')),
  source_id text not null, created_by uuid not null references auth.users(id), created_at timestamptz not null default now(),
  unique (quest_id,link_type,source_id)
);
create index if not exists crm_quest_links_source_idx on public.crm_quest_links(link_type,source_id);
create table if not exists public.crm_quest_events (
  id uuid primary key default gen_random_uuid(), quest_id uuid not null references public.crm_quests(id) on delete cascade,
  actor_id uuid not null references auth.users(id), event_type text not null check (event_type in (
    'created','updated','observation_added','task_linked','training_linked','action_recorded','deadline_extended','completed','abandoned','reopened','transferred','xp_awarded','xp_corrected')),
  body text not null default '', payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload)='object'), created_at timestamptz not null default now()
);
create index if not exists crm_quest_events_quest_idx on public.crm_quest_events(quest_id,created_at desc);
create unique index if not exists crm_quest_observation_event_once_idx on public.crm_quest_events(quest_id,(payload->>'observation_id')) where event_type='observation_added';
create table if not exists public.crm_quest_xp_ledger (
  quest_id uuid primary key references public.crm_quests(id) on delete restrict,
  parent_quest_id uuid not null references public.crm_quests(id) on delete restrict,
  initial_xp integer not null check (initial_xp in (100,250,500)), awarded_xp integer not null check (awarded_xp in (50,100,125,250,500)),
  penalty_applied boolean not null default false, reason text not null default '', awarded_by uuid not null references auth.users(id), awarded_at timestamptz not null default now()
);
create table if not exists public.crm_quest_xp_corrections (
  id uuid primary key default gen_random_uuid(), quest_id uuid not null references public.crm_quests(id) on delete restrict,
  parent_quest_id uuid not null references public.crm_quests(id) on delete restrict, delta integer not null check (delta<>0),
  reason text not null check (length(btrim(reason))>0), actor_id uuid not null references auth.users(id), created_at timestamptz not null default now()
);
alter table public.crm_manager_tasks add constraint crm_manager_tasks_quest_fk foreign key (quest_id) references public.crm_quests(id) on delete set null;
create index if not exists crm_manager_tasks_quest_idx on public.crm_manager_tasks(quest_id,status,due_at);

-- Add the new module to defaults while preserving explicitly configured access.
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
  if p_role='rh' then defaults:=jsonb_build_array('candidates','contracts','formationAgenda','tasks','quests');
  elsif p_role='chef_plateau' then defaults:=jsonb_build_array('dashboard','employees','profile','onboarding','performance','quality','tasks','reports','synthesis','formationAgenda','quests');
  elsif p_role in ('directeur_operationnel','imperator') then defaults:=jsonb_build_array('dashboard','candidates','employees','employee-archive','profile','onboarding','performance','quality','tasks','reports','synthesis','formationAgenda','quests');
  else defaults:=jsonb_build_array('dashboard','employees','profile','onboarding','performance','quality','tasks','formationAgenda','quests'); end if;
  return defaults @> jsonb_build_array(p_module);
end $$;

create or replace function public.crm_quest_can_read(p_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.crm_quests q join public.crm_profiles p on p.id=(select auth.uid()) and p.is_active
    and p.role=((select auth.jwt())->'app_metadata'->>'role') where q.id=p_id and public.crm_role_has_module(p.role,'quests') and (
      p.role in ('admin','directeur_operationnel','imperator')
      or (q.scope='operations' and p.role in ('chef_plateau','responsable_formation') and
        (q.quest_type='main' or q.origin='listen' or p.id=q.creator_id or p.id=any(q.owner_profile_ids) or p.id=any(q.participant_profile_ids)))
      or (q.scope='recruitment' and p.role='rh' and
        (q.quest_type='main' or p.id=q.creator_id or p.id=any(q.owner_profile_ids) or p.id=any(q.participant_profile_ids)))))
$$;
create or replace function public.crm_quest_can_manage(p_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.crm_quests q join public.crm_profiles p on p.id=(select auth.uid()) and p.is_active
    and p.role=((select auth.jwt())->'app_metadata'->>'role') where q.id=p_id and public.crm_role_has_module(p.role,'quests') and (
      p.role in ('admin','directeur_operationnel','imperator')
      or (q.quest_type='side' and q.scope='operations' and p.role in ('chef_plateau','responsable_formation') and
        (p.id=q.creator_id or p.id=any(q.owner_profile_ids) or p.id=any(q.participant_profile_ids) or q.origin='listen'))
      or (q.quest_type='side' and q.scope='recruitment' and p.role='rh' and
        (p.id=q.creator_id or p.id=any(q.owner_profile_ids) or p.id=any(q.participant_profile_ids)))))
$$;
create or replace function public.crm_quest_role_ok(p_roles text[])
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.crm_profiles p where p.id=(select auth.uid()) and p.is_active
    and p.role=((select auth.jwt())->'app_metadata'->>'role') and p.role=any(coalesce(p_roles,'{}'::text[])))
$$;

-- Return only the minimal identity fields needed to assign a quest; the
-- existing crm_profiles RLS remains private (self-only) for every user.
create or replace function public.crm_quest_assignable_profiles()
returns table(id uuid,display_name text,role text)
language sql stable security definer set search_path = '' as $$
  select p.id,p.display_name,p.role
  from public.crm_profiles actor
  join public.crm_profiles p on p.is_active
  left join public.crm_state permissions on permissions.state_key='appPermissions'
  where actor.id=(select auth.uid()) and actor.is_active
    and actor.role=((select auth.jwt())->'app_metadata'->>'role')
    and public.crm_role_has_module(actor.role,'quests')
    and p.role in ('chef_plateau','responsable_formation','rh','directeur_operationnel','imperator','admin')
    and (actor.role in ('admin','directeur_operationnel','imperator')
      or (actor.role in ('chef_plateau','responsable_formation') and p.role in ('chef_plateau','responsable_formation','admin','directeur_operationnel','imperator'))
      or (actor.role='rh' and p.role in ('rh','admin','directeur_operationnel','imperator')))
    and (p.role in ('admin','directeur_operationnel','imperator')
      or jsonb_typeof(permissions.payload #> array['moduleAccess',p.role]) is distinct from 'array'
      or (permissions.payload #> array['moduleAccess',p.role]) @> '["quests"]'::jsonb)
  order by p.display_name
$$;

create or replace function public.crm_quest_stamp() returns trigger language plpgsql set search_path = '' as $$
declare v_parent_scope text;
begin
  if new.quest_type='side' then
    select scope into v_parent_scope from public.crm_quests where id=new.parent_quest_id and quest_type='main';
    if v_parent_scope is null or v_parent_scope<>new.scope then raise exception 'Side quest must reference a main quest in the same scope'; end if;
    new.xp_reward:=case new.category when 'individual_correction' then 100 when 'method_optimization' then 250
      when 'collective_problem' then 250 when 'new_method' then 500 when 'structural_problem' then 500 end;
  else new.xp_reward:=0; end if;
  if tg_op='UPDATE' then
    if old.xp_total is distinct from new.xp_total and current_setting('app.quest_award',true) is distinct from 'yes' then raise exception 'XP totals are controlled by the XP ledger'; end if;
    if old.status is distinct from new.status
      and current_setting('app.quest_validation',true) is distinct from 'yes'
      and current_setting('app.quest_automatic',true) is distinct from 'yes' then
      raise exception 'Quest status changes require a validation RPC';
    end if;
    if old.quest_type='side' and old.due_at is distinct from new.due_at
      and current_setting('app.quest_automatic',true) is distinct from 'yes'
      and not public.crm_quest_role_ok(array['admin','directeur_operationnel','imperator']) then raise exception 'Only leadership can extend a quest deadline'; end if;
    if old.quest_type='side' and old.category is distinct from new.category
      and current_setting('app.quest_automatic',true) is distinct from 'yes'
      and not public.crm_quest_role_ok(array['admin','directeur_operationnel','imperator']) then raise exception 'Quest category changes require leadership'; end if;
    if old.quest_type='side' and current_setting('app.quest_automatic',true) is distinct from 'yes'
      and (old.scope is distinct from new.scope or old.parent_quest_id is distinct from new.parent_quest_id
        or old.creator_id is distinct from new.creator_id or old.origin is distinct from new.origin
        or old.taxonomy_key is distinct from new.taxonomy_key or old.xp_reward is distinct from new.xp_reward) then
      raise exception 'Quest ownership and reward fields are system controlled'; end if;
    new.version:=old.version+1;
  end if;
  new.updated_at:=now(); return new;
end $$;
drop trigger if exists crm_quest_stamp_trigger on public.crm_quests;
create trigger crm_quest_stamp_trigger before insert or update on public.crm_quests for each row execute function public.crm_quest_stamp();

create or replace function public.crm_quest_task_action() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.quest_id is not null and new.status in ('in_progress','done') and (tg_op='INSERT' or old.status is distinct from new.status or old.quest_id is distinct from new.quest_id) then
    update public.crm_quests set first_action_at=coalesce(first_action_at,new.completed_at,now()) where id=new.quest_id and status='active';
    if new.status='done' and (select auth.uid()) is not null then
      insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload)
        values(new.quest_id,(select auth.uid()),'action_recorded','Une tâche liée a été terminée.',jsonb_build_object('task_id',new.id));
    end if;
  end if; return new;
end $$;
drop trigger if exists crm_quest_task_action_trigger on public.crm_manager_tasks;
create trigger crm_quest_task_action_trigger after insert or update of status,quest_id on public.crm_manager_tasks for each row execute function public.crm_quest_task_action();

create or replace function public.crm_quest_task_scope_guard() returns trigger language plpgsql set search_path = '' as $$
declare v_scope text;
begin
  if new.quest_id is null then return new; end if;
  select scope into v_scope from public.crm_quests where id=new.quest_id;
  if v_scope is null or not public.crm_quest_can_manage(new.quest_id)
    or (v_scope='operations' and new.task_type<>'operations')
    or (v_scope='recruitment' and new.task_type<>'recruitment') then
    raise exception 'The task can only be linked to a quest you can manage in the same scope';
  end if;
  return new;
end $$;
drop trigger if exists crm_quest_task_scope_guard_trigger on public.crm_manager_tasks;
create trigger crm_quest_task_scope_guard_trigger before insert or update of quest_id,task_type on public.crm_manager_tasks
for each row execute function public.crm_quest_task_scope_guard();

alter table public.crm_quests enable row level security;
alter table public.crm_quest_taxonomy_links enable row level security;
alter table public.crm_quest_links enable row level security;
alter table public.crm_quest_events enable row level security;
alter table public.crm_quest_xp_ledger enable row level security;
alter table public.crm_quest_xp_corrections enable row level security;
revoke all on public.crm_quests,public.crm_quest_taxonomy_links,public.crm_quest_links,public.crm_quest_events,public.crm_quest_xp_ledger,public.crm_quest_xp_corrections from public,anon,authenticated;
grant select,insert,update on public.crm_quests to authenticated;
grant select,insert on public.crm_quest_taxonomy_links,public.crm_quest_links,public.crm_quest_events to authenticated;
grant select on public.crm_quest_xp_ledger,public.crm_quest_xp_corrections to authenticated;
drop policy if exists crm_quests_read on public.crm_quests;
create policy crm_quests_read on public.crm_quests for select to authenticated using (public.crm_quest_can_read(id));
drop policy if exists crm_quests_insert on public.crm_quests;
create policy crm_quests_insert on public.crm_quests for insert to authenticated with check (
  creator_id=(select auth.uid()) and quest_type='side' and status='active'
  and public.crm_role_has_module((select auth.jwt())->'app_metadata'->>'role','quests')
  and due_at is not null
  and ((scope='operations' and exists(select 1 from public.crm_profiles p where p.id=(select auth.uid()) and p.role=((select auth.jwt())->'app_metadata'->>'role') and p.role in ('chef_plateau','responsable_formation')))
    or (scope='recruitment' and exists(select 1 from public.crm_profiles p where p.id=(select auth.uid()) and p.role=((select auth.jwt())->'app_metadata'->>'role') and p.role='rh'))
    or (exists(select 1 from public.crm_profiles p where p.id=(select auth.uid()) and p.is_active and p.role=((select auth.jwt())->'app_metadata'->>'role') and p.role in ('admin','directeur_operationnel','imperator'))))
  and exists(select 1 from public.crm_quests p where p.id=crm_quests.parent_quest_id and p.quest_type='main' and p.scope=crm_quests.scope));
drop policy if exists crm_quests_update on public.crm_quests;
create policy crm_quests_update on public.crm_quests for update to authenticated
using (public.crm_quest_can_read(id) and public.crm_quest_can_manage(id))
with check (public.crm_quest_can_read(id) and public.crm_quest_can_manage(id));
drop policy if exists crm_quest_taxonomy_links_read on public.crm_quest_taxonomy_links;
create policy crm_quest_taxonomy_links_read on public.crm_quest_taxonomy_links for select to authenticated using (public.crm_quest_can_read(parent_quest_id));
drop policy if exists crm_quest_taxonomy_links_insert on public.crm_quest_taxonomy_links;
create policy crm_quest_taxonomy_links_insert on public.crm_quest_taxonomy_links for insert to authenticated with check (
  created_by=(select auth.uid()) and public.crm_quest_can_manage(parent_quest_id));
drop policy if exists crm_quest_links_read on public.crm_quest_links;
create policy crm_quest_links_read on public.crm_quest_links for select to authenticated using (public.crm_quest_can_read(quest_id));
drop policy if exists crm_quest_links_insert on public.crm_quest_links;
create policy crm_quest_links_insert on public.crm_quest_links for insert to authenticated with check (created_by=(select auth.uid()) and public.crm_quest_can_manage(quest_id));
drop policy if exists crm_quest_events_read on public.crm_quest_events;
create policy crm_quest_events_read on public.crm_quest_events for select to authenticated using (public.crm_quest_can_read(quest_id));
drop policy if exists crm_quest_events_insert on public.crm_quest_events;
create policy crm_quest_events_insert on public.crm_quest_events for insert to authenticated with check (actor_id=(select auth.uid()) and public.crm_quest_can_manage(quest_id));
drop policy if exists crm_quest_xp_read on public.crm_quest_xp_ledger;
create policy crm_quest_xp_read on public.crm_quest_xp_ledger for select to authenticated using (public.crm_quest_can_read(quest_id));
drop policy if exists crm_quest_xp_corrections_read on public.crm_quest_xp_corrections;
create policy crm_quest_xp_corrections_read on public.crm_quest_xp_corrections for select to authenticated using (public.crm_quest_can_read(quest_id));

create or replace function public.crm_quest_set_taxonomy_mapping(p_taxonomy_key text,p_taxonomy_group text,p_taxonomy_label text,p_parent_quest_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor public.crm_profiles%rowtype; v_scope text; v_parent uuid;
begin
  select * into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active and role=((select auth.jwt())->'app_metadata'->>'role');
  if v_actor.id is null or v_actor.role not in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation') or not public.crm_role_has_module(v_actor.role,'quests') then raise exception 'Not allowed to map this taxonomy'; end if;
  if length(btrim(coalesce(p_taxonomy_key,'')))=0 or length(btrim(coalesce(p_taxonomy_label,'')))=0 then raise exception 'Taxonomy is required'; end if;
  select id,scope into v_parent,v_scope from public.crm_quests where id=p_parent_quest_id and quest_type='main';
  if v_parent is null or v_scope<>'operations' then raise exception 'Select an operational main quest'; end if;
  if v_actor.role not in ('admin','directeur_operationnel','imperator') and not public.crm_quest_can_read(v_parent) then raise exception 'Quest outside your scope'; end if;
  insert into public.crm_quest_taxonomy_links(taxonomy_key,taxonomy_group,taxonomy_label,parent_quest_id,created_by)
    values(btrim(p_taxonomy_key),btrim(p_taxonomy_group),btrim(p_taxonomy_label),p_parent_quest_id,v_actor.id)
    on conflict(taxonomy_key) do update set taxonomy_group=excluded.taxonomy_group,taxonomy_label=excluded.taxonomy_label,updated_at=now();
  select parent_quest_id into v_parent from public.crm_quest_taxonomy_links where taxonomy_key=btrim(p_taxonomy_key);
  return v_parent;
end $$;

create or replace function public.crm_quest_upsert_listen_observation(p_observation_id text,p_taxonomy_key text,p_taxonomy_group text,p_taxonomy_label text,p_employee_id text,p_employee_name text,p_observed_at timestamptz,p_parent_quest_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor public.crm_profiles%rowtype; v_parent uuid; v_quest uuid; v_count integer; v_first timestamptz; v_due timestamptz;
begin
  select * into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active and role=((select auth.jwt())->'app_metadata'->>'role');
  if v_actor.id is null or v_actor.role not in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation') or not public.crm_role_has_module(v_actor.role,'quests') then raise exception 'Not allowed'; end if;
  if coalesce(trim(p_observation_id),'')='' or coalesce(trim(p_taxonomy_key),'')='' or coalesce(trim(p_employee_name),'')='' then raise exception 'Observation reference and taxonomy required'; end if;
  select parent_quest_id into v_parent from public.crm_quest_taxonomy_links where taxonomy_key=btrim(p_taxonomy_key);
  if v_parent is null then
    if p_parent_quest_id is null then raise exception 'Choose a main quest for this category first'; end if;
    v_parent:=public.crm_quest_set_taxonomy_mapping(p_taxonomy_key,p_taxonomy_group,p_taxonomy_label,p_parent_quest_id);
  elsif p_parent_quest_id is not null and p_parent_quest_id<>v_parent then raise exception 'Category already mapped to another main quest'; end if;
  insert into public.crm_quests(quest_type,scope,parent_quest_id,title,description,objective,success_criteria,category,xp_reward,creator_id,
    owner_profile_ids,participant_profile_ids,affected_employee_ids,status,origin,taxonomy_key,taxonomy_label,automatic_key,first_observation_at,due_at,intervention_due_at)
  values('side','operations',v_parent,left(p_taxonomy_label,200),'Problématique issue de la taxonomie d’écoute existante.',
    'Corriger le point observé, puis vérifier son efficacité lors d’écoutes ultérieures.','Action corrective documentée ; résolution confirmée par les résultats.',
    'individual_correction',100,v_actor.id,array[v_actor.id],
    coalesce((select array_agg(id) from public.crm_profiles where is_active and role in ('chef_plateau','responsable_formation')),array[v_actor.id]),
    array[coalesce(nullif(p_employee_id,''),p_employee_name)],'active','listen',btrim(p_taxonomy_key),btrim(p_taxonomy_label),v_parent::text||'|'||btrim(p_taxonomy_key),p_observed_at,null,null)
  on conflict(scope,taxonomy_key) where quest_type='side' and origin='listen' and status='active'
  do update set affected_employee_ids=case when excluded.affected_employee_ids[1]=any(public.crm_quests.affected_employee_ids) then public.crm_quests.affected_employee_ids else array_append(public.crm_quests.affected_employee_ids,excluded.affected_employee_ids[1]) end;
  select id,array_length(affected_employee_ids,1),first_observation_at into v_quest,v_count,v_first from public.crm_quests
    where quest_type='side' and origin='listen' and status='active' and scope='operations' and taxonomy_key=btrim(p_taxonomy_key);
  v_due:=v_first+case when v_count>=2 then interval '72 hours' else interval '48 hours' end;
  perform set_config('app.quest_automatic','yes',true);
  update public.crm_quests set category=case when v_count>=2 then 'collective_problem' else 'individual_correction' end,
    participant_profile_ids=case when v_count>=2 then (select array_agg(distinct x) from unnest(participant_profile_ids||array(select id from public.crm_profiles where is_active and role in ('chef_plateau','responsable_formation'))) x) else participant_profile_ids end,
    due_at=v_due,intervention_due_at=v_due where id=v_quest;
  insert into public.crm_quest_links(quest_id,link_type,source_id,created_by) values(v_quest,'quality_observation',btrim(p_observation_id),v_actor.id) on conflict do nothing;
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload) values(v_quest,v_actor.id,'observation_added','Nouvelle observation associée à la quête.',jsonb_build_object('observation_id',p_observation_id,'employee_id',p_employee_id,'employee_name',p_employee_name,'observed_at',p_observed_at)) on conflict do nothing;
  return v_quest;
end $$;

create or replace function public.crm_quest_complete(p_quest_id uuid,p_actions text,p_result text,p_evidence text,p_period_start date default null,p_period_end date default null)
returns table(quest_id uuid,awarded_xp integer,penalty_applied boolean,parent_xp_total integer)
language plpgsql security definer set search_path = '' as $$
declare q public.crm_quests%rowtype; v_actor uuid; v_initial integer; v_award integer; v_penalty boolean; v_total integer;
begin
  select id into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active and role=((select auth.jwt())->'app_metadata'->>'role');
  select * into q from public.crm_quests where id=p_quest_id for update;
  if v_actor is null or q.id is null or not public.crm_quest_can_read(p_quest_id) or q.status<>'active' then raise exception 'Active accessible quest required'; end if;
  if q.quest_type='main' and not public.crm_quest_role_ok(array['admin','directeur_operationnel','imperator']) then raise exception 'Leadership required to close a main quest'; end if;
  if q.quest_type='side' and not public.crm_quest_can_manage(p_quest_id) then raise exception 'Quest participant required'; end if;
  if length(btrim(coalesce(p_actions,'')))=0 or length(btrim(coalesce(p_result,'')))=0 or length(btrim(coalesce(p_evidence,'')))=0 then raise exception 'Actions, result, and evidence required'; end if;
  if q.quest_type='main' and (p_period_start is null or p_period_end is null
    or date_trunc('month',p_period_start)::date<>p_period_start
    or p_period_end<>(p_period_start+interval '1 month - 1 day')::date) then
    raise exception 'A main quest requires a complete calendar-month result period';
  end if;
  v_initial:=q.xp_reward; v_penalty:=q.due_at is not null and now()>q.due_at and (q.first_action_at is null or q.first_action_at>q.due_at);
  v_award:=case when v_penalty then floor(v_initial/2.0)::integer else v_initial end;
  perform set_config('app.quest_validation','yes',true);
  update public.crm_quests set status='completed',result=btrim(p_result),actions_summary=btrim(p_actions),success_evidence=btrim(p_evidence),completed_by=v_actor,completed_at=now() where id=q.id;
  if q.quest_type='main' then
    update public.crm_quests set completion_period_start=p_period_start,completion_period_end=p_period_end where id=q.id;
    insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload) values(q.id,v_actor,'completed','Quête principale validée pour un mois complet.',jsonb_build_object('period_start',p_period_start,'period_end',p_period_end));
    return query select q.id,0,false,q.xp_total;
    return;
  end if;
  perform set_config('app.quest_award','yes',true);
  insert into public.crm_quest_xp_ledger(quest_id,parent_quest_id,initial_xp,awarded_xp,penalty_applied,reason,awarded_by)
    values(q.id,q.parent_quest_id,v_initial,v_award,v_penalty,case when v_penalty then 'Intervention après échéance ; récompense réduite de 50 %.' else '' end,v_actor);
  update public.crm_quests set xp_total=xp_total+v_award where id=q.parent_quest_id returning xp_total into v_total;
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload) values(q.id,v_actor,'completed','Quête validée avec résultat documenté.',jsonb_build_object('awarded_xp',v_award,'penalty_applied',v_penalty));
  return query select q.id,v_award,v_penalty,coalesce(v_total,0);
end $$;

create or replace function public.crm_quest_abandon(p_quest_id uuid,p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare q public.crm_quests%rowtype; v_actor uuid;
begin
  select id into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active and role=((select auth.jwt())->'app_metadata'->>'role');
  select * into q from public.crm_quests where id=p_quest_id for update;
  if v_actor is null or q.id is null or q.quest_type<>'side' or q.status<>'active' or not public.crm_quest_can_read(q.id) or not public.crm_quest_can_manage(q.id) then raise exception 'Active accessible side quest required'; end if;
  if length(btrim(coalesce(p_reason,'')))=0 then raise exception 'An abandonment reason is required'; end if;
  perform set_config('app.quest_validation','yes',true);
  update public.crm_quests set status='abandoned',abandoned_reason=btrim(p_reason) where id=q.id;
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body) values(q.id,v_actor,'abandoned',btrim(p_reason));
end $$;

create or replace function public.crm_quest_extend_deadline(p_quest_id uuid,p_due_at timestamptz,p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare q public.crm_quests%rowtype; v_actor uuid;
begin
  select id into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active and role=((select auth.jwt())->'app_metadata'->>'role')
    and role in ('admin','directeur_operationnel','imperator') and public.crm_role_has_module(role,'quests');
  select * into q from public.crm_quests where id=p_quest_id for update;
  if v_actor is null or q.id is null or q.quest_type<>'side' or q.status<>'active' then raise exception 'Leadership and active side quest required'; end if;
  if p_due_at is null or p_due_at<=coalesce(q.due_at,now()) or length(btrim(coalesce(p_reason,'')))=0 then raise exception 'A later deadline and justification are required'; end if;
  update public.crm_quests set due_at=p_due_at where id=q.id;
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload) values(q.id,v_actor,'deadline_extended',btrim(p_reason),jsonb_build_object('previous_due_at',q.due_at,'new_due_at',p_due_at));
end $$;

create or replace function public.crm_quest_correct_xp(p_quest_id uuid,p_delta integer,p_reason text)
returns integer language plpgsql security definer set search_path = '' as $$
declare q public.crm_quests%rowtype; v_actor uuid; v_total integer;
begin
  select id into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active and role=((select auth.jwt())->'app_metadata'->>'role')
    and role in ('admin','directeur_operationnel','imperator') and public.crm_role_has_module(role,'quests');
  select * into q from public.crm_quests where id=p_quest_id for update;
  if v_actor is null or q.id is null or q.quest_type<>'side' or q.status<>'completed' or p_delta=0
    or not exists(select 1 from public.crm_quest_xp_ledger where quest_id=q.id) then raise exception 'Leadership and an awarded side quest are required'; end if;
  if length(btrim(coalesce(p_reason,'')))=0 then raise exception 'A correction reason is required'; end if;
  perform set_config('app.quest_award','yes',true);
  update public.crm_quests set xp_total=xp_total+p_delta where id=q.parent_quest_id and xp_total+p_delta>=0 returning xp_total into v_total;
  if v_total is null then raise exception 'XP correction would make the main quest total negative'; end if;
  insert into public.crm_quest_xp_corrections(quest_id,parent_quest_id,delta,reason,actor_id) values(q.id,q.parent_quest_id,p_delta,btrim(p_reason),v_actor);
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload) values(q.id,v_actor,'xp_corrected',btrim(p_reason),jsonb_build_object('delta',p_delta,'parent_xp_total',v_total));
  return v_total;
end $$;

create or replace function public.crm_quest_rollover(p_old_main uuid,p_new_main uuid,p_reason text)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_count integer;
begin
  select id into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active
    and role=((select auth.jwt())->'app_metadata'->>'role') and role in ('admin','directeur_operationnel','imperator')
    and public.crm_role_has_module(role,'quests');
  if v_actor is null or length(btrim(coalesce(p_reason,'')))=0 then raise exception 'Leadership and transfer reason required'; end if;
  if not exists(select 1 from public.crm_quests where id=p_old_main and quest_type='main' and status='completed')
    or not exists(select 1 from public.crm_quests where id=p_new_main and quest_type='main' and status='active'
      and scope=(select scope from public.crm_quests where id=p_old_main)) then raise exception 'Invalid previous/new main quest'; end if;
  perform set_config('app.quest_automatic','yes',true);
  update public.crm_quests set status='archived' where parent_quest_id=p_old_main and quest_type='side' and status='completed';
  update public.crm_quests set parent_quest_id=p_new_main where parent_quest_id=p_old_main and quest_type='side' and status='active';
  get diagnostics v_count=row_count;
  update public.crm_quest_taxonomy_links set parent_quest_id=p_new_main,updated_at=now() where parent_quest_id=p_old_main;
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload)
    select q.id,v_actor,'transferred',btrim(p_reason),jsonb_build_object('from_main',p_old_main,'to_main',p_new_main)
    from public.crm_quests q where q.parent_quest_id=p_new_main and q.quest_type='side' and q.status='active';
  return v_count;
end $$;

create or replace function public.crm_quest_record_action(p_quest_id uuid,p_body text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_actor uuid;
begin
  select id into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active and role=((select auth.jwt())->'app_metadata'->>'role');
  if v_actor is null or not public.crm_quest_can_manage(p_quest_id) or length(btrim(coalesce(p_body,'')))=0 then raise exception 'Quest participant and action description required'; end if;
  update public.crm_quests set first_action_at=coalesce(first_action_at,now()) where id=p_quest_id and status='active';
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body) values(p_quest_id,v_actor,'action_recorded',btrim(p_body));
end $$;

create or replace function public.crm_quest_create_main(p_scope text,p_title text,p_description text,p_objective text,p_criteria text,p_objective_keys text[],p_metric_key text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_id uuid;
begin
  select id into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active
    and role=((select auth.jwt())->'app_metadata'->>'role') and role in ('admin','directeur_operationnel','imperator')
    and public.crm_role_has_module(role,'quests');
  if v_actor is null then raise exception 'Leadership required'; end if;
  if p_scope not in ('operations','recruitment') or length(btrim(coalesce(p_title,'')))=0 then raise exception 'Scope and title required'; end if;
  insert into public.crm_quests(quest_type,scope,title,description,objective,success_criteria,objective_keys,metric_key,creator_id,owner_profile_ids,status,origin)
  values('main',p_scope,btrim(p_title),coalesce(p_description,''),coalesce(p_objective,''),coalesce(p_criteria,''),coalesce(p_objective_keys,'{}'::text[]),nullif(btrim(coalesce(p_metric_key,'')),''),v_actor,array[v_actor],'active','direction') returning id into v_id;
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body) values(v_id,v_actor,'created','Quête principale créée par la direction.');
  return v_id;
end $$;

create or replace function public.crm_quest_create_successor(p_old_main uuid,p_title text,p_description text,p_objective text,p_criteria text,p_objective_keys text[],p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_old public.crm_quests%rowtype; v_new uuid; v_count integer;
begin
  select id into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active
    and role=((select auth.jwt())->'app_metadata'->>'role') and role in ('admin','directeur_operationnel','imperator')
    and public.crm_role_has_module(role,'quests');
  select * into v_old from public.crm_quests where id=p_old_main and quest_type='main' and status='completed' for update;
  if v_actor is null or v_old.id is null then raise exception 'Leadership and a completed main quest are required'; end if;
  if length(btrim(coalesce(p_title,'')))=0 or length(btrim(coalesce(p_objective,'')))=0
    or length(btrim(coalesce(p_criteria,'')))=0 or length(btrim(coalesce(p_reason,'')))=0 then
    raise exception 'Successor title, objective, criteria, and transfer reason are required';
  end if;
  insert into public.crm_quests(quest_type,scope,title,description,objective,success_criteria,objective_keys,creator_id,owner_profile_ids,status,origin)
  values('main',v_old.scope,btrim(p_title),coalesce(p_description,''),btrim(p_objective),btrim(p_criteria),coalesce(p_objective_keys,'{}'::text[]),v_actor,array[v_actor],'active','direction')
  returning id into v_new;
  perform set_config('app.quest_automatic','yes',true);
  update public.crm_quests set status='archived' where parent_quest_id=v_old.id and quest_type='side' and status='completed';
  update public.crm_quests set parent_quest_id=v_new where parent_quest_id=v_old.id and quest_type='side' and status='active';
  get diagnostics v_count=row_count;
  update public.crm_quest_taxonomy_links set parent_quest_id=v_new,updated_at=now() where parent_quest_id=v_old.id;
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload)
    values(v_old.id,v_actor,'transferred',btrim(p_reason),jsonb_build_object('to_main',v_new,'active_quests_transferred',v_count));
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload)
    values(v_new,v_actor,'created','Nouvel objectif principal défini après clôture.',jsonb_build_object('from_main',v_old.id,'active_quests_transferred',v_count));
  return v_new;
end $$;

revoke all on function public.crm_quest_can_read(uuid) from public,anon;
revoke all on function public.crm_quest_can_manage(uuid) from public,anon;
revoke all on function public.crm_quest_role_ok(text[]) from public,anon;
revoke all on function public.crm_quest_assignable_profiles() from public,anon;
revoke all on function public.crm_quest_stamp() from public,anon,authenticated;
revoke all on function public.crm_quest_task_action() from public,anon,authenticated;
revoke all on function public.crm_quest_set_taxonomy_mapping(text,text,text,uuid) from public,anon;
revoke all on function public.crm_quest_upsert_listen_observation(text,text,text,text,text,text,timestamptz,uuid) from public,anon;
revoke all on function public.crm_quest_complete(uuid,text,text,text,date,date) from public,anon;
revoke all on function public.crm_quest_abandon(uuid,text) from public,anon;
revoke all on function public.crm_quest_extend_deadline(uuid,timestamptz,text) from public,anon;
revoke all on function public.crm_quest_correct_xp(uuid,integer,text) from public,anon;
revoke all on function public.crm_quest_record_action(uuid,text) from public,anon;
revoke all on function public.crm_quest_create_main(text,text,text,text,text,text[],text) from public,anon;
revoke all on function public.crm_quest_create_successor(uuid,text,text,text,text,text[],text) from public,anon;
grant execute on function public.crm_quest_can_read(uuid),public.crm_quest_can_manage(uuid) to authenticated;
grant execute on function public.crm_quest_role_ok(text[]) to authenticated;
grant execute on function public.crm_quest_assignable_profiles() to authenticated;
grant execute on function public.crm_quest_set_taxonomy_mapping(text,text,text,uuid) to authenticated;
grant execute on function public.crm_quest_upsert_listen_observation(text,text,text,text,text,text,timestamptz,uuid) to authenticated;
grant execute on function public.crm_quest_complete(uuid,text,text,text,date,date) to authenticated;
grant execute on function public.crm_quest_abandon(uuid,text) to authenticated;
grant execute on function public.crm_quest_extend_deadline(uuid,timestamptz,text) to authenticated;
grant execute on function public.crm_quest_correct_xp(uuid,integer,text) to authenticated;
grant execute on function public.crm_quest_record_action(uuid,text) to authenticated;
grant execute on function public.crm_quest_create_main(text,text,text,text,text,text[],text) to authenticated;
grant execute on function public.crm_quest_create_successor(uuid,text,text,text,text,text[],text) to authenticated;
revoke all on function public.crm_quest_rollover(uuid,uuid,text) from public,anon;
grant execute on function public.crm_quest_rollover(uuid,uuid,text) to authenticated;

do $$ declare tab text; begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') then
    foreach tab in array array['crm_quests','crm_quest_taxonomy_links','crm_quest_links','crm_quest_events','crm_quest_xp_ledger','crm_quest_xp_corrections'] loop
      if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=tab) then execute format('alter publication supabase_realtime add table public.%I',tab); end if;
    end loop;
  end if;
end $$;

insert into public.crm_quests(stable_key,quest_type,scope,title,description,objective,success_criteria,objective_keys,status,origin) values
('phase4:main:presence','main','operations','Améliorer le taux de présence','Augmenter durablement la présence des clients aux rendez-vous.','40 % en décembre 2026, 45 % en janvier 2027, puis 50 % à partir de février.','Cible officielle atteinte sur un mois complet avec données complètes.',array['official:company:2026-12:presence','official:company:2027-01:presence','official:company:2027-02:presence','official:company:2027-03:presence','official:company:2027-04+:presence'],'active','direction'),
('phase4:main:transformation','main','operations','Améliorer le taux de transformation','Améliorer la transformation des rendez-vous honorés en signatures.','Référence en décembre 2026, 35 % en janvier et février 2027, puis 40 % à partir de mars.','Cible officielle atteinte sur un mois complet avec données complètes.',array['official:company:2026-12:transformation','official:company:2027-01:transformation','official:company:2027-02:transformation','official:company:2027-03:transformation','official:company:2027-04+:transformation'],'active','direction'),
('phase4:main:assiduite','main','operations','Améliorer l’assiduité et la discipline','Réduire les absences injustifiées, retards injustifiés et périodes d’inactivité injustifiées.','Éliminer les cas injustifiés selon les règles validées.','Les cas injustifiés ont disparu selon les critères définis par la direction.',array[]::text[],'active','direction'),
('phase4:main:stabilite-equipes','main','operations','Stabiliser les équipes de production','Développer une équipe de téléprospecteurs autonomes et de conseillers performants.','10 téléprospecteurs au rang MASTER et 3 conseillers capables de 40 ouvertures mensuelles chacun.','Les deux objectifs de structure sont atteints.',array['official:teleprospecting:structure:master','official:counselor:structure:target','official:counselor:monthly:openings'],'active','direction'),
('phase4:main:transversaux','main','operations','Développer les rendez-vous transversaux','Développer les rendez-vous transversaux honorés par les conseillers.','10 rendez-vous transversaux honorés par mois et par conseiller.','Cible atteinte sur un mois complet avec une source complète.',array['official:counselor:monthly:transversal'],'active','direction'),
('phase4:main:acquisition','main','recruitment','Améliorer l’acquisition de candidats qualifiés','Améliorer l’acquisition de candidats correspondant aux besoins du plateau.','Objectif chiffré à définir à partir des résultats observés.','Critère défini par la direction, sans seuil inventé.',array[]::text[],'active','direction'),
('phase4:main:recrutement','main','recruitment','Améliorer la qualité du recrutement','Suivre la proportion des recrues qui atteignent l’autonomie ou valident leur parcours selon leur métier.','Objectif défini à partir du taux réellement observé.','Critère défini par la direction, sans seuil inventé.',array[]::text[],'active','direction')
on conflict(stable_key) do nothing;

update public.crm_quests q set owner_profile_ids=coalesce((select array_agg(p.id) from public.crm_profiles p where p.is_active and
  ((q.scope='operations' and p.role in ('chef_plateau','responsable_formation')) or
   (q.scope='recruitment' and p.role in ('rh','admin','directeur_operationnel','imperator')))), '{}'::uuid[]),
  participant_profile_ids=coalesce((select array_agg(p.id) from public.crm_profiles p where p.is_active and
  ((q.scope='operations' and p.role in ('chef_plateau','responsable_formation')) or
   (q.scope='recruitment' and p.role in ('rh','admin','directeur_operationnel','imperator')))), '{}'::uuid[])
where q.stable_key like 'phase4:main:%';

-- Preserve any explicit role choices while enabling the new journal for its intended profiles.
update public.crm_state s
set payload=jsonb_set(s.payload,'{moduleAccess}',coalesce(s.payload->'moduleAccess','{}'::jsonb),true)
where s.state_key='appPermissions' and jsonb_typeof(s.payload)<>'null';
update public.crm_state s
set payload=jsonb_set(s.payload,array['moduleAccess',roles.role],
  (select case when jsonb_typeof(s.payload #> array['moduleAccess',roles.role])='array'
    then (s.payload #> array['moduleAccess',roles.role]) || '"quests"'::jsonb
    else '[]'::jsonb end),true)
from (values('rh'),('chef_plateau'),('directeur_operationnel'),('imperator'),('responsable_formation')) as roles(role)
where s.state_key='appPermissions'
  and jsonb_typeof(s.payload #> array['moduleAccess',roles.role])='array'
  and not (s.payload #> array['moduleAccess',roles.role]) @> '["quests"]'::jsonb;

