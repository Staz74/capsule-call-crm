-- Synthetic identities and records, only for the isolated test database.
insert into public.crm_profiles values
 ('11111111-1111-4111-8111-111111111111','chef_plateau',true),
 ('22222222-2222-4222-8222-222222222222','admin',true),
 ('33333333-3333-4333-8333-333333333333','rh',true),
 ('44444444-4444-4444-8444-444444444444','chef_plateau',false),
 ('55555555-5555-4555-8555-555555555555','chef_plateau',true);
insert into public.crm_state(state_key,payload) values
 ('appPermissions','{"moduleAccess":{"chef_plateau":["tasks","quality","employees","profile"],"rh":["recruitment"]}}'),
 ('employees','[{"id":101,"name":"Profil Recette","status":"Débutant"},{"id":102,"name":"Archive Recette","status":"Débutant"},{"id":103,"name":"Inactif Recette","status":"Inactif"}]'),
 ('archivedEmployees','[{"id":102,"name":"Archive Recette"}]'),('qualityHistory','[]'),('coachingHistory','[]'),
 ('taskHistory','[]'),('reports','[]'),
 ('controlRules','{"quality":{"beginner":{"listens":5,"coaching":5,"listenDays":[1,2,3,4,5,6,7],"coachingDays":[1,2,3,4,5,6,7]}},"required":{}}');
with d as (select ((now() at time zone 'Europe/Zurich')::date-1)::text as task_day),
 kinds as (select 'listen' kind,n from generate_series(1,12) n union all select 'coach',1)
insert into public.crm_state(state_key,payload)
select 'tasks',jsonb_agg(jsonb_build_object('id','auto:'||kind||':101:'||task_day||':'||n,
 'employeeId',101,'employee','Profil Recette','due',task_day,'status','À faire',
 'title',case kind when 'listen' then 'Écoute qualité' else 'Coaching' end,
 'owner','Chef de plateau','assignedRole','chef_plateau','source','Contrôle',
 'action',case kind when 'listen' then 'quality' else 'coaching' end)) || jsonb_build_array(
 jsonb_build_object('id','auto:listen:102:'||max(task_day)||':1','employeeId',102,'employee','Archive Recette','due',max(task_day),'status','À faire'),
 jsonb_build_object('id','auto:listen:103:'||max(task_day)||':1','employeeId',103,'employee','Inactif Recette','due',max(task_day),'status','À faire'))
from d cross join kinds;

-- Simulate a failure after the source write, while the journal is being saved.
create function public.test_daily_journal_failure() returns trigger language plpgsql as $$
begin
 if new.state_key='taskHistory' and exists(
   select 1 from jsonb_array_elements(new.payload) h where h->'details'->'quality'->>'notes'='__fail_journal__'
 ) then raise exception 'Échec de journal simulé' using errcode='PT503'; end if;
 return new;
end $$;
create trigger test_daily_journal_failure before update of payload on public.crm_state
for each row when (new.state_key='taskHistory') execute function public.test_daily_journal_failure();
