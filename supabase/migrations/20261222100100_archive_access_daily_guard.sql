-- Narrow archive action; general archive reads remain unchanged.
create or replace function public.crm_employee_archive_transition(
  p_employee_id text, p_action text, p_related jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  role_name text := (select auth.jwt())->'app_metadata'->>'role';
  active_rows jsonb; archive_rows jsonb; active_item jsonb; archive_item jsonb;
  restored jsonb; snapshot jsonb; affected integer;
begin
  if p_action is null or p_action not in ('archive','restore') or p_employee_id is null or p_employee_id = ''
    or not coalesce(public.crm_role_can_write_state(role_name,'employees'),false)
    or not coalesce(public.crm_role_can_write_state(role_name,'archivedEmployees'),false)
    or not exists (select 1 from public.crm_state_secure where state_key='employees')
  then raise exception 'Transition non autorisée' using errcode = '42501'; end if;
  -- Always lock in the same order for concurrent transitions.
  select payload into archive_rows from public.crm_state where state_key='archivedEmployees' for update;
  select payload into active_rows from public.crm_state where state_key='employees' for update;
  if jsonb_typeof(archive_rows) is distinct from 'array' or jsonb_typeof(active_rows) is distinct from 'array'
  then raise exception 'Listes collaborateurs indisponibles'; end if;
  select value into active_item from jsonb_array_elements(active_rows) where value->>'id'=p_employee_id limit 1;
  select value into archive_item from jsonb_array_elements(archive_rows) where value->>'id'=p_employee_id limit 1;
  if active_item is not null and archive_item is not null then
    raise exception 'Fiche présente dans les deux listes. Vérification requise.' using errcode='PT409';
  end if;
  if p_action='archive' then
    if active_item is null and archive_item is null then raise exception 'Fiche introuvable'; end if;
    snapshot := coalesce(archive_item, active_item ||
      jsonb_build_object('archivedAt',now(),'archivedBy',role_name,'previousStatus',active_item->>'status',
        'related',case when jsonb_typeof(p_related)='object' then p_related else '{}'::jsonb end));
    if archive_item is not null and active_item is not null then
      snapshot := snapshot || jsonb_build_object('lastActiveSnapshot',active_item);
    end if;
    select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb) into archive_rows
      from jsonb_array_elements(archive_rows) with ordinality a(value,ordinality) where value->>'id' is distinct from p_employee_id;
    archive_rows := jsonb_build_array(snapshot) || archive_rows;
    select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb) into active_rows
      from jsonb_array_elements(active_rows) with ordinality a(value,ordinality) where value->>'id' is distinct from p_employee_id;
  else
    if archive_item is null then raise exception 'Archive introuvable'; end if;
    restored := coalesce(active_item, archive_item) - 'archivedAt' - 'archivedBy' - 'previousStatus' - 'related' - 'lastActiveSnapshot';
    select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb) into archive_rows
      from jsonb_array_elements(archive_rows) with ordinality a(value,ordinality) where value->>'id' is distinct from p_employee_id;
    select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb) into active_rows
      from jsonb_array_elements(active_rows) with ordinality a(value,ordinality) where value->>'id' is distinct from p_employee_id;
    active_rows := jsonb_build_array(restored) || active_rows;
  end if;
  update public.crm_state set payload=archive_rows,updated_at=now(),updated_by=(select auth.uid()) where state_key='archivedEmployees';
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'Archive non enregistrée'; end if;
  update public.crm_state set payload=active_rows,updated_at=now(),updated_by=(select auth.uid()) where state_key='employees';
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'Fiche non enregistrée'; end if;
  select payload into active_rows from public.crm_state_secure where state_key='employees';
  if coalesce(public.crm_role_can_read_state(role_name,'archivedEmployees'),false) then
    select payload into archive_rows from public.crm_state_secure where state_key='archivedEmployees';
  else archive_rows := null; end if;
  return jsonb_build_object('employees',active_rows,'archivedEmployees',archive_rows);
end $$;

create or replace function public.crm_generate_daily_tasks()
returns integer language plpgsql security definer set search_path='' as $$
declare
  today date := (now() at time zone 'Europe/Zurich')::date;
  weekday integer := extract(isodow from (now() at time zone 'Europe/Zurich'))::integer;
  rules jsonb; employees jsonb; archived jsonb; tasks jsonb; original jsonb; employee jsonb; cfg jsonb;
  existing_task jsonb;
  days jsonb; item jsonb; kind text; target_key text; days_key text; action text; label text;
  target integer; day_count integer; day_index integer; quota integer; slot integer;
  task_id text; owner_name text; report_key text; report_title text; added integer:=0;
