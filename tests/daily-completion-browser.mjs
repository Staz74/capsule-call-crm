import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createServer} from "node:http";
import {pathToFileURL} from "node:url";

const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const root=new URL("../",import.meta.url);
const read=path=>readFile(new URL(path,root),"utf8");
const [index,auth,view,manager,recurrence,occupation,employee]=await Promise.all([
  "index.html","src/auth.js","src/task-workspace-view.js","src/task-manager.js",
  "src/task-recurrence.js","src/occupational-track.js","src/employee-lifecycle.js"].map(read));
// Exercise the production form, task board and cache application code. Only the
// identity and HTTP transport are simulated; SQL/RLS has a separate real test.
const start=auth.indexOf("  window.crmApplyDailyCompletion =");
const end=auth.indexOf("  function renderRemoteStateChanges(",start);
assert.ok(start>=0&&end>start);
const app=auth.slice(start,end);
const day=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Zurich"}).format(new Date());
const old=new Date(day+"T12:00:00Z");old.setUTCDate(old.getUTCDate()-1);
const due=old.toISOString().slice(0,10);
const tasks=["listen","coach"].map((kind,i)=>({id:`auto:${kind}:101:${due}:1`,due,employeeId:101,
  employee:"Profil Recette",title:i?"Coaching · Profil Recette":"Écoute qualité · Profil Recette",
  action:i?"coaching":"quality",owner:"Chef de plateau",assignedRole:"chef_plateau",source:"Contrôle",status:"À faire"}));
for(let slot=2;slot<=6;slot++)for(const template of tasks.slice(0,2)){
  tasks.push({...template,id:template.id.replace(/:1$/,":"+slot)});
}
tasks.push({...tasks[0],id:tasks[0].id.replace(/:1$/,":7")});
const snapshot={employees:[{id:101,name:"Profil Recette",status:"Débutant",occupation:"Appointment setter LPP"}],
  tasks,taskHistory:[],qualityHistory:[],coachingHistory:[]};
