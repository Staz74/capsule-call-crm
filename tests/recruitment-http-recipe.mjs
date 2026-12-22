import {readFile,mkdtemp,rm} from "node:fs/promises";
import {spawn,spawnSync} from "node:child_process";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import path from "node:path";
import {pathToFileURL,fileURLToPath} from "node:url";
import {randomBytes,randomUUID,createHmac} from "node:crypto";
import assert from "node:assert/strict";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const bin=process.env.PG_BIN;
const pgpath=process.env.PG_MODULE;
const restpath=process.env.POSTGREST_BIN;
if(!bin||!pgpath||!restpath)throw Error("PG_BIN, PG_MODULE et POSTGREST_BIN requis");
const {default:pg}=await import(pathToFileURL(pgpath).href);
const free=async()=>{const s=createServer();await new Promise(r=>s.listen(0,"127.0.0.1",r));const p=s.address().port;await new Promise(r=>s.close(r));return p};
const p=await free(),h=await free(),temp=await mkdtemp(path.join(tmpdir(),"capsule-recruit-http-")),data=path.join(temp,"data");
const run=(exe,args)=>{const r=spawnSync(path.join(bin,exe+(process.platform==="win32"?".exe":"")),args,{windowsHide:true,stdio:"ignore",timeout:60000});if(r.status!==0)throw Error(exe+" échoué")};
let db,rest;
try{
 run("initdb",["-D",data,"-U","postgres","-A","trust","--no-locale","-E","UTF8"]);
 run("pg_ctl",["-D",data,"-l",path.join(temp,"postgres.log"),"-o","-h 127.0.0.1 -p "+p,"-w","start"]);
 db=new pg.Client({connectionString:"postgres://postgres@127.0.0.1:"+p+"/postgres"});await db.connect();
 const q=(s,v=[])=>db.query(s,v);
 const f=await readFile(path.join(root,"tests/recruitment-publications-postgres.mjs"),"utf8");
 const i=f.indexOf("await exec(`")+12;await q(f.slice(i,f.indexOf("`);",i)));
 const old=await readFile(path.join(root,"supabase/migrations/20261214160000_phase12_recruitment_announcements_calendar.sql"),"utf8");
 const start=old.indexOf("create or replace function public.crm_recruitment_record_application_total");
 await q(old.slice(start,old.indexOf("$$;",start)+3));
 await q(`
 create role authenticator login noinherit; grant anon,authenticated to authenticator;
 create table public.crm_profiles(id uuid primary key,role text,is_active boolean);
 create or replace function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
 create or replace function auth.uid() returns uuid language sql stable as $$select nullif(auth.jwt()->>'sub','')::uuid$$;
 create or replace function auth.role() returns text language sql stable as $$select auth.jwt()->>'role'$$;
 grant usage on schema auth,public to anon,authenticated;
 `);
 const guards=await readFile(path.join(root,"tests/fixtures/recruitment-production-guards.sql"),"utf8");
 const chunks=guards.split(/(?=CREATE OR REPLACE FUNCTION public\.)/).filter(Boolean);
 await q(chunks.find(x=>x.startsWith("CREATE OR REPLACE FUNCTION public.crm_role_has_module"))+chunks.filter(x=>!x.startsWith("CREATE OR REPLACE FUNCTION public.crm_role_has_module")).join("\n"));
 await q(await readFile(path.join(root,"supabase/migrations/20261222130000_recruitment_publication_reminders.sql"),"utf8"));
 await q("drop function public.crm_role_can_write_state(text,text); drop function public.crm_role_can_read_state(text,text);");
 await q(await readFile(path.join(root,"tests/fixtures/recruitment-state-guards.sql"),"utf8"));
 await q(await readFile(path.join(root,"supabase/migrations/20261222130001_recruitment_arrival_atomic.sql"),"utf8"));
 const identities={admin:["admin",true],rh:["rh",true],chef:["chef_plateau",true],employee:["employee",true],inactive:["rh",false],mismatch:["rh",true],restricted:["imperator",true]};
 const users={};for(const [key,[role,active]] of Object.entries(identities)){const id=randomUUID();users[key]={id,role:key==="mismatch"?"admin":role};await q("insert into auth.users values($1)",[id]);await q("insert into crm_profiles values($1,$2,$3)",[id,role,active]);}
 await q("insert into crm_state(state_key,payload) values('appPermissions',$1)",[JSON.stringify({moduleAccess:{imperator:[],rh:["candidates","contracts","formationAgenda","tasks","quests","recruitment","reports"],chef_plateau:["dashboard","employees","profile","onboarding","performance","quality","tasks","reports","synthesis","formationAgenda","quests","candidates"]}})]);
 await q(`insert into crm_state(state_key,payload) values
 ('employees','[]'),('archivedEmployees','[]'),('onboardingHistory','{}');`);
 const secret=randomBytes(32).toString("hex");
 const jwt=u=>{const enc=x=>Buffer.from(JSON.stringify(x)).toString("base64url");const a=enc({alg:"HS256",typ:"JWT"})+"."+enc({sub:u.id,role:"authenticated",app_metadata:{role:u.role},exp:Math.floor(Date.now()/1000)+3600});return a+"."+createHmac("sha256",secret).update(a).digest("base64url")};
 rest=spawn(restpath,[],{windowsHide:true,env:{...process.env,Path:bin+path.delimiter+(process.env.Path||process.env.PATH),PGRST_DB_URI:"postgres://authenticator@127.0.0.1:"+p+"/postgres",PGRST_DB_SCHEMAS:"public",PGRST_DB_ANON_ROLE:"anon",PGRST_JWT_SECRET:secret,PGRST_SERVER_HOST:"127.0.0.1",PGRST_SERVER_PORT:String(h)},stdio:["ignore","pipe","pipe"]});
 let logs="";rest.stderr.on("data",b=>logs+=b);rest.stdout.on("data",b=>logs+=b);rest.on("exit",c=>logs+=" exit="+c);rest.on("error",e=>logs+=" "+e.message);
 const base="http://127.0.0.1:"+h;
 let ready=false;for(let n=0;n<150;n++){try{const r=await fetch(base);if(r.ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,150));}
 if(!ready)throw Error("PostgREST indisponible "+logs.slice(-1000));
 const req=async(who,url,body)=>{const r=await fetch(base+url,{method:body?"POST":"GET",headers:{...(who?{Authorization:"Bearer "+jwt(users[who])}:{}),...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});const raw=await r.text();return {status:r.status,data:raw?JSON.parse(raw):null}};
 const channels="/crm_recruitment_channels?select=id,country,name,state";
 for(const who of ["admin","rh"]){const r=await req(who,channels);assert.equal(r.status,200,JSON.stringify(r)+" "+logs.slice(-1000));assert.equal(r.data.length,7);}
 for(const who of ["employee","inactive","mismatch","restricted"]){const r=await req(who,channels);assert.equal(r.status,200);assert.deepEqual(r.data,[]);const w=await req(who,"/rpc/crm_publication_save_channel",{p_id:null,p_data:{}});assert.ok(w.status>=400);}
 assert.ok((await req(null,channels)).status>=400);
 const jobs=await req("rh","/crm_recruitment_channel_jobs?select=id,channel_id,occupation");
 assert.equal(jobs.status,200);const job=jobs.data[0].id;
 const record={p_job:job,p_data:{type:"new",date:new Date().toISOString().slice(0,10),zero_known:true},p_request:randomUUID()};
 const first=await req("rh","/rpc/crm_publication_record",record);assert.equal(first.status,200,JSON.stringify(first));
 const replay=await req("admin","/rpc/crm_publication_record",record);assert.equal(replay.status,200,JSON.stringify(replay));assert.equal(first.data,replay.data);
 const campaigns=await req("admin","/crm_recruitment_campaigns?select=id,applications_received_total,applications_counter_version,channel_job_id,status&channel_job_id=eq."+job);
 assert.equal(campaigns.status,200);assert.equal(campaigns.data.length,1);
 const count=await req("rh","/rpc/crm_recruitment_record_application_total",{p_campaign_id:campaigns.data[0].id,p_new_total:24,p_expected_version:0,p_request_id:randomUUID()});
 assert.equal(count.status,200,JSON.stringify(count));
 const config={country:"Recette",name:"Groupe de recette",kind:"facebook",url:"https://www.facebook.com/groups/123",state:"active",jobs:[{job:"Téléprospection",occupation:"teleprospection",cadence_days:7,enabled:true}]};
 const added=await req("admin","/rpc/crm_publication_save_channel",{p_id:null,p_data:config});assert.equal(added.status,200,JSON.stringify(added));
 const added2=await req("rh",channels);assert.ok(added2.data.some(c=>c.id===added.data));
 for(const [who,expected] of [["admin",true],["chef",true],["rh",false],["inactive",false],["mismatch",false],["employee",false]]){
  const allowed=await req(who,"/rpc/crm_candidate_arrival_allowed",{});assert.equal(allowed.status,200,JSON.stringify(allowed));assert.equal(allowed.data,expected,who);
 }
 await q(`update crm_state set payload='[{"id":9001,"name":"Recette A","occupation":"teleprospection","status":"En attente"}]' where state_key='candidates';`);
 const denied=await req("rh","/rpc/crm_candidate_confirm_arrival",{p_id:"9001"});assert.equal(denied.status,403,JSON.stringify(denied));
 const arrival=await req("chef","/rpc/crm_candidate_confirm_arrival",{p_id:"9001"});assert.equal(arrival.status,200,JSON.stringify(arrival));
 assert.ok(arrival.data.candidates[0].convertedEmployeeId);
 const again=await req("admin","/rpc/crm_candidate_confirm_arrival",{p_id:"9001"});assert.equal(again.status,200);assert.equal(again.data.employees.length,1);
 const retained=(await q("insert into crm_recruitment_candidates(status) values('retained') returning id")).rows[0].id;
 const handoff=await req("rh","/rpc/crm_recruitment_handoff",{p_id:retained});assert.equal(handoff.status,200,JSON.stringify(handoff));
 console.log("Gardes et projection réelles reproduites : RH transfert autorisé mais arrivée refusée, chef/admin arrivée autorisée, rejeu idempotent.");
 console.log("PostgreSQL/PostgREST HTTP JWT : admin/RH, refus employé/inactif/rôle divergent/module révoqué/anonyme, 7 canaux, publication/rejeu, compteur, ajout et lecture seconde identité OK.");
 if(process.env.RECRUIT_BROWSER==="1"){
  const {browserRecipe}=await import("./recruitment-browser-http.mjs");
  await browserRecipe(req,root,added.data);
 }
}finally{
 rest?.kill();if(db)await db.end().catch(()=>{});
 try{run("pg_ctl",["-D",data,"-m","fast","-w","stop"]);}catch{}
 if(path.dirname(temp)===tmpdir()&&path.basename(temp).startsWith("capsule-recruit-http-"))await rm(temp,{recursive:true,force:true,maxRetries:5}).catch(()=>{});
}
