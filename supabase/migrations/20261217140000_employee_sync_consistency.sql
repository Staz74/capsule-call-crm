-- Atomic employee archive/restore. No existing business records are rewritten.
create or replace function public.crm_guard_archived_employee_reinsert()
returns trigger language plpgsql security definer set search_path = '' as $$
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
  ) then raise exception 'Cette fiche est archivée. Restaurez-la depuis les archives.' using errcode='40001'; end if;
  return new;
end $$;
drop trigger if exists crm_guard_archived_employee_reinsert on public.crm_state;
create trigger crm_guard_archived_employee_reinsert before update of payload on public.crm_state
for each row when (new.state_key = 'employees') execute function public.crm_guard_archived_employee_reinsert();

create or replace function public.crm_employee_archive_transition(
  p_employee_id text, p_action text, p_related jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  role_name text := (select auth.jwt())->'app_metadata'->>'role';
  active_rows jsonb; archive_rows jsonb; active_item jsonb; archive_item jsonb;
  restored jsonb; snapshot jsonb; affected integer;
begin
  if p_action not in ('archive','restore') or p_employee_id is null or p_employee_id = ''
    or not coalesce(public.crm_role_can_write_state(role_name,'employees'),false)
    or not coalesce(public.crm_role_can_write_state(role_name,'archivedEmployees'),false)
    or not exists (select 1 from public.crm_state_secure where state_key='employees')
    or not coalesce(public.crm_role_can_read_state(role_name,'archivedEmployees'),false)
  then raise exception 'Transition non autorisée' using errcode = '42501'; end if;
  -- Always lock in the same order for concurrent transitions.
  select payload into archive_rows from public.crm_state where state_key='archivedEmployees' for update;
  select payload into active_rows from public.crm_state where state_key='employees' for update;
  if jsonb_typeof(archive_rows) is distinct from 'array' or jsonb_typeof(active_rows) is distinct from 'array'
  then raise exception 'Listes collaborateurs indisponibles'; end if;
  select value into active_item from jsonb_array_elements(active_rows) where value->>'id'=p_employee_id limit 1;
  select value into archive_item from jsonb_array_elements(archive_rows) where value->>'id'=p_employee_id limit 1;
  if p_action='archive' then
    if active_item is null and archive_item is null then raise exception 'Fiche introuvable'; end if;
    snapshot := coalesce(archive_item, active_item ||
      jsonb_build_object('archivedAt',now(),'archivedBy',role_name,'previousStatus',active_item->>'status',
        'related',case when jsonb_typeof(p_related)='object' then p_related else '{}'::jsonb end));
    if archive_item is not null and active_item is not null then
      snapshot := snapshot || jsonb_build_object('lastActiveSnapshot',active_item);
    end if;
    select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb) into archive_rows
      from jsonb_array_elements(archive_rows) with ordinality a(value,ordinality) where value->>'id' is distinct from p_employee_id;
    archive_rows := jsonb_build_array(snapshot) || archive_rows;
    select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb) into active_rows
      from jsonb_array_elements(active_rows) with ordinality a(value,ordinality) where value->>'id' is distinct from p_employee_id;
  else
    if archive_item is null then raise exception 'Archive introuvable'; end if;
    restored := coalesce(active_item, archive_item) - 'archivedAt' - 'archivedBy' - 'previousStatus' - 'related' - 'lastActiveSnapshot';
    select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb) into archive_rows
      from jsonb_array_elements(archive_rows) with ordinality a(value,ordinality) where value->>'id' is distinct from p_employee_id;
    select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb) into active_rows
      from jsonb_array_elements(active_rows) with ordinality a(value,ordinality) where value->>'id' is distinct from p_employee_id;
    active_rows := jsonb_build_array(restored) || active_rows;
  end if;
  update public.crm_state set payload=archive_rows,updated_at=now(),updated_by=(select auth.uid()) where state_key='archivedEmployees';
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'Archive non enregistrée'; end if;
  update public.crm_state set payload=active_rows,updated_at=now(),updated_by=(select auth.uid()) where state_key='employees';
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'Fiche non enregistrée'; end if;
  select payload into active_rows from public.crm_state_secure where state_key='employees';
  select payload into archive_rows from public.crm_state_secure where state_key='archivedEmployees';
  return jsonb_build_object('employees',active_rows,'archivedEmployees',archive_rows);
