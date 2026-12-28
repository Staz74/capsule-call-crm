-- Run only in the disposable daily-completion test database.
do $$ begin
  if current_database() !~ '^capsule_daily_completion_test_[0-9]+$' then
    raise exception 'Base de recette isolée requise';
  end if;
end $$;
begin;
-- Seed historical duplicates as they existed before the guard. Never change
-- existing evidence during the actual completion tests.
set local session_replication_role=replica;
do $$
declare t jsonb; task_id text; legacy jsonb;
begin
  select x into t from public.crm_state, jsonb_array_elements(payload) x
    where state_key='tasks' and x->>'id' like 'auto:coach:%' limit 1;
  if t is null then raise exception 'Coaching de recette absent'; end if;
  task_id:=t->>'id';
  update public.crm_state set payload=payload || jsonb_build_array(
    t || jsonb_build_object('id',regexp_replace(task_id,':1$',':2')),
    t || jsonb_build_object('id',regexp_replace(task_id,':1$',':3'))
  ) where state_key='tasks';
  legacy:=jsonb_build_array(
    jsonb_build_object('id','legacy-a','taskId','auto:listen:old:2025-01-01:1','note','same'),
    jsonb_build_object('id','legacy-a','taskId','auto:listen:old:2025-01-01:1','note','same'),
    jsonb_build_object('id','legacy-b','taskId','auto:listen:old:2025-01-02:1','note','first'),
    jsonb_build_object('id','legacy-c','taskId','auto:listen:old:2025-01-02:1','note','second'),
    jsonb_build_object('id','target-a','taskId',regexp_replace(task_id,':1$',':3')),
    jsonb_build_object('id','target-b','taskId',regexp_replace(task_id,':1$',':3'))
  );
  update public.crm_state set payload=legacy where state_key='taskHistory';
end $$;
set local session_replication_role=origin;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-1111-4111-8111-111111111111","app_metadata":{"role":"chef_plateau"}}',true);
do $$
declare
  task_id text; task2 text; task3 text; day text; rec jsonb; result jsonb;
  before_legacy jsonb; after_legacy jsonb; sources jsonb; journal jsonb;
begin
  select x->>'id',left(x->>'due',10) into task_id,day
    from public.crm_state, jsonb_array_elements(payload) x
    where state_key='tasks' and x->>'id' like 'auto:coach:%:1' limit 1;
  task2:=regexp_replace(task_id,':1$',':2');
  task3:=regexp_replace(task_id,':1$',':3');
  select payload into before_legacy from public.crm_state where state_key='taskHistory';
  rec:=jsonb_build_object('id','draft','date',day,'employee','Profil Recette',
    'employeeId',101,'coach','Chef','objective','Argumentation','content','Exercice','result','Suivi');
  result:=public.crm_complete_daily_task_record(task_id,'coaching',rec,true);
  if result->'task'->>'status' is distinct from 'Terminée' then raise exception 'Clôture non confirmée'; end if;
  perform public.crm_complete_daily_task_record(task_id,'coaching',rec,true);
  perform public.crm_complete_daily_task_record(task2,'coaching',rec,true);
  begin
    perform public.crm_complete_daily_task_record(task3,'coaching',rec,true);
    raise exception 'Historique ciblé ambigu accepté';
  exception when sqlstate 'PT409' then null; end;
  select payload into journal from public.crm_state where state_key='taskHistory';
  select payload into sources from public.crm_state where state_key='coachingHistory';
  select jsonb_agg(x order by n) into after_legacy from jsonb_array_elements(journal) with ordinality a(x,n)
    where x->>'id' in ('legacy-a','legacy-b','legacy-c','target-a','target-b');
  if after_legacy is distinct from before_legacy then raise exception 'Historique ancien modifié'; end if;
  if (select count(*) from jsonb_array_elements(journal) x where x->>'taskId' in (task_id,task2))<>2 or
     (select count(*) from jsonb_array_elements(sources) x where x->>'coachingTaskId' in (task_id,task2))<>2 or
     exists(select 1 from jsonb_array_elements(sources) x where x->>'coachingTaskId'=task3) then
    raise exception 'Source ou journal non idempotent';
  end if;
  begin
    update public.crm_state set payload=(select jsonb_agg(x) from jsonb_array_elements(journal) x
      where x->>'id' is distinct from 'legacy-a') where state_key='taskHistory';
    raise exception 'Effacement ancien accepté';
  exception when sqlstate 'PT409' then null; end;
  begin
    update public.crm_state set payload=(
      select jsonb_agg(x order by n) from jsonb_array_elements(journal) with ordinality a(x,n)
      where n<>(select min(m) from jsonb_array_elements(journal) with ordinality b(y,m) where y->>'id'='legacy-a')
    ) || '[{"id":"independent","taskId":"auto:coach:101:2025-01-01:2"}]'::jsonb
      where state_key='taskHistory';
    raise exception 'Réduction du doublon acceptée';
  exception when sqlstate 'PT409' then null; end;
  begin
    update public.crm_state set payload=journal || jsonb_build_array(before_legacy->0)
      where state_key='taskHistory';
    raise exception 'Nouveau doublon accepté';
  exception when sqlstate 'PT409' then null; end;
  begin
    update public.crm_state set payload=journal || jsonb_build_array(
      '{"id":"new-a","taskId":"auto:coach:101:2025-01-01:1"}'::jsonb,
      '{"id":"new-b","taskId":"auto:coach:101:2025-01-01:1"}'::jsonb)
      where state_key='taskHistory';
    raise exception 'Nouveau groupe ambigu accepté';
  exception when sqlstate 'PT409' then null; end;
  begin
    update public.crm_state set payload=(select jsonb_agg(case when x->>'id'='legacy-b'
      then x || '{"note":"changed"}'::jsonb else x end) from jsonb_array_elements(journal) x)
      where state_key='taskHistory';
    raise exception 'Modification ancienne acceptée';
  exception when sqlstate 'PT409' then null; end;
end $$;
select set_config('request.jwt.claims','{"sub":"33333333-3333-4333-8333-333333333333","app_metadata":{"role":"rh"}}',true);
do $$ begin
  begin
    perform public.crm_complete_daily_task_record('auto:coach:101:2025-01-01:1','coaching','{}',true);
    raise exception 'Rôle non autorisé accepté';
  exception when sqlstate '42501' then null; end;
end $$;
rollback;
