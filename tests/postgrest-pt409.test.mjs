import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
test('PostgREST local : HTTP 409 sans répétition', {skip:!process.env.PG_SYNC_TEST_URL||!process.env.POSTGREST_BIN},async()=>{
  const url=new URL(process.env.PG_SYNC_TEST_URL);
  assert.ok(url.hostname==='127.0.0.1' && url.pathname==='/capsule_sync_test');
  const {default:pg}=await import(process.env.PG_MODULE||'pg');
  const db=new pg.Client({connectionString:url.href});await db.connect();
  let child;
  try{
    assert.equal((await db.query("select to_regclass('public.crm_state') t")).rows[0].t,null);
    await db.query(`
      create role anon; create role authenticated;
      create schema auth;
      create function auth.uid() returns uuid language sql as $$select '00000000-0000-0000-0000-000000000001'::uuid$$;
      create function auth.role() returns text language sql as $$select 'authenticated'::text$$;
      create function auth.jwt() returns jsonb language sql as $$select '{"app_metadata":{"role":"admin"}}'::jsonb$$;
      create table crm_state(state_key text primary key,payload jsonb,updated_at timestamptz,updated_by uuid);
      create view crm_state_secure as select * from crm_state;
      create function crm_role_can_write_state(text,text) returns boolean language sql as $$select true$$;
      create function crm_recruitment_can_manage() returns boolean language sql as $$select true$$;
      create table crm_recruitment_campaigns(id uuid,applications_counter_version bigint,applications_received_total integer,applications_last_observed_at timestamptz,applications_last_observed_by uuid);
      create table crm_recruitment_application_snapshots(campaign_id uuid,previous_total integer,new_total integer,delta integer,observed_from timestamptz,observed_at timestamptz,recorded_by uuid,request_id uuid);
    `);
    await db.query(await readFile(new URL('../supabase/migrations/20261222100000_business_conflict_http409.sql',import.meta.url),'utf8'));
    await db.query(`
      insert into crm_state(state_key,payload) values ('employees','[{"id":1,"name":"A"}]'),('archivedEmployees','[]');
      create sequence probe_calls;
      create sequence legacy_calls;
      create function public.probe_conflict() returns jsonb language plpgsql security definer as $$
      begin
        perform nextval('public.probe_calls');
        return public.crm_merge_employees('[{"id":1,"name":"old"}]','[{"id":1,"name":"new"}]');
      end $$;
      create function public.probe_legacy() returns bigint language plpgsql security definer as $$
      declare n bigint;
      begin
        n:=nextval('public.legacy_calls');
        if n<3 then raise exception 'bounded legacy probe' using errcode='40001'; end if;
        return n;
      end $$;
    `);
    const socket=createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));
    const port=socket.address().port;await new Promise(r=>socket.close(r));
    let logs='';
    child=spawn(process.env.POSTGREST_BIN,[],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,
      PGRST_DB_URI:url.href,PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'authenticated',
      PGRST_SERVER_HOST:'127.0.0.1',PGRST_SERVER_PORT:String(port),PGRST_DB_POOL:'2'}});
    child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
    let ready=false;
    for(let i=0;i<150;i++){
      if(child.exitCode!==null)throw Error('PostgREST arrêté : '+logs.slice(-1000));
      try {const r=await fetch('http://127.0.0.1:'+port+'/');if(r.ok){ready=true;break}}catch{}
      await delay(100);
    }
    assert.ok(ready,'PostgREST non prêt : '+logs.slice(-1000));
    const post=name=>fetch('http://127.0.0.1:'+port+'/rpc/'+name,{method:'POST',
      headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(10000)});
    const response=await post('probe_conflict'), body=await response.json();
    assert.equal(response.status,409);assert.equal(body.code,'PT409');
    assert.equal((await db.query('select last_value::int n from probe_calls')).rows[0].n,1);
    const legacy=await post('probe_legacy');
    assert.equal(legacy.status,200);assert.equal(await legacy.json(),3);
    assert.equal((await db.query('select last_value::int n from legacy_calls')).rows[0].n,3);
    assert.equal((await db.query("select payload->0->>'name' n from crm_state where state_key='employees'")).rows[0].n,'A');
  }finally{child?.kill();await db.end()}
});