end $$;
revoke all on function public.crm_employee_archive_transition(text,text,jsonb) from public, anon;
grant execute on function public.crm_employee_archive_transition(text,text,jsonb) to authenticated;
revoke all on function public.crm_guard_archived_employee_reinsert() from public, anon;
grant execute on function public.crm_guard_archived_employee_reinsert() to authenticated;

-- Merge employee edits by changed fields, preserving concurrent edits to other fields.
create or replace function public.crm_merge_employees(p_base jsonb, p_next jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  role_name text := (select auth.jwt())->'app_metadata'->>'role';
  current_rows jsonb; result_rows jsonb; b jsonb; n jsonb; c jsonb; merged jsonb;
  ident text; field_name text;
begin
  if not coalesce(public.crm_role_can_write_state(role_name,'employees'),false)
    or not exists (select 1 from public.crm_state_secure where state_key='employees')
  then raise exception 'Modification non autorisée' using errcode='42501'; end if;
  if jsonb_typeof(p_base) is distinct from 'array' or jsonb_typeof(p_next) is distinct from 'array'
  then raise exception 'Listes invalides'; end if;
  if exists (select 1 from jsonb_array_elements(p_next) x where nullif(x->>'id','') is null)
    or exists (select 1 from jsonb_array_elements(p_next) x group by x->>'id' having count(*)>1)
  then raise exception 'Identifiants invalides'; end if;
  select payload into current_rows from public.crm_state where state_key='employees' for update;
  if jsonb_typeof(current_rows) is distinct from 'array' then raise exception 'Liste indisponible'; end if;
  result_rows := current_rows;
  if exists (select 1 from jsonb_array_elements(p_base) b0 where not exists
    (select 1 from jsonb_array_elements(p_next) n0 where n0->>'id'=b0->>'id'))
  then raise exception 'Utiliser la transition d’archive' using errcode='40001'; end if;
  for n in select value from jsonb_array_elements(p_next) loop
    ident := n->>'id';
    select value into b from jsonb_array_elements(p_base) where value->>'id'=ident limit 1;
    if b is not distinct from n then continue; end if;
    select value into c from jsonb_array_elements(result_rows) where value->>'id'=ident limit 1;
    if b is null then
      if c is not null and c is distinct from n then raise exception 'Fiche déjà modifiée' using errcode='40001'; end if;
      if c is null then result_rows := result_rows || jsonb_build_array(n); end if;
      continue;
    end if;
    if c is null then raise exception 'Fiche archivée ou supprimée depuis la modification' using errcode='40001'; end if;
    merged := c;
    for field_name in select key from jsonb_object_keys(b || n) as k(key) loop
      if b->field_name is distinct from n->field_name then
        if c->field_name is distinct from b->field_name and c->field_name is distinct from n->field_name
        then raise exception 'Champ modifié simultanément' using errcode='40001'; end if;
        if n ? field_name then merged := jsonb_set(merged,array[field_name],n->field_name,true);
        else merged := merged - field_name; end if;
      end if;
    end loop;
    select coalesce(jsonb_agg(case when value->>'id'=ident then merged else value end order by ordinality),'[]'::jsonb)
      into result_rows from jsonb_array_elements(result_rows) with ordinality x(value,ordinality);
  end loop;
  update public.crm_state set payload=result_rows,updated_at=now(),updated_by=(select auth.uid()) where state_key='employees';
  select payload into result_rows from public.crm_state_secure where state_key='employees';
  return result_rows;
end $$;
revoke all on function public.crm_merge_employees(jsonb,jsonb) from public, anon;
grant execute on function public.crm_merge_employees(jsonb,jsonb) to authenticated;
