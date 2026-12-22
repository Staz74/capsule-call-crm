-- Retour DDL ciblé après revue et sauvegarde des définitions. Ne modifie aucune donnée.
begin;
drop trigger crm_schedule_journal_changed on public.crm_state;
drop trigger crm_schedule_source_changed on public.crm_state;
drop trigger crm_guard_schedule_resurrection on public.crm_state;
drop trigger crm_validate_schedule_rules on public.crm_state;
drop function public.crm_schedule_journal_changed();
drop function public.crm_schedule_source_changed();
drop function public.crm_guard_schedule_resurrection();
drop function public.crm_validate_schedule_rules();
drop function crm_schedule_private.schedule_change_allowed(jsonb,jsonb);
drop schema crm_schedule_private;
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
end $function$;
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
$function$;
CREATE OR REPLACE FUNCTION public.crm_guard_archived_daily_task_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare archived jsonb;
begin
  if new.state_key <> 'tasks' then return new; end if;
  if jsonb_typeof(new.payload) is distinct from 'array' then
    raise exception 'Liste de tâches invalide' using errcode='PT409';
  end if;
  select payload into archived from public.crm_state where state_key='archivedEmployees' for share;
  if jsonb_typeof(archived) is distinct from 'array' then
    raise exception 'Archives indisponibles pour vérifier les tâches' using errcode='PT409';
  end if;
  if exists (
    select 1 from jsonb_array_elements(new.payload) n
    where coalesce(n->>'id','') ~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9]+$'
      and exists(select 1 from jsonb_array_elements(archived) a where a->>'id'=split_part(n->>'id',':',3))
      and not exists(select 1 from jsonb_array_elements(
        case when jsonb_typeof(old.payload)='array' then old.payload else '[]'::jsonb end) o
        where o->>'id'=n->>'id')
  ) then raise exception 'Tâche automatique pour une fiche archivée' using errcode='PT409'; end if;
  -- The generic state merge replaces whole records. An old tab may therefore
  -- restore the stale status and erase the cancellation reason on a text edit.
  if jsonb_typeof(old.payload)='array' and exists (
    select 1 from jsonb_array_elements(old.payload) o
    where coalesce(o->>'id','') ~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9]+$'
      and exists(select 1 from jsonb_array_elements(archived) a where a->>'id'=split_part(o->>'id',':',3))
      and lower(translate(normalize(btrim(coalesce(o->>'status','')), NFC),
        U&'\00C0\00E0\00C9\00E9\00C8\00E8','AaEeEe'))
        in ('annulee','annule','terminee','termine','completed','cancelled','canceled','done')
      and not exists (
        select 1 from jsonb_array_elements(new.payload) n
        where n->>'id'=o->>'id'
          and n->'status' is not distinct from o->'status'
          and n->'cancelled_reason' is not distinct from o->'cancelled_reason'
          and n->'employeeId' is not distinct from o->'employeeId'
          and n->'completedAt' is not distinct from o->'completedAt'
          and n->'completedOn' is not distinct from o->'completedOn'
          and n->'completedBy' is not distinct from o->'completedBy'
      )
  ) then raise exception 'Statut de tâche archivée modifié depuis un ancien onglet' using errcode='PT409'; end if;
  return new;
end $function$;
drop function public.crm_reconcile_daily_schedule();
drop function public.crm_reconcile_past_daily_completions();
drop function public.crm_daily_source_record(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb);
drop function public.crm_daily_schedule_expected(jsonb,jsonb,jsonb,jsonb);
drop function public.crm_schedule_recent(jsonb,date);
commit;
