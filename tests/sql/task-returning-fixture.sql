-- Isolated test database only. Never run against production.
create schema auth;
do $$ begin
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
end $$;
create function auth.jwt() returns jsonb language sql stable as $$select nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
create table public.crm_profiles(id uuid primary key, role text,is_active boolean);
create table public.crm_state(state_key text,payload jsonb);
create table public.crm_dot_identities(auth_user_id uuid);
create table public.crm_manager_tasks(id uuid primary key,task_type text,creator_id uuid,assigned_to_profile_id uuid,assigned_to_role text,participant_ids uuid[]);
CREATE OR REPLACE FUNCTION public.crm_role_has_module(p_role text, p_module text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$
;
CREATE OR REPLACE FUNCTION public.crm_manager_task_assignment_ok(p_task_type text, p_assignee_id uuid, p_assignee_role text, p_participants uuid[])
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select public.crm_role_has_module((select auth.jwt()->'app_metadata'->>'role'),'tasks') and (
    case when p_task_type='operations' then
      (p_assignee_role is null or p_assignee_role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation'))
      and (p_assignee_id is null or exists(select 1 from public.crm_profiles p where p.id=p_assignee_id and p.is_active and p.role=p_assignee_role and p.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation')))
      and not exists(select 1 from unnest(coalesce(p_participants,'{}'::uuid[])) as participants(participant_id) left join public.crm_profiles p on p.id=participants.participant_id and p.is_active where p.id is null or p.role not in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation'))
    when p_task_type='recruitment' then
      (p_assignee_role is null or p_assignee_role in ('rh','admin','directeur_operationnel','imperator'))
      and (p_assignee_id is null or exists(select 1 from public.crm_profiles p where p.id=p_assignee_id and p.is_active and p.role=p_assignee_role and p.role in ('rh','admin','directeur_operationnel','imperator')))
      and not exists(select 1 from unnest(coalesce(p_participants,'{}'::uuid[])) as participants(participant_id) left join public.crm_profiles p on p.id=participants.participant_id and p.is_active where p.id is null or p.role not in ('admin','directeur_operationnel','imperator','rh'))
    else false end
  );
$function$
;
CREATE OR REPLACE FUNCTION public.crm_manager_task_can_read(p_task_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.crm_manager_tasks t
    join public.crm_profiles p on p.id=(select auth.uid()) and p.is_active
      and p.role=((select auth.jwt())->'app_metadata'->>'role')
      and public.crm_role_has_module(p.role,'tasks')
    where t.id=p_task_id and (
      p.role in ('admin','directeur_operationnel','imperator')
      or (t.task_type='operations' and p.role in ('chef_plateau','responsable_formation')
        and ((t.creator_id=p.id or t.assigned_to_profile_id=p.id or p.id=any(t.participant_ids))
          or t.assigned_to_role in ('chef_plateau','responsable_formation')))
      or (t.task_type='recruitment' and p.role='rh'
        and (t.creator_id=p.id or t.assigned_to_profile_id=p.id or p.id=any(t.participant_ids)))
    )
  );
$function$
;
CREATE OR REPLACE FUNCTION public.crm_manager_task_can_write(p_task_id uuid, p_task_type text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.crm_profiles p
    where p.id=(select auth.uid()) and p.is_active
      and p.role=((select auth.jwt())->'app_metadata'->>'role')
      and public.crm_role_has_module(p.role,'tasks')
      and (
        p.role in ('admin','directeur_operationnel','imperator')
        or (p.role in ('chef_plateau','responsable_formation') and coalesce(p_task_type, (select t.task_type from public.crm_manager_tasks t where t.id=p_task_id))='operations')
        or (p.role='rh' and coalesce(p_task_type, (select t.task_type from public.crm_manager_tasks t where t.id=p_task_id))='recruitment')
      )
  );
$function$
;
create function public.crm_dot_block_direct() returns boolean language sql stable security definer set search_path to 'pg_catalog','public' as $$select exists(select 1 from public.crm_dot_identities where auth_user_id=auth.uid())$$;
insert into crm_profiles values (md5('admin')::uuid,'admin',true);
insert into crm_profiles values (md5('chef_plateau')::uuid,'chef_plateau',true);
insert into crm_profiles values (md5('responsable_formation')::uuid,'responsable_formation',true);
insert into crm_profiles values (md5('rh')::uuid,'rh',true);
insert into crm_profiles values (md5('directeur_operationnel')::uuid,'directeur_operationnel',true);
insert into crm_profiles values (md5('imperator')::uuid,'imperator',true);
insert into crm_profiles values (md5('caller')::uuid,'caller',true);
insert into crm_profiles values (md5('dot')::uuid,'dot',true);
insert into crm_dot_identities values (md5('dot')::uuid);
alter table crm_manager_tasks enable row level security;
grant usage on schema public,auth to authenticated,anon;
grant select,insert,update,delete on crm_manager_tasks to authenticated;
create policy cc_module_guard_crm_manager_tasks on public.crm_manager_tasks as RESTRICTIVE for ALL to authenticated using (crm_role_has_module(( SELECT ((auth.jwt() -> 'app_metadata'::text) ->> 'role'::text)), 'tasks'::text)) with check (crm_role_has_module(( SELECT ((auth.jwt() -> 'app_metadata'::text) ->> 'role'::text)), 'tasks'::text));
create policy crm_manager_tasks_insert on public.crm_manager_tasks as PERMISSIVE for INSERT to authenticated with check (((creator_id = ( SELECT auth.uid() AS uid)) AND crm_manager_task_can_write(id, task_type) AND crm_manager_task_assignment_ok(task_type, assigned_to_profile_id, assigned_to_role, participant_ids)));
create policy crm_manager_tasks_select on public.crm_manager_tasks as PERMISSIVE for SELECT to authenticated using (crm_manager_task_can_read(id));
create policy crm_manager_tasks_update on public.crm_manager_tasks as PERMISSIVE for UPDATE to authenticated using ((crm_manager_task_can_read(id) AND crm_manager_task_can_write(id, task_type))) with check ((crm_manager_task_can_read(id) AND crm_manager_task_can_write(id, task_type) AND crm_manager_task_assignment_ok(task_type, assigned_to_profile_id, assigned_to_role, participant_ids)));
create policy dot_no_direct_access on public.crm_manager_tasks as RESTRICTIVE for ALL to authenticated using ((NOT crm_dot_block_direct())) with check ((NOT crm_dot_block_direct()));

