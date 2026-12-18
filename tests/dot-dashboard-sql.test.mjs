import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
if (!process.env.PGLITE_MODULE) {
  test("dashboard SQL",{skip:"Set PGLITE_MODULE to an isolated PGlite installation"},()=>{});
} else {
  const {PGlite}=await import(process.env.PGLITE_MODULE), db=new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.crm_state(state_key text primary key,payload jsonb,updated_at timestamptz default now());
    create table public.crm_dot_identities(auth_user_id text primary key,scopes text[],
      constraint crm_dot_identity_scopes_allowlist check (scopes <@ array['metrics.lpp.read']::text[]));
    insert into crm_dot_identities values ('service',array['metrics.lpp.read']);
  `);
  await db.exec(await readFile(new URL("../supabase/migrations/20261218050000_dot_dashboard_inputs.sql",import.meta.url),"utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/20261218080859_dot_analytics_read.sql",import.meta.url),"utf8"));
  await db.exec(`
    insert into crm_state(state_key,payload) values
      ('employees','[{"id":1,"role":"Appointment setter","brokerlinkEmail":"private@example.test","salary":99}]'),
      ('archivedEmployees','[]'),
      ('appointmentReviewHistory','[{"employeeId":1,"date":"2026-12-17","status":"invalid","client":"private"}]'),
      ('kpiRows','[{"date":"2026-12-17","source":"brokerlink-api","email":"PRIVATE@example.test","rdv_pris":5,"client":"private"},
       {"date":"2026-01-01","source":"brokerlink-api","email":"outside@example.test","rdv_pris":100}]');
  `);
  test("SQL projects only bounded fields and pseudonymizes matching keys",async()=>{
    const {rows}=await db.query("select crm_dot_dashboard_inputs('2026-12-16','2026-12-18') as value");
    const v=rows[0].value;
    assert.equal(v.daily.length,1);
    assert.equal(v.employees[0].brokerlinkEmail,v.daily[0].email);
    assert.match(v.daily[0].email,/^[a-f0-9]{32}$/);
    assert.doesNotMatch(JSON.stringify(v),/private@example|salary|client|outside@example/i);
  });
  test("SQL rejects long ranges and denies browser roles",async()=>{
    await assert.rejects(db.query("select crm_dot_dashboard_inputs('2026-01-01','2026-12-18')"));
    await db.exec("set role authenticated");
    try {await assert.rejects(db.query("select crm_dot_dashboard_inputs('2026-12-16','2026-12-18')"));}
    finally {await db.exec("reset role");}
  });
  test("la migration autorise une capacité sans l’attribuer",async()=>{
    const {rows}=await db.query("select scopes from crm_dot_identities where auth_user_id='service'");
    assert.deepEqual(rows[0].scopes,["metrics.lpp.read"]);
    await db.exec("update crm_dot_identities set scopes=array['metrics.lpp.read','analytics.read'] where auth_user_id='service'");
    await assert.rejects(db.exec("update crm_dot_identities set scopes=array['payroll.read'] where auth_user_id='service'"));
  });
  test.after(()=>db.close());
}
