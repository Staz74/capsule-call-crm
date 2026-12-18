-- Recette uniquement. Aucun déploiement automatique.
-- Empreinte stable des lignes plates. Une forme inconnue est renvoyée comme non comparable.
create or replace function public.crm_flat_row_fingerprint(p_row jsonb)
returns text language plpgsql immutable strict set search_path='' as $$
declare framed text;
begin
  if jsonb_typeof(p_row)<>'object' or exists (
    select 1 from jsonb_each(p_row) e
    where e.key !~ '^[A-Za-z0-9_]+$' or jsonb_typeof(e.value) not in ('null','string','number','boolean')
  ) then return null; end if;
  select coalesce(string_agg(
    octet_length(convert_to(e.key,'UTF8'))::text||':'||e.key||':'||jsonb_typeof(e.value)||':'||
    octet_length(convert_to(coalesce(e.value #>> '{}',''),'UTF8'))::text||':'||coalesce(e.value #>> '{}','')||';',
    '' order by e.key collate "C"),'')
    into framed from jsonb_each(p_row) e;
  return encode(sha256(convert_to(framed,'UTF8')),'hex');
end $$;
revoke all on function public.crm_flat_row_fingerprint(jsonb) from public,anon,authenticated;
grant execute on function public.crm_flat_row_fingerprint(jsonb) to service_role;

create or replace function public.crm_brokerlink_kpi_fingerprints(p_from date,p_to date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare result jsonb;
begin
  if p_from is null or p_to is null or p_from>p_to or p_to-p_from>91 then
    raise exception 'Invalid date range';
  end if;
  with candidates as (
    select lower(trim(coalesce(nullif(x->>'email',''),x->>'brokerlink_email'))) as email,
      x->>'date' as day,public.crm_flat_row_fingerprint(x) as hash
    from public.crm_state s cross join lateral jsonb_array_elements(
      case when s.state_key='kpiRows' and jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) x
    where x->>'source'='brokerlink-api' and x->>'date' between p_from::text and p_to::text
  ), unique_rows as (
    select email,day,min(hash) as hash from candidates
    where email is not null and email<>'' group by email,day having count(*)=1
  )
  select coalesce(jsonb_agg(jsonb_build_object('email',email,'date',day,'hash',hash)),'[]'::jsonb)
    into result from unique_rows where hash is not null;
  return result;
end $$;
revoke all on function public.crm_brokerlink_kpi_fingerprints(date,date) from public,anon,authenticated;
grant execute on function public.crm_brokerlink_kpi_fingerprints(date,date) to service_role;

-- Le moteur de fusion existant applique déjà les différences entre base et suite.
-- Cette enveloppe évite de renvoyer tout l'état au navigateur.
create or replace function public.crm_merge_state_delta(p_state_key text,p_base jsonb,p_next jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  if p_state_key in ('tasks','taskHistory','qualityHistory','coachingHistory','reports','meetings','trainingHistory') then
    if jsonb_typeof(p_base) is distinct from 'array' or jsonb_typeof(p_next) is distinct from 'array' then
      raise exception 'Expected arrays';
    end if;
    if exists(select 1 from jsonb_array_elements(p_base||p_next) v where
      jsonb_typeof(v) is distinct from 'object' or nullif(v->>'id','') is null) or
      exists(select 1 from jsonb_array_elements(p_base) v group by v->>'id' having count(*)>1) or
      exists(select 1 from jsonb_array_elements(p_next) v group by v->>'id' having count(*)>1) then
      raise exception 'Invalid identifiers';
    end if;
  elsif p_state_key in ('onboardingHistory','controlRules') then
    if jsonb_typeof(p_base) is distinct from 'object' or jsonb_typeof(p_next) is distinct from 'object' then
      raise exception 'Expected objects';
    end if;
  else raise exception 'Unsupported state';
  end if;
  perform public.crm_merge_state(p_state_key,p_base,p_next);
  return jsonb_build_object('__capsule_crm_merge_ack','v1');
end $$;
revoke all on function public.crm_merge_state_delta(text,jsonb,jsonb) from public,anon;
grant execute on function public.crm_merge_state_delta(text,jsonb,jsonb) to authenticated;

-- Réattribuer uniquement les obligations automatiques non commencées du jour.
-- Une attribution manuelle explicite ou différente de l’ancien responsable reste intacte.
create or replace function public.crm_reassign_daily_quality_tasks(p_old jsonb,p_new jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare
  today date := (now() at time zone 'Europe/Zurich')::date;
  tasks jsonb; result jsonb; item jsonb; before_owner text; after_owner text;
  previous_employee jsonb; current_employee jsonb; changed integer:=0;
begin
  select payload into tasks from public.crm_state where state_key='tasks' for update;
  if jsonb_typeof(tasks) is distinct from 'array' or jsonb_typeof(p_old) is distinct from 'array'
     or jsonb_typeof(p_new) is distinct from 'array' then return 0; end if;
  result:='[]'::jsonb;
  for item in select value from jsonb_array_elements(tasks) loop
    if item->>'source'='Contrôle' and item->>'action'='quality'
       and item->>'status'='À faire' and item->>'assignedRole'='chef_plateau'
       and coalesce(item->>'assignmentMode','automatic')='automatic'
       and split_part(item->>'id',':',1)='auto' and split_part(item->>'id',':',2)='listen'
       and split_part(item->>'id',':',3)=item->>'employeeId'
       and split_part(item->>'id',':',4)=today::text
       and split_part(item->>'id',':',5) ~ '^[1-9][0-9]*$'
       and array_length(string_to_array(item->>'id',':'),1)=5
       and coalesce(jsonb_array_length(case when jsonb_typeof(item->'qualityObservationIds')='array'
         then item->'qualityObservationIds' else '[]'::jsonb end),0)=0 then
      select value into previous_employee from jsonb_array_elements(p_old)
        where value->>'id'=item->>'employeeId' limit 1;
      select value into current_employee from jsonb_array_elements(p_new)
        where value->>'id'=item->>'employeeId' limit 1;
      if previous_employee is not null and current_employee is not null
         and current_employee->>'status' in ('Débutant','Autonome')
         and coalesce(current_employee->>'archivedAt','')='' then
        before_owner:=coalesce(nullif(previous_employee->>'manager',''),'Chef de plateau');
        after_owner:=coalesce(nullif(current_employee->>'manager',''),'Chef de plateau');
        if before_owner<>after_owner and item->>'owner'=before_owner then
          item:=jsonb_set(item,'{owner}',to_jsonb(after_owner));
          item:=jsonb_set(item,'{assignmentHistory}',
            (case when jsonb_typeof(item->'assignmentHistory')='array' then item->'assignmentHistory' else '[]'::jsonb end)
            || jsonb_build_array(jsonb_build_object('from',before_owner,'to',after_owner,
               'at',now(),'reason','Changement du responsable du collaborateur')));
          changed:=changed+1;
        end if;
      end if;
    end if;
    result:=result||jsonb_build_array(item);
  end loop;
  if changed>0 then update public.crm_state set payload=result,updated_at=now(),updated_by=null where state_key='tasks'; end if;
  return changed;
end $$;
revoke all on function public.crm_reassign_daily_quality_tasks(jsonb,jsonb) from public,anon,authenticated;
-- Une modification du statut ou des règles relance les obligations du jour.
-- Les identifiants déterministes du générateur préservent les tâches existantes.
create or replace function public.crm_refresh_daily_tasks_after_change()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.state_key='controlRules' and
    (old.payload->'quality' is distinct from new.payload->'quality' or
     old.payload->'required' is distinct from new.payload->'required') then
    perform public.crm_generate_daily_tasks();
  elsif new.state_key='employees' then
    if (select coalesce(jsonb_agg(jsonb_build_array(x->'id',x->'status',x->'manager',x->'archivedAt') order by x->>'id'),'[]'::jsonb)
        from jsonb_array_elements(case when jsonb_typeof(old.payload)='array' then old.payload else '[]'::jsonb end) x)
       is distinct from
       (select coalesce(jsonb_agg(jsonb_build_array(x->'id',x->'status',x->'manager',x->'archivedAt') order by x->>'id'),'[]'::jsonb)
        from jsonb_array_elements(case when jsonb_typeof(new.payload)='array' then new.payload else '[]'::jsonb end) x) then
      perform public.crm_reassign_daily_quality_tasks(old.payload,new.payload);
      perform public.crm_generate_daily_tasks();
    end if;
  end if;
  return new;
end $$;
revoke all on function public.crm_refresh_daily_tasks_after_change() from public,anon,authenticated;
create trigger crm_refresh_daily_tasks_after_change after update of payload on public.crm_state
for each row when (new.state_key in ('employees','controlRules') and old.payload is distinct from new.payload)
execute function public.crm_refresh_daily_tasks_after_change();

-- Rattrape les obligations du jour manquées avant l’installation, sans modifier les tâches existantes.
select public.crm_generate_daily_tasks();
