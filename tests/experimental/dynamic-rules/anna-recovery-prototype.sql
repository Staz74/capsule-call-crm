-- Prototype pour PostgreSQL isolé uniquement. Ne pas appliquer en production.
-- Le registre doit être alimenté par l'opération de remise à zéro autorisée,
-- dans sa transaction, avec les images avant et empreintes après.
create role crm_recovery_executor nologin;
create role crm_recovery_operator nologin;
create schema crm_recovery_private;
revoke all on schema crm_recovery_private from public, anon, authenticated, service_role;
create table crm_recovery_private.task_images (
  operation_id uuid not null, task_id text not null,
  before_task jsonb not null, after_hash text not null,
  primary key(operation_id,task_id)
);
create table crm_recovery_private.audit (
  operation_id uuid not null, task_id text not null,
  restored_at timestamptz not null default now(), actor text not null,
  primary key(operation_id,task_id)
);
create table crm_recovery_private.employee_images (
  operation_id uuid not null, employee_id text not null,
  active_image jsonb not null, archive_image jsonb not null,
  primary key(operation_id,employee_id)
);
create table crm_recovery_private.employee_read_audit (
  event_id uuid primary key default gen_random_uuid(),
  operation_id uuid not null, employee_id text not null,
  version text not null, actor text not null, read_at timestamptz not null default now()
);
revoke all on all tables in schema crm_recovery_private from public, anon, authenticated, service_role;
grant usage on schema public, crm_recovery_private to crm_recovery_executor;
grant usage on schema crm_recovery_private to crm_recovery_operator;
grant select, update on public.crm_state to crm_recovery_executor;
grant select on crm_recovery_private.task_images, crm_recovery_private.audit to crm_recovery_executor;
grant insert on crm_recovery_private.audit to crm_recovery_executor;
grant select on crm_recovery_private.employee_images to crm_recovery_executor;
grant insert on crm_recovery_private.employee_read_audit to crm_recovery_executor;

-- Garde invocateur. Seul le propriétaire de la fonction de récupération
-- peut franchir cette garde, après les vérifications de cette fonction.
create function crm_recovery_private.guard_reset_task() returns trigger
language plpgsql security invoker set search_path=pg_catalog as $$
declare o jsonb; n jsonb;
begin
  if current_user='crm_recovery_executor' then return new; end if;
  for o in select value from jsonb_array_elements(old.payload) loop
    if o->>'cancelled_reason'='daily_reset_confirmed'
       and lower(normalize(btrim(coalesce(o->>'status','')),NFC)) in ('annulée','annulee','annule','cancelled','canceled') then
      select value into n from jsonb_array_elements(new.payload) where value->>'id'=o->>'id';
      if n is null or n->'status' is distinct from o->'status'
        or n->'cancelled_reason' is distinct from o->'cancelled_reason'
        or n->'employeeId' is distinct from o->'employeeId'
        or n->'completedAt' is distinct from o->'completedAt'
        or n->'completedOn' is distinct from o->'completedOn'
        or n->'completedBy' is distinct from o->'completedBy'
      then raise exception 'Réouverture non autorisée' using errcode='PT409'; end if;
    end if;
  end loop;
  return new;
end $$;
revoke all on function crm_recovery_private.guard_reset_task() from public;
create trigger crm_guard_reset_task before update of payload on public.crm_state
for each row when(new.state_key='tasks') execute function crm_recovery_private.guard_reset_task();

create function crm_recovery_private.restore_task(p_operation uuid,p_task_id text)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare image crm_recovery_private.task_images%rowtype;
  ts jsonb; es jsonb; ar jsonb; current_task jsonb; result jsonb; k text; h jsonb;
