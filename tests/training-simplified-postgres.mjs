// Requires PG_BIN and PG_MODULE (absolute path to pg/lib/index.js). Local only.
import {readFile,mkdtemp,rm} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import assert from "node:assert/strict";
if(!process.env.PG_BIN||!process.env.PG_MODULE)throw Error("PG_BIN et PG_MODULE requis");
const {default:pg}=await import(pathToFileURL(process.env.PG_MODULE).href);
const here=path.dirname(fileURLToPath(import.meta.url)),temp=await mkdtemp(path.join(tmpdir(),"capsule-training-test-")),data=path.join(temp,"data");
const run=(exe,args)=>{const r=spawnSync(path.join(process.env.PG_BIN,exe+(process.platform==="win32"?".exe":"")),args,{windowsHide:true,timeout:60000,encoding:"utf8"});if(r.status!==0)throw Error(exe+": "+r.stderr)};
const socket=createServer();await new Promise(r=>socket.listen(0,"127.0.0.1",r));const port=socket.address().port;await new Promise(r=>socket.close(r));
let a,b,started=false;
try {
  run("initdb",["-D",data,"-U","postgres","-A","trust","--no-locale","-E","UTF8"]);
  run("pg_ctl",["-D",data,"-l",path.join(temp,"postgres.log"),"-o","-h 127.0.0.1 -p "+port,"-w","start"]);started=true;
  const config={connectionString:"postgres://postgres@127.0.0.1:"+port+"/postgres"};
  a=new pg.Client(config);b=new pg.Client(config);await a.connect();await b.connect();
  await a.query(await readFile(path.join(here,"training-simplified-fixture.sql"),"utf8"));
  const legacy={id:"legacy-training",title:"Ancienne séance",status:"planned",date:"2026-12-20",
    librarySnapshot:{title:"Version historique",description:"Support conservé"},caseIds:["case-1"],
    questId:"quest-1",focusObservations:[{id:"listen-old",notes:"Observation"}],details:"Préparation",location:"Salle"};
  const legacyDone={...legacy,id:"legacy-done",status:"completed",presentEmployeeIds:["1"]};
  const legacyHistory=[{id:"history-1",eventId:"legacy-done",employeeId:"1",status:"completed",notes:"Bilan ancien"}];
  await a.query("insert into crm_state(state_key,payload) values ('trainingAgenda',$1),('trainingHistory',$2)",
    [JSON.stringify([legacy,legacyDone]),JSON.stringify(legacyHistory)]);
  const migration=path.join(here,"../supabase/migrations/20261222134653_simplified_training_schedule.sql");
  await a.query(await readFile(migration,"utf8"));
  const ids=[1,2,3,4].map(n=>"00000000-0000-0000-0000-00000000000"+n);
  const login=async(c,id,role)=>{await c.query("set role authenticated");await c.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:id,app_metadata:{role}})])};
  await login(a,ids[0],"responsable_formation");await login(b,ids[1],"chef_plateau");
  const call=async(c,name,args=[])=>{const p=args.map((_,i)=>"$"+(i+1)).join(",");return (await c.query("select public."+name+"("+p+") result",args)).rows[0].result};
  const day=(await a.query("select (now() at time zone 'Europe/Zurich')::date::text d")).rows[0].d;
  const input=(time,employees=["1"],extra={})=>({action:"schedule",requestId:crypto.randomUUID(),title:"Exercice",trainerId:ids[0],
    date:day,time,duration:60,employeeIds:employees,taxonomyKeys:["quality:objection"],...extra});
  const schedule=async(c,v,etag=null)=>call(c,"crm_training_schedule",[JSON.stringify(v),etag]);
  const oldRows=await call(a,"crm_training_schedule_read");
  const old=oldRows.find(x=>x.session.id===legacy.id);
  assert.deepEqual(old.session,legacy);
  await assert.rejects(schedule(a,input("10:00",["1"],{id:legacy.id}),old.etag),e=>e.code==="PT409");
  await assert.rejects(schedule(a,{action:"cancel",id:legacy.id},old.etag),e=>e.code==="PT409");
  await a.query("reset role");
  const preserved=(await a.query("select state_key,payload from crm_state where state_key in ('trainingAgenda','trainingHistory')")).rows;
  assert.deepEqual(preserved.find(x=>x.state_key==="trainingAgenda").payload,[legacy,legacyDone]);
  assert.deepEqual(preserved.find(x=>x.state_key==="trainingHistory").payload,legacyHistory);
  await login(a,ids[0],"responsable_formation");
  // Only a verified private PDF or actual teaching content makes a support available.
  await a.query("reset role");
  const support=(await a.query("insert into crm_training_library(title,taxonomy_keys,content) values ('Support privé',array['quality:objection'],'{\"document_path\":\"private.pdf\"}') returning id")).rows[0].id;
  await login(a,ids[0],"responsable_formation");
  await assert.rejects(call(a,"crm_training_approve_content",[support]),/contenu pédagogique/);
  await a.query("reset role");
  await a.query("insert into storage.objects values ('crm-documents','private.pdf','{\"mimetype\":\"application/pdf\"}')");
  await a.query("update crm_training_library set document_link_verified_at=now(),document_link_verified_by=$1 where id=$2",[ids[0],support]);
  await login(a,ids[0],"responsable_formation");
  assert.equal(await call(a,"crm_training_approve_content",[support]),support);
  const snap=await schedule(a,input("20:00",["1"],{libraryId:support}));
  await a.query("update crm_training_library set title='Version suivante' where id=$1",[support]);
  const stored=await call(a,"crm_training_session_resources",[snap.session.id]);
  assert.equal(stored.librarySnapshot.title,"Support privé");
  await a.query("reset role");
  await a.query("update crm_state set payload=$1 where state_key='qualityHistory'",[JSON.stringify([{id:"listen-1",employee:"A",date:day,category:"Objection"}])]);
  await a.query("insert into crm_manager_tasks(task_type,title,status,origin,assigned_to_role,source_key,metadata) values('operations','Écoute','done','listen','chef_plateau','quality-listen:listen-1',$1)",
    [JSON.stringify({attachments:[{path:"private/audio.mp3",name:"Audio",type:"audio/mpeg"}]})]);
  await login(a,ids[0],"responsable_formation");
  assert.equal((await call(a,"crm_training_recording_options")).length,1);
  const recorded=await schedule(a,input("21:00",["1"],{recordingIds:["listen-1"]}));
  const snapshot=await call(a,"crm_training_session_resources",[recorded.session.id]);
  assert.equal(snapshot.recordings[0].attachments[0].path,"private/audio.mp3");
  await a.query("update crm_manager_tasks set metadata=$1 where source_key='quality-listen:listen-1'",[JSON.stringify({attachments:[]})]);
  assert.equal((await call(a,"crm_training_session_resources",[recorded.session.id])).recordings[0].attachments[0].path,"private/audio.mp3");
  await assert.rejects(a.query("update crm_state set payload='[]' where state_key='trainingSessionResources'"),e=>e.code==="PT409");
  const first=input("10:00",["1","2"]);const saved=await schedule(a,first);
  assert.equal((await schedule(a,first)).session.id,saved.session.id);
  for(const time of ["09:30","10:15","10:30","10:45"])await assert.rejects(schedule(b,input(time)),e=>e.code==="PT409");
  const adjacent=await schedule(b,input("11:00"));assert.ok(adjacent.session.id);
  await assert.rejects(schedule(a,input("14:00",["1","2","3"])),/Sélection/);
  await assert.rejects(schedule(a,input("14:00",["1","2","3","4"],{exceptional:true})),/Sélection/);
  await assert.rejects(schedule(a,input("14:00",["4"])),/inactif/);
  await schedule(a,input("14:00",["1","2","3"],{exceptional:true}));
  // Two independent transactions race for the same trainer and time.
  await a.query("begin");await schedule(a,input("16:00"));
  const racing=schedule(b,input("16:15")).then(()=>({ok:true}),e=>({code:e.code}));
  await new Promise(r=>setTimeout(r,150));await a.query("commit");
  assert.equal((await racing).code,"PT409");
  const completed=await schedule(a,{action:"complete",id:saved.session.id,actualDate:day,presentEmployeeIds:["1"]},saved.etag);
  await assert.rejects(schedule(a,{action:"complete",id:saved.session.id,actualDate:day,presentEmployeeIds:["1"]},saved.etag),e=>e.code==="PT409");
  const review=(c,person,etag,outcome="acquired")=>call(c,"crm_training_review",[saved.session.id,person,etag,outcome,"quality:objection","Observation vérifiée"]);
  await assert.rejects(review(b,"2",completed.etag),/absent/);
  const reviewed=await review(b,"1",completed.etag);
  await assert.rejects(a.query("update crm_state set payload='[]' where state_key='qualityHistory'"),e=>e.code==="PT409");
  await assert.rejects(a.query("delete from crm_state where state_key='qualityHistory'"),e=>e.code==="PT409");
  await assert.rejects(a.query("update crm_manager_tasks set source_key='other' where source_key like 'training-session-review:%'"),e=>e.code==="PT409");
  await assert.rejects(review(a,"1",reviewed.etag),/déjà/);
  await assert.rejects(a.query("update crm_state set payload='[]' where state_key='trainingAgenda'"),e=>e.code==="PT409");
  await assert.rejects(a.query("update crm_manager_tasks set status='done' where source_key like 'training-session-review:%' and status='todo'").then(async r=>{if(!r.rowCount)throw Error("aucune tâche ouverte")}),/aucune tâche ouverte/);
  // A second session demonstrates rework and exactly one task per actual attendee.
  const second=await schedule(a,input("18:00",["2","3"]));
  const done=await schedule(a,{action:"complete",id:second.session.id,actualDate:day,presentEmployeeIds:["2","3"]},second.etag);
  await call(b,"crm_training_review",[second.session.id,"2",done.etag,"rework","quality:objection","À retravailler"]);
  await a.query("reset role");
  const count=(await a.query("select count(*)::int n,count(*) filter(where status='done')::int done from crm_manager_tasks where source_key like 'training-session-review:%'")).rows[0];
  assert.deepEqual(count,{n:3,done:2});
  await login(a,ids[2],"rh");await assert.rejects(call(a,"crm_training_schedule_read"),e=>e.code==="42501");
  await login(a,ids[3],"chef_plateau");await assert.rejects(call(a,"crm_training_schedule_read"),e=>e.code==="42501");
  console.log("OK : créneaux, concurrence, présences, rejeu, suivi, historique, rôles");
  if(process.env.TRAINING_BROWSER==="1"){
    const r=spawnSync(process.execPath,[path.join(here,"training-simplified-browser.mjs")],{
      env:{...process.env,TRAINING_PG_PORT:String(port)},windowsHide:true,timeout:120000,encoding:"utf8"});
    if(r.status!==0)throw Error(r.stderr||r.stdout||"Recette navigateur interrompue");
    console.log(r.stdout.trim());
  }
} finally {
  await a?.end().catch(()=>{});await b?.end().catch(()=>{});
  if(started)run("pg_ctl",["-D",data,"-m","fast","-w","stop"]);
  if(path.dirname(temp)===tmpdir()&&path.basename(temp).startsWith("capsule-training-test-"))
    await rm(temp,{recursive:true,force:true,maxRetries:10,retryDelay:300}).catch(e=>console.warn("Nettoyage temporaire différé :",e.code));
}
