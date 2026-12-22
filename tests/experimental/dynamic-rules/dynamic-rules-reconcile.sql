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
  task_history jsonb; history_changed boolean:=false; changes jsonb:='{}'; result jsonb; t jsonb; expected boolean; changed integer:=0; next_task jsonb;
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
    select payload into task_history from public.crm_state where state_key='taskHistory';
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
        if evidence is not null and normalize(coalesce(t->>'status',''),NFC) in ('À faire','A faire','En cours') then
          if split_part(t->>'id',':',2)='listen' and not exists(
            select 1 from jsonb_array_elements(task_history) h
            where h->>'taskId'=t->>'id' and coalesce(h->>'completedAt','')<>''
          ) then
            next_task:=t||jsonb_build_object('status','En cours','qualityObservationIds',
              (select coalesce(jsonb_agg(distinct v),'[]'::jsonb) from (
                select v from jsonb_array_elements(coalesce(t->'qualityObservationIds','[]')) v
                union all select evidence->'id') ids));
          else
            next_task:=t||jsonb_build_object('status','Terminée','completedOn',left(t->>'due',10),'completionSourceKind','record','completionSourceId',evidence->'id');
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

-- Invocateur afin que seule la fonction de récupération détenue par le rôle
-- sans connexion puisse effectuer une restauration explicitement vérifiée.
create function public.crm_guard_schedule_resurrection() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if current_user='crm_recovery_executor' then return new; end if;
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
  if old.payload is distinct from new.payload then perform public.crm_generate_daily_tasks(); end if;
  return new;
end $$;
create trigger crm_schedule_journal_changed after update of payload on public.crm_state
for each row when(new.state_key='taskHistory' and old.payload is distinct from new.payload)
execute function public.crm_schedule_journal_changed();
revoke all on function public.crm_schedule_journal_changed() from public,anon,authenticated;
