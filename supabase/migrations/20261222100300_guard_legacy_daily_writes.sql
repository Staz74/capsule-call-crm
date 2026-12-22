-- Older browsers must not insert or reopen protected automatic tasks.
-- A rejected write leaves the client's intention available for review.
create or replace function public.crm_guard_archived_daily_task_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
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
end $$;
drop trigger if exists crm_guard_archived_daily_task_insert on public.crm_state;
create trigger crm_guard_archived_daily_task_insert before update of payload on public.crm_state
for each row when (new.state_key='tasks') execute function public.crm_guard_archived_daily_task_insert();
revoke all on function public.crm_guard_archived_daily_task_insert() from public,anon,authenticated;
