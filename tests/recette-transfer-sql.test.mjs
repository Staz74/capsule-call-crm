import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {flatRowFingerprint} from "../supabase/functions/_shared/brokerlink-fingerprints.mjs";
if(!process.env.PGLITE_MODULE) {
  test("recette SQL transfer", {skip:"PGLITE_MODULE absent"},()=>{});
} else {
  const {PGlite}=await import(process.env.PGLITE_MODULE),db=new PGlite();
  await db.exec("create role anon; create role authenticated; create role service_role; create schema auth; create function auth.uid() returns uuid language sql as 'select null::uuid'; create table crm_state(state_key text primary key,payload jsonb,updated_at timestamptz default now(),updated_by uuid);");
  const read=path=>readFile(new URL(path,import.meta.url),"utf8");
  await db.exec(await read("../supabase/migrations/20261212004621_fix_compact_crm_merge_response_envelope.sql"));
  const generator=await read("../supabase/migrations/20261216153500_daily_task_generation.sql");
  await db.exec(generator.split("do $schedule$")[0].replaceAll("now()","timestamptz '2026-12-17 12:00:00Z'"));
  await db.exec(await read("../supabase/migrations/20261218134044_recette_transfer_and_quality_sync.sql"));
  test("SQL fingerprint matches edge for Unicode and scalar values",async()=>{
    const row={email:"a@example.test",date:"2026-12-17",name:"Élodie",count:3,flag:true,missing:null};
    const result=await db.query("select crm_flat_row_fingerprint($1::jsonb) as hash",[JSON.stringify(row)]);
    assert.equal(result.rows[0].hash,await flatRowFingerprint(row));
  });
  test("sparse merge preserves unrelated concurrent records",async()=>{
    await db.exec("insert into crm_state(state_key,payload) values ('tasks','[{\"id\":1,\"v\":1},{\"id\":2,\"v\":2}]');");
    await db.query("select crm_merge_state_delta('tasks',$1::jsonb,$2::jsonb)",['[{"id":1,"v":1}]','[{"id":1,"v":3}]']);
    const r=await db.query("select payload from crm_state where state_key='tasks'");
    assert.deepEqual(r.rows[0].payload,[{id:1,v:3},{id:2,v:2}]);
  });
  test("Thursday generates all configured listeners once after a rule change",async()=>{
    const employees=Array.from({length:22},(_,i)=>({id:i+1,name:"Personne "+i,status:i<13?"Débutant":"Autonome",manager:"Anna"}));
    const rules={quality:{beginner:{listens:5,listenDays:[1,2,3,4,5],coaching:0},autonomy:{listens:2,listenDays:[2,4],coaching:0}}};
    await db.query("insert into crm_state(state_key,payload) values ('employees',$1::jsonb),('controlRules','{}')",[JSON.stringify(employees)]);
    await db.query("update crm_state set payload=$1::jsonb where state_key='controlRules'",[JSON.stringify(rules)]);
    const count=async()=>{const r=await db.query("select jsonb_array_length(payload) n from crm_state where state_key='tasks'");return r.rows[0].n};
    assert.equal(await count(),24);
    await db.query("select crm_generate_daily_tasks()");
    assert.equal(await count(),24);
  });
  test("browser roles cannot call Brokerlink fingerprints",async()=>{
    await db.exec("set role authenticated");
    try{await assert.rejects(db.query("select crm_brokerlink_kpi_fingerprints('2026-12-17','2026-12-17')"));}
    finally{await db.exec("reset role");}
  });
  test.after(()=>db.close());
}
