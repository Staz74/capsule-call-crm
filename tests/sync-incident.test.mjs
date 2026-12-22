import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
test('sync-incident SQL isolé',{skip:!process.env.PGLITE_MODULE},async()=>{
const {PGlite}=await import(process.env.PGLITE_MODULE);
const db=new PGlite();
const root=new URL('../supabase/migrations/',import.meta.url);
const sql=async name=>fs.readFile(new URL(name,root),'utf8');
await db.exec(`
create role anon; create role authenticated; create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql as $$select '00000000-0000-0000-0000-000000000001'::uuid$$;
create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('app_metadata',jsonb_build_object('role',coalesce(current_setting('test.role',true),'chef_plateau')))$$;
create table crm_profiles(id uuid, is_active boolean, role text);
insert into crm_profiles values(auth.uid(),true,'chef_plateau');
create table crm_state(state_key text primary key,payload jsonb,updated_at timestamptz,updated_by uuid);
create view crm_state_secure as select * from crm_state;
create function crm_role_can_write_state(text,text) returns boolean language sql as $$select $1='chef_plateau' and $2 in ('employees','archivedEmployees')$$;
create function crm_role_can_read_state(text,text) returns boolean language sql as $$select false$$;
create function crm_role_has_module(text,text) returns boolean language sql as $$select $2 in ('employees','tasks','quality')$$;
create function crm_recruitment_can_manage() returns boolean language sql as $$select true$$;
create function auth.role() returns text language sql as $$select 'authenticated'::text$$;
create table crm_recruitment_campaigns(id uuid, applications_counter_version bigint, applications_received_total integer, applications_last_observed_at timestamptz, applications_last_observed_by uuid);
create table crm_recruitment_application_snapshots(campaign_id uuid,previous_total integer,new_total integer,delta integer,observed_from timestamptz,observed_at timestamptz,recorded_by uuid,request_id uuid);
`);
await db.exec(await sql('20261222070332_business_conflict_http409.sql'));
await db.exec(await sql('20261222100100_archive_access_daily_guard.sql'));
await db.exec(await sql('20261222100200_review_archived_daily_tasks.sql'));
await db.exec(await sql('20261222100300_guard_legacy_daily_writes.sql'));
await db.exec(await sql('20261212004621_fix_compact_crm_merge_response_envelope.sql'));
const scalar=async q=>(await db.query(q)).rows[0];
assert.equal((await scalar("select crm_role_can_read_state('chef_plateau','archivedEmployees') as ok")).ok,false);
await db.exec(`insert into crm_state(state_key,payload) values
('employees','[{"id":1,"name":"A","status":"Autonome"},{"id":2,"name":"B","status":"Autonome"}]'),
('archivedEmployees','[{"id":2,"name":"B","status":"Autonome"}]'),
('tasks','[]'),('controlRules','{"quality":{"autonomy":{"listens":5,"listenDays":[1,2,3,4,5,6,7]}}}');`);
await assert.rejects(db.query(`select crm_merge_employees('[{"id":1,"name":"old"},{"id":2,"name":"B","status":"Autonome"}]','[{"id":1,"name":"new"},{"id":2,"name":"B","status":"Autonome"}]')`),e=>e.code==='PT409' && e.message.includes('Champ modifié simultanément'));
assert.equal((await scalar("select payload->0->>'name' as name from crm_state where state_key='employees'")).name,'A');
await db.query('select crm_generate_daily_tasks()');
const tasks=(await scalar("select payload from crm_state where state_key='tasks'")).payload;
assert.ok(tasks.every(t=>String(t.employeeId)!=='2'));
assert.ok(tasks.length>0);
await db.query('select crm_generate_daily_tasks()');
assert.equal((await scalar("select jsonb_array_length(payload) as n from crm_state where state_key='tasks'")).n,tasks.length);
const transition=(await scalar("select crm_employee_archive_transition('1','archive') as result")).result;
assert.equal(transition.archivedEmployees,null);
assert.equal((await scalar("select jsonb_array_length(payload) as n from crm_state where state_key='archivedEmployees'")).n,2);
await db.exec("select set_config('test.role','caller',false)");
await assert.rejects(db.query("select crm_employee_archive_transition('2','restore')"),e=>e.code==='42501');
await db.exec("select set_config('test.role','chef_plateau',false)");
const today=(await scalar("select ((now() at time zone 'Europe/Zurich')::date)::text d")).d;
await db.exec(`update crm_state set payload='[]' where state_key='tasks'`);
await assert.rejects(db.query(`update crm_state set payload=$1 where state_key='tasks'`,[JSON.stringify([{id:'auto:listen:2:'+today+':1',employeeId:2,status:'À faire',due:today}])]),e=>e.code==='PT409');
const sample=[
 {id:'auto:listen:2:'+today+':1',employeeId:2,status:'\u00c0 faire',due:today},
 {id:'manual-1',employeeId:2,status:'À faire',due:today},
 {id:'auto:coach:2:'+today+':1',employeeId:2,status:'Terminée',due:today},
 {id:'auto:coach:2:'+today+':2',employeeId:2,status:'\u00c0 faire',due:today},
 ...['A faire',' \u00e0 faire ','A\u0300 faire','a FAIRE'].map((status,i)=>({
   id:'auto:listen:2:'+today+':'+(i+2),employeeId:2,status,due:today
 })),
 {id:'auto:listen:2:'+today+':9',employeeId:2,status:'En cours',due:today},
 {id:'auto:listen:2:'+today+':10',employeeId:2,status:'Annulée',due:today}
];
// Seed historical tasks as if they predated the new guard.
await db.exec("alter table crm_state disable trigger crm_guard_archived_daily_task_insert");
await db.query("update crm_state set payload=$1 where state_key='tasks'",[JSON.stringify(sample)]);
await db.exec("alter table crm_state enable trigger crm_guard_archived_daily_task_insert");
await db.query("insert into crm_state(state_key,payload) values ('qualityHistory',$1)",[JSON.stringify([{taskId:sample[3].id}])]);
const preview=(await scalar("select crm_review_archived_daily_tasks() as r")).r;
assert.deepEqual(preview.candidates.map(x=>x.id),[sample[0].id,...sample.slice(4,8).map(x=>x.id)]);
assert.equal(preview.changed,0);
await assert.rejects(db.query("select crm_review_archived_daily_tasks(array[]::text[],true)"),e=>e.code==='PT409');
await db.exec("insert into crm_state(state_key,payload) values ('coachingHistory','[]'),('taskHistory','[]')");
await db.exec("update crm_state set payload='{}' where state_key='coachingHistory'");
await assert.rejects(db.query("select crm_review_archived_daily_tasks(array[]::text[],true)"),e=>e.code==='PT409');
await db.exec("update crm_state set payload='[]' where state_key='coachingHistory'");
const applied=(await scalar(`select crm_review_archived_daily_tasks(array['${sample[0].id}','manual-1','${sample[2].id}','${sample[3].id}'],true) as r`)).r;
assert.equal(applied.changed,1);
assert.equal((await scalar(`select crm_review_archived_daily_tasks(array['${sample[0].id}'],true) as r`)).r.changed,0);
await assert.rejects(db.query("select crm_employee_archive_transition('2','restore')"),e=>e.code==='PT409');
// Simulate an explicitly reconciled duplicate in this isolated fixture only.
await db.exec(`update crm_state set payload=(select coalesce(jsonb_agg(x),'[]'::jsonb) from jsonb_array_elements(payload) x where x->>'id'<>'2') where state_key='employees'`);
await db.query("select crm_employee_archive_transition('2','restore')");
await db.query("select crm_generate_daily_tasks()");
const restored=(await scalar("select payload from crm_state where state_key='tasks'")).payload;
assert.equal(restored.find(t=>t.id===sample[0].id).status,'À faire');
assert.equal(restored.find(t=>t.id==='manual-1').status,'À faire');
assert.equal(restored.find(t=>t.id===sample[2].id).status,'Terminée');
assert.equal(restored.find(t=>t.id===sample[3].id).status,'À faire');
// An old tab submits the whole stale task through the real generic merge.
await db.query("update crm_state set payload=payload || '[{\"id\":77,\"name\":\"Test\",\"status\":\"Autonome\",\"archivedAt\":\"2026-01-01\"}]'::jsonb where state_key='archivedEmployees'");
const stale={id:'auto:listen:77:'+today+':1',employeeId:77,status:'\u00c0 faire',desc:'old'};
const cancelled={...stale,status:'Annulée',cancelled_reason:'archive_review_confirmed'};
const manual={id:'manual-history',employeeId:77,status:'Annulée',desc:'old'};
await db.exec("alter table crm_state disable trigger crm_guard_archived_daily_task_insert");
await db.query("update crm_state set payload=payload || $1::jsonb where state_key='tasks'",[JSON.stringify([cancelled,manual])]);
await db.exec("alter table crm_state enable trigger crm_guard_archived_daily_task_insert");
const merge=async(base,next)=>db.query("select crm_merge_state('tasks',$1::jsonb,$2::jsonb)",[JSON.stringify(base),JSON.stringify(next)]);
await assert.rejects(merge([stale],[{...stale,desc:'edit from old tab'}]),e=>e.code==='PT409');
const readTask=async id=>(await db.query("select t.value as task from crm_state s cross join lateral jsonb_array_elements(s.payload) t(value) where s.state_key='tasks' and t.value->>'id'=$1",[id])).rows[0]?.task;
assert.deepEqual(await readTask(stale.id),cancelled);
await assert.rejects(merge([cancelled],[]),e=>e.code==='PT409');
await merge([cancelled],[{...cancelled,desc:'reviewed edit'}]);
assert.deepEqual(await readTask(stale.id),{...cancelled,desc:'reviewed edit'});
await merge([manual],[{...manual,desc:'manual edit'}]);
assert.equal((await readTask(manual.id)).desc,'manual edit');
await db.query("select crm_employee_archive_transition('77','restore')");
await db.query("select crm_generate_daily_tasks()");
assert.equal((await readTask(stale.id)).status,'\u00c0 faire');
await db.close();
console.log('SQL isolé : conflit PT409, lecture archive et génération sans doublon vérifiés.');

});
