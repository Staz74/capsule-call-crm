\set ON_ERROR_STOP on
begin;
create extension if not exists pgcrypto;
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
create schema if not exists auth;
create table auth.users(id uuid primary key);
create schema if not exists storage;
create table storage.buckets(
  id text primary key,name text not null,public boolean not null default false,
  file_size_limit bigint,allowed_mime_types text[]
);
create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text not null,name text not null);
create or replace function storage.foldername(p_name text) returns text[]
language sql immutable as $fn$ select string_to_array(p_name,'/') $fn$;
create table public.crm_brokerlink_appointments(id uuid primary key default gen_random_uuid());
create or replace function auth.uid() returns uuid
language sql stable
as $$ select nullif(coalesce(current_setting('request.jwt.claims',true)::jsonb->>'sub',current_setting('request.jwt.claim.sub',true)),'')::uuid $$;
create or replace function auth.jwt() returns jsonb
language sql stable
as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;

create table public.crm_profiles(
  id uuid primary key references auth.users(id),
  role text not null,
  is_active boolean not null default true,
  display_name text not null default '',
  username text not null default ''
);
create table public.crm_state(state_key text primary key,payload jsonb not null default '{}'::jsonb,updated_at timestamptz not null default now());
insert into public.crm_state(state_key,payload) values('appPermissions','{}'::jsonb);
create temporary table cc10_ctx(
  chef_id uuid,formation_id uuid,rh_id uuid,imperator_id uuid,main_id uuid,side_id uuid,root_task_id uuid
) on commit drop;
insert into pg_temp.cc10_ctx(chef_id,formation_id,rh_id,imperator_id)
values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid());
insert into auth.users(id) select chef_id from pg_temp.cc10_ctx
union all select formation_id from pg_temp.cc10_ctx
union all select rh_id from pg_temp.cc10_ctx
union all select imperator_id from pg_temp.cc10_ctx;
insert into public.crm_profiles(id,role,is_active,display_name,username)
select chef_id,'chef_plateau',true,'Test chef','test-chef' from pg_temp.cc10_ctx
union all select formation_id,'responsable_formation',true,'Test formation','test-formation' from pg_temp.cc10_ctx
union all select rh_id,'rh',true,'Test RH','test-rh' from pg_temp.cc10_ctx
union all select imperator_id,'imperator',true,'Test direction','test-direction' from pg_temp.cc10_ctx;
grant select on public.crm_profiles to authenticated;
grant select,update on pg_temp.cc10_ctx to authenticated;

\ir ../../supabase/migrations/20261213055254_phase3_task_manager.sql
\ir ../../supabase/migrations/20261213103000_phase4_quest_journal.sql
\ir ../../supabase/migrations/20261213111500_phase5_collective_quest_xp.sql

do $test$
declare
  objective_count integer;
  unique_objective_count integer;
  ops_shared_count integer;
  recruitment_shared_count integer;
  unearned_main_xp integer;
  v_main_id uuid;
  v_side_id uuid;
  v_root_id uuid;
  v_chef_id uuid;
  v_formation_id uuid;
  v_rh_id uuid;
  v_imperator_id uuid;
begin
  select count(*),count(distinct stable_key) into objective_count,unique_objective_count
  from public.crm_quests where stable_key like 'phase4:main:%' and status='active';
  if objective_count<>7 or unique_objective_count<>7 then
    raise exception 'Expected seven unique active main objectives; got % rows and % keys',objective_count,unique_objective_count;
  end if;
  select count(*) into ops_shared_count from public.crm_quests
  where stable_key like 'phase4:main:%' and scope='operations' and cardinality(owner_profile_ids)=2;
  select count(*) into recruitment_shared_count from public.crm_quests
  where stable_key like 'phase4:main:%' and scope='recruitment' and cardinality(owner_profile_ids)=2;
  if ops_shared_count<>5 or recruitment_shared_count<>2 then raise exception 'Collaborative objective ownership was not seeded'; end if;
  select count(*) into unearned_main_xp from public.crm_quest_xp_ledger l
  join public.crm_quests q on q.id=l.quest_id where q.quest_type='main';
  if unearned_main_xp<>0 then raise exception 'Main objectives must not receive duplicate side-quest XP ledger entries'; end if;

  select c.chef_id,c.formation_id,c.rh_id,c.imperator_id
  into v_chef_id,v_formation_id,v_rh_id,v_imperator_id
  from pg_temp.cc10_ctx c;
  select q.id into v_main_id from public.crm_quests q where q.stable_key='phase4:main:presence';
  if not exists(select 1 from public.crm_quests q where q.id=v_main_id
      and q.owner_profile_ids @> array[v_chef_id,v_formation_id]::uuid[]
      and cardinality(q.owner_profile_ids)=2) then
    raise exception 'Production objectives are not shared between the two intended profiles';
  end if;
  if not exists(select 1 from public.crm_quests q where q.stable_key='phase4:main:recrutement'
      and q.owner_profile_ids @> array[v_rh_id,v_imperator_id]::uuid[]
      and cardinality(q.owner_profile_ids)=2) then
    raise exception 'Recruitment objectives are not shared between the two intended profiles';
  end if;

  insert into public.crm_quests(quest_type,scope,parent_quest_id,title,description,objective,success_criteria,category,
    xp_reward,creator_id,owner_profile_ids,status,origin)
  values('side','operations',v_main_id,'Isolated XP fixture','fixture','fixture','fixture','individual_correction',
    100,v_formation_id,array[v_formation_id],'active','manual')
  returning id into v_side_id;
  insert into public.crm_manager_tasks(task_type,title,creator_id,due_at,recurrence_rule)
  values('operations','recurrence root fixture',v_formation_id,'2026-12-01','{"frequency":"daily","active":true}'::jsonb)
  returning id into v_root_id;
  update pg_temp.cc10_ctx c set main_id=v_main_id,side_id=v_side_id,root_task_id=v_root_id;
