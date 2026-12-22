-- Révision isolée. Aucun changement de données pendant la migration.
do $preflight$
declare item record;
begin
  for item in select * from (values
    ('public.crm_generate_daily_tasks()','fffb3ac4072c0e4afce29af802fe57e6'),
    ('public.crm_merge_state(text,jsonb,jsonb)','f6d0cba3251b05a1f70cde01645716cc'),
    ('public.crm_guard_archived_daily_task_insert()','296302d48607ce1b19a802a1c0f60666'),
    ('public.crm_guard_archived_employee_reinsert()','28b074546c91786dd3ba66820578fdfe')
  ) x(signature, hash)
  loop
    if to_regprocedure(item.signature) is null then raise exception 'Fonction attendue absente : %',item.signature; end if;
    if md5(pg_get_functiondef(to_regprocedure(item.signature)))<>item.hash then
      raise exception 'Définition modifiée : %',item.signature;
    end if;
    if (select pg_get_userbyid(proowner) from pg_proc where oid=to_regprocedure(item.signature))<>'postgres' then
      raise exception 'Propriétaire modifié : %',item.signature;
    end if;
  end loop;
  if has_function_privilege('authenticated','public.crm_generate_daily_tasks()','execute')
    or not has_function_privilege('service_role','public.crm_generate_daily_tasks()','execute')
    or not has_function_privilege('authenticated','public.crm_merge_state(text,jsonb,jsonb)','execute')
    or not has_function_privilege('service_role','public.crm_merge_state(text,jsonb,jsonb)','execute') then
    raise exception 'Droits des fonctions modifiés';
  end if;
  if to_regnamespace('crm_schedule_private') is not null then raise exception 'Schéma déjà présent'; end if;
end $preflight$;

-- Évite l’inversion tâches → archives face à archivage → tâches.
-- La réconciliation transactionnelle de l’archivage assure ensuite l’annulation.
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
  select payload into archived from public.crm_state where state_key='archivedEmployees';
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
end $function$
;


-- Prototype local. Remplacement à signature et droits conservés après revue.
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

  -- Une modification concurrente du même groupe doit être arbitrée.
  if p_state_key='controlRules' and jsonb_typeof(current_payload)='object' then
    if jsonb_typeof(p_base) is distinct from 'object' or jsonb_typeof(v_next) is distinct from 'object' then
      if v_next is distinct from current_payload then
        raise exception 'Règles modifiées simultanément' using errcode='PT409';
      end if;
    elsif exists (
      select 1 from jsonb_object_keys(p_base||v_next) k
      where p_base->k is distinct from v_next->k
        and current_payload->k is distinct from p_base->k
        and current_payload->k is distinct from v_next->k
    ) then raise exception 'Règles modifiées simultanément' using errcode='PT409'; end if;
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

-- Recette isolée uniquement. Une preuve ambiguë ne clôture aucune obligation.
create function public.crm_schedule_recent(records jsonb, first_day date) returns jsonb
language sql immutable set search_path='' as $$
  select coalesce(jsonb_agg(r),'[]'::jsonb)
  from jsonb_array_elements(case when jsonb_typeof(records)='array' then records else '[]'::jsonb end) r
  where left(r->>'date',10)>=first_day::text
