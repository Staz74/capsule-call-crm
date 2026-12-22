-- Older browsers must not insert new automatic tasks for archived employees.
-- Existing tasks and manual work remain untouched.
create or replace function public.crm_guard_archived_daily_task_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare archived jsonb;
begin
  if new.state_key <> 'tasks' or jsonb_typeof(new.payload) is distinct from 'array' then return new; end if;
  select payload into archived from public.crm_state where state_key='archivedEmployees';
  if jsonb_typeof(archived) is distinct from 'array' then return new; end if;
  if exists (
    select 1 from jsonb_array_elements(new.payload) n
    where coalesce(n->>'id','') ~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9]+$'
      and exists(select 1 from jsonb_array_elements(archived) a where a->>'id'=split_part(n->>'id',':',3))
      and not exists(select 1 from jsonb_array_elements(
        case when jsonb_typeof(old.payload)='array' then old.payload else '[]'::jsonb end) o
        where o->>'id'=n->>'id')
  ) then raise exception 'Tâche automatique pour une fiche archivée' using errcode='PT409'; end if;
  return new;
end $$;
drop trigger if exists crm_guard_archived_daily_task_insert on public.crm_state;
create trigger crm_guard_archived_daily_task_insert before update of payload on public.crm_state
for each row when (new.state_key='tasks') execute function public.crm_guard_archived_daily_task_insert();
revoke all on function public.crm_guard_archived_daily_task_insert() from public,anon,authenticated;
