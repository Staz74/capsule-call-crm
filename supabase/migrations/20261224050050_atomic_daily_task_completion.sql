-- Daily quality/coaching completions must not depend on a browser merging three
-- entire state arrays. Serialize against the existing schedule generator and
-- commit the source, journal and task together under the caller's existing RLS.
-- Archive visibility varies by role. This narrowly scoped helper returns no
-- employee data and locks both lists until the caller's transaction ends.
create or replace function public.crm_assert_daily_employee_active(p_id text,p_name text,p_unique_name boolean default false)
returns void language plpgsql security definer set search_path = '' as $function$
declare v_role text:=(select auth.jwt())->'app_metadata'->>'role'; r record;
  active_rows jsonb; archived_rows jsonb; employee jsonb; n integer;
begin
  if (select auth.uid()) is null or public.crm_role_can_write_state(v_role,'tasks') is not true or
     public.crm_role_can_write_state(v_role,'qualityHistory') is not true then
    raise exception 'Accès refusé' using errcode='42501';
  end if;
  begin
    for r in select state_key,payload from public.crm_state where state_key in ('employees','archivedEmployees')
      order by state_key for share nowait loop
      if r.state_key='employees' then active_rows:=r.payload; else archived_rows:=r.payload; end if;
    end loop;
  exception when lock_not_available then raise exception 'Fiches occupées, réessaie' using errcode='PT503'; end;
  if jsonb_typeof(active_rows) is distinct from 'array' or jsonb_typeof(archived_rows) is distinct from 'array' then
    raise exception 'État des collaborateurs indisponible' using errcode='PT409';
  end if;
  select count(*),(jsonb_agg(e)->0) into n,employee from jsonb_array_elements(active_rows) e where e->>'id'=p_id;
  if n<>1 or employee->>'name' is distinct from p_name or coalesce(employee->>'status','') not in ('Débutant','Autonome') or
     coalesce(employee->>'archivedAt','')<>'' or exists(select 1 from jsonb_array_elements(archived_rows) a where a->>'id'=p_id) then
    raise exception 'Collaborateur inactif ou archivé' using errcode='PT409';
  end if;
  if p_unique_name and (select count(*) from jsonb_array_elements(active_rows||archived_rows) e
    where lower(trim(coalesce(e->>'name','')))=lower(trim(coalesce(p_name,''))))<>1 then
    raise exception 'Identité du compte rendu ambiguë' using errcode='PT409';
  end if;
end $function$;
revoke all on function public.crm_assert_daily_employee_active(text,text,boolean) from public,anon;
grant execute on function public.crm_assert_daily_employee_active(text,text,boolean) to authenticated;

create or replace function public.crm_complete_daily_task_record(
  p_task_id text, p_kind text, p_record jsonb, p_complete boolean default true
) returns jsonb
language plpgsql security invoker set search_path = ''
as $function$
declare
  v_role text := (select auth.jwt())->'app_metadata'->>'role';
  v_key text; v_link text; v_kind text; v_day text; v_employee text;
  v_row record; v_state jsonb := '{}'; v_tasks jsonb; v_history jsonb; v_sources jsonb;
  v_task jsonb; v_source jsonb; v_existing jsonb; v_entry jsonb; v_record jsonb;
  v_count integer; v_now timestamptz := now(); v_completed_day text;
