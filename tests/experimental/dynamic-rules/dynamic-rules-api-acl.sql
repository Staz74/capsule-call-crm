-- Authentification et données fictives pour PostgREST local uniquement.
create role authenticator login noinherit;
grant anon,authenticated to authenticator;
create schema auth;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb
$$;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt()->>'sub','')::uuid
$$;
grant usage on schema auth,public to anon,authenticated,service_role;
create table public.crm_profiles(id uuid primary key,role text not null,is_active boolean not null);
create table public.crm_dot_identities(auth_user_id uuid primary key);
alter table public.crm_profiles enable row level security;
alter table public.crm_state enable row level security;
grant select on public.crm_profiles to authenticated;
grant select,insert,update,delete on public.crm_state to authenticated,service_role;

CREATE OR REPLACE FUNCTION public.crm_dot_block_direct()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select exists(select 1 from public.crm_dot_identities where auth_user_id=auth.uid());
$function$
;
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
CREATE OR REPLACE FUNCTION public.crm_role_can_read_state(p_role text, p_state_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_role is distinct from ((select auth.jwt()) -> 'app_metadata' ->> 'role') then return false; end if;
  if not exists (
    select 1 from public.crm_profiles self
    where self.id = (select auth.uid()) and self.is_active and self.role = p_role
  ) then return false; end if;
  if p_role = 'admin' then return true; end if;
  if p_state_key in ('appPermissions','salaryAdjustments') then return false; end if;

  case
    when p_state_key = 'employees' then
      -- HR contracts and Formation use crm_state_secure projections, never this raw JSON row.
      if p_role in ('rh','responsable_formation') then return false; end if;
      return public.crm_role_has_module(p_role,'employees')
        or public.crm_role_has_module(p_role,'profile')
        or public.crm_role_has_module(p_role,'onboarding')
        or (p_role = 'rh' and public.crm_role_has_module(p_role,'contracts'));
    when p_state_key in ('candidates','archivedCandidates') then
      return public.crm_role_has_module(p_role,'candidates');
    when p_state_key = 'archivedEmployees' then
      return public.crm_role_has_module(p_role,'employee-archive');
    when p_state_key in ('tasks','taskHistory') then
      return public.crm_role_has_module(p_role,'tasks')
        or public.crm_role_has_module(p_role,'quality')
        or public.crm_role_has_module(p_role,'reports')
        or public.crm_role_has_module(p_role,'control')
        or public.crm_role_has_module(p_role,'employees')
        or public.crm_role_has_module(p_role,'onboarding');
    when p_state_key in ('qualityHistory','coachingHistory','appointmentReviewHistory') then
      return public.crm_role_has_module(p_role,'quality') or public.crm_role_has_module(p_role,'tasks');
    when p_state_key = 'onboardingHistory' then
      return public.crm_role_has_module(p_role,'onboarding');
    when p_state_key = 'attendanceHistory' then
      return p_role <> 'responsable_formation'
        and (public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile'));
    when p_state_key = 'reports' then
      return public.crm_role_has_module(p_role,'reports');
    when p_state_key = 'meetings' then
      return public.crm_role_has_module(p_role,'reports') or public.crm_role_has_module(p_role,'synthesis');
    when p_state_key = 'docs' then
      return public.crm_role_has_module(p_role,'documents');
    when p_state_key = 'kpiRows' then
      return public.crm_role_has_module(p_role,'performance') or public.crm_role_has_module(p_role,'kpi');
    when p_state_key = 'controlRules' then
      return public.crm_role_has_module(p_role,'control');
    when p_state_key = 'synthesisActions' then
      return public.crm_role_has_module(p_role,'synthesis');
    when p_state_key = 'trainingThemes' then
      return public.crm_role_has_module(p_role,'synthesis') or public.crm_role_has_module(p_role,'quality');
    when p_state_key = 'trainingAgenda' then
      return public.crm_role_has_module(p_role,'formationAgenda') or public.crm_role_has_module(p_role,'synthesis');
    when p_state_key = 'trainingHistory' then
      return public.crm_role_has_module(p_role,'formationAgenda')
        or public.crm_role_has_module(p_role,'synthesis')
        or public.crm_role_has_module(p_role,'quality');
    when p_state_key in ('trainingObservationArchive','trainingObservationArchiveInitialized') then
      return public.crm_role_has_module(p_role,'formationAgenda')
        or public.crm_role_has_module(p_role,'synthesis')
        or public.crm_role_has_module(p_role,'quality');
    when p_state_key like 'local:cc_onboarding_steps_%' then
      return public.crm_role_has_module(p_role,'onboarding');
    when p_state_key like 'local:cc_attendance_%' then
      return p_role <> 'responsable_formation'
        and (public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile'));
    else return false;
  end case;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.crm_role_can_write_state(p_role text, p_state_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  saved_permissions jsonb;
  label text;
begin
  if p_role is distinct from ((select auth.jwt()) -> 'app_metadata' ->> 'role') then return false; end if;
  if not exists (
    select 1 from public.crm_profiles self
    where self.id = (select auth.uid()) and self.is_active and self.role = p_role
  ) then return false; end if;
  if p_role = 'admin' then return true; end if;
  if p_role not in ('rh','chef_plateau','directeur_operationnel','imperator','responsable_formation') then return false; end if;

  case
    when p_state_key = 'synthesisActions' then return public.crm_role_has_module(p_role,'synthesis');
    when p_state_key = 'employees' then
      return p_role <> 'responsable_formation' and (
        public.crm_role_has_module(p_role,'employees')
        or public.crm_role_has_module(p_role,'profile')
        or public.crm_role_has_module(p_role,'onboarding')
      );
    when p_state_key in ('candidates','archivedCandidates') then return public.crm_role_has_module(p_role,'candidates');
    when p_state_key = 'archivedEmployees' then
      label := case
        when p_role = 'rh' then 'RH'
        when p_role = 'directeur_operationnel' then 'Directeur opérationnel'
        when p_role = 'imperator' then 'Imperator'
        when p_role = 'responsable_formation' then 'Responsable formation et qualité'
        else 'Chef de plateau'
      end;
      select payload into saved_permissions from public.crm_state where state_key = 'appPermissions';
      return p_role <> 'responsable_formation'
        and (public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile') or public.crm_role_has_module(p_role,'employee-archive'))
        and coalesce(saved_permissions->'deleteEmployeeRoles','["Administrateur"]'::jsonb) ? label;
    when p_state_key in ('tasks','taskHistory') then
      return public.crm_role_has_module(p_role,'tasks') or public.crm_role_has_module(p_role,'quality')
        or public.crm_role_has_module(p_role,'reports') or public.crm_role_has_module(p_role,'control')
        or public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'onboarding');
    when p_state_key in ('qualityHistory','coachingHistory') then return public.crm_role_has_module(p_role,'quality');
    when p_state_key = 'appointmentReviewHistory' then return p_role = 'chef_plateau' and (public.crm_role_has_module(p_role,'quality') or public.crm_role_has_module(p_role,'tasks'));
    when p_state_key = 'onboardingHistory' then return p_role <> 'responsable_formation' and public.crm_role_has_module(p_role,'onboarding');
    when p_state_key = 'attendanceHistory' then return p_role <> 'responsable_formation' and (public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile'));
    when p_state_key = 'reports' then return public.crm_role_has_module(p_role,'reports');
    when p_state_key = 'meetings' then return public.crm_role_has_module(p_role,'reports') or public.crm_role_has_module(p_role,'synthesis');
    when p_state_key = 'docs' then return p_role = 'rh' and public.crm_role_has_module(p_role,'documents');
    when p_state_key = 'kpiRows' then return p_role <> 'responsable_formation' and public.crm_role_has_module(p_role,'kpi');
    when p_state_key = 'controlRules' then return public.crm_role_has_module(p_role,'control');
    when p_state_key = 'trainingThemes' then return public.crm_role_has_module(p_role,'synthesis') or public.crm_role_has_module(p_role,'quality');
    when p_state_key = 'trainingAgenda' then
      return p_role in ('rh','chef_plateau','directeur_operationnel','imperator','responsable_formation')
        and (public.crm_role_has_module(p_role,'formationAgenda') or public.crm_role_has_module(p_role,'synthesis'));
    when p_state_key = 'trainingHistory' then
      return p_role in ('chef_plateau','responsable_formation')
        and (public.crm_role_has_module(p_role,'formationAgenda') or public.crm_role_has_module(p_role,'synthesis'));
    when p_state_key in ('trainingObservationArchive','trainingObservationArchiveInitialized') then
      return p_role in ('rh','chef_plateau','responsable_formation')
        and (public.crm_role_has_module(p_role,'formationAgenda') or public.crm_role_has_module(p_role,'synthesis') or public.crm_role_has_module(p_role,'quality'));
    when p_state_key like 'local:cc_onboarding_steps_%' then return p_role <> 'responsable_formation' and public.crm_role_has_module(p_role,'onboarding');
    when p_state_key like 'local:cc_attendance_%' then return p_role <> 'responsable_formation' and (public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile'));
    else return false;
  end case;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.crm_generate_daily_tasks()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$

;
CREATE OR REPLACE FUNCTION public.crm_merge_state(p_state_key text, p_base jsonb, p_next jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
 SET statement_timeout TO '30s'
AS $function$
declare
  current_payload jsonb;
  merged_payload jsonb;
  api_payload jsonb;
  manual_base jsonb;
  manual_next jsonb;
  manual_merged jsonb;
  base_item jsonb;
  next_item jsonb;
  item record;
  item_key text;
  item_id text;
  exists_in_next boolean;
  v_next jsonb;
  v_compact_ack boolean := false;
begin
  v_next := p_next;
  if jsonb_typeof(p_next) = 'object' and p_next ->> '__capsule_crm_merge_request' = 'v1' and p_next ? 'payload' then
    v_next := p_next -> 'payload';
    v_compact_ack := true;
  end if;
  select payload into current_payload
    from public.crm_state
    where state_key = p_state_key
    for update;

  if not found then
    insert into public.crm_state(state_key, payload, updated_by)
      values (p_state_key, coalesce(v_next, 'null'::jsonb), (select auth.uid()))
      returning payload into merged_payload;
    if v_compact_ack and v_next is not distinct from merged_payload then return jsonb_build_object('__capsule_crm_merge_ack','v1'); end if;
    return merged_payload;
  end if;

  merged_payload := current_payload;

  if p_state_key = 'kpiRows' and jsonb_typeof(v_next) = 'array' then
    select coalesce(jsonb_agg(value order by ordinality), '[]'::jsonb)
      into manual_base
      from jsonb_array_elements(case when jsonb_typeof(p_base) = 'array' then p_base else '[]'::jsonb end)
        with ordinality as b(value, ordinality)
      where coalesce(value ->> 'source', '') <> 'brokerlink-api';

    select coalesce(jsonb_agg(value order by ordinality), '[]'::jsonb)
      into manual_next
      from jsonb_array_elements(v_next) with ordinality as n(value, ordinality)
      where coalesce(value ->> 'source', '') <> 'brokerlink-api';

    select coalesce(jsonb_agg(value order by ordinality), '[]'::jsonb)
      into manual_merged
      from jsonb_array_elements(case when jsonb_typeof(current_payload) = 'array' then current_payload else '[]'::jsonb end)
        with ordinality as c(value, ordinality)
      where coalesce(value ->> 'source', '') <> 'brokerlink-api';

    if jsonb_array_length(manual_next) > 0 or jsonb_array_length(manual_base) = 0 then
      for item in select value from jsonb_array_elements(manual_base) loop
        base_item := item.value;
        item_id := coalesce(base_item ->> 'id', base_item ->> 'path', base_item::text);
        select exists (
          select 1 from jsonb_array_elements(manual_next) n(value)
          where coalesce(n.value ->> 'id', n.value ->> 'path', n.value::text) = item_id
        ) into exists_in_next;
        if not exists_in_next then
          select coalesce(jsonb_agg(m.value order by m.ordinality), '[]'::jsonb)
            into manual_merged
            from jsonb_array_elements(manual_merged) with ordinality m(value, ordinality)
            where coalesce(m.value ->> 'id', m.value ->> 'path', m.value::text) <> item_id;
        end if;
      end loop;

      for item in select value from jsonb_array_elements(manual_next) loop
        next_item := item.value;
        item_id := coalesce(next_item ->> 'id', next_item ->> 'path', next_item::text);
        select b.value into base_item
          from jsonb_array_elements(manual_base) b(value)
          where coalesce(b.value ->> 'id', b.value ->> 'path', b.value::text) = item_id
          limit 1;
        if not found or base_item is distinct from next_item then
          if exists (
            select 1 from jsonb_array_elements(manual_merged) m(value)
            where coalesce(m.value ->> 'id', m.value ->> 'path', m.value::text) = item_id
          ) then
            select coalesce(jsonb_agg(case
              when coalesce(m.value ->> 'id', m.value ->> 'path', m.value::text) = item_id then next_item
              else m.value end order by m.ordinality), '[]'::jsonb)
              into manual_merged
              from jsonb_array_elements(manual_merged) with ordinality m(value, ordinality);
          else
            manual_merged := manual_merged || jsonb_build_array(next_item);
          end if;
        end if;
      end loop;
    end if;

    with api_union as (
      select value, ordinality, 0 as source_priority
        from jsonb_array_elements(case when jsonb_typeof(current_payload) = 'array' then current_payload else '[]'::jsonb end)
          with ordinality as c(value, ordinality)
        where value ->> 'source' = 'brokerlink-api'
      union all
      select value, ordinality, 1 as source_priority
        from jsonb_array_elements(v_next) with ordinality as n(value, ordinality)
        where value ->> 'source' = 'brokerlink-api'
    ), keyed as (
      select value, ordinality, source_priority,
        case
          when coalesce(nullif(lower(trim(value ->> 'email')), ''), nullif(lower(trim(value ->> 'brokerlink_email')), '')) is not null
            and nullif(trim(value ->> 'date'), '') is not null
          then 'api:' || coalesce(nullif(lower(trim(value ->> 'email')), ''), lower(trim(value ->> 'brokerlink_email'))) || ':' || trim(value ->> 'date')
          else 'api:row:' || value::text
        end as row_key
      from api_union
    ), ranked as (
      select value, row_key,
        row_number() over (partition by row_key order by source_priority desc, ordinality desc) as rn
      from keyed
    )
    select coalesce(jsonb_agg(value order by row_key), '[]'::jsonb)
      into api_payload
      from ranked
      where rn = 1;

    merged_payload := api_payload || manual_merged;
  elsif jsonb_typeof(p_base) = 'array' and jsonb_typeof(v_next) = 'array' then
    for item in select value from jsonb_array_elements(p_base) loop
      base_item := item.value;
      item_id := coalesce(base_item ->> 'id', base_item ->> 'path', base_item::text);
      select exists (
        select 1 from jsonb_array_elements(v_next) n(value)
        where coalesce(n.value ->> 'id', n.value ->> 'path', n.value::text) = item_id
      ) into exists_in_next;
      if not exists_in_next then
        select coalesce(jsonb_agg(m.value order by m.ordinality), '[]'::jsonb)
          into merged_payload
          from jsonb_array_elements(merged_payload) with ordinality m(value, ordinality)
          where coalesce(m.value ->> 'id', m.value ->> 'path', m.value::text) <> item_id;
      end if;
    end loop;

    for item in select value from jsonb_array_elements(v_next) loop
      next_item := item.value;
      item_id := coalesce(next_item ->> 'id', next_item ->> 'path', next_item::text);
      select b.value into base_item
        from jsonb_array_elements(p_base) b(value)
        where coalesce(b.value ->> 'id', b.value ->> 'path', b.value::text) = item_id
        limit 1;
      if not found or base_item is distinct from next_item then
        if exists (
          select 1 from jsonb_array_elements(merged_payload) m(value)
          where coalesce(m.value ->> 'id', m.value ->> 'path', m.value::text) = item_id
        ) then
          select coalesce(jsonb_agg(case
            when coalesce(m.value ->> 'id', m.value ->> 'path', m.value::text) = item_id then next_item
            else m.value end order by m.ordinality), '[]'::jsonb)
            into merged_payload
            from jsonb_array_elements(merged_payload) with ordinality m(value, ordinality);
        else
          merged_payload := merged_payload || jsonb_build_array(next_item);
        end if;
      end if;
    end loop;
  elsif jsonb_typeof(p_base) = 'object' and jsonb_typeof(v_next) = 'object' then
    for item_key in select key from jsonb_object_keys(p_base) as keys(key) loop
      if not (v_next ? item_key)
        and (merged_payload ? item_key)
        and merged_payload -> item_key = p_base -> item_key then
        merged_payload := merged_payload - item_key;
      end if;
    end loop;
    for item in select key, value from jsonb_each(v_next) loop
      item_key := item.key;
      if not (p_base ? item_key) or p_base -> item_key is distinct from item.value then
        merged_payload := jsonb_set(merged_payload, array[item_key], item.value, true);
      end if;
    end loop;
  else
    merged_payload := v_next;
  end if;

  if merged_payload is not distinct from current_payload then
    if v_compact_ack and v_next is not distinct from current_payload then return jsonb_build_object('__capsule_crm_merge_ack','v1'); end if;
    return current_payload;
  end if;

  update public.crm_state
    set payload = merged_payload, updated_by = (select auth.uid()), updated_at = now()
    where state_key = p_state_key;
  if v_compact_ack and v_next is not distinct from merged_payload then return jsonb_build_object('__capsule_crm_merge_ack','v1'); end if;
  return merged_payload;
end;
$function$
;
revoke all on function public.crm_generate_daily_tasks() from public,anon,authenticated;
grant execute on function public.crm_generate_daily_tasks() to service_role;
revoke all on function public.crm_merge_state(text,jsonb,jsonb) from public,anon;
grant execute on function public.crm_merge_state(text,jsonb,jsonb) to authenticated,service_role;
revoke all on function public.crm_dot_block_direct(),public.crm_role_has_module(text,text),public.crm_role_can_read_state(text,text),public.crm_role_can_write_state(text,text) from public,anon;
grant execute on function public.crm_dot_block_direct(),public.crm_role_has_module(text,text),public.crm_role_can_read_state(text,text),public.crm_role_can_write_state(text,text) to authenticated,service_role;
create policy "crm_profiles_read_self" on public.crm_profiles as PERMISSIVE for SELECT to authenticated using ((id = ( SELECT auth.uid() AS uid)));
create policy "crm_state_active_users_read" on public.crm_state as PERMISSIVE for SELECT to authenticated using (crm_role_can_read_state(((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text), state_key));
create policy "crm_state_restrict_rh_quality_payloads" on public.crm_state as RESTRICTIVE for ALL to authenticated using (((((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text) <> 'rh'::text) OR (state_key <> ALL (ARRAY['qualityHistory'::text, 'coachingHistory'::text, 'appointmentReviewHistory'::text, 'kpiRows'::text])))) with check (((((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text) <> 'rh'::text) OR (state_key <> ALL (ARRAY['qualityHistory'::text, 'coachingHistory'::text, 'appointmentReviewHistory'::text, 'kpiRows'::text]))));
create policy "crm_state_restrict_rh_task_arrays" on public.crm_state as RESTRICTIVE for ALL to authenticated using (((((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text) <> 'rh'::text) OR (state_key <> ALL (ARRAY['tasks'::text, 'taskHistory'::text])))) with check (((((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text) <> 'rh'::text) OR (state_key <> ALL (ARRAY['tasks'::text, 'taskHistory'::text]))));
create policy "crm_state_role_delete" on public.crm_state as PERMISSIVE for DELETE to authenticated using (((EXISTS ( SELECT 1
   FROM crm_profiles s
  WHERE ((s.id = ( SELECT auth.uid() AS uid)) AND s.is_active AND (s.role = ((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text))))) AND crm_role_can_write_state(((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text), state_key)));
create policy "crm_state_role_insert" on public.crm_state as PERMISSIVE for INSERT to authenticated with check (((EXISTS ( SELECT 1
   FROM crm_profiles s
  WHERE ((s.id = ( SELECT auth.uid() AS uid)) AND s.is_active AND (s.role = ((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text))))) AND crm_role_can_write_state(((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text), state_key)));
create policy "crm_state_role_update" on public.crm_state as PERMISSIVE for UPDATE to authenticated using (((EXISTS ( SELECT 1
   FROM crm_profiles s
  WHERE ((s.id = ( SELECT auth.uid() AS uid)) AND s.is_active AND (s.role = ((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text))))) AND crm_role_can_write_state(((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text), state_key))) with check (((EXISTS ( SELECT 1
   FROM crm_profiles s
  WHERE ((s.id = ( SELECT auth.uid() AS uid)) AND s.is_active AND (s.role = ((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text))))) AND crm_role_can_write_state(((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text), state_key)));
create policy "dot_no_direct_access" on public.crm_profiles as RESTRICTIVE for ALL to authenticated using ((NOT crm_dot_block_direct())) with check ((NOT crm_dot_block_direct()));
create policy "dot_no_direct_access" on public.crm_state as RESTRICTIVE for ALL to authenticated using ((NOT crm_dot_block_direct())) with check ((NOT crm_dot_block_direct()));
