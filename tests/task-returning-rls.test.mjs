import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
const fixture=await readFile(new URL("./sql/task-returning-fixture.sql",import.meta.url),"utf8");
const migration=await readFile(new URL("../supabase/migrations/20261223100000_task_insert_returning_visibility.sql",import.meta.url),"utf8");
const uuid=s=>createHash("md5").update(s).digest("hex").replace(/^(........)(....)(....)(....)(............)$/,"$1-$2-$3-$4-$5");
const roles=["admin","chef_plateau","responsable_formation","rh","directeur_operationnel","imperator","caller","dot"];
const quote=s=>"'"+s.replaceAll("'","''")+"'";
test("exact policies: insertion, visibility, revocation and write boundaries",{skip:!process.env.PGLITE_MODULE},async()=>{
 const {PGlite}=await import(process.env.PGLITE_MODULE),db=new PGlite();
 const exec=s=>db.exec(s);
 const claims=async(id,role)=>exec("reset role; select set_config('request.jwt.claims',"+quote(JSON.stringify({sub:uuid(id),role:"authenticated",app_metadata:{role}}))+",false); set role authenticated;");
 const rows=async()=> (await db.query("select id from crm_manager_tasks order by id")).rows.map(x=>x.id);
 const insert=(id,creator,type="operations",assignee="responsable_formation",target="responsable_formation")=>
  "insert into crm_manager_tasks values ("+quote(uuid(id))+","+quote(type)+","+quote(uuid(creator))+","+
  (target?quote(uuid(target)):"null")+","+(assignee?quote(assignee):"null")+",'{}')";
 try {
  await exec(fixture);
  const policies=async()=> (await db.query("select policyname,permissive,cmd from pg_policies where tablename='crm_manager_tasks' order by policyname")).rows;
  assert.equal((await policies()).length,5);
  await claims("chef_plateau","chef_plateau");
  await assert.rejects(db.query(insert("first","chef_plateau")+" returning id"),e=>e.code==="42501");
  await exec("reset role");await exec(migration);
  assert.equal((await policies()).length,5);
  await claims("chef_plateau","chef_plateau");
  assert.equal((await db.query(insert("first","chef_plateau")+" returning id")).rows[0].id,uuid("first"));
  await assert.rejects(db.query(insert("bad","chef_plateau","recruitment")+" returning id"),e=>e.code==="42501");
  await assert.rejects(db.query(insert("bad","chef_plateau","operations","rh","rh")+" returning id"),e=>e.code==="42501");
  await db.query("update crm_manager_tasks set assigned_to_role='chef_plateau', assigned_to_profile_id="+quote(uuid("chef_plateau"))+" where id="+quote(uuid("first"))+" returning id");
  assert.equal((await db.query("delete from crm_manager_tasks where id="+quote(uuid("first"))+" returning id")).rows.length,0);
  await exec("reset role;"+insert("recruit","rh","recruitment","rh","rh")+";"+
    insert("private","rh","operations",null,null)+";");
  for(const role of roles) {
   await claims(role,role);
   const actual=await rows();
   const expected=[];
   for(const id of ["first","recruit","private"]) {
    const r=await db.query("select crm_manager_task_can_read("+quote(uuid(id))+") as ok");
    if(r.rows[0].ok&&role!=="dot")expected.push(uuid(id));
   }
   assert.deepEqual(actual,expected.sort(),role);
  }
  await claims("chef_plateau","rh");assert.deepEqual(await rows(),[]);
  await exec("reset role;update crm_profiles set is_active=false where id="+quote(uuid("chef_plateau")));
  await claims("chef_plateau","chef_plateau");assert.deepEqual(await rows(),[]);
  await exec("reset role;update crm_profiles set is_active=true where id="+quote(uuid("chef_plateau"))+
   ";insert into crm_state values ('appPermissions','{\"moduleAccess\":{\"chef_plateau\":[]}}')");
  await claims("chef_plateau","chef_plateau");assert.deepEqual(await rows(),[]);
 } finally {await db.close()}
});