begin
  if (select auth.uid()) is null or p_complete is null or
     p_task_id !~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[1-9][0-9]?$' or
     jsonb_typeof(p_record) is distinct from 'object' then
    raise exception 'Compte rendu quotidien invalide' using errcode='PT400';
  end if;
  v_kind := split_part(p_task_id, ':', 2);
  v_employee := split_part(p_task_id, ':', 3);
  v_day := split_part(p_task_id, ':', 4);
  if (v_kind='listen' and p_kind is distinct from 'quality') or
     (v_kind='coach' and p_kind is distinct from 'coaching') or
     (not p_complete and v_kind<>'listen') then
    raise exception 'Type de tâche différent du compte rendu' using errcode='PT400';
  end if;
  if nullif(p_record->>'trainingSessionId','') is not null then
    raise exception 'Une écoute de formation ne peut pas être associée à cette tâche' using errcode='PT409';
  end if;
  v_key := case v_kind when 'listen' then 'qualityHistory' else 'coachingHistory' end;
  v_link := case v_kind when 'listen' then 'qualityTaskId' else 'coachingTaskId' end;
  if not public.crm_role_can_write_state(v_role,'tasks') or
     not public.crm_role_can_write_state(v_role,v_key) or
     (p_complete and not public.crm_role_can_write_state(v_role,'taskHistory')) then
    raise exception 'Accès refusé' using errcode='42501';
  end if;
  -- A waiting source update may already hold a row lock while waiting for the
  -- schedule lock. Never wait in the reverse order; the client can retry.
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('capsule_daily_schedule',0)) then
    raise exception 'Planification occupée, réessaie' using errcode='PT503';
  end if;
  begin
    for v_row in select state_key,payload from public.crm_state
      where state_key=any(array['tasks','taskHistory',v_key]) order by state_key for update nowait
    loop
      if jsonb_typeof(v_row.payload) is distinct from 'array' then
        raise exception 'État partagé incomplet' using errcode='PT409';
      end if;
      v_state := jsonb_set(v_state,array[v_row.state_key],v_row.payload,true);
    end loop;
  exception when lock_not_available then
    raise exception 'Enregistrement simultané, réessaie' using errcode='PT503';
  end;
  if not (v_state ? 'tasks' and v_state ? 'taskHistory' and v_state ? v_key) then
    raise exception 'État partagé indisponible' using errcode='PT409';
  end if;
  v_tasks := v_state->'tasks'; v_history := v_state->'taskHistory'; v_sources := v_state->v_key;
  select count(*),(jsonb_agg(t)->0) into v_count,v_task from jsonb_array_elements(v_tasks) t where t->>'id'=p_task_id;
  if v_count<>1 or v_task->>'employeeId' is distinct from v_employee or
     left(v_task->>'due',10) is distinct from v_day or
     coalesce(v_task->>'status','') not in ('À faire','A faire','En cours','Terminée') or
     left(p_record->>'date',10) is distinct from v_day or
     p_record->>'employee' is distinct from v_task->>'employee' or
     (nullif(p_record->>'employeeId','') is not null and p_record->>'employeeId'<>v_employee) or
     (v_kind='listen' and p_record->>'listenType' is distinct from 'progression') or
     (v_kind='coach' and nullif(trim(p_record->>'objective'),'') is null) then
    raise exception 'Tâche absente, annulée ou différente du compte rendu' using errcode='PT409';
  end if;
  perform public.crm_assert_daily_employee_active(v_employee,v_task->>'employee');
  if nullif(p_record->>v_link,'') is not null and p_record->>v_link<>p_task_id then
    raise exception 'Compte rendu lié à une autre tâche' using errcode='PT409';
  end if;
  select count(*),(jsonb_agg(s)->0) into v_count,v_existing from jsonb_array_elements(v_sources) s
    where s->>v_link=p_task_id or (nullif(p_record->>'id','') is not null and s->>'id'=p_record->>'id');
  if v_count>1 then raise exception 'Comptes rendus concurrents' using errcode='PT409'; end if;
  if not p_complete and v_count=0 then
    raise exception 'Compte rendu à associer introuvable' using errcode='PT409';
  end if;
  if v_count=1 then
    if nullif(v_existing->>'id','') is null or nullif(v_existing->>'trainingSessionId','') is not null or
       (nullif(v_existing->>'employeeId','') is not null and v_existing->>'employeeId'<>v_employee) or
       v_existing->>'employee' is distinct from v_task->>'employee' or
       (nullif(v_existing->>v_link,'') is not null and v_existing->>v_link<>p_task_id) or
       (v_existing - array['id','observedAt','employeeId','qualityTaskId','coachingTaskId']) is distinct from
       (p_record - array['id','observedAt','employeeId','qualityTaskId','coachingTaskId']) then
      raise exception 'Un autre compte rendu existe pour cette tâche' using errcode='PT409';
    end if;
    if nullif(v_existing->>'employeeId','') is null then
      perform public.crm_assert_daily_employee_active(v_employee,v_task->>'employee',true);
    end if;
    v_record := v_existing || jsonb_build_object(v_link,p_task_id);
  else
    v_record := p_record || jsonb_build_object('id','daily:'||p_task_id,'employeeId',v_task->'employeeId',v_link,p_task_id);
    if exists(select 1 from jsonb_array_elements(v_sources) s where s->>'id'=v_record->>'id') then
      raise exception 'Référence de compte rendu déjà utilisée' using errcode='PT409';
    end if;
  end if;
  if v_task->>'status'='Terminée' and
     (not p_complete or v_task->>'completionSourceId' is distinct from v_record->>'id') then
    raise exception 'Tâche terminée avec une autre preuve' using errcode='PT409';
  end if;
  select count(*),(jsonb_agg(h)->0) into v_count,v_entry from jsonb_array_elements(v_history) h where h->>'taskId'=p_task_id;
  if v_count>1 or (v_count=1 and
    coalesce(v_entry->'details'->(case v_kind when 'listen' then 'quality' else 'coaching' end)->>'id',
      v_entry->'details'->>'sourceId') is distinct from v_record->>'id') then
    raise exception 'Historique incompatible avec le compte rendu' using errcode='PT409';
  end if;
  if v_existing is null then
    v_sources := jsonb_build_array(v_record)||v_sources;
  elsif v_existing is distinct from v_record then
    select jsonb_agg(case when s->>'id'=v_existing->>'id' then v_record else s end order by ordinality)
      into v_sources from jsonb_array_elements(v_sources) with ordinality x(s,ordinality);
  end if;
  if v_sources is distinct from v_state->v_key then
    update public.crm_state set payload=v_sources,updated_at=v_now,updated_by=(select auth.uid()) where state_key=v_key;
    if not found then raise exception 'Écriture du compte rendu refusée' using errcode='42501'; end if;
  end if;
  -- The existing schedule trigger can itself create a coaching journal entry.
  -- Read it again before adding one, including on a lost-response retry.
  select payload into v_history from public.crm_state where state_key='taskHistory';
  select count(*),(jsonb_agg(h)->0) into v_count,v_entry from jsonb_array_elements(v_history) h where h->>'taskId'=p_task_id;
  if v_count>1 or (v_count=1 and
    coalesce(v_entry->'details'->(case v_kind when 'listen' then 'quality' else 'coaching' end)->>'id',
      v_entry->'details'->>'sourceId') is distinct from v_record->>'id') then
    raise exception 'Historique incompatible avec le compte rendu' using errcode='PT409';
  end if;
  if v_count=0 and p_complete then
    v_completed_day := (v_now at time zone 'Europe/Zurich')::date::text;
    v_entry := jsonb_build_object('id','daily-history:'||p_task_id,'taskId',p_task_id,
      'title',v_task->>'title','owner',coalesce(v_record->>'evaluator',v_record->>'coach',v_task->>'owner'),
      'source','Contrôle quotidien','completedAt',v_now,'completedOn',v_completed_day,
      'employee',v_task->>'employee','employeeId',v_task->'employeeId',
      'details',jsonb_build_object(case v_kind when 'listen' then 'quality' else 'coaching' end,v_record),
      'summary',case v_kind when 'listen' then 'Écoute de progression enregistrée.' else 'Coaching enregistré.' end);
  end if;
  if p_complete and v_count=0 then
    update public.crm_state set payload=jsonb_build_array(v_entry)||v_history,updated_at=v_now,updated_by=(select auth.uid())
      where state_key='taskHistory';
    if not found then raise exception 'Écriture de l’historique refusée' using errcode='42501'; end if;
  end if;
  -- Existing source/journal triggers may reconcile other tasks in this transaction.
  -- Re-read the locked array instead of replacing their changes with a snapshot.
  select payload into v_tasks from public.crm_state where state_key='tasks';
  select t into v_task from jsonb_array_elements(v_tasks) t where t->>'id'=p_task_id;
  if v_task is null or coalesce(v_task->>'status','') not in ('À faire','A faire','En cours','Terminée') or
     (v_task->>'status'='Terminée' and v_task->>'completionSourceId' is not null and v_task->>'completionSourceId'<>v_record->>'id') then
    raise exception 'État de la tâche modifié' using errcode='PT409';
  end if;
  if p_complete and (v_task->>'status'<>'Terminée' or v_task->>'completionSourceId' is null) then
    v_task := v_task || jsonb_build_object('status','Terminée','completedAt',v_now,
      'completedOn',(v_now at time zone 'Europe/Zurich')::date::text,'completedBy',coalesce(v_entry->>'owner',v_task->>'owner'),
      'completionSourceKind','record','completionSourceId',v_record->>'id');
  elsif not p_complete then
    v_task := v_task || jsonb_build_object('status','En cours','qualityObservationIds',
      (select jsonb_agg(distinct x) from jsonb_array_elements(coalesce(v_task->'qualityObservationIds','[]'::jsonb)||jsonb_build_array(v_record->>'id')) x));
  end if;
  select jsonb_agg(case when t->>'id'=p_task_id then v_task else t end order by ordinality)
    into v_tasks from jsonb_array_elements(v_tasks) with ordinality x(t,ordinality);
  update public.crm_state set payload=v_tasks,updated_at=v_now,updated_by=(select auth.uid())
    where state_key='tasks' and payload is distinct from v_tasks;
  return jsonb_build_object('record',v_record,'task',v_task,'history',case when p_complete then v_entry else null end);