end
$test$;

-- Simulate both intended collaborative readers without changing production identities or permissions.
select set_config('request.jwt.claims',
  jsonb_build_object('sub',chef_id::text,'role','authenticated','app_metadata',jsonb_build_object('role','chef_plateau'))::text,true)
from pg_temp.cc10_ctx;
set local role authenticated;
do $test$
declare visible_count integer;
begin
  select count(*) into visible_count from public.crm_quests where quest_type='main' and scope='operations' and stable_key like 'phase4:main:%';
  if visible_count<>5 then raise exception 'Chef profile cannot read the five shared production objectives'; end if;
  if exists(select 1 from public.crm_quests where quest_type='main' and scope='recruitment' and stable_key like 'phase4:main:%') then
    raise exception 'Chef profile can read the recruitment objectives outside its scope';
  end if;
end
$test$;
reset role;

select set_config('request.jwt.claims',
  jsonb_build_object('sub',formation_id::text,'role','authenticated','app_metadata',jsonb_build_object('role','responsable_formation'))::text,true)
from pg_temp.cc10_ctx;
set local role authenticated;
do $test$
declare visible_count integer;
begin
  select count(*) into visible_count from public.crm_quests where quest_type='main' and scope='operations' and stable_key like 'phase4:main:%';
  if visible_count<>5 then raise exception 'Formation profile cannot read the five shared production objectives'; end if;
  if exists(select 1 from public.crm_quests where quest_type='main' and scope='recruitment' and stable_key like 'phase4:main:%') then
    raise exception 'Formation profile can read recruitment objectives outside its scope';
  end if;
end
$test$;
reset role;

select set_config('request.jwt.claims',
  jsonb_build_object('sub',rh_id::text,'role','authenticated','app_metadata',jsonb_build_object('role','rh'))::text,true)
from pg_temp.cc10_ctx;
set local role authenticated;
do $test$
declare visible_count integer;
begin
  select count(*) into visible_count from public.crm_quests where quest_type='main' and scope='recruitment' and stable_key like 'phase4:main:%';
  if visible_count<>2 then raise exception 'RH profile cannot read the two shared recruitment objectives'; end if;
  if exists(select 1 from public.crm_quests where quest_type='main' and scope='operations' and stable_key like 'phase4:main:%') then
    raise exception 'RH profile can read production objectives outside its scope';
  end if;
end
$test$;
reset role;
select set_config('request.jwt.claims',
  jsonb_build_object('sub',formation_id::text,'role','authenticated','app_metadata',jsonb_build_object('role','responsable_formation'))::text,true)
from pg_temp.cc10_ctx;
set local role authenticated;
do $test$
declare main_id uuid;side_id uuid;awarded integer;ledger_count integer;total_xp integer;completed_events integer;duplicate_rejected boolean:=false;
begin
  select cc10_ctx.main_id,cc10_ctx.side_id into main_id,side_id from pg_temp.cc10_ctx;
  select awarded_xp into awarded from public.crm_quest_complete(side_id,'fixture action','fixture result','fixture evidence',null,null);
  begin
    perform * from public.crm_quest_complete(side_id,'fixture action replay','fixture result','fixture evidence',null,null);
  exception when others then duplicate_rejected:=true;
  end;
  select count(*) into ledger_count from public.crm_quest_xp_ledger where quest_id=side_id;
  select xp_total into total_xp from public.crm_quests where id=main_id;
  select count(*) into completed_events from public.crm_quest_events where quest_id=side_id and event_type='completed';
  if awarded<>100 or ledger_count<>1 or total_xp<>100 or completed_events<>1 or not duplicate_rejected then
    raise exception 'XP replay invariant failed: award %, ledger %, total %, event %, replay rejected %',
      awarded,ledger_count,total_xp,completed_events,duplicate_rejected;
  end if;
end
$test$;
reset role;

-- The database-level recurrence key blocks a repeated occurrence even if a client retries.
do $test$
declare root_id uuid;formation_id uuid;occurrences integer;
begin
  select root_task_id,cc10_ctx.formation_id into root_id,formation_id from pg_temp.cc10_ctx;
  insert into public.crm_manager_tasks(task_type,title,creator_id,due_at,recurrence_root_id,source_key)
  values('operations','recurrence occurrence fixture',formation_id,'2026-12-02',root_id,'fixture:repeat:1')
  on conflict do nothing;
  insert into public.crm_manager_tasks(task_type,title,creator_id,due_at,recurrence_root_id,source_key)
  values('operations','replayed recurrence occurrence',formation_id,'2026-12-02',root_id,'fixture:repeat:2')
  on conflict do nothing;
  insert into public.crm_manager_tasks(task_type,title,creator_id,due_at,recurrence_root_id,source_key)
  values('operations','next recurrence occurrence',formation_id,'2026-12-03',root_id,'fixture:repeat:3')
  on conflict do nothing;
  select count(*) into occurrences from public.crm_manager_tasks where recurrence_root_id=root_id;
  if occurrences<>2 then raise exception 'Recurrence replay created a duplicate or lost a due occurrence'; end if;
end
$test$;

select 'cc10_quest_objective_xp_recurrence_tests_passed' as result;
rollback;
