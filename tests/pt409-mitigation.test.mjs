import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('mitigation PT409 seule, fonctions SQL réelles', {skip:!process.env.PGLITE_MODULE}, async()=>{
  const {PGlite}=await import(process.env.PGLITE_MODULE);
  const db=new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth;
      create function auth.uid() returns uuid language sql as $$select '00000000-0000-0000-0000-000000000001'::uuid$$;
      create function auth.role() returns text language sql as $$select 'authenticated'::text$$;
      create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('app_metadata',jsonb_build_object('role',coalesce(current_setting('test.role',true),'admin')))$$;
      create table crm_state(state_key text primary key,payload jsonb,updated_at timestamptz,updated_by uuid);
      create view crm_state_secure as select * from crm_state;
      create function crm_role_can_write_state(text,text) returns boolean language sql as $$select $1='admin' and $2='employees'$$;
      create function crm_recruitment_can_manage() returns boolean language sql as $$select true$$;
      create table crm_recruitment_campaigns(id uuid,applications_counter_version bigint,applications_received_total integer,applications_last_observed_at timestamptz,applications_last_observed_by uuid);
      create table crm_recruitment_application_snapshots(campaign_id uuid,previous_total integer,new_total integer,delta integer,observed_from timestamptz,observed_at timestamptz default now(),recorded_by uuid,request_id uuid);
    `);
    await db.exec(await readFile(new URL('../supabase/migrations/20261222100000_business_conflict_http409.sql',import.meta.url),'utf8'));
    await db.exec(`
      create trigger guard before update on crm_state for each row execute function crm_guard_archived_employee_reinsert();
      insert into crm_state(state_key,payload) values
        ('employees','[{"id":1,"name":"A","status":"Autonome"}]'),
        ('archivedEmployees','[{"id":2,"name":"B"}]');
      insert into crm_recruitment_campaigns values ('00000000-0000-0000-0000-000000000010',2,5,now(),null);
    `);
    const q=(s,p=[])=>db.query(s,p.map(v=>Array.isArray(v)?JSON.stringify(v):v));
    const conflict=e=>e.code==='PT409';
    await assert.rejects(q("select crm_merge_employees($1,$2)",[
      [{id:1,name:'old',status:'Autonome'}],[{id:1,name:'new',status:'Autonome'}]
    ]),conflict);
    await assert.rejects(q("update crm_state set payload=payload || '[{\"id\":2}]'::jsonb where state_key='employees'"),conflict);
    await assert.rejects(q("select crm_recruitment_record_application_total('00000000-0000-0000-0000-000000000010',6,1,'00000000-0000-0000-0000-000000000020')"),conflict);
    const ok=await q("select crm_merge_employees($1,$2) r",[
      [{id:1,name:'A',status:'Débutant'}],[{id:1,name:'B',status:'Débutant'}]
    ]);
    assert.deepEqual(ok.rows[0].r,[{id:1,name:'B',status:'Autonome'}]);
    await q("select set_config('test.role','caller',false)");
    await assert.rejects(q("select crm_merge_employees($1,$2)",[[],[]]),e=>e.code==='42501');
    assert.equal((await q("select payload->0->>'name' n from crm_state where state_key='employees'")).rows[0].n,'B');
    assert.equal((await q("select count(*)::int n from crm_recruitment_application_snapshots")).rows[0].n,0);
  } finally {await db.close()}
});