end $function$;

revoke all on function public.crm_complete_daily_task_record(text,text,jsonb,boolean) from public,anon;
grant execute on function public.crm_complete_daily_task_record(text,text,jsonb,boolean) to authenticated;

-- Reject stale browser snapshots that would erase a completed daily proof or
-- its journal. Unrelated records and ordinary tasks remain editable as before.
create or replace function public.crm_guard_daily_completion_evidence()
returns trigger language plpgsql security invoker set search_path = '' as $function$
declare v_old jsonb; v_new jsonb; v_link text; v_tasks jsonb; v_journal jsonb; v_task jsonb;
begin
  if old.state_key not in ('qualityHistory','coachingHistory','taskHistory') then return new; end if;
  if jsonb_typeof(old.payload) is distinct from 'array' then return new; end if;
  v_link := case old.state_key when 'qualityHistory' then 'qualityTaskId'
    when 'coachingHistory' then 'coachingTaskId' else 'taskId' end;
  for v_old in select value from jsonb_array_elements(old.payload)
    where coalesce(value->>v_link,'') ~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[1-9][0-9]?$'
  loop
    if jsonb_typeof(new.payload) is distinct from 'array' then
      raise exception 'Compte rendu quotidien protégé' using errcode='PT409';
    end if;
    select value into v_new from jsonb_array_elements(new.payload)
      where value->>v_link=v_old->>v_link and value->>'id'=v_old->>'id' limit 1;
    if (select count(*) from jsonb_array_elements(new.payload) x
      where x->>v_link=v_old->>v_link or x->>'id'=v_old->>'id')<>1 then
      raise exception 'Compte rendu quotidien ambigu' using errcode='PT409';
    end if;
    if v_new is distinct from v_old then
      -- An observation still in progress may be corrected by an authorized
      -- editor. Preserve its identity and lock the task/journal before deciding.
      if old.state_key in ('qualityHistory','coachingHistory') and v_new is not null and
        (v_new - array['notes','positives','corrections','followup','score','category','evaluator','coach','objective','content','result','observedAt'])
          is not distinct from
        (v_old - array['notes','positives','corrections','followup','score','category','evaluator','coach','objective','content','result','observedAt']) then
        begin
          select payload into v_tasks from public.crm_state where state_key='tasks' for share nowait;
          select payload into v_journal from public.crm_state where state_key='taskHistory' for share nowait;
        exception when lock_not_available then raise exception 'Enregistrement simultané, réessaie' using errcode='PT503'; end;
        select t into v_task from jsonb_array_elements(coalesce(v_tasks,'[]')) t where t->>'id'=v_old->>v_link;
        if v_task->>'status'='En cours' and jsonb_typeof(v_journal)='array' and not exists(
          select 1 from jsonb_array_elements(v_journal) h where h->>'taskId'=v_old->>v_link
        ) then continue; end if;
      end if;
      raise exception 'Compte rendu quotidien protégé' using errcode='PT409';
    end if;
  end loop;
  return new;