let failures=1,requests=0,lostResponse=true;
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,"http://localhost");
  if(url.pathname==="/"){
    const html=index.replace(/<script\b[^>]*\bsrc=["'][^"']+["'][^>]*><\/script>/gi,"")
      .replace("</head>",`<script>${occupation}\n${employee}</script></head>`)
      .replace("</body>",`<script>
        const cloudReady=true,currentUser={id:"chef"},currentProfile={id:"chef",role:"chef_plateau"},cloudBase=new Map();let scheduleRefreshGeneration=0;
        const storedOriginal=Storage.prototype.setItem;
        const sameCloudPayload=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
        function recordCloudConflict(key,base,rows){if(window.failConflictStore)return false;
          (window.savedConflicts??=[]).push({key,rows:structuredClone(rows)});return true}
        window.crmCurrentProfile=()=>currentProfile;window.crmCurrentRole=()=>currentProfile.role;
        window.crmCloudIsReady=()=>true;window.crmCanPage=()=>true;window.ccVisibleTasksForRole=x=>x;
        document.querySelector("#authGate").hidden=true;
        function renderRemoteStateChanges(){window.renderTasks?.();window.renderTaskHistory?.();}
        ${app}
        const query={select(){return this},order(){return this},range(){return Promise.resolve({data:[],error:null})},
          eq(){return this},limit(){return this},in(){return this},then(resolve){return Promise.resolve({data:[],error:null}).then(resolve)}};
        const followups=[];window.__followups=followups;
        window.crmFlushState=async()=>true;
        function fromFixture(table){
          if(table==="crm_state_secure")return {select(){return this},eq(k,v){this.key=v;return this},
            async maybeSingle(){const response=await fetch("/snapshot");return {data:{payload:(await response.json())[this.key]},error:null}}};
          if(table==="crm_manager_tasks")return Object.assign(Object.create(query),{
            eq(k,v){if(k==="source_key")this.source=v;return this},
            async maybeSingle(){return {data:followups.find(t=>t.source_key===this.source)||null,error:null}},
            insert(row){this.row=row;return this},
            async single(){const row={...this.row,id:"followup-"+(followups.length+1)};followups.push(row);return {data:row,error:null}}
          });
          return Object.create(query);
        }
        window.crmSupabase={from:fromFixture,rpc:async(name,args)=>{
          if(name!=="crm_complete_daily_task_record")return {data:[],error:null};
          try{return await (await fetch("/complete",{method:"POST",body:JSON.stringify(args)})).json()}
          catch(e){throw e}
        },channel:()=>({on(){return this},subscribe(){return this}}),removeChannel:()=>{}};
        window.ccSyncFixture=async()=>{
          const data=await(await fetch("/snapshot")).json(),state=crmGetLocalState();
          for(const key of ["tasks","taskHistory","qualityHistory","coachingHistory"])state[key].splice(0,state[key].length,...data[key]);
          window.renderTasks?.();window.renderTaskHistory?.();
        };
      </script><script>${recurrence}\n${view}\n${manager}</script></body>`);
    res.writeHead(200,{"content-type":"text/html"}).end(html);return;
  }
  if(url.pathname==="/snapshot"){res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(snapshot));return;}
  if(url.pathname!=="/complete"){res.writeHead(404).end();return;}
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const args=JSON.parse(Buffer.concat(chunks).toString());requests++;
  if(failures-->0){res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({error:{code:"PT503",message:"Essai temporaire"}}));return;}
  const task=snapshot.tasks.find(t=>t.id===args.p_task_id),key=args.p_kind==="quality"?"qualityHistory":"coachingHistory";
  if(!task||task.status==="Annulée"){res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({error:{code:"PT409",message:"Tâche annulée"}}));return;}
  const link=args.p_kind==="quality"?"qualityTaskId":"coachingTaskId";
  let record=snapshot[key].find(r=>r[link]===task.id||r.id===args.p_record.id);
  if(!record){record={...args.p_record,id:"daily:"+task.id};snapshot[key].unshift(record);}
  else record[link]=task.id;
  if(!args.p_complete){task.status="En cours";res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({data:{record,task,history:null},error:null}));return;}
  task.status="Terminée";task.completionSourceId=record.id;task.completionSourceKind="record";
  let history=snapshot.taskHistory.find(h=>h.taskId===task.id);
  if(!history){history={id:"daily-history:"+task.id,taskId:task.id,title:task.title,completedAt:new Date().toISOString(),details:{sourceId:record.id}};snapshot.taskHistory.unshift(history);}
  if(lostResponse&&task.id.endsWith(":2")){lostResponse=false;res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({error:{code:"PT503",message:"Réponse perdue"}}));return;}
  res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({data:{record,task,history},error:null}));
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
let browser;
try{
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true});
  const contexts=await Promise.all(["Pacific/Kiritimati","America/Adak"].map(timezoneId=>
    browser.newContext({viewport:{width:1600,height:1100},timezoneId})));
  for(const context of contexts)await context.addInitScript(data=>{
    for(const [key,value] of Object.entries(data))localStorage.setItem("capsule_"+key,JSON.stringify(value));
  },snapshot);
  const [a,b]=await Promise.all(contexts.map(c=>c.newPage()));
  const url="http://127.0.0.1:"+server.address().port;
  await Promise.all([a.goto(url),b.goto(url)]);
  await a.evaluate(()=>{window.crmGo("tasks");window.renderTasks();});
  const listen="auto:listen:101:"+due+":1",coach="auto:coach:101:"+due+":1";
  await a.locator(`[data-task-detail="legacy:${listen}"]`).click();
  assert.equal(await a.locator('#modalForm [name="date"]').inputValue(),due);
  assert.equal(await a.locator('#modalForm [name="date"]').evaluate(el=>el.readOnly),true);
  assert.equal(await a.locator('#modalForm [name="listenType"]').inputValue(),"progression");
  assert.equal(await a.locator('#modalForm [name="listenType"] option[value="appointment_validation"]').isDisabled(),true);
  await a.locator('#modalForm [name="notes"]').fill("Écoute de recette");
  for(const [field,value] of [["positives","Point positif"],["corrections","Correction"],["followup","Suivi"]])
    await a.locator(`#modalForm [name="${field}"]`).fill(value);
  await a.locator('#modalForm button[type="submit"]').click();
  await a.waitForFunction(()=>!document.querySelector("#modalbg").classList.contains("open"));
  assert.equal(requests,2);assert.equal(snapshot.qualityHistory.length,1);
  assert.equal(snapshot.qualityHistory[0].positives,"Point positif");
  assert.equal(snapshot.qualityHistory[0].corrections,"Correction");
  assert.equal(snapshot.qualityHistory[0].followup,"Suivi");
  assert.equal(await a.locator(`[data-task-detail="legacy:${listen}"]`).count(),0);
  await b.evaluate(()=>window.ccSyncFixture());
  await b.evaluate(()=>{window.crmGo("tasks");window.renderTasks();});
  assert.equal(await b.locator(`[data-task-detail="legacy:${listen}"]`).count(),0);
  await a.locator(`[data-task-detail="legacy:${coach}"]`).click();
  assert.equal(await a.locator('#modalForm [name="date"]').inputValue(),due);
  assert.equal(await a.locator('#modalForm [name="date"]').evaluate(el=>el.readOnly),true);
  await a.locator('#modalForm [name="objective"]').fill("Coaching de recette");
  await a.locator('#modalForm [name="createEffectivenessFollowup"]').check();
  await a.locator('#modalForm [name="followupDate"]').fill(day);
  await a.locator('#modalForm button[type="submit"]').click();
  await a.waitForFunction(()=>!document.querySelector("#modalbg").classList.contains("open"));
  assert.equal(snapshot.coachingHistory.length,1);assert.equal(snapshot.taskHistory.length,2);
  await a.waitForFunction(()=>window.__followups.length===1);
  const followup=await a.evaluate(()=>window.__followups[0]);
  assert.equal(followup.due_at,day);
  assert.equal(followup.related_entity_id,String(snapshot.coachingHistory[0].id));
  await a.evaluate(async date=>window.ccCreateCoachingFollowup(crmGetLocalState().coachingHistory[0],date),day);
  assert.equal(await a.evaluate(()=>window.__followups.length),1);
  await b.evaluate(()=>window.ccSyncFixture());
  assert.equal(await b.locator(`[data-task-detail="legacy:${coach}"]`).count(),0);
  for(let slot=2;slot<=6;slot++)for(const kind of ["listen","coach"]){
    const id=`auto:${kind}:101:${due}:${slot}`;
    await a.locator(`[data-task-detail="legacy:${id}"]`).click();
    await a.locator(`#modalForm [name="${kind==="listen"?"notes":"objective"}"]`).fill(`Recette ${kind} ${slot}`);
    await a.locator('#modalForm button[type="submit"]').click();
    await a.waitForFunction(()=>!document.querySelector("#modalbg").classList.contains("open"));
    assert.equal(await a.locator(`[data-task-detail="legacy:${id}"]`).count(),0);
  }
  assert.equal(snapshot.taskHistory.length,12);
  assert.equal(new Set(snapshot.taskHistory.map(h=>h.taskId)).size,12);
  await b.evaluate(()=>window.ccSyncFixture());
  assert.equal(await b.locator('[data-task-detail^="legacy:auto:listen:"]').count(),1); // remaining uncompleted slot
  assert.equal(await b.locator('[data-task-detail^="legacy:auto:coach:"]').count(),0);
  const linkedTask=listen.replace(/:1$/,":7");
  snapshot.tasks.find(t=>t.id===linkedTask).status="En cours";
  snapshot.qualityHistory.push({id:"existing-quality",date:due,employee:"Profil Recette",employeeId:101,listenType:"progression",category:"Qualification",notes:"Preuve existante"});
  await a.evaluate(()=>window.ccSyncFixture());
  await a.locator(`[data-task-detail="legacy:${linkedTask}"]`).click();
  await a.locator("[data-quality-existing]").selectOption("existing-quality");
  await a.locator("[data-quality-link]").click();
  await a.locator("[data-quality-finish]").click();
  await a.waitForFunction(id=>crmGetLocalState().tasks.find(t=>t.id===id)?.status==="Terminée",linkedTask);
  assert.equal(snapshot.qualityHistory.filter(r=>r.id==="existing-quality"&&r.qualityTaskId===linkedTask).length,1);
  const cancelled=listen.replace(/:1$/,":8");
  snapshot.tasks.push({...snapshot.tasks[0],id:cancelled,status:"À faire"});
  await a.evaluate(()=>window.ccSyncFixture());
  await a.locator(`[data-task-detail="legacy:${cancelled}"]`).click();
  await a.locator('#modalForm [name="notes"]').fill("Saisie à conserver");
  snapshot.tasks.find(t=>t.id===cancelled).status="Annulée";
  await a.locator('#modalForm button[type="submit"]').click();
  await a.waitForFunction(()=>document.querySelector("[data-daily-completion-status]")?.textContent.includes("annulée"));
  assert.equal(await a.locator('#modalForm [name="notes"]').inputValue(),"Saisie à conserver");
  assert.equal(snapshot.qualityHistory.filter(r=>r.qualityTaskId===cancelled).length,0);
  const duplicates=await b.evaluate(()=>{
    const state=crmGetLocalState(),record=state.qualityHistory[0],task=state.tasks.find(t=>t.id===record.qualityTaskId);
    state.qualityHistory.push({...record,notes:"Version locale différente"});
    const result={record,task,history:null};
    window.failConflictStore=true;crmApplyDailyCompletion(result,"chef","chef_plateau");
    const retained=state.qualityHistory.filter(r=>r.qualityTaskId===task.id).length;
    window.failConflictStore=false;crmApplyDailyCompletion(result,"chef","chef_plateau");
    return {retained,remaining:state.qualityHistory.filter(r=>r.qualityTaskId===task.id).length,backups:window.savedConflicts.length};
  });
  assert.deepEqual(duplicates,{retained:2,remaining:1,backups:1});
  // A voluntary quality record remains freely editable and can validate an appointment.
  await a.evaluate(()=>{window.closeModal();window.crmGo("quality")});
  await a.locator('#screen-quality [data-modal="quality"]').first().click();
  assert.equal(await a.locator('#modalForm [name="date"]').evaluate(el=>el.readOnly),false);
  await a.locator('#modalForm [name="listenType"]').selectOption("appointment_validation");
  assert.equal(await a.locator('#modalForm [name="listenType"]').inputValue(),"appointment_validation");
  console.log("Chromium : 12 clôtures, dont 10 reprises, deux contextes et réponse perdue ; transport simulé.");
}finally{await browser?.close();server.close();}