begin
  -- Serialize with the CRM's concurrent state merge. Never replace existing entries.
  select payload into tasks from public.crm_state where state_key='tasks' for update;
  if tasks is null or jsonb_typeof(tasks)<>'array' then return 0; end if;
  original:=tasks;
  select payload into archived from public.crm_state where state_key='archivedEmployees' for share;
  select payload into employees from public.crm_state where state_key='employees' for share;
  select payload into rules from public.crm_state where state_key='controlRules' for share;
  if rules is null or jsonb_typeof(employees) is distinct from 'array' then return 0; end if;

  for report_key,report_title in select * from (values
    ('dailyReport','Valider le rapport journalier'),('morning','Préparer la réunion du matin'),
    ('evening','Préparer la réunion du soir'),('trainingMeeting','Préparer la réunion formation'),
    ('urgentMeeting','Préparer la réunion urgence')) as x(k,t)
  loop
    if rules->'required'->report_key is distinct from 'true'::jsonb then continue; end if;
    days:=rules->'required'->(report_key||'Days');
    if jsonb_typeof(days) is distinct from 'array' or not days @> to_jsonb(array[weekday]) then continue; end if;
    task_id:='auto:'||report_key||':'||today;
    if exists(select 1 from jsonb_array_elements(tasks) t where t->>'id'=task_id) then continue; end if;
    if exists(select 1 from public.crm_state s cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) r
      where s.state_key='reports' and r->>'date'=today::text and r->>'kind'=
      case report_key when 'dailyReport' then 'Rapport journalier' when 'morning' then 'Réunion du matin' when 'evening' then 'Réunion du soir' when 'trainingMeeting' then 'Réunion formation' else 'Réunion urgence' end) then continue; end if;
    tasks:=tasks||jsonb_build_array(jsonb_build_object('id',task_id,'title',report_title,
      'desc','À réaliser aujourd’hui · ouvrir le formulaire et enregistrer le compte rendu.',
      'owner','Responsable','due',today,'status','À faire','priority','Normale','source','Contrôle','action',report_key));
    added:=added+1;
  end loop;

  for employee in select value from jsonb_array_elements(employees)
  loop
    if coalesce(employee->>'archivedAt','')<>'' or coalesce(employee->>'id','')='' or
      coalesce(employee->>'status','') not in ('Débutant','Autonome') then continue; end if;
    if jsonb_typeof(archived)='array' and exists (select 1 from jsonb_array_elements(archived) a where a->>'id'=employee->>'id') then continue; end if;
    cfg:=rules->'quality'->(case when employee->>'status'='Débutant' then 'beginner' else 'autonomy' end);
    owner_name:=coalesce(nullif(employee->>'manager',''),'Chef de plateau');
    for kind,target_key,days_key,action,label in select * from (values
      ('listen','listens','listenDays','quality','Finaliser les écoutes qualité'),
      ('coach','coaching','coachingDays','coaching','Réaliser le coaching')) as x(k,t,d,a,l)
    loop
      if coalesce(cfg->>target_key,'') !~ '^[0-9]{1,2}$' then continue; end if;
      target:=(cfg->>target_key)::integer;
      days:=cfg->days_key;
      if target<1 or jsonb_typeof(days) is distinct from 'array' then continue; end if;
      select count(*),count(*) filter(where d < weekday) into day_count,day_index
      from (select distinct (v #>> '{}')::integer d from jsonb_array_elements(days) v
        where (v #>> '{}') ~ '^[1-7]$') q;
      if day_count=0 or not days @> to_jsonb(array[weekday]) then continue; end if;
      quota:=target/day_count+case when day_index<target%day_count then 1 else 0 end;
      if quota<1 then continue; end if;
      for slot in 1..quota loop
        task_id:='auto:'||kind||':'||(employee->>'id')||':'||today||':'||slot;
        select value into existing_task from jsonb_array_elements(tasks) where value->>'id'=task_id limit 1;
        if found then
          if existing_task->>'status'='Annulée' and existing_task->>'cancelled_reason'='archive_review_confirmed' then
            select coalesce(jsonb_agg(case when value->>'id'=task_id then
              value || jsonb_build_object('status','À faire','restoredAt',now(),'updatedAt',now())
              else value end order by ordinality),'[]'::jsonb) into tasks
            from jsonb_array_elements(tasks) with ordinality x(value,ordinality);
          end if;
          continue;
        end if;
        tasks:=tasks||jsonb_build_array(jsonb_build_object('id',task_id,'title',label||' · '||coalesce(employee->>'name','')||
          case when quota>1 then ' · '||slot||'/'||quota else '' end,
          'desc','À réaliser aujourd’hui · objectif hebdomadaire '||target||'.',
          'owner',owner_name,'due',today,'status','À faire','priority','Normale','source','Contrôle',
          'action',action,'assignedRole','chef_plateau','employee',employee->>'name','employeeId',employee->'id'));
        added:=added+1;
      end loop;
    end loop;
  end loop;
  if tasks is distinct from original then
    update public.crm_state set payload=tasks,updated_at=now(),updated_by=null where state_key='tasks';
  end if;
  return added;
end $$;
