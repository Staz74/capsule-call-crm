// PostgreSQL temporaire, deux connexions et données entièrement fictives.
import {readFile,mkdtemp,rm} from "node:fs/promises";
import {existsSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
if(!process.env.PG_BIN||!process.env.PG_MODULE)throw Error("PG_BIN et PG_MODULE requis");
const {default:pg}=await import(process.env.PG_MODULE);
const dir=path.dirname(fileURLToPath(import.meta.url));
const temp=await mkdtemp(path.join(tmpdir(),"capsule-handoff-recipe-")),data=path.join(temp,"data");
const run=(exe,args)=>{const r=spawnSync(path.join(process.env.PG_BIN,exe+(process.platform==="win32"?".exe":"")),args,{windowsHide:true,stdio:"ignore",timeout:60000});if(r.status!==0)throw Error(exe+" a échoué");};
const server=createServer();await new Promise(r=>server.listen(0,"127.0.0.1",r));const port=server.address().port;await new Promise(r=>server.close(r));
let admin,a,b;
try{
 run("initdb",["-D",data,"-U","postgres","-A","trust","--no-locale","-E","UTF8"]);
 run("pg_ctl",["-D",data,"-l",path.join(temp,"postgres.log"),"-o","-h 127.0.0.1 -p "+port,"-w","start"]);
 const connect=async()=>{const c=new pg.Client({connectionString:"postgres://postgres@127.0.0.1:"+port+"/postgres"});await c.connect();return c;};
 admin=await connect();a=await connect();b=await connect();
 const query=(c,s,p=[])=>c.query(s,p);
 const fixture=await readFile(path.join(dir,"recruitment-publications-postgres.mjs"),"utf8");
 const start=fixture.indexOf("await exec(`")+12,end=fixture.indexOf("`);",start);
 if(start<12||end<0)throw Error("Fixture absente");
 await query(admin,fixture.slice(start,end));
 const previous=await readFile(path.join(dir,"../supabase/migrations/20261214160000_phase12_recruitment_announcements_calendar.sql"),"utf8");
 const at=previous.indexOf("create or replace function public.crm_recruitment_record_application_total");
 await query(admin,previous.slice(at,previous.indexOf("$$;",at)+3));
 await query(admin,await readFile(path.join(dir,"../supabase/migrations/20261221155641_recruitment_publication_reminders.sql"),"utf8"));
 for(const c of [a,b])await query(c,"select set_config('test.uid','a3013e8a-506d-4dc8-9a32-25dd3ef5ecfa',false),set_config('test.role','rh',false);set role authenticated");
 const ids=(await query(admin,"insert into crm_recruitment_candidates(status) values('retained'),('retained'),('retained'),('retained') returning id")).rows.map(r=>r.id);
 const transfer=(c,id)=>query(c,"select crm_recruitment_handoff($1) id",[id]).then(r=>r.rows[0].id);
 const same=await Promise.all([transfer(a,ids[0]),transfer(b,ids[0])]);assert.equal(same[0],same[1]);
 const different=await Promise.all([transfer(a,ids[1]),transfer(b,ids[2])]);assert.notEqual(different[0],different[1]);
 const before=(await query(admin,"select payload from crm_state where state_key='candidates'")).rows[0].payload;
 assert.equal(before.length,3);assert.equal(new Set(before.map(x=>x.id)).size,3);
 await query(admin,`create function fail_link() returns trigger language plpgsql as $$
 begin if new.id='${ids[3]}'::uuid then raise exception 'panne simulée';end if;return new;end $$;
 create trigger fail_link before update on crm_recruitment_candidates for each row execute function fail_link();`);
 await assert.rejects(()=>transfer(a,ids[3]),/panne simulée/);
 assert.deepEqual((await query(admin,"select payload from crm_state where state_key='candidates'")).rows[0].payload,before);
 // Un métier contradictoire ne doit ni modifier la fiche liée ni marquer le transfert.
 const conflict=(await query(admin,"insert into crm_recruitment_candidates(status,occupation) values('retained','teleprospection') returning id")).rows[0].id;
 const current=(await query(admin,"select payload from crm_state where state_key='candidates'")).rows[0].payload;
 const conflicting=[{id:42,sourceCandidateId:conflict,occupation:"conseiller"},...current];
 await query(admin,"update crm_state set payload=$1 where state_key='candidates'",[JSON.stringify(conflicting)]);
 await assert.rejects(()=>transfer(a,conflict),/candidate_occupation_conflict/);
 assert.deepEqual((await query(admin,"select payload from crm_state where state_key='candidates'")).rows[0].payload,conflicting);
 assert.equal((await query(admin,"select legacy_candidate_id from crm_recruitment_candidates where id=$1",[conflict])).rows[0].legacy_candidate_id,null);
 const campaign=(await query(admin,"insert into crm_recruitment_campaigns(title,occupation) values('Recette','conseiller') returning id")).rows[0].id;
 const mismatch=(await query(admin,"insert into crm_recruitment_candidates(status,occupation,campaign_id) values('retained','teleprospection',$1) returning id",[campaign])).rows[0].id;
 await assert.rejects(()=>transfer(a,mismatch),/campaign_occupation_conflict/);
 assert.deepEqual((await query(admin,"select payload from crm_state where state_key='candidates'")).rows[0].payload,conflicting);
 const unknown=(await query(admin,"insert into crm_recruitment_candidates(status,occupation) values('retained',null) returning id")).rows[0].id;
 await assert.rejects(()=>transfer(a,unknown),/candidate_occupation_review/);
 await query(b,"select set_config('test.role','employee',false)");
 await assert.rejects(()=>transfer(b,ids[0]),/not_allowed/);
 // Parcours d'arrivée et archivage avec les fonctions SQL réelles, droits fictifs.
 await query(admin,`
 create or replace function public.crm_role_can_write_state(r text,k text) returns boolean language sql stable as $fn$
   select r='admin' or (r='rh' and k in ('candidates','employees','onboardingHistory')) $fn$;
 create or replace function public.crm_role_can_read_state(r text,k text) returns boolean language sql stable as $fn$
   select r='admin' or (r='rh' and k='archivedCandidates') $fn$;
 create view public.crm_state_secure as select * from public.crm_state;
 insert into crm_state(state_key,payload) values ('employees','[]'),('archivedEmployees','[]'),('onboardingHistory','{}');
 update crm_state set payload=payload||'[{"id":9001,"name":"Recette A","occupation":"teleprospection","status":"En attente"},{"id":9002,"name":"Recette B","occupation":"conseiller","status":"En attente"}]'::jsonb where state_key='candidates';
 `);
 const arrival=await readFile(path.join(dir,"../supabase/migrations/20261222113000_recruitment_arrival_atomic.sql"),"utf8");
 await query(admin,arrival);
 const archive=await readFile(path.join(dir,"../supabase/migrations/20261222100100_archive_access_daily_guard.sql"),"utf8");
 const begin=archive.indexOf("create or replace function public.crm_employee_archive_transition");
 const archiveEnd=archive.indexOf("create or replace function public.crm_generate_daily_tasks",begin);
 await query(admin,archive.slice(begin,archiveEnd));
 for(const c of [a,b])await query(c,"select set_config('test.role','admin',false)");
 const arrive=(c,id)=>query(c,"select crm_candidate_confirm_arrival($1) data",[String(id)]).then(r=>r.rows[0].data);
 const arrivals=await Promise.all([arrive(a,9001),arrive(b,9001)]);
 const first=arrivals[0].candidates.find(x=>x.id===9001).convertedEmployeeId;
 assert.equal(arrivals[1].candidates.find(x=>x.id===9001).convertedEmployeeId,first);
 const second=await arrive(a,9002);
 const secondId=second.candidates.find(x=>x.id===9002).convertedEmployeeId;
 assert.notEqual(first,secondId);
 assert.equal(second.employees.filter(x=>x.sourceCandidateId==='9001').length,1);
 assert.equal(second.onboardingHistory[String(first)].length,1);
 const transition=(c,id,action)=>query(c,"select crm_employee_archive_transition($1,$2,'{}') data",[String(id),action]).then(r=>r.rows[0].data);
 await query(b,"select set_config('test.role','rh',false)");
 const thirdId=(await query(admin,"update crm_state set payload=payload||'[ {\"id\":9003,\"name\":\"Recette C\",\"occupation\":\"conseiller\",\"status\":\"En attente\"} ]'::jsonb where state_key='candidates' returning state_key")).rows[0].state_key;
 const third=await arrive(b,9003);
 assert.ok(third.candidates.find(x=>x.id===9003).convertedEmployeeId);
 assert.equal(Object.hasOwn(third,'archivedEmployees'),false);
 await query(b,"select set_config('test.role','admin',false)");
 const archived=await transition(a,first,'archive');
 assert.equal(archived.employees.some(x=>x.id===first),false);
 assert.equal(archived.archivedEmployees.filter(x=>x.id===first).length,1);
 await assert.rejects(()=>arrive(b,9001),e=>e.code==="PT409");
 const restored=await transition(b,first,'restore');
 assert.equal(restored.employees.filter(x=>x.id===first).length,1);
 assert.equal(restored.archivedEmployees.some(x=>x.id===first),false);
 await query(b,"select set_config('test.role','employee',false)");
 await assert.rejects(()=>arrive(b,9002),/non autorisée/);
 await assert.rejects(()=>transition(b,first,'archive'),/non autorisée/);
 console.log("PostgreSQL local : transmission, arrivée idempotente concurrente, archive/restauration, historique et refus vérifiés.");

}finally{
 for(const c of [a,b,admin])if(c)await c.end().catch(()=>{});
 if(existsSync(path.join(data,"postmaster.pid")))run("pg_ctl",["-D",data,"-m","fast","-w","stop"]);
 if(path.dirname(temp)===tmpdir()&&path.basename(temp).startsWith("capsule-handoff-recipe-"))await rm(temp,{recursive:true,force:true,maxRetries:3});
}