begin
  -- Toujours verrouiller les états dans le même ordre.
  for k in select unnest(array['archivedEmployees','employees','tasks','qualityHistory','coachingHistory','taskHistory']) order by 1 loop
    select payload into h from public.crm_state where state_key=k for update;
    if jsonb_typeof(h) is distinct from 'array' then
      raise exception 'État indisponible' using errcode='PT409';
    end if;
    if k='tasks' then ts:=h; elsif k='employees' then es:=h; elsif k='archivedEmployees' then ar:=h; end if;
  end loop;
  select * into image from crm_recovery_private.task_images
    where operation_id=p_operation and task_id=p_task_id;
  if not found or exists(select 1 from crm_recovery_private.audit where operation_id=p_operation and task_id=p_task_id)
    then raise exception 'Récupération absente ou déjà effectuée' using errcode='PT409'; end if;
  if p_task_id !~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9]+$'
    or (select count(*) from jsonb_array_elements(ts) v where v->>'id'=p_task_id)<>1
    then raise exception 'Identité de tâche invalide' using errcode='PT409'; end if;
  select v into current_task from jsonb_array_elements(ts) v where v->>'id'=p_task_id;
  if encode(sha256(convert_to(current_task::text,'UTF8')),'hex') is distinct from image.after_hash
    or current_task->>'status' is distinct from 'Annulée'
    or current_task->>'cancelled_reason' is distinct from 'daily_reset_confirmed'
    or image.before_task->>'id' is distinct from p_task_id
    or image.before_task->>'employeeId' is distinct from current_task->>'employeeId'
    or normalize(coalesce(image.before_task->>'status',''),NFC) not in ('À faire','A faire')
    or coalesce(image.before_task->>'startedAt','')<>'' or coalesce(image.before_task->>'startedOn','')<>''
    or coalesce(image.before_task->>'startedBy','')<>'' or coalesce(image.before_task->>'completedAt','')<>''
    or coalesce(image.before_task->>'completedOn','')<>'' or coalesce(image.before_task->>'completedBy','')<>''
    or split_part(p_task_id,':',3) is distinct from current_task->>'employeeId'
    or not exists(select 1 from jsonb_array_elements(es) v where v->>'id'=current_task->>'employeeId')
    or exists(select 1 from jsonb_array_elements(ar) v where v->>'id'=current_task->>'employeeId')
    then raise exception 'Version ou collaborateur incompatible' using errcode='PT409'; end if;
  if exists(select 1 from public.crm_state s cross join lateral jsonb_array_elements(s.payload) v
      where s.state_key in ('qualityHistory','coachingHistory','taskHistory')
        and (v->>'taskId'=p_task_id or v->>'id'=p_task_id
          or (v->>'employeeId'=current_task->>'employeeId' and left(v->>'date',10)=left(current_task->>'due',10))
          or (nullif(current_task->>'employee','') is not null and v->>'employee'=current_task->>'employee'
            and left(v->>'date',10)=left(current_task->>'due',10))))
    then raise exception 'Historique présent' using errcode='PT409'; end if;
  select jsonb_agg(case when v->>'id'=p_task_id then image.before_task else v end order by ord)
    into result from jsonb_array_elements(ts) with ordinality as x(v,ord);
  update public.crm_state set payload=result,updated_at=now() where state_key='tasks';
  insert into crm_recovery_private.audit(operation_id,task_id,actor)
    values(p_operation,p_task_id,session_user);
  return true;
end $$;
grant create on schema crm_recovery_private to crm_recovery_executor;
alter function crm_recovery_private.restore_task(uuid,text) owner to crm_recovery_executor;
revoke create on schema crm_recovery_private from crm_recovery_executor;
revoke all on function crm_recovery_private.restore_task(uuid,text) from public, anon, authenticated, service_role;
grant execute on function crm_recovery_private.restore_task(uuid,text) to crm_recovery_operator;

-- Récupération d'une version pour arbitrage par un opérateur habilité.
-- Cette fonction ne réactive aucune fiche et ne modifie aucun état métier.
create function crm_recovery_private.read_employee_version(p_operation uuid,p_employee text,p_version text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare image jsonb;
begin
  if p_version not in ('active','archive') or p_version is null then
    raise exception 'Version invalide' using errcode='PT409'; end if;
  select case when p_version='active' then active_image else archive_image end into image
    from crm_recovery_private.employee_images
    where operation_id=p_operation and employee_id=p_employee;
  if not found or image->>'id' is distinct from p_employee then
    raise exception 'Version indisponible' using errcode='PT409'; end if;
  insert into crm_recovery_private.employee_read_audit(operation_id,employee_id,version,actor)
    values(p_operation,p_employee,p_version,session_user);
  return image;
end $$;
grant create on schema crm_recovery_private to crm_recovery_executor;
alter function crm_recovery_private.read_employee_version(uuid,text,text) owner to crm_recovery_executor;
revoke create on schema crm_recovery_private from crm_recovery_executor;
revoke all on function crm_recovery_private.read_employee_version(uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function crm_recovery_private.read_employee_version(uuid,text,text) to crm_recovery_operator;
