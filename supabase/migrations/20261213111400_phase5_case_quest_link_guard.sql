create or replace function public.crm_quality_open_problem_case(
  p_taxonomy_key text,p_taxonomy_group text,p_taxonomy_label text,
  p_employee_id text,p_employee_name text,p_observation_id text,p_observed_at timestamptz,p_quest_id uuid
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_id uuid; v_employee text;
begin
  select p.id into v_actor from public.crm_profiles p
  where p.id=(select auth.uid()) and p.is_active and p.role=((select auth.jwt())->'app_metadata'->>'role')
    and p.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation')
    and public.crm_role_has_module(p.role,'quality');
  v_employee:=coalesce(nullif(btrim(p_employee_id),''),nullif(btrim(p_employee_name),''));
  if v_actor is null or v_employee is null or nullif(btrim(p_employee_name),'') is null
    or nullif(btrim(p_observation_id),'') is null or p_observed_at is null or p_quest_id is null then
    raise exception 'A valid user, employee, listen, date, and quest are required';
  end if;
  if not exists(select 1 from public.crm_quest_taxonomy_links m
    join public.crm_quests parent on parent.id=m.parent_quest_id and parent.quest_type='main'
      and parent.scope='operations' and parent.status='active'
    join public.crm_quests q on q.parent_quest_id=parent.id and q.id=p_quest_id
      and q.quest_type='side' and q.origin='listen' and q.taxonomy_key=m.taxonomy_key
      and q.status='active' and q.scope='operations'
    where m.taxonomy_key=btrim(p_taxonomy_key) and m.taxonomy_group=btrim(p_taxonomy_group)
      and m.taxonomy_label=btrim(p_taxonomy_label)) then
    raise exception 'The listen category must be mapped to this active operations quest';
  end if;
  insert into public.crm_quality_problem_cases(taxonomy_key,taxonomy_group,taxonomy_label,employee_id,employee_name,quest_id,
    first_observation_id,last_observation_id,opened_at,last_observed_at)
  values(btrim(p_taxonomy_key),btrim(p_taxonomy_group),btrim(p_taxonomy_label),v_employee,btrim(p_employee_name),p_quest_id,
    btrim(p_observation_id),btrim(p_observation_id),p_observed_at,p_observed_at)
  on conflict(taxonomy_key,employee_id) where status='active'
  do update set employee_name=excluded.employee_name,last_observation_id=excluded.last_observation_id,
    last_observed_at=greatest(public.crm_quality_problem_cases.last_observed_at,excluded.last_observed_at),updated_at=now()
  returning id into v_id;
  return v_id;
end; $$;

revoke all on function public.crm_quality_open_problem_case(text,text,text,text,text,text,timestamptz,uuid) from public,anon;
grant execute on function public.crm_quality_open_problem_case(text,text,text,text,text,text,timestamptz,uuid) to authenticated;