$$;
revoke all on function public.crm_schedule_recent(jsonb,date) from public,anon,authenticated;
create function public.crm_daily_source_record(t jsonb, employees jsonb, archived jsonb,
  quality jsonb, coaching jsonb, reports jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare id text:=coalesce(t->>'id',''); day text:=split_part(id,':',4);
  kind text:=split_part(id,':',2); slot integer; source jsonb; found_record jsonb;
  employee jsonb; unique_name boolean:=false; report_kind text;
begin
  if id ~ '^auto:(dailyReport|morning|evening|trainingMeeting|urgentMeeting):[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    day:=split_part(id,':',3);
    report_kind:=case kind when 'dailyReport' then 'Rapport journalier' when 'morning' then 'Réunion du matin'
      when 'evening' then 'Réunion du soir' when 'trainingMeeting' then 'Réunion formation' else 'Réunion urgence' end;
    if jsonb_typeof(reports) is distinct from 'array' then return null; end if;
    select r into found_record from jsonb_array_elements(reports) r
      where left(r->>'date',10)=day and r->>'kind'=report_kind order by r->>'id' limit 1;
    return found_record;
  end if;
  if id !~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9]{1,2}$'
    or split_part(id,':',3) is distinct from t->>'employeeId'
    or day is distinct from left(t->>'due',10) then return null; end if;
  slot:=split_part(id,':',5)::integer;
  if slot<1 or jsonb_typeof(employees) is distinct from 'array'
    or jsonb_typeof(archived) is distinct from 'array' then return null; end if;
  source:=case when kind='listen' then quality else coaching end;
  if jsonb_typeof(source) is distinct from 'array' then return null; end if;
  select e into employee from jsonb_array_elements(employees||archived) e where e->>'id'=t->>'employeeId' limit 1;
  select count(*)=1 into unique_name from jsonb_array_elements(employees||archived) e
    where lower(trim(coalesce(e->>'name','')))=lower(trim(coalesce(employee->>'name',''))) and coalesce(e->>'name','')<>'';
  -- Les créneaux explicitement liés sont réservés. Les autres preuves sont
  -- réparties sur les créneaux libres, une seule fois par enregistrement.
  with records as (
    select r,coalesce(nullif(r->>'qualityTaskId',''),nullif(r->>'coachingTaskId',''),nullif(r->>'taskId','')) linked
    from jsonb_array_elements(source) r
    where left(r->>'date',10)=day and (kind<>'listen' or coalesce(r->>'listenType','')<>'appointment_validation')
      and (r->>'employeeId'=t->>'employeeId' or
        (nullif(r->>'employeeId','') is null and unique_name and lower(trim(coalesce(r->>'employee','')))=lower(trim(coalesce(employee->>'name','')))))
  ), linked as (
    select r,case when split_part(linked,':',1)='auto' and split_part(linked,':',2)=kind
      and split_part(linked,':',3)=t->>'employeeId' and split_part(linked,':',4)=day
      and split_part(linked,':',5) ~ '^[0-9]{1,2}$' then split_part(linked,':',5)::integer end n
    from records where linked is not null
  ), free_slots as (
    select n,row_number() over(order by n) rn from generate_series(1,99) n
      where not exists(select 1 from linked l where l.n=n)
  ), unlinked as (
    select r,row_number() over(order by coalesce(r->>'createdAt',''),coalesce(r->>'id','')) rn
    from records where linked is null and nullif(r->>'id','') is not null
  )
  select r into found_record from (
    select r,0 priority from linked where n=slot
    union all select u.r,1 from unlinked u join free_slots f on f.rn=u.rn where f.n=slot
  ) q order by priority limit 1;
  return found_record;
end $$;
revoke all on function public.crm_daily_source_record(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb) from public,anon,authenticated;

