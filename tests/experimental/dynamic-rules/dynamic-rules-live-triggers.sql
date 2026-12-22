-- Définitions des déclencheurs en ligne, reproduites en recette avec tables fictives.
create table public.crm_access_revision(id boolean primary key,revision bigint not null);
insert into public.crm_access_revision values(true,0);
CREATE OR REPLACE FUNCTION public.crm_bump_access_revision()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if tg_table_name = 'crm_state' then
    if new.state_key <> 'appPermissions' then return new; end if;
    if tg_op = 'UPDATE' then
      if new.payload is not distinct from old.payload then return new; end if;
    end if;
  else
    if tg_op = 'UPDATE' then
      if new.role is not distinct from old.role
        and new.is_active is not distinct from old.is_active
        and new.credentials_updated_at is not distinct from old.credentials_updated_at
      then return new; end if;
    end if;
  end if;
  update public.crm_access_revision set revision = revision + 1 where id;
  return new;
end;
$function$
;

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
end $function$
;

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
end $function$
;

revoke all on function public.crm_guard_archived_daily_task_insert(),public.crm_bump_access_revision() from public,anon,authenticated;
grant execute on function public.crm_guard_archived_daily_task_insert(),public.crm_bump_access_revision() to service_role;
revoke all on function public.crm_guard_archived_employee_reinsert() from public,anon;
grant execute on function public.crm_guard_archived_employee_reinsert() to authenticated,service_role;
create trigger crm_guard_archived_daily_task_insert before update of payload on public.crm_state for each row when(new.state_key='tasks') execute function public.crm_guard_archived_daily_task_insert();
create trigger crm_guard_archived_employee_reinsert before update of payload on public.crm_state for each row when(new.state_key='employees') execute function public.crm_guard_archived_employee_reinsert();
create trigger crm_permissions_revision after insert or update of payload on public.crm_state for each row execute function public.crm_bump_access_revision();

