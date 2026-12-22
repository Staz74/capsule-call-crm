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