end $function$;
create trigger crm_guard_daily_completion_evidence before update of payload on public.crm_state
for each row when (new.state_key in ('qualityHistory','coachingHistory','taskHistory'))
execute function public.crm_guard_daily_completion_evidence();

create or replace function public.crm_guard_daily_completion_task()
returns trigger language plpgsql security invoker set search_path = '' as $function$
declare o jsonb; n jsonb;
begin
  if jsonb_typeof(old.payload) is distinct from 'array' or jsonb_typeof(new.payload) is distinct from 'array' then
    return new; -- The existing schedule guard rejects malformed task arrays.
  end if;
  for o in select value from jsonb_array_elements(old.payload)
    where coalesce(value->>'id','') ~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[1-9][0-9]?$'
      and ((value->>'status'='Terminée' and value->>'completionSourceKind'='record')
        or (value->>'status'='Annulée' and nullif(value->>'cancelled_reason','') is not null
          and value->>'cancelled_reason' not in ('archive_review_confirmed','schedule_review_confirmed')))
  loop
    select value into n from jsonb_array_elements(new.payload) where value->>'id'=o->>'id' limit 1;
    if (select count(*) from jsonb_array_elements(new.payload) x where x->>'id'=o->>'id')<>1
       or n is null or n->'status' is distinct from o->'status' or n->'employeeId' is distinct from o->'employeeId'
       or n->'completionSourceId' is distinct from o->'completionSourceId'
       or n->'completionSourceKind' is distinct from o->'completionSourceKind'
       or n->'cancelled_reason' is distinct from o->'cancelled_reason' then
      raise exception 'Tâche quotidienne protégée' using errcode='PT409';
    end if;
  end loop;
  return new;
