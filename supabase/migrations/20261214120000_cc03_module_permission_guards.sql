-- Require configured module permissions at the database boundary.
-- Existing role-specific policies remain in force; restrictive policies only narrow them.
CREATE OR REPLACE FUNCTION public.crm_manager_task_assignees(p_task_type text)
 RETURNS TABLE(profile_id uuid, display_name text, role text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select p.id, coalesce(nullif(p.display_name,''),p.username), p.role
  from public.crm_profiles actor
  join public.crm_profiles p on p.is_active
  where actor.id=(select auth.uid()) and actor.is_active
    and actor.role=((select auth.jwt())->'app_metadata'->>'role')
    and public.crm_role_has_module(actor.role,'tasks')
    and p.role <> 'caller'
    and (
      (actor.role in ('admin','directeur_operationnel','imperator') and p.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation'))
      or (p_task_type='operations' and actor.role in ('chef_plateau','responsable_formation') and p.role in ('chef_plateau','responsable_formation'))
      or (p_task_type='recruitment' and actor.role='rh' and p.id=actor.id)
      or (p_task_type='recruitment' and actor.role in ('admin','directeur_operationnel','imperator') and p.role in ('admin','directeur_operationnel','imperator','rh'))
    )
  order by coalesce(nullif(p.display_name,''),p.username);
$function$;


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
$function$;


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
$function$;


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
$function$;


CREATE OR REPLACE FUNCTION public.crm_phase8_initialize_preparations(p_meeting_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid := (select auth.uid()); actor_role text := (select auth.jwt()->'app_metadata'->>'role');
  meeting_row public.crm_phase8_meetings%rowtype; person record; preparation_id uuid; linked_task_id uuid; inserted_count integer := 0;
begin
  if actor is null or actor_role not in ('admin','directeur_operationnel','imperator')
    or not exists(select 1 from public.crm_profiles p where p.id=actor and p.is_active and p.role=actor_role)
    or not public.crm_role_has_module(actor_role,'reports') then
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
$function$;


CREATE OR REPLACE FUNCTION public.crm_phase8_participants()
 RETURNS TABLE(profile_id uuid, display_name text, role text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select p.id,coalesce(nullif(p.display_name,''),p.username),p.role
  from public.crm_profiles actor join public.crm_profiles p on p.is_active
  where actor.id=(select auth.uid()) and actor.is_active
    and actor.role=((select auth.jwt())->'app_metadata'->>'role')
    and public.crm_role_has_module(actor.role,'reports')
    and actor.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation','rh')
    and p.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation','rh')
  order by p.role,coalesce(nullif(p.display_name,''),p.username);
$function$;

drop policy if exists cc_module_guard_crm_manager_tasks on public.crm_manager_tasks;
create policy cc_module_guard_crm_manager_tasks on public.crm_manager_tasks as restrictive for all to authenticated using (public.crm_role_has_module((select auth.jwt()->'app_metadata'->>'role'),'tasks')) with check (public.crm_role_has_module((select auth.jwt()->'app_metadata'->>'role'),'tasks'));

drop policy if exists cc_module_guard_crm_manager_task_events on public.crm_manager_task_events;
create policy cc_module_guard_crm_manager_task_events on public.crm_manager_task_events as restrictive for all to authenticated using (public.crm_role_has_module((select auth.jwt()->'app_metadata'->>'role'),'tasks')) with check (public.crm_role_has_module((select auth.jwt()->'app_metadata'->>'role'),'tasks'));

drop policy if exists cc_module_guard_crm_phase8_meetings on public.crm_phase8_meetings;
create policy cc_module_guard_crm_phase8_meetings on public.crm_phase8_meetings as restrictive for all to authenticated using (public.crm_role_has_module((select auth.jwt()->'app_metadata'->>'role'),'reports')) with check (public.crm_role_has_module((select auth.jwt()->'app_metadata'->>'role'),'reports'));

drop policy if exists cc_module_guard_crm_phase8_preparations on public.crm_phase8_preparations;
create policy cc_module_guard_crm_phase8_preparations on public.crm_phase8_preparations as restrictive for all to authenticated using (public.crm_role_has_module((select auth.jwt()->'app_metadata'->>'role'),'reports')) with check (public.crm_role_has_module((select auth.jwt()->'app_metadata'->>'role'),'reports'));

drop policy if exists cc_module_guard_crm_phase8_commitments on public.crm_phase8_commitments;
create policy cc_module_guard_crm_phase8_commitments on public.crm_phase8_commitments as restrictive for all to authenticated using (public.crm_role_has_module((select auth.jwt()->'app_metadata'->>'role'),'reports')) with check (public.crm_role_has_module((select auth.jwt()->'app_metadata'->>'role'),'reports'));
revoke execute on function public.crm_manager_task_assignment_ok(text,uuid,text,uuid[]) from public, anon;
grant execute on function public.crm_manager_task_assignment_ok(text,uuid,text,uuid[]) to authenticated;
