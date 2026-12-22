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
  employees jsonb; archived jsonb; rules jsonb; tasks jsonb; history jsonb;
  result jsonb:='[]'; t jsonb; expected boolean; changed integer:=0; next_task jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('capsule_daily_schedule',0));
  select payload into tasks from public.crm_state where state_key='tasks' for update;
  select payload into employees from public.crm_state where state_key='employees';
  select payload into archived from public.crm_state where state_key='archivedEmployees';
  select payload into rules from public.crm_state where state_key='controlRules';
  select payload into history from public.crm_state where state_key='qualityHistory';
  if jsonb_typeof(tasks) is distinct from 'array' or jsonb_typeof(history) is distinct from 'array' then return 0; end if;
  -- Les historiques de coaching sont également nécessaires avant toute annulation.
  declare coaching jsonb; task_history jsonb;
  begin
    select payload into coaching from public.crm_state where state_key='coachingHistory';
    select payload into task_history from public.crm_state where state_key='taskHistory';
    if jsonb_typeof(coaching) is distinct from 'array' or jsonb_typeof(task_history) is distinct from 'array' then return 0; end if;
    for t in select value from jsonb_array_elements(tasks) loop
      next_task:=t;
      if coalesce(t->>'id','') ~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9]{1,2}$'
        and left(t->>'due',10)>=today::text and t->>'assignedRole'='chef_plateau'
        and (normalize(coalesce(t->>'status',''),NFC) in ('À faire','A faire')
          or (normalize(coalesce(t->>'status',''),NFC)='Annulée' and t->>'cancelled_reason'='schedule_review_confirmed'))
        and not exists(select 1 from unnest(array['startedAt','startedOn','startedBy','completedAt','completedOn','completedBy']) k where coalesce(t->>k,'')<>'')
        and coalesce(t->'qualityObservationIds','[]'::jsonb)='[]'::jsonb
        and not exists(select 1 from jsonb_array_elements(history||coaching||task_history) h
          where h->>'taskId'=t->>'id' or h->>'qualityTaskId'=t->>'id' or h->>'id'=t->>'id'
            or (h->>'employeeId'=t->>'employeeId' and left(h->>'date',10)=left(t->>'due',10))
            or (nullif(t->>'employee','') is not null and h->>'employee'=t->>'employee' and left(h->>'date',10)=left(t->>'due',10)))
      then
        expected:=public.crm_daily_schedule_expected(t,employees,archived,rules);
        if expected is false and normalize(t->>'status',NFC) in ('À faire','A faire') then
          next_task:=t||jsonb_build_object('status','Annulée','cancelled_reason','schedule_review_confirmed','cancelledAt',now());
        elsif expected is true and t->>'cancelled_reason'='schedule_review_confirmed' then
          next_task:=(t-'cancelled_reason'-'cancelledAt')||jsonb_build_object(
            'status','À faire','previous_cancelled_reason',t->'cancelled_reason',
            'previous_cancelled_at',t->'cancelledAt','restoredAt',now());
        end if;
      end if;
      if next_task is distinct from t then changed:=changed+1; end if;
      result:=result||jsonb_build_array(next_task);
    end loop;
  end;
  if changed>0 then update public.crm_state set payload=result,updated_at=now(),updated_by=null where state_key='tasks'; end if;
  return changed;
end $$;

-- Schéma privé, non exposé par la Data API. Le contrôle ne retourne aucune donnée métier.
create schema crm_schedule_private;
revoke all on schema crm_schedule_private from public,anon;
grant usage on schema crm_schedule_private to authenticated,service_role;
create function crm_schedule_private.schedule_change_allowed(old_payload jsonb,new_payload jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare employees jsonb; archived jsonb; rules jsonb;
begin
  if jsonb_typeof(old_payload) is distinct from 'array' or jsonb_typeof(new_payload) is distinct from 'array' then return false; end if;
  select payload into employees from public.crm_state where state_key='employees';
  select payload into archived from public.crm_state where state_key='archivedEmployees';
  select payload into rules from public.crm_state where state_key='controlRules';
  if exists(
    select 1 from jsonb_array_elements(old_payload) o
    left join (select n from jsonb_array_elements(new_payload) n) x on x.n->>'id'=o->>'id'
    where o->>'cancelled_reason' in ('daily_reset_confirmed','schedule_review_confirmed')
      and normalize(coalesce(o->>'status',''),NFC) in ('Annulée','Annulee')
      and (x.n is null or x.n->'status' is distinct from o->'status' or x.n->'cancelled_reason' is distinct from o->'cancelled_reason'
        or x.n->'employeeId' is distinct from o->'employeeId')
      and not (
        o->>'cancelled_reason'='schedule_review_confirmed'
        and normalize(coalesce(x.n->>'status',''),NFC)='À faire'
        and x.n->>'employeeId'=o->>'employeeId'
        and left(o->>'due',10)>=(now() at time zone 'Europe/Zurich')::date::text
        and public.crm_daily_schedule_expected(o,employees,archived,rules) is true
      ) is true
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
  perform public.crm_reconcile_daily_schedule();
  perform public.crm_generate_daily_tasks();
  return new;
end $$;
create trigger crm_schedule_source_changed after update of payload on public.crm_state
for each row when(new.state_key in ('controlRules','employees','archivedEmployees') and old.payload is distinct from new.payload)
execute function public.crm_schedule_source_changed();
revoke all on function public.crm_daily_schedule_expected(jsonb,jsonb,jsonb,jsonb),
 public.crm_reconcile_daily_schedule(),public.crm_guard_schedule_resurrection(),public.crm_schedule_source_changed(),public.crm_validate_schedule_rules()
 from public,anon,authenticated;
