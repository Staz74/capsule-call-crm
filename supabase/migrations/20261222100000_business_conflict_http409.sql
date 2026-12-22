-- Business conflicts must not trigger PostgREST transaction retries.
-- No business records are modified by this migration.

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
  ) then raise exception 'Cette fiche est archivée. Restaurez-la depuis les archives.' using errcode='PT409'; end if;
  return new;
end $$;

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
  then raise exception 'Utiliser la transition d’archive' using errcode='PT409'; end if;
  for n in select value from jsonb_array_elements(p_next) loop
    ident := n->>'id';
    select value into b from jsonb_array_elements(p_base) where value->>'id'=ident limit 1;
    if b is not distinct from n then continue; end if;
    select value into c from jsonb_array_elements(result_rows) where value->>'id'=ident limit 1;
    if b is null then
      if c is not null and c is distinct from n then raise exception 'Fiche déjà modifiée' using errcode='PT409'; end if;
      if c is null then result_rows := result_rows || jsonb_build_array(n); end if;
      continue;
    end if;
    if c is null then raise exception 'Fiche archivée ou supprimée depuis la modification' using errcode='PT409'; end if;
    merged := c;
    for field_name in select key from jsonb_object_keys(b || n) as k(key) loop
      if b->field_name is distinct from n->field_name then
        if c->field_name is distinct from b->field_name and c->field_name is distinct from n->field_name
        then raise exception 'Champ modifié simultanément' using errcode='PT409'; end if;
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

create or replace function public.crm_recruitment_record_application_total(
  p_campaign_id uuid, p_new_total integer, p_expected_version bigint, p_request_id uuid
)
returns table(campaign_id uuid, previous_total integer, new_total integer, delta integer,
  counter_version bigint, observed_from timestamptz, observed_at timestamptz, replayed boolean)
language plpgsql security definer set search_path = '' as $$
declare c public.crm_recruitment_campaigns; prior public.crm_recruitment_application_snapshots;
begin
  if (select auth.role()) <> 'authenticated'
    or not public.crm_recruitment_can_manage()
    or p_new_total is null or p_new_total < 0
    or p_request_id is null then raise exception 'not_allowed_or_invalid'; end if;

  select * into c from public.crm_recruitment_campaigns where id = p_campaign_id for update;
  if not found then raise exception 'campaign_not_found'; end if;

  select * into prior from public.crm_recruitment_application_snapshots
  where request_id = p_request_id;
  if found then
    if prior.campaign_id <> p_campaign_id then raise exception 'request_id_conflict'; end if;
    return query select prior.campaign_id, prior.previous_total, prior.new_total, prior.delta,
      c.applications_counter_version, prior.observed_from, prior.observed_at, true;
    return;
  end if;

  if c.applications_counter_version <> p_expected_version then
    raise exception using errcode = 'PT409', message = 'counter_conflict';
  end if;

  insert into public.crm_recruitment_application_snapshots
    (campaign_id, previous_total, new_total, delta, observed_from, recorded_by, request_id)
  values (c.id, c.applications_received_total, p_new_total,
    p_new_total - c.applications_received_total,
    c.applications_last_observed_at, (select auth.uid()), p_request_id)
  returning * into prior;

  update public.crm_recruitment_campaigns
  set applications_received_total = p_new_total,
      applications_counter_version = applications_counter_version + 1,
      applications_last_observed_at = prior.observed_at,
      applications_last_observed_by = (select auth.uid())
  where id = c.id
  returning * into c;

  return query select prior.campaign_id, prior.previous_total, prior.new_total, prior.delta,
    c.applications_counter_version, prior.observed_from, prior.observed_at, false;
end $$;
