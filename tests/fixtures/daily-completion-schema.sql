-- Isolated test fixture: production function and RLS definitions read on 2026-12-24.
-- Synthetic data only. Never apply this fixture to a hosted project.
do $$ begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
end $$;
create schema auth;
create schema crm_schedule_private;
grant usage on schema public,auth,crm_schedule_private to authenticated,anon;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt()->>'sub','')::uuid $$;
create table public.crm_profiles(id uuid primary key,role text,is_active boolean not null);
create table public.crm_dot_identities(auth_user_id uuid primary key);
create table public.crm_state(state_key text primary key,payload jsonb not null,updated_at timestamptz not null default now(),updated_by uuid);
grant select on public.crm_profiles to authenticated;
grant select,insert,update,delete on public.crm_state to authenticated;
alter table public.crm_state enable row level security;
CREATE OR REPLACE FUNCTION crm_schedule_private.schedule_change_allowed(old_payload jsonb, new_payload jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$;

CREATE OR REPLACE FUNCTION public.crm_daily_schedule_expected(t jsonb, employees jsonb, archived jsonb, rules jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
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
end $function$;

CREATE OR REPLACE FUNCTION public.crm_daily_source_record(t jsonb, employees jsonb, archived jsonb, quality jsonb, coaching jsonb, reports jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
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
end $function$;

CREATE OR REPLACE FUNCTION public.crm_dot_block_direct()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select exists(select 1 from public.crm_dot_identities where auth_user_id=auth.uid());
$function$;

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
end $function$;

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
end $function$;

CREATE OR REPLACE FUNCTION public.crm_guard_schedule_resurrection()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if not crm_schedule_private.schedule_change_allowed(old.payload,new.payload) then
    raise exception 'Ancienne tâche annulée' using errcode='PT409';
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.crm_reconcile_daily_schedule()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$;

CREATE OR REPLACE FUNCTION public.crm_reconcile_past_daily_completions()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$;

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
$function$;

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
$function$;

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
end $function$;

CREATE OR REPLACE FUNCTION public.crm_schedule_journal_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  -- Le journal est déjà verrouillé par cette écriture. Ne pas attendre
  -- un générateur qui pourrait lui-même attendre ce journal.
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('capsule_daily_schedule',0)) then
    return new;
  end if;
  if old.payload is distinct from new.payload then perform public.crm_generate_daily_tasks(); end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.crm_schedule_recent(records jsonb, first_day date)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(r),'[]'::jsonb)
  from jsonb_array_elements(case when jsonb_typeof(records)='array' then records else '[]'::jsonb end) r
  where left(r->>'date',10)>=first_day::text
$function$;

CREATE OR REPLACE FUNCTION public.crm_schedule_source_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.state_key in ('qualityHistory','coachingHistory','reports')
    and public.crm_schedule_recent(old.payload,(now() at time zone 'Europe/Zurich')::date)
      =public.crm_schedule_recent(new.payload,(now() at time zone 'Europe/Zurich')::date) then return new; end if;
  perform public.crm_generate_daily_tasks();
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.crm_training_observation_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if tg_op='DELETE' then
   if old.state_key='qualityHistory' and exists(
     select 1 from jsonb_array_elements(case when jsonb_typeof(old.payload)='array' then old.payload else '[]'::jsonb end) o
     where nullif(o->>'trainingSessionId','') is not null
   ) then raise exception 'Écoute de suivi protégée. Rechargez Capsule Call.' using errcode='PT409'; end if;
   return old;
 end if;
 if new.state_key<>'qualityHistory' then return new; end if;
 if jsonb_typeof(new.payload) is distinct from 'array' or exists(
   select 1 from jsonb_array_elements(case when jsonb_typeof(old.payload)='array' then old.payload else '[]'::jsonb end) o
   where nullif(o->>'trainingSessionId','') is not null and not exists(
     select 1 from jsonb_array_elements(case when jsonb_typeof(new.payload)='array' then new.payload else '[]'::jsonb end) n
     where n=o))
 then raise exception 'Écoute de suivi protégée. Rechargez Capsule Call.' using errcode='PT409'; end if;
 return new;
end $function$;

create policy crm_state_active_users_read on public.crm_state as permissive for select to authenticated using (crm_role_can_read_state(((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text), state_key));
create policy crm_state_restrict_rh_quality_payloads on public.crm_state as restrictive for all to authenticated using (((((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text) <> 'rh'::text) OR (state_key <> ALL (ARRAY['qualityHistory'::text, 'coachingHistory'::text, 'appointmentReviewHistory'::text, 'kpiRows'::text])))) with check (((((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text) <> 'rh'::text) OR (state_key <> ALL (ARRAY['qualityHistory'::text, 'coachingHistory'::text, 'appointmentReviewHistory'::text, 'kpiRows'::text]))));
create policy crm_state_restrict_rh_task_arrays on public.crm_state as restrictive for all to authenticated using (((((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text) <> 'rh'::text) OR (state_key <> ALL (ARRAY['tasks'::text, 'taskHistory'::text])))) with check (((((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text) <> 'rh'::text) OR (state_key <> ALL (ARRAY['tasks'::text, 'taskHistory'::text]))));
create policy crm_state_role_delete on public.crm_state as permissive for delete to authenticated using (((EXISTS ( SELECT 1
   FROM crm_profiles s
  WHERE ((s.id = ( SELECT auth.uid() AS uid)) AND s.is_active AND (s.role = ((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text))))) AND crm_role_can_write_state(((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text), state_key)));
create policy crm_state_role_insert on public.crm_state as permissive for insert to authenticated with check (((EXISTS ( SELECT 1
   FROM crm_profiles s
  WHERE ((s.id = ( SELECT auth.uid() AS uid)) AND s.is_active AND (s.role = ((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text))))) AND crm_role_can_write_state(((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text), state_key)));
create policy crm_state_role_update on public.crm_state as permissive for update to authenticated using (((EXISTS ( SELECT 1
   FROM crm_profiles s
  WHERE ((s.id = ( SELECT auth.uid() AS uid)) AND s.is_active AND (s.role = ((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text))))) AND crm_role_can_write_state(((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text), state_key))) with check (((EXISTS ( SELECT 1
   FROM crm_profiles s
  WHERE ((s.id = ( SELECT auth.uid() AS uid)) AND s.is_active AND (s.role = ((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text))))) AND crm_role_can_write_state(((( SELECT auth.jwt() AS jwt) -> 'app_metadata'::text) ->> 'role'::text), state_key)));
create policy dot_no_direct_access on public.crm_state as restrictive for all to authenticated using ((NOT crm_dot_block_direct())) with check ((NOT crm_dot_block_direct()));
CREATE OR REPLACE FUNCTION public.crm_guard_archived_employee_reinsert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare archived jsonb;
begin
  if new.state_key <> 'employees' or jsonb_typeof(new.payload) <> 'array' then return new; end if;
  select payload into archived from public.crm_state where state_key = 'archivedEmployees';
  if jsonb_typeof(archived) is distinct from 'array' then return new; end if;
  if jsonb_typeof(old.payload) is distinct from 'array' then old.payload := '[]'::jsonb; end if;
  if exists (
    select 1 from jsonb_array_elements(new.payload) n(value)
    join jsonb_array_elements(archived) a(value) on a.value->>'id'=n.value->>'id'
    where not exists (select 1 from jsonb_array_elements(old.payload) o(value) where o.value->>'id'=n.value->>'id')
  ) then raise exception 'Cette fiche est archivée. Restaurez-la depuis les archives.' using errcode='PT409'; end if;
  return new;
end $function$;
CREATE TRIGGER crm_guard_archived_daily_task_insert BEFORE UPDATE OF payload ON crm_state FOR EACH ROW WHEN (new.state_key = 'tasks'::text) EXECUTE FUNCTION crm_guard_archived_daily_task_insert();
CREATE TRIGGER crm_guard_archived_employee_reinsert BEFORE UPDATE OF payload ON crm_state FOR EACH ROW WHEN (new.state_key = 'employees'::text) EXECUTE FUNCTION crm_guard_archived_employee_reinsert();
CREATE TRIGGER crm_guard_schedule_resurrection BEFORE UPDATE OF payload ON crm_state FOR EACH ROW WHEN (new.state_key = 'tasks'::text) EXECUTE FUNCTION crm_guard_schedule_resurrection();
CREATE TRIGGER crm_schedule_journal_changed AFTER UPDATE OF payload ON crm_state FOR EACH ROW WHEN (new.state_key = 'taskHistory'::text AND old.payload IS DISTINCT FROM new.payload) EXECUTE FUNCTION crm_schedule_journal_changed();
CREATE TRIGGER crm_schedule_source_changed AFTER UPDATE OF payload ON crm_state FOR EACH ROW WHEN ((new.state_key = ANY (ARRAY['controlRules'::text, 'employees'::text, 'archivedEmployees'::text, 'qualityHistory'::text, 'coachingHistory'::text, 'reports'::text])) AND old.payload IS DISTINCT FROM new.payload) EXECUTE FUNCTION crm_schedule_source_changed();
CREATE TRIGGER crm_training_observation_delete_guard BEFORE DELETE ON crm_state FOR EACH ROW WHEN (old.state_key = 'qualityHistory'::text) EXECUTE FUNCTION crm_training_observation_guard();
CREATE TRIGGER crm_training_observation_guard BEFORE UPDATE OF payload ON crm_state FOR EACH ROW WHEN (new.state_key = 'qualityHistory'::text) EXECUTE FUNCTION crm_training_observation_guard();

