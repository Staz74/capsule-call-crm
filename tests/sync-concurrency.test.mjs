import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';

// Dedicated empty database only. Never point this test at a CRM project.
test('PostgreSQL : conflits et verrous entre sessions réelles',{skip:!process.env.PG_SYNC_TEST_URL},async()=>{
  const url=new URL(process.env.PG_SYNC_TEST_URL);
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname) && url.pathname==='/capsule_sync_test');
  const {default:pg}=await import(process.env.PG_MODULE||'pg');
  const clients=Array.from({length:3},()=>new pg.Client({connectionString:url.href}));
  const [a,b,observer]=clients;
  await Promise.all(clients.map(c=>c.connect()));
  const sql=async n=>readFile(new URL('../supabase/migrations/'+n,import.meta.url),'utf8');
  const waitLock=async pid=>{
    for(let i=0;i<100;i++){
      const {rows}=await observer.query('select wait_event_type from pg_stat_activity where pid=$1',[pid]);
      if(rows[0]?.wait_event_type==='Lock')return;
      await delay(30);
    }
    throw Error('Verrou attendu non observé');
  };
  try {
    assert.equal((await observer.query("select to_regclass('public.crm_state') t")).rows[0].t,null,'Base non vide');
    await observer.query(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      create function auth.uid() returns uuid language sql as $$select '00000000-0000-0000-0000-000000000001'::uuid$$;
      create function auth.role() returns text language sql as $$select 'authenticated'::text$$;
      create function auth.jwt() returns jsonb language sql as $$select '{"app_metadata":{"role":"chef_plateau"}}'::jsonb$$;
      create table crm_state(state_key text primary key,payload jsonb,updated_at timestamptz,updated_by uuid);
      create view crm_state_secure as select * from crm_state;
      create function crm_role_can_write_state(text,text) returns boolean language sql as $$select $1='chef_plateau'$$;
      create function crm_role_can_read_state(text,text) returns boolean language sql as $$select false$$;
      create function crm_recruitment_can_manage() returns boolean language sql as $$select true$$;
      create table crm_recruitment_campaigns(id uuid,applications_counter_version bigint,applications_received_total integer,applications_last_observed_at timestamptz,applications_last_observed_by uuid);
      create table crm_recruitment_application_snapshots(campaign_id uuid,previous_total integer,new_total integer,delta integer,observed_from timestamptz,observed_at timestamptz default now(),recorded_by uuid,request_id uuid);
    `);
    for(const n of ['20261222100000_business_conflict_http409.sql','20261222100100_archive_access_daily_guard.sql',
      '20261222100200_review_archived_daily_tasks.sql','20261222100300_guard_legacy_daily_writes.sql'])
      await observer.query(await sql(n));
    await observer.query(`insert into crm_state(state_key,payload) values
      ('employees','[{"id":1,"name":"A","status":"Autonome"}]'),('archivedEmployees','[]'),
      ('tasks','[]'),('controlRules','{"quality":{"autonomy":{"listens":5,"listenDays":[1,2,3,4,5,6,7]}}}'),
      ('qualityHistory','[]'),('coachingHistory','[]'),('taskHistory','[]')`);
    for(const c of clients)await c.query("set statement_timeout='8s'");
    const pid=(await b.query('select pg_backend_pid() pid')).rows[0].pid;
    await a.query('begin');
    await a.query('select crm_merge_employees($1,$2)',[
      JSON.stringify([{id:1,name:'A',status:'Autonome'}]),JSON.stringify([{id:1,name:'B',status:'Autonome'}])]);
    const stale=b.query('select crm_merge_employees($1,$2)',[
      JSON.stringify([{id:1,name:'A',status:'Autonome'}]),JSON.stringify([{id:1,name:'C',status:'Autonome'}])])
      .then(()=>null,e=>e);
    await waitLock(pid);await a.query('commit');
    assert.equal((await stale)?.code,'PT409');
    await a.query('begin');
    await a.query("select crm_employee_archive_transition('1','archive')");
    const generate=b.query('select crm_generate_daily_tasks()').then(r=>r.rows[0].crm_generate_daily_tasks);
    await waitLock(pid);await a.query('commit');
    assert.equal(await generate,0);
    assert.deepEqual((await observer.query("select payload from crm_state where state_key='tasks'")).rows[0].payload,[]);
    const today=(await observer.query("select (now() at time zone 'Europe/Zurich')::date::text d")).rows[0].d;
    const taskId='auto:listen:1:'+today+':1';
    await observer.query('alter table crm_state disable trigger crm_guard_archived_daily_task_insert');
    await observer.query("update crm_state set payload=$1 where state_key='tasks'",[
      JSON.stringify([{id:taskId,employeeId:1,status:'À faire',due:today}])]);
    await observer.query('alter table crm_state enable trigger crm_guard_archived_daily_task_insert');
    await a.query('begin');
    await a.query("update crm_state set payload=$1 where state_key='qualityHistory'",[JSON.stringify([{taskId}])]);
    const review=b.query('select crm_review_archived_daily_tasks($1,true) r',[[taskId]]);
    await waitLock(pid);await a.query('commit');
    assert.equal((await review).rows[0].r.changed,0);
    await a.query('begin');
    await a.query('select crm_review_archived_daily_tasks()');
    const historyWrite=b.query("update crm_state set payload='[]' where state_key='qualityHistory'");
    await waitLock(pid);await a.query('commit');await historyWrite;
  } finally {
    await a.query('rollback').catch(()=>{});
    await Promise.all(clients.map(c=>c.end().catch(()=>{})));
  }
});