-- Équivalent serveur de reconcileDailyCompletions pour les jours passés.
-- Une entrée de journal et ses sources doivent toutes être présentes.
create function public.crm_reconcile_past_daily_completions() returns integer
language plpgsql security definer set search_path='' as $$
declare
  today date:=(now() at time zone 'Europe/Zurich')::date;
  tasks jsonb; journal jsonb; quality jsonb; coaching jsonb; reports jsonb; employees jsonb;
  t jsonb; h jsonb; day text; kind text; qid text; cid text; verified boolean;
  changes jsonb:='{}'; result jsonb; n integer:=0; slot integer; employee_name text;
  journal_index jsonb; quality_ids jsonb; coaching_ids jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('capsule_daily_schedule',0));
  select payload into tasks from public.crm_state where state_key='tasks' for update;
  select payload into journal from public.crm_state where state_key='taskHistory';
  select payload into quality from public.crm_state where state_key='qualityHistory';
  select payload into coaching from public.crm_state where state_key='coachingHistory';
  select payload into reports from public.crm_state where state_key='reports';
  select payload into employees from public.crm_state where state_key='employees';
  if jsonb_typeof(tasks) is distinct from 'array' or jsonb_typeof(journal) is distinct from 'array'
    or jsonb_typeof(quality) is distinct from 'array' or jsonb_typeof(coaching) is distinct from 'array'
    or jsonb_typeof(reports) is distinct from 'array' or jsonb_typeof(employees) is distinct from 'array' then return 0; end if;
  select coalesce(jsonb_object_agg(q.task_id,q.entry),'{}') into journal_index from (
    select j->>'taskId' task_id,(jsonb_agg(j))->0 entry from jsonb_array_elements(journal) j
    where nullif(j->>'taskId','') is not null and coalesce(j->>'completedAt','') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
    group by j->>'taskId' having count(*)=1
  ) q;
  select coalesce(jsonb_object_agg(r->>'id',true),'{}') into quality_ids from jsonb_array_elements(quality) r where r->>'id' is not null;
  select coalesce(jsonb_object_agg(r->>'id',true),'{}') into coaching_ids from jsonb_array_elements(coaching) r where r->>'id' is not null;
  for t in select value from jsonb_array_elements(tasks)
    where coalesce(value->>'status','') in ('À faire','En cours') and left(value->>'due',10)<today::text
      and coalesce(value->>'reopenedAt',value->>'reopened_at','')=''
      and coalesce(value->>'id','') ~ '^auto:(dailyReport|morning|evening|trainingMeeting|urgentMeeting|listen|coach):'
  loop
    day:=left(t->>'due',10); kind:=split_part(t->>'id',':',2); verified:=false;
    h:=journal_index->(t->>'id');if h is null then continue; end if;
    if kind in ('dailyReport','morning','evening','trainingMeeting','urgentMeeting')
      and t->>'id'='auto:'||kind||':'||day then
      verified:=exists(select 1 from jsonb_array_elements(reports) r where left(r->>'date',10)=day and r->>'kind'=
        case kind when 'dailyReport' then 'Rapport journalier' when 'morning' then 'Réunion du matin'
        when 'evening' then 'Réunion du soir' when 'trainingMeeting' then 'Réunion formation' else 'Réunion urgence' end);
    elsif kind='listen' and t->>'id' ~ '^auto:listen:[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9]{1,2}$' then
      qid:=h->'details'->'quality'->>'id';cid:=h->'details'->'coaching'->>'id';
      verified:=qid is not null and cid is not null and quality_ids ? qid and coaching_ids ? cid;
    elsif kind='coach' and t->>'id' ~ '^auto:coach:[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9]{1,2}$' then
      employee_name:=lower(trim(coalesce(t->>'employee',h->'details'->>'employee','')));
      slot:=split_part(t->>'id',':',5)::integer;
      verified:=employee_name<>'' and slot>0
        and (select count(*) from jsonb_array_elements(employees) e where lower(trim(coalesce(e->>'name','')))=employee_name)=1
        and (select count(*) from jsonb_array_elements(coaching) r where left(r->>'date',10)=day
          and lower(trim(coalesce(r->>'employee','')))=employee_name)>=slot;
    end if;
    if verified then
      changes:=jsonb_set(changes,array[t->>'id'],t||jsonb_build_object('status','Terminée',
        'completedAt',h->'completedAt','completedOn',coalesce(h->'completedOn',to_jsonb(day)),
        'completedBy',coalesce(h->>'owner',t->>'owner')),true);n:=n+1;
    end if;
  end loop;
  if n>0 then
    select jsonb_agg(coalesce(changes->(value->>'id'),value) order by ordinality) into result
      from jsonb_array_elements(tasks) with ordinality;
    update public.crm_state set payload=result,updated_at=now(),updated_by=null where state_key='tasks';
  end if;
  return n;
end $$;
revoke all on function public.crm_reconcile_past_daily_completions() from public,anon,authenticated;