end $function$;
create trigger crm_guard_daily_completion_task before update of payload on public.crm_state
for each row when (new.state_key='tasks') execute function public.crm_guard_daily_completion_task();

-- Deleting a whole state row bypasses UPDATE guards. Protect the four nonempty
-- collections; ordinary item edits still use UPDATE under the existing RLS.
create or replace function public.crm_guard_daily_state_delete()
returns trigger language plpgsql security invoker set search_path='' as $function$
begin
  if jsonb_typeof(old.payload) is distinct from 'array' or jsonb_array_length(old.payload)>0 then
    raise exception 'État quotidien protégé' using errcode='PT409';
  end if;
  return old;
end $function$;
create trigger crm_guard_daily_state_delete before delete on public.crm_state
for each row when (old.state_key in ('tasks','qualityHistory','coachingHistory','taskHistory'))
execute function public.crm_guard_daily_state_delete();

-- A formation observation is not an implicit daily obligation. Preserve
-- explicit links already present; exclude training from unlinked allocation.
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
    from records where linked is null and nullif(r->>'trainingSessionId','') is null and nullif(r->>'id','') is not null
  )
  select r into found_record from (
    select r,0 priority from linked where n=slot
    union all select u.r,1 from unlinked u join free_slots f on f.rn=u.rn where f.n=slot
  ) q order by priority limit 1;
  return found_record;
end $function$;
