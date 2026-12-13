create or replace function public.crm_quality_open_problem_case(
  p_taxonomy_key text,p_taxonomy_group text,p_taxonomy_label text,
  p_employee_id text,p_employee_name text,p_observation_id text,p_observed_at timestamptz,p_quest_id uuid
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_id uuid; v_employee text;
begin
  select p.id into v_actor from public.crm_profiles p
  where p.id=(select auth.uid()) and p.is_active and p.role=((select auth.jwt())->'app_metadata'->>'role')
    and p.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation')
    and public.crm_role_has_module(p.role,'quality');
  v_employee:=coalesce(nullif(btrim(p_employee_id),''),nullif(btrim(p_employee_name),''));
  if v_actor is null or v_employee is null or nullif(btrim(p_employee_name),'') is null
    or nullif(btrim(p_observation_id),'') is null or p_observed_at is null or p_quest_id is null then
    raise exception 'A valid user, employee, listen, date, and quest are required';
  end if;
  if not exists(select 1 from public.crm_quest_taxonomy_links m
    join public.crm_quests parent on parent.id=m.parent_quest_id and parent.quest_type='main'
      and parent.scope='operations' and parent.status='active'
    join public.crm_quests q on q.parent_quest_id=parent.id and q.id=p_quest_id
      and q.quest_type='side' and q.origin='listen' and q.taxonomy_key=m.taxonomy_key
      and q.status='active' and q.scope='operations'
    where m.taxonomy_key=btrim(p_taxonomy_key) and m.taxonomy_group=btrim(p_taxonomy_group)
      and m.taxonomy_label=btrim(p_taxonomy_label)) then raise exception 'The listen category must be mapped to this active operations quest'; end if;
  insert into public.crm_quality_problem_cases(taxonomy_key,taxonomy_group,taxonomy_label,employee_id,employee_name,quest_id,
    first_observation_id,last_observation_id,opened_at,last_observed_at)
  values(btrim(p_taxonomy_key),btrim(p_taxonomy_group),btrim(p_taxonomy_label),v_employee,btrim(p_employee_name),p_quest_id,
    btrim(p_observation_id),btrim(p_observation_id),p_observed_at,p_observed_at)
  on conflict(taxonomy_key,employee_id) where status='active'
  do update set employee_name=excluded.employee_name,last_observation_id=excluded.last_observation_id,
    last_observed_at=greatest(public.crm_quality_problem_cases.last_observed_at,excluded.last_observed_at),updated_at=now()
  returning id into v_id;
  return v_id;
  end; $$;

create or replace function public.crm_quality_resolve_problem_case(p_case_id uuid,p_followup_observation_id text,p_note text default '')
returns void language plpgsql security definer set search_path = '' as $$
declare v_actor uuid; v_quest_id uuid; v_employee_id text; v_opened_at timestamptz; v_status text; v_has_followup boolean;
begin
  select p.id into v_actor from public.crm_profiles p where p.id=(select auth.uid()) and p.is_active
    and p.role=((select auth.jwt())->'app_metadata'->>'role')
    and p.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation')
    and public.crm_role_has_module(p.role,'quality');
  select c.quest_id,c.employee_id,c.opened_at,c.status into v_quest_id,v_employee_id,v_opened_at,v_status
    from public.crm_quality_problem_cases c where c.id=p_case_id for update;
  if v_actor is null or v_quest_id is null or v_status<>'active' or not public.crm_quest_can_manage(v_quest_id) then
    raise exception 'An active accessible problem case is required';
  end if;
  if nullif(btrim(p_followup_observation_id),'') is null then
    raise exception 'A follow-up listen is required before confirming the correction';
  end if;
  select exists(
    select 1 from public.crm_quest_events e where e.quest_id=v_quest_id and e.event_type='observation_added'
      and e.payload->>'observation_id'=btrim(p_followup_observation_id)
      and coalesce(nullif(e.payload->>'employee_id',''),e.payload->>'employee_name')=v_employee_id
      and (e.payload->>'observed_at')::timestamptz>v_opened_at
  ) into v_has_followup;
  if not v_has_followup then
    raise exception 'Record a later listen for this employee and category before confirming the correction';
  end if;
  update public.crm_quality_problem_cases set status='resolved',resolved_at=now(),resolved_by=v_actor,
    resolution_observation_id=btrim(p_followup_observation_id),resolution_note=left(btrim(coalesce(p_note,'')),2000),updated_at=now()
  where id=p_case_id;
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload)
  values(v_quest_id,v_actor,'updated','Correction confirmée pour un collaborateur.',jsonb_build_object(
    'quality_case_id',p_case_id,'employee_id',v_employee_id,
    'followup_observation_id',btrim(p_followup_observation_id),'resolution_note',left(btrim(coalesce(p_note,'')),2000)));