-- Prototype local à réviser. Aucune migration appliquée en production.
create or replace function public.crm_generate_daily_tasks()
returns integer language plpgsql security definer set search_path='' as $$
declare
  today date := (now() at time zone 'Europe/Zurich')::date;
  weekday integer := extract(isodow from (now() at time zone 'Europe/Zurich'))::integer;
  rules jsonb; employees jsonb; archived jsonb; tasks jsonb; original jsonb; employee jsonb; cfg jsonb;
  quality jsonb; coaching jsonb; reports jsonb; evidence jsonb; task_index jsonb; additions jsonb:='[]';
  existing_task jsonb;
  days jsonb; item jsonb; kind text; target_key text; days_key text; action text; label text;
  target integer; day_count integer; day_index integer; quota integer; slot integer;
  task_id text; owner_name text; report_key text; report_title text; added integer:=0;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('capsule_daily_schedule',0));
  perform public.crm_reconcile_daily_schedule();
  perform public.crm_reconcile_past_daily_completions();
  -- Serialize with the CRM's concurrent state merge. Never replace existing entries.
  select payload into tasks from public.crm_state where state_key='tasks' for update;
  if tasks is null or jsonb_typeof(tasks)<>'array' then return 0; end if;
  original:=tasks;
  select payload into archived from public.crm_state where state_key='archivedEmployees';
  select payload into employees from public.crm_state where state_key='employees';
  select payload into rules from public.crm_state where state_key='controlRules';
  select payload into quality from public.crm_state where state_key='qualityHistory';
  select payload into coaching from public.crm_state where state_key='coachingHistory';
  select payload into reports from public.crm_state where state_key='reports';
  quality:=public.crm_schedule_recent(quality,today);
  coaching:=public.crm_schedule_recent(coaching,today);
  reports:=public.crm_schedule_recent(reports,today);
  if rules is null or jsonb_typeof(employees) is distinct from 'array' then return 0; end if;
  select coalesce(jsonb_object_agg(t->>'id',t),'{}'::jsonb) into task_index
    from jsonb_array_elements(tasks) t where nullif(t->>'id','') is not null;

  for report_key,report_title in select * from (values
    ('dailyReport','Valider le rapport journalier'),('morning','Préparer la réunion du matin'),
    ('evening','Préparer la réunion du soir'),('trainingMeeting','Préparer la réunion formation'),
    ('urgentMeeting','Préparer la réunion urgence')) as x(k,t)
  loop
    if rules->'required'->report_key is distinct from 'true'::jsonb then continue; end if;
    days:=rules->'required'->(report_key||'Days');
    if jsonb_typeof(days) is distinct from 'array' or not days @> to_jsonb(array[weekday]) then continue; end if;
    task_id:='auto:'||report_key||':'||today;
    if task_index ? task_id then continue; end if;
    if exists(select 1 from public.crm_state s cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) r
      where s.state_key='reports' and r->>'date'=today::text and r->>'kind'=
      case report_key when 'dailyReport' then 'Rapport journalier' when 'morning' then 'Réunion du matin' when 'evening' then 'Réunion du soir' when 'trainingMeeting' then 'Réunion formation' else 'Réunion urgence' end) then continue; end if;
    additions:=additions||jsonb_build_array(jsonb_build_object('id',task_id,'title',report_title,
      'desc','À réaliser aujourd’hui · ouvrir le formulaire et enregistrer le compte rendu.',
      'owner','Responsable','due',today,'status','À faire','priority','Normale','source','Contrôle','action',report_key,'assignedRole','chef_plateau'));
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
      quota:=case when kind='listen' then 1 else target/day_count+case when day_index<target%day_count then 1 else 0 end end;
      if quota<1 then continue; end if;
      for slot in 1..quota loop
        task_id:='auto:'||kind||':'||(employee->>'id')||':'||today||':'||slot;
        existing_task:=task_index->task_id;
        if existing_task is not null then
          if existing_task->>'status'='Annulée' and existing_task->>'cancelled_reason'='archive_review_confirmed' then
            select coalesce(jsonb_agg(case when value->>'id'=task_id then
              value || jsonb_build_object('status','À faire','restoredAt',now(),'updatedAt',now())
              else value end order by ordinality),'[]'::jsonb) into tasks
            from jsonb_array_elements(tasks) with ordinality x(value,ordinality);
          end if;
          continue;
        end if;
        evidence:=public.crm_daily_source_record(jsonb_build_object('id',task_id,'employeeId',employee->'id','due',today),
          employees,archived,quality,coaching,reports);
        existing_task:=jsonb_build_object('id',task_id,'title',label||' · '||coalesce(employee->>'name','')||
          case when quota>1 then ' · '||slot||'/'||quota else '' end,
          'desc','À réaliser aujourd’hui · objectif hebdomadaire '||target||'.',
          'owner',owner_name,'due',today,'status','À faire','priority','Normale','source','Contrôle',
          'action',action,'assignedRole','chef_plateau','employee',employee->>'name','employeeId',employee->'id');
        if evidence is not null then
          existing_task:=existing_task||jsonb_build_object('status','En cours');
        end if;
        additions:=additions||jsonb_build_array(existing_task);
        added:=added+1;
      end loop;
    end loop;
  end loop;
  tasks:=tasks||additions;
  if tasks is distinct from original then
    update public.crm_state set payload=tasks,updated_at=now(),updated_by=null where state_key='tasks';
  end if;
  perform public.crm_reconcile_daily_schedule();
  return added;
end $$;


