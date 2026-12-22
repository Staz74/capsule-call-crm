import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
test('sync-permissions SQL isolé',{skip:!process.env.PGLITE_MODULE},async()=>{
const {PGlite}=await import(process.env.PGLITE_MODULE);
const db=new PGlite(), root=new URL('../supabase/migrations/',import.meta.url);
const read=n=>fs.readFile(new URL(n,root),'utf8');
const fn=(s,name)=>{const a=s.indexOf('create or replace function public.'+name+'(');if(a<0)throw Error(name);return s.slice(a,s.indexOf('$$;',a)+3)};
await db.exec(`
create schema auth; create role anon; create role authenticated;
create function auth.uid() returns uuid language sql as $$select '00000000-0000-0000-0000-000000000001'::uuid$$;
create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('app_metadata',jsonb_build_object('role',current_setting('test.role',true)))$$;
create table crm_profiles(id uuid,role text,is_active boolean);
insert into crm_profiles values(auth.uid(),'admin',true);
create table crm_state(state_key text primary key,payload jsonb,updated_at timestamptz,updated_by uuid);
insert into crm_state(state_key,payload) values
 ('appPermissions','{"deleteEmployeeRoles":["Administrateur","Chef de plateau"],"moduleAccess":{"chef_plateau":["employees","profile","quality"],"rh":["candidates"]}}'),
 ('employees','[{"id":1,"name":"A"}]'),('archivedEmployees','[{"id":2,"name":"B","related":{"private":"x"}}]');
select set_config('test.role','admin',false);
`);
await db.exec(fn(await read('20261213104846_phase6_recruitment.sql'),'crm_role_has_module'));
await db.exec(fn(await read('20261212090000_phase1_privacy_roles.sql'),'crm_role_can_write_state'));
await db.exec(fn(await read('20261212160000_phase1_sensitive_projections.sql'),'crm_role_can_read_state'));
await db.exec(`create view crm_state_secure as select * from crm_state
 where crm_role_can_read_state((auth.jwt()->'app_metadata'->>'role'),state_key);`);
const roles=['admin','chef_plateau','rh','directeur_operationnel','imperator','responsable_formation','caller'];
async function matrix(){
 const results={};
 for(const role of roles){
  await db.query("update crm_profiles set role=$1",[role]);
  await db.query("select set_config('test.role',$1,false)",[role]);
  results[role]=(await db.query("select crm_role_can_read_state($1,'archivedEmployees') r,crm_role_can_write_state($1,'archivedEmployees') w,crm_role_can_read_state($1,'salaryAdjustments') salary,crm_role_can_write_state($1,'employees') employee_write",[role])).rows[0];
 }
 return results;
}
const before=await matrix();
await db.exec(fn(await read('20261222100100_archive_access_daily_guard.sql'),'crm_employee_archive_transition'));
assert.deepEqual(await matrix(),before);
assert.equal(before.chef_plateau.r,false);assert.equal(before.chef_plateau.w,true);
assert.equal(before.rh.w,false);assert.equal(before.caller.w,false);
assert.ok(roles.filter(r=>r!=='admin').every(r=>!before[r].salary));
await db.exec("update crm_profiles set role='chef_plateau'; select set_config('test.role','chef_plateau',false)");
const result=(await db.query("select crm_employee_archive_transition('1','archive') r")).rows[0].r;
assert.equal(result.archivedEmployees,null);
assert.ok(!JSON.stringify(result).includes('private'));
await db.exec("update crm_profiles set role='caller'; select set_config('test.role','caller',false)");
await assert.rejects(db.query("select crm_employee_archive_transition('2','restore')"),e=>e.code==='42501');
await db.close();
console.log('Matrice de permissions inchangée pour 7 rôles, action limitée et refus vérifiés.');

});