end; $$;

revoke all on function public.crm_quality_open_problem_case(text,text,text,text,text,text,timestamptz,uuid) from public,anon;
revoke all on function public.crm_quality_resolve_problem_case(uuid,text,text) from public,anon;
grant execute on function public.crm_quality_open_problem_case(text,text,text,text,text,text,timestamptz,uuid) to authenticated;
grant execute on function public.crm_quality_resolve_problem_case(uuid,text,text) to authenticated;

create or replace function public.crm_quality_guard_quest_completion()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.status='completed' and old.status is distinct from 'completed' and new.quest_type='side' and new.origin='listen'
    and exists(select 1 from public.crm_quality_problem_cases c where c.quest_id=new.id and c.status='active') then
    raise exception 'Every affected collaborator must have a later verification listen before completing this quest';
  end if;
  return new;
end; $$;
drop trigger if exists crm_quality_guard_quest_completion on public.crm_quests;
create trigger crm_quality_guard_quest_completion before update of status on public.crm_quests
for each row execute function public.crm_quality_guard_quest_completion();
revoke all on function public.crm_quality_guard_quest_completion() from public,anon,authenticated;

-- Seed one active employee case per existing listen quest/taxonomy while keeping every old listen and event intact.
with per_employee as (
  select distinct on (q.taxonomy_key,coalesce(nullif(e.payload->>'employee_id',''),e.payload->>'employee_name'))
    q.taxonomy_key,q.taxonomy_label,q.id as quest_id,
    coalesce(nullif(e.payload->>'employee_id',''),e.payload->>'employee_name') as employee_id,
    coalesce(nullif(e.payload->>'employee_name',''),e.payload->>'employee_id') as employee_name,
    e.payload->>'observation_id' as observation_id,
    coalesce((e.payload->>'observed_at')::timestamptz,e.created_at) as observed_at
  from public.crm_quests q join public.crm_quest_events e on e.quest_id=q.id
  where q.quest_type='side' and q.origin='listen' and q.status='active'
    and e.event_type='observation_added' and nullif(e.payload->>'observation_id','') is not null
    and coalesce(nullif(e.payload->>'employee_id',''),e.payload->>'employee_name') is not null
  order by q.taxonomy_key,coalesce(nullif(e.payload->>'employee_id',''),e.payload->>'employee_name'),
    coalesce((e.payload->>'observed_at')::timestamptz,e.created_at)
)
insert into public.crm_quality_problem_cases(taxonomy_key,taxonomy_group,taxonomy_label,employee_id,employee_name,quest_id,
  first_observation_id,last_observation_id,opened_at,last_observed_at)
select p.taxonomy_key,m.taxonomy_group,p.taxonomy_label,p.employee_id,p.employee_name,p.quest_id,
  p.observation_id,p.observation_id,p.observed_at,p.observed_at
from per_employee p join public.crm_quest_taxonomy_links m on m.taxonomy_key=p.taxonomy_key
on conflict do nothing;

do $$ begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') then
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='crm_quality_problem_cases') then
      execute 'alter publication supabase_realtime add table public.crm_quality_problem_cases';
    end if;
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='crm_training_library') then
      execute 'alter publication supabase_realtime add table public.crm_training_library';
    end if;
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='crm_training_materials') then
      execute 'alter publication supabase_realtime add table public.crm_training_materials';
    end if;
  end if;
end; $$;