-- Prototype isolé. À fusionner avec la définition révisée du générateur après revue.
create function public.crm_validate_schedule_rules() returns trigger
language plpgsql security invoker set search_path='' as $$
declare stage text; kind text; day_key text; days jsonb; n integer;
begin
  for stage in select unnest(array['beginner','autonomy']) loop
    for kind,day_key in select * from (values ('listens','listenDays'),('coaching','coachingDays')) x(k,d) loop
      if old.payload->'quality'->stage->kind is distinct from new.payload->'quality'->stage->kind
        or old.payload->'quality'->stage->day_key is distinct from new.payload->'quality'->stage->day_key then
        days:=new.payload->'quality'->stage->day_key;
        if jsonb_typeof(days) is distinct from 'array' then
          raise exception 'Calendrier incomplet' using errcode='PT409'; end if;
        if exists(select 1 from jsonb_array_elements(days) d where (d #>> '{}') !~ '^[1-7]$') then
          raise exception 'Jour invalide' using errcode='PT409'; end if;
        select count(distinct d) into n from jsonb_array_elements(days) d;
        if n<>jsonb_array_length(days) or new.payload->'quality'->stage->>kind is distinct from n::text then
          raise exception 'Le total doit correspondre aux jours sélectionnés' using errcode='PT409'; end if;
      end if;
    end loop;
  end loop;
  return new;
end $$;
create trigger crm_validate_schedule_rules before update of payload on public.crm_state
for each row when(new.state_key='controlRules') execute function public.crm_validate_schedule_rules();

create function public.crm_daily_schedule_expected(
  t jsonb, employees jsonb, archived jsonb, rules jsonb
) returns boolean language plpgsql stable set search_path='' as $$
declare
  employee jsonb; cfg jsonb; days jsonb; d date; kind text; target_key text; days_key text;
  target integer; day_count integer; day_index integer; quota integer; slot integer;
begin
  if jsonb_typeof(rules) is distinct from 'object' then return null; end if;
  if coalesce(t->>'id','') ~ '^auto:(dailyReport|morning|evening|trainingMeeting|urgentMeeting):[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    kind:=split_part(t->>'id',':',2);
    begin d:=split_part(t->>'id',':',3)::date; exception when others then return null; end;
    if d::text is distinct from left(t->>'due',10) then return null; end if;
    if rules->'required'->kind='false'::jsonb then return false; end if;
    if rules->'required'->kind is distinct from 'true'::jsonb then return null; end if;
    days:=rules->'required'->(kind||'Days');
    if jsonb_typeof(days) is distinct from 'array' then return null; end if;
    return days @> to_jsonb(array[extract(isodow from d)::integer]);
  end if;
  if jsonb_typeof(employees) is distinct from 'array' or jsonb_typeof(archived) is distinct from 'array'
    or jsonb_typeof(rules) is distinct from 'object' then return null; end if;
  if coalesce(t->>'id','') !~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9]{1,2}$'
    or split_part(t->>'id',':',3) is distinct from t->>'employeeId'
    or split_part(t->>'id',':',4) is distinct from left(t->>'due',10) then return null; end if;
  begin d:=split_part(t->>'id',':',4)::date;
  exception when others then return null; end;
  kind:=split_part(t->>'id',':',2); slot:=split_part(t->>'id',':',5)::integer;
  if slot<1 then return null; end if;
  if exists(select 1 from jsonb_array_elements(archived) a where a->>'id'=t->>'employeeId') then return false; end if;
  if (select count(*) from jsonb_array_elements(employees) e where e->>'id'=t->>'employeeId')<>1 then return false; end if;
  select e into employee from jsonb_array_elements(employees) e where e->>'id'=t->>'employeeId';
  if coalesce(employee->>'archivedAt','')<>'' or coalesce(employee->>'status','') not in ('Débutant','Autonome') then return false; end if;
  cfg:=rules->'quality'->(case when employee->>'status'='Débutant' then 'beginner' else 'autonomy' end);
  target_key:=case when kind='listen' then 'listens' else 'coaching' end;
  days_key:=case when kind='listen' then 'listenDays' else 'coachingDays' end;
  days:=cfg->days_key;
  if jsonb_typeof(days) is distinct from 'array' or coalesce(cfg->>target_key,'') !~ '^[0-9]{1,2}$' then return null; end if;
  if exists(select 1 from jsonb_array_elements(days) x where (x #>> '{}') !~ '^[1-7]$') then return null; end if;
  target:=(cfg->>target_key)::integer;
  select count(*),count(*) filter(where n<extract(isodow from d)::integer) into day_count,day_index
  from (select distinct (x #>> '{}')::integer n from jsonb_array_elements(days) x) q;
  if target=0 or day_count=0 or not days @> to_jsonb(array[extract(isodow from d)::integer]) then return false; end if;
  quota:=case when kind='listen' then 1 else target/day_count+case when day_index<target%day_count then 1 else 0 end end;
  return slot<=quota;
end $$;

create function public.crm_reconcile_daily_schedule() returns integer
language plpgsql security definer set search_path='' as $$
declare
  today date:=(now() at time zone 'Europe/Zurich')::date;
  employees jsonb; archived jsonb; rules jsonb; tasks jsonb; history jsonb; reports jsonb; evidence jsonb;
  task_history jsonb; history_changed boolean:=false; changes jsonb:='{}'; result jsonb; t jsonb; expected boolean; changed integer:=0; next_task jsonb; base_task jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('capsule_daily_schedule',0));
  select payload into tasks from public.crm_state where state_key='tasks' for update;
  select payload into employees from public.crm_state where state_key='employees';
  select payload into archived from public.crm_state where state_key='archivedEmployees';
  select payload into rules from public.crm_state where state_key='controlRules';
  select payload into history from public.crm_state where state_key='qualityHistory';
  if jsonb_typeof(tasks) is distinct from 'array' or jsonb_typeof(history) is distinct from 'array' then return 0; end if;
  -- Les historiques de coaching sont également nécessaires avant toute annulation.
  declare coaching jsonb;
  begin
    select payload into coaching from public.crm_state where state_key='coachingHistory';
    -- Relire le journal sous verrou avant de construire son remplacement.
    select payload into task_history from public.crm_state where state_key='taskHistory' for update;
    select payload into reports from public.crm_state where state_key='reports';
    if jsonb_typeof(coaching) is distinct from 'array' or jsonb_typeof(task_history) is distinct from 'array'
      or jsonb_typeof(reports) is distinct from 'array' then return 0; end if;
    history:=public.crm_schedule_recent(history,today);
    coaching:=public.crm_schedule_recent(coaching,today);
    reports:=public.crm_schedule_recent(reports,today);
    for t in select value from jsonb_array_elements(tasks)
      where left(value->>'due',10)>=today::text and coalesce(value->>'id','') ~ '^auto:(listen|coach|dailyReport|morning|evening|trainingMeeting|urgentMeeting):' loop
      next_task:=t;
      if (coalesce(t->>'id','') ~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9]{1,2}$'
        or coalesce(t->>'id','') ~ '^auto:(dailyReport|morning|evening|trainingMeeting|urgentMeeting):[0-9]{4}-[0-9]{2}-[0-9]{2}$')
        and (t->>'assignedRole'='chef_plateau' or (t->>'source'='Contrôle' and t->>'action'=split_part(t->>'id',':',2)))
        and normalize(coalesce(t->>'status',''),NFC) in ('À faire','A faire','En cours','Annulée')
      then
        expected:=public.crm_daily_schedule_expected(t,employees,archived,rules);
        evidence:=public.crm_daily_source_record(t,employees,archived,history,coaching,reports);
        if evidence is not null and (normalize(coalesce(t->>'status',''),NFC) in ('À faire','A faire','En cours')
          or (expected is true and t->>'status'='Annulée' and t->>'cancelled_reason'='schedule_review_confirmed')) then
          base_task:=case when t->>'status'='Annulée' then
            (t-'cancelled_reason'-'cancelledAt')||jsonb_build_object('previous_cancelled_reason',t->'cancelled_reason',
              'previous_cancelled_at',t->'cancelledAt','restoredAt',now()) else t end;
          if split_part(t->>'id',':',2)='listen' and not exists(
            select 1 from jsonb_array_elements(task_history) h
            where h->>'taskId'=t->>'id' and coalesce(h->>'completedAt','')<>''
          ) then
            next_task:=base_task||jsonb_build_object('status','En cours','qualityObservationIds',
              (select coalesce(jsonb_agg(distinct v),'[]'::jsonb) from (
                select v from jsonb_array_elements(coalesce(t->'qualityObservationIds','[]')) v
                union all select evidence->'id') ids));
          else
            next_task:=base_task||jsonb_build_object('status','Terminée','completedOn',left(t->>'due',10),'completionSourceKind','record','completionSourceId',evidence->'id');
            if evidence->>'createdAt' is not null then next_task:=next_task||jsonb_build_object('completedAt',evidence->>'createdAt'); end if;
            if not exists(select 1 from jsonb_array_elements(task_history) h where h->>'taskId'=t->>'id' and coalesce(h->>'completedAt','')<>'') then
              task_history:=task_history||jsonb_build_array(jsonb_build_object(
                'id','auto-completion:'||(t->>'id'),'taskId',t->>'id','title',t->>'title',
                'owner',t->>'owner','source',t->>'source','employee',t->>'employee','employeeId',t->'employeeId',
                'completedAt',now(),'completedOn',left(t->>'due',10),'summary','Enregistrement lié réalisé.',
                'details',jsonb_build_object('sourceId',evidence->'id')));
              history_changed:=true;
            end if;
          end if;
        elsif expected is false and normalize(t->>'status',NFC) in ('À faire','A faire')
          and coalesce(t->'qualityObservationIds','[]'::jsonb)='[]'::jsonb
          and not exists(select 1 from unnest(array['startedAt','startedOn','startedBy','completedAt','completedOn','completedBy','reopenedAt']) k where coalesce(t->>k,'')<>'')
          and not exists(select 1 from jsonb_array_elements(task_history) h where h->>'taskId'=t->>'id')
        then
          next_task:=t||jsonb_build_object('status','Annulée','cancelled_reason','schedule_review_confirmed','cancelledAt',now());
        elsif expected is true and t->>'status'='Annulée' and t->>'cancelled_reason'='schedule_review_confirmed' then
          next_task:=(t-'cancelled_reason'-'cancelledAt')||jsonb_build_object(
            'status','À faire','previous_cancelled_reason',t->'cancelled_reason',
            'previous_cancelled_at',t->'cancelledAt','restoredAt',now());
        end if;
      end if;
      if next_task is distinct from t then
        changed:=changed+1; changes:=jsonb_set(changes,array[t->>'id'],next_task,true);
      end if;
    end loop;
  end;
  if changed>0 then
    select jsonb_agg(coalesce(changes->(value->>'id'),value) order by ordinality) into result
      from jsonb_array_elements(tasks) with ordinality;
    update public.crm_state set payload=result,updated_at=now(),updated_by=null where state_key='tasks';
  end if;
  if history_changed then
    update public.crm_state set payload=task_history,updated_at=now(),updated_by=null where state_key='taskHistory';
  end if;
  return changed;
end $$;

-- Schéma privé, non exposé par la Data API. Le contrôle ne retourne aucune donnée métier.
create schema crm_schedule_private;
revoke all on schema crm_schedule_private from public,anon;
grant usage on schema crm_schedule_private to authenticated,service_role;
create function crm_schedule_private.schedule_change_allowed(old_payload jsonb,new_payload jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare employees jsonb; archived jsonb; rules jsonb; quality jsonb; coaching jsonb; reports jsonb;
  new_by_id jsonb; old_by_id jsonb; t jsonb; previous jsonb; expected boolean;
begin
  if jsonb_typeof(old_payload) is distinct from 'array' or jsonb_typeof(new_payload) is distinct from 'array' then return false; end if;
  select coalesce(jsonb_object_agg(n->>'id',n),'{}'::jsonb) into new_by_id
    from jsonb_array_elements(new_payload) n where nullif(n->>'id','') is not null;
  select coalesce(jsonb_object_agg(n->>'id',n),'{}'::jsonb) into old_by_id
    from jsonb_array_elements(old_payload) n where nullif(n->>'id','') is not null;
  if exists(select 1 from jsonb_array_elements(old_payload) o
    where o->>'completionSourceKind'='record' and o->>'status'='Terminée'
      and ((new_by_id->(o->>'id')) is null or new_by_id->(o->>'id')->>'status' is distinct from 'Terminée')
      and coalesce(new_by_id->(o->>'id')->>'reopenedAt','')='') then return false; end if;
  select payload into employees from public.crm_state where state_key='employees';
  select payload into archived from public.crm_state where state_key='archivedEmployees';
  select payload into rules from public.crm_state where state_key='controlRules';
  select payload into quality from public.crm_state where state_key='qualityHistory';
  select payload into coaching from public.crm_state where state_key='coachingHistory';
  select payload into reports from public.crm_state where state_key='reports';
  quality:=public.crm_schedule_recent(quality,(now() at time zone 'Europe/Zurich')::date);
  coaching:=public.crm_schedule_recent(coaching,(now() at time zone 'Europe/Zurich')::date);
  reports:=public.crm_schedule_recent(reports,(now() at time zone 'Europe/Zurich')::date);
  -- Un ancien client ne peut créer une obligation désactivée ou rouvrir
  -- un créneau déjà réalisé à partir d’une preuve source.
  for t in select value from jsonb_array_elements(new_payload)
    where coalesce(value->>'id','') ~ '^auto:(listen|coach|dailyReport|morning|evening|trainingMeeting|urgentMeeting):'
      and left(value->>'due',10)>=(now() at time zone 'Europe/Zurich')::date::text
      and normalize(coalesce(value->>'status',''),NFC) in ('À faire','A faire')
  loop
    previous:=old_by_id->(t->>'id');
    if previous is null or previous->'status' is distinct from t->'status' then
      expected:=public.crm_daily_schedule_expected(t,employees,archived,rules);
      if expected is false or (public.crm_daily_source_record(t,employees,archived,quality,coaching,reports) is not null
        and (coalesce(t->>'reopenedAt','')='' or t->'reopenedAt' is not distinct from previous->'reopenedAt')) then
        return false;
      end if;
    end if;
  end loop;
  if exists(
    select 1 from jsonb_array_elements(old_payload) o
    cross join lateral (select new_by_id->(o->>'id') n) x
    where o->>'cancelled_reason' in ('daily_reset_confirmed','schedule_review_confirmed')
      and normalize(coalesce(o->>'status',''),NFC) in ('Annulée','Annulee')
      and (x.n is null or x.n->'status' is distinct from o->'status' or x.n->'cancelled_reason' is distinct from o->'cancelled_reason'
        or x.n->'employeeId' is distinct from o->'employeeId')
      and (
        o->>'cancelled_reason'='schedule_review_confirmed'
        and (normalize(coalesce(x.n->>'status',''),NFC)='À faire'
          or (x.n->>'status'='En cours' and split_part(o->>'id',':',2)='listen'
            and public.crm_daily_source_record(o,employees,archived,quality,coaching,reports) is not null)
          or (x.n->>'status'='Terminée' and x.n->>'completionSourceKind'='record'
            and public.crm_daily_source_record(o,employees,archived,quality,coaching,reports) is not null))
        and (x.n->>'employeeId') is not distinct from (o->>'employeeId')
        and left(o->>'due',10)>=(now() at time zone 'Europe/Zurich')::date::text
        and public.crm_daily_schedule_expected(o,employees,archived,rules) is true
      ) is not true
  ) then return false; end if;
  return true;
end $$;
revoke all on function crm_schedule_private.schedule_change_allowed(jsonb,jsonb) from public,anon;
grant execute on function crm_schedule_private.schedule_change_allowed(jsonb,jsonb) to authenticated,service_role;

-- Garde invocateur sans exception accessible aux clients.
create function public.crm_guard_schedule_resurrection() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if not crm_schedule_private.schedule_change_allowed(old.payload,new.payload) then
    raise exception 'Ancienne tâche annulée' using errcode='PT409';
  end if;
  return new;
end $$;
create trigger crm_guard_schedule_resurrection before update of payload on public.crm_state
for each row when(new.state_key='tasks') execute function public.crm_guard_schedule_resurrection();

create function public.crm_schedule_source_changed() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.state_key in ('qualityHistory','coachingHistory','reports')
    and public.crm_schedule_recent(old.payload,(now() at time zone 'Europe/Zurich')::date)
      =public.crm_schedule_recent(new.payload,(now() at time zone 'Europe/Zurich')::date) then return new; end if;
  perform public.crm_generate_daily_tasks();
  return new;
end $$;
create trigger crm_schedule_source_changed after update of payload on public.crm_state
for each row when(new.state_key in ('controlRules','employees','archivedEmployees','qualityHistory','coachingHistory','reports') and old.payload is distinct from new.payload)
execute function public.crm_schedule_source_changed();
revoke all on function public.crm_daily_schedule_expected(jsonb,jsonb,jsonb,jsonb),
 public.crm_reconcile_daily_schedule(),public.crm_guard_schedule_resurrection(),public.crm_schedule_source_changed(),public.crm_validate_schedule_rules()
 from public,anon,authenticated;

create function public.crm_schedule_journal_changed() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  -- Le journal est déjà verrouillé par cette écriture. Ne pas attendre
  -- un générateur qui pourrait lui-même attendre ce journal.
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('capsule_daily_schedule',0)) then
    return new;
  end if;
  if old.payload is distinct from new.payload then perform public.crm_generate_daily_tasks(); end if;
  return new;
end $$;
create trigger crm_schedule_journal_changed after update of payload on public.crm_state
for each row when(new.state_key='taskHistory' and old.payload is distinct from new.payload)
execute function public.crm_schedule_journal_changed();
revoke all on function public.crm_schedule_journal_changed() from public,anon,authenticated;

