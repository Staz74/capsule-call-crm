import {readFile} from "node:fs/promises";
import {createServer} from "node:http";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const original=(await readFile(new URL("../index.html",import.meta.url),"utf8"))
  .replace(/<script\b[^>]*\bsrc=["'][^"']+["'][^>]*><\/script>/gi,"");
const manager=(await readFile(new URL("../src/task-manager.js",import.meta.url),"utf8"))
 .replace("  function openDailyQualityTask(task){","  window.testOpenDailyQualityTask=openDailyQualityTask;\n  function openDailyQualityTask(task){");
const day=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Zurich"}).format(new Date());
const initial=(slot=1)=>["listen","coach"].map((kind,i)=>({id:"auto:"+kind+":1:"+day+":"+slot,title:(i?"Coaching":"Écoute")+" · Camille Exemple",action:i?"coaching":"quality",status:"À faire",due:day,employeeId:1,employee:"Camille Exemple"}));
const histories={tasks:initial(),taskHistory:[]},tasks=[];let failKey="",auto=false;
const setup=`<script>
window.crmCurrentRole=()=>"chef_plateau";
window.crmCurrentProfile=()=>({id:"chef",role:"chef_plateau"});
window.crmCloudIsReady=()=>false;
window.crmCanPage=()=>true;
document.querySelector("#authGate").hidden=true;
const dirty=new Set(),setItem=Storage.prototype.setItem;
Storage.prototype.setItem=function(key,value){
 if(window.failLocalKey===key)throw new DOMException("Stockage saturé","QuotaExceededError");
 if(key.startsWith("capsule_"))dirty.add(key.slice(8));return setItem.call(this,key,value)
};
window.crmCloudSave=async()=>true;
window.crmFlushState=async key=>{
 if(!dirty.has(key))return true;
 const r=await fetch("/flush",{method:"POST",body:JSON.stringify({key,payload:crmGetLocalState()[key]})});
 if(r.ok)dirty.delete(key);
 return r.ok;
};
window.crmSupabase={from(table){
 let key;let value;
 const q={select(){return q},eq(k,v){key=v;return q},
  insert(v){value=v;return q},async maybeSingle(){return await (await fetch("/read?table="+table+"&key="+encodeURIComponent(key))).json()},
  async single(){return await (await fetch("/insert",{method:"POST",body:JSON.stringify(value)})).json()},
  order(){return q},range:async()=>({data:[],error:null})};return q;
},rpc:async()=>({data:[],error:null})};
</script><script src="/manager.js"></script>`;
const helpers=await Promise.all(["employee-lifecycle.js","occupational-track.js"].map(name=>readFile(new URL("../src/"+name,import.meta.url),"utf8")));
const html=original.replace("</body>",helpers.map(s=>"<script>"+s+"</script>").join("")+setup+"</body>");
const server=createServer(async(req,res)=>{
 const u=new URL(req.url,"http://localhost");
 if(u.pathname==="/"){res.writeHead(200,{"content-type":"text/html"}).end(html);return}
 if(u.pathname==="/manager.js"){res.writeHead(200,{"content-type":"text/javascript"}).end(manager);return}
 if(u.pathname==="/snapshot"){res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(histories));return}
 if(u.pathname==="/auto"){auto=true;histories.tasks.push(...initial(2));res.writeHead(200).end();return}
 if(u.pathname==="/cancel"){
  const id=u.searchParams.get("id");let task=histories.tasks.find(t=>t.id===id);
  if(!task){task={id,employeeId:1};histories.tasks.push(task)}
  task.status="Annulée";res.writeHead(200).end();return
 }
 if(/^\/src\/[a-zA-Z0-9._-]+\.css$/.test(u.pathname)){
  try{const css=await readFile(new URL(".."+u.pathname,import.meta.url));res.writeHead(200,{"content-type":"text/css"}).end(css)}
  catch{res.writeHead(404).end()}return;
 }
 const chunks=[];for await(const chunk of req)chunks.push(chunk);
 const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):null;
 let result;
 if(u.pathname==="/flush"){
  if(body.key===failKey){res.writeHead(503).end();return}
  histories[body.key]=body.payload;result={};
  if(auto){
   for(const kind of ["quality","coaching"]){
    const records=histories[kind+"History"]||[];
    for(const record of records){
     const id=record[kind==="quality"?"qualityTaskId":"coachingTaskId"];
     const task=histories.tasks.find(t=>t.id===id);if(!task||task.status==="Terminée")continue;
     const prior=histories.taskHistory.find(h=>h.taskId===id);
     if(kind==="quality"&&!prior){task.status="En cours";continue}
     task.status="Terminée";task.completionSourceId=record.id;task.completionSourceKind="record";
     if(!prior)histories.taskHistory.push({id:"auto-completion:"+id,taskId:id,completedAt:new Date().toISOString(),details:{sourceId:record.id}});
    }
   }
  }
 }else if(u.pathname==="/read"){
  const key=u.searchParams.get("key");
  result={data:u.searchParams.get("table")==="crm_state_secure"?{payload:histories[key]??[]}:tasks.find(t=>t.source_key===key)??null,error:null};
 }else if(u.pathname==="/insert"){
  const existing=tasks.find(t=>t.source_key===body.source_key);
  if(existing)result={data:null,error:{code:"23505"}};
  else{const row={...body,id:"task-"+(tasks.length+1)};tasks.push(row);result={data:row,error:null}}
 }else{res.writeHead(404).end();return}
 res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(result));
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true});
 const a=await browser.newContext({viewport:{width:1600,height:1200}}),b=await browser.newContext({viewport:{width:1600,height:1200}});
 for(const ctx of [a,b])await ctx.addInitScript(day=>{
  if(!localStorage.getItem("capsule_employees"))localStorage.setItem("capsule_employees",JSON.stringify([{id:1,name:"Camille Exemple",status:"Autonome",occupation:"Appointment setter LPP"}]));
  if(!localStorage.getItem("capsule_tasks"))localStorage.setItem("capsule_tasks",JSON.stringify(
    ["listen","coach"].map((kind,i)=>({id:"auto:"+kind+":1:"+day+":1",title:(i?"Coaching":"Écoute")+" · Camille Exemple",action:i?"coaching":"quality",status:"À faire",due:day,employeeId:1,employee:"Camille Exemple"}))));
 },day);
 const page=await a.newPage(),other=await b.newPage();
 const url="http://127.0.0.1:"+server.address().port;
 await page.goto(url);await other.goto(url);
 await page.evaluate(day=>openTaskAction("auto:listen:1:"+day+":1"),day);
 await page.locator('#modalForm [name="employee"]').selectOption("Camille Exemple");
 await page.locator('#modalForm [name="positives"]').fill("Point positif conservé");
 await page.locator('#modalForm [name="corrections"]').fill("Correction conservée");
 await page.locator('#modalForm [name="followup"]').fill("Suivi conservé");
 for(const key of ["qualityHistory","taskHistory","tasks"]){
   failKey=key;
   await Promise.all([page.waitForResponse(r=>r.url().endsWith("/flush")&&r.status()===503),
     page.locator('#modalForm button[type="submit"]').click()]);
   await page.waitForFunction(()=>document.querySelector("#toast")?.textContent.includes("Synchronisation incomplète"));
   await page.waitForTimeout(100);
   assert.equal(await page.locator("#modalbg").evaluate(e=>e.classList.contains("open")),true);
   assert.ok(!histories.tasks?.some(t=>t.status==="Terminée"));
   if(key==="qualityHistory"){
    await page.locator("#cancel").click();
    await page.evaluate(day=>openTaskAction("auto:listen:1:"+day+":1"),day);
    assert.equal(await page.locator('#modalForm [name="positives"]').inputValue(),"Point positif conservé");
    assert.equal(await page.locator('#modalForm [name="corrections"]').inputValue(),"Correction conservée");
    assert.equal(await page.locator('#modalForm [name="followup"]').inputValue(),"Suivi conservé");
   }
 }
 failKey="";
 await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>!document.querySelector("#modalbg")?.classList.contains("open"));
 assert.equal(histories.qualityHistory.length,1);
 assert.equal(histories.tasks.find(t=>t.id.startsWith("auto:listen:")).status,"Terminée");
 assert.equal(histories.tasks.find(t=>t.id.startsWith("auto:coach:")).status,"À faire");
 assert.equal(histories.taskHistory.filter(h=>h.taskId.startsWith("auto:listen:")).length,1);
 await page.evaluate(day=>openTaskAction("auto:coach:1:"+day+":1"),day);
 await page.locator('#modalForm [name="objective"]').fill("Objectif de recette");
 await page.locator('#modalForm [name="createEffectivenessFollowup"]').check();
 await page.locator('#modalForm [name="followupDate"]').fill("2026-12-30");
 await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>!document.querySelector("#modalbg")?.classList.contains("open"));
 for(let i=0;i<50&&!tasks.length;i++)await new Promise(r=>setTimeout(r,100));
 assert.equal(tasks.length,1);assert.equal(histories.coachingHistory.length,1);
 assert.equal(histories.tasks.find(t=>t.id.startsWith("auto:coach:")).status,"Terminée");
 assert.equal(histories.taskHistory.filter(h=>h.taskId.startsWith("auto:coach:")).length,1);
 const observed=await other.evaluate(async()=>await (await fetch("/snapshot")).json());
 assert.equal(observed.tasks.filter(t=>t.status==="Terminée").length,2);
 assert.equal(observed.taskHistory.length,2);
 assert.equal(await page.evaluate(async day=>{
   try{await saveDailyQualityRecord("quality",{date:day,employee:"Camille Exemple",listenType:"appointment_validation"},"auto:listen:1:"+day+":1");return false}
   catch{return true}
 },day),true);
 await fetch(url+"/auto");
 await page.evaluate(day=>crmGetLocalState().tasks.push(...["listen","coach"].map((kind,i)=>({
   id:"auto:"+kind+":1:"+day+":2",title:(i?"Coaching":"Écoute")+" · Camille Exemple",action:i?"coaching":"quality",status:"À faire",due:day,employeeId:1,employee:"Camille Exemple"
 }))),day);
 await page.evaluate(day=>openTaskAction("auto:listen:1:"+day+":2"),day);
 await page.locator('#modalForm [name="employee"]').selectOption("Camille Exemple");
 await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>!document.querySelector("#modalbg")?.classList.contains("open"));
 await page.evaluate(day=>openTaskAction("auto:coach:1:"+day+":2"),day);
 await page.locator('#modalForm [name="objective"]').fill("Deuxième créneau");
 await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>!document.querySelector("#modalbg")?.classList.contains("open"));
 assert.equal(histories.tasks.filter(t=>t.status==="Terminée").length,4);
 assert.equal(histories.taskHistory.length,4);
 assert.equal(new Set(histories.taskHistory.map(h=>h.taskId)).size,4);
 await page.evaluate(day=>openTaskHistoryDetail("auto-completion:auto:coach:1:"+day+":2"),day);
 await page.locator("#modalBody").getByText("Deuxième créneau",{exact:false}).first().waitFor();
 await page.locator("#closeModal").click();
 const id=histories.coachingHistory.find(r=>r.coachingTaskId.endsWith(":1")).id;
 assert.equal(await page.evaluate(async id=>ccCreateCoachingFollowup(crmGetLocalState().coachingHistory.find(r=>r.id===id),"2026-12-30"),id),tasks[0].id);
 assert.equal(tasks.length,1);
 await other.evaluate(async()=>{window.crmFlushState=async()=>false});
 assert.equal(await other.evaluate(async()=>{try{await ccCreateCoachingFollowup({id:42,employee:"Autre"},"2026-12-30");return false}catch{return true}}),true);
 assert.equal(tasks.length,1);
 await page.reload();assert.equal(await page.evaluate(()=>crmGetLocalState().coachingHistory.length),2);
 // Les champs sont présents avant tout préremplissage, à chaque ouverture.
 for(const kind of ["quality","quality","coaching","quality"]){
  await page.evaluate(kind=>{taskContextTaskId=null;openModal(kind)},kind);
  assert.equal(await page.locator('#modalForm [name="listenType"]').count(),kind==="quality"?1:0);
  if(kind==="quality"){
   await page.locator('#modalForm [name="positives"]').fill("Point conservé");
   await page.locator('#modalForm [name="corrections"]').fill("Correction");
   await page.locator('#modalForm [name="followup"]').fill("Suivi");
  }
  await page.locator("#cancel").click();
 }
 await page.evaluate(()=>{taskContextTaskId=null;openModal("quality")});
 await page.locator('#modalForm [name="employee"]').selectOption("Camille Exemple");
 await page.locator('#modalForm [name="listenType"]').selectOption("appointment_validation");
 failKey="qualityHistory";
 await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>document.querySelector("#toast")?.textContent.includes("Synchronisation à confirmer"));
 assert.equal(await page.locator("#modalbg").evaluate(e=>e.classList.contains("open")),true);
 failKey="";await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>!document.querySelector("#modalbg").classList.contains("open"));
 assert.equal(histories.qualityHistory.filter(r=>r.listenType==="appointment_validation").length,1);
 for(const kind of ["reportDaily","coaching"]){
  if(kind==="reportDaily")await page.evaluate(day=>{
   crmGetLocalState().tasks.push({id:"auto:dailyReport:"+day,title:"Rapport",status:"Annulée",due:day});
  },day);
  await page.evaluate(kind=>{taskContextTaskId=null;openModal(kind)},kind);
  if(kind==="coaching")await page.locator('#modalForm [name="objective"]').fill("Coaching hors tâche");
  else await page.locator('#modalForm [name="summary"]').fill("Rapport de recette");
  failKey=kind==="coaching"?"coachingHistory":"reports";
  await page.locator('#modalForm button[type="submit"]').click();
  await page.waitForFunction(()=>document.querySelector("#toast")?.textContent.includes("Synchronisation à confirmer"));
  assert.equal(await page.locator("#modalbg").evaluate(e=>e.classList.contains("open")),true);
  failKey="";await page.locator('#modalForm button[type="submit"]').click();
  await page.waitForFunction(()=>!document.querySelector("#modalbg").classList.contains("open"));
 }
 assert.equal(await page.evaluate(day=>crmGetLocalState().tasks.find(t=>t.id==="auto:dailyReport:"+day).status,day),"Annulée");
 assert.equal(histories.reports.length,1);
 await page.evaluate(day=>{
  const task={id:"manual-test",title:"Action manuelle",status:"À faire",due:day};
  crmGetLocalState().tasks.push(task);set("tasks",crmGetLocalState().tasks);openTaskAction(task.id);
 },day);
 await page.locator('#modalForm [name="summary"]').fill("Action réalisée");
 await page.evaluate(()=>{crmGetLocalState().tasks.find(t=>t.id==="manual-test").status="Annulée"});
 await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>document.querySelector("#toast")?.textContent.includes("annulée"));
 assert.equal(await page.evaluate(()=>crmGetLocalState().taskHistory.filter(h=>h.taskId==="manual-test").length),0);
 await page.locator("#cancel").click();
 await page.evaluate(day=>{
  const task={id:"manual-ok",title:"Action manuelle",status:"À faire",due:day};
  crmGetLocalState().tasks.push(task);openTaskAction(task.id);
 },day);
 await page.locator('#modalForm [name="summary"]').fill("Action confirmée");
 failKey="taskHistory";await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>document.querySelector("#toast")?.textContent.includes("Synchronisation à confirmer"));
 assert.equal(await page.locator("#modalbg").evaluate(e=>e.classList.contains("open")),true);
 failKey="";await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>!document.querySelector("#modalbg").classList.contains("open"));
 assert.equal(histories.taskHistory.filter(h=>h.taskId==="manual-ok").length,1);
 const dailyId="auto:listen:1:"+day+":4";
 await page.evaluate(day=>{
  crmGetLocalState().tasks.push({id:"auto:listen:1:"+day+":4",title:"Écoute",status:"À faire",due:day,employeeId:1,employee:"Camille Exemple"});
 },day);
 // L’onglet affiche encore la tâche, mais le serveur l’a annulée.
 await fetch(url+"/cancel?id="+encodeURIComponent(dailyId));
 await page.evaluate(id=>openTaskAction(id),dailyId);
 await page.locator('#modalForm [name="employee"]').selectOption("Camille Exemple");
 await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>document.querySelector("#toast")?.textContent.includes("annulée"));
 assert.equal(histories.qualityHistory.filter(r=>r.qualityTaskId===dailyId).length,0);
 assert.equal(histories.taskHistory.filter(r=>r.taskId===dailyId).length,0);
 await page.evaluate(day=>{
  const s=crmGetLocalState();
  s.tasks.push({id:"auto:listen:1:"+day+":3",title:"Écoute",status:"En cours",due:day,employeeId:1,employee:"Camille Exemple"});
  window.testOpenDailyQualityTask({legacyTask:s.tasks.at(-1)});
 },day);
 assert.equal(await page.locator("#ccTaskManagerModal").isVisible(),true);
 assert.equal(await page.locator("[data-quality-existing] option").count(),0);
 await page.locator("#ccTaskManagerModal [data-task-close]").first().click();
 await page.evaluate(day=>{taskContextTaskId=null;openModal("quality");document.querySelector('#modalForm [name="date"]').value=day},day);
 await page.locator('#modalForm [name="employee"]').selectOption("Camille Exemple");
 await page.locator('#modalForm [name="positives"]').fill("Écoute existante");
 await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>!document.querySelector("#modalbg").classList.contains("open"));
 await page.evaluate(async()=>{
  set("tasks",crmGetLocalState().tasks);await crmFlushState("tasks");
  window.testOpenDailyQualityTask({legacyTask:crmGetLocalState().tasks.find(t=>t.id.includes(":3"))});
 });
 assert.equal(await page.locator("[data-quality-existing] option").count(),2);
 await page.locator("[data-quality-existing]").selectOption({index:1});
 failKey="qualityHistory";await Promise.all([page.waitForResponse(r=>r.url().endsWith("/flush")&&r.status()===503),page.locator("[data-quality-link]").click()]);
 await page.waitForFunction(()=>document.querySelector("#ccTaskManagerModal")?.style.display==="flex");
 failKey="";await page.locator("[data-quality-link]").click();
 await page.locator("[data-quality-finish]").waitFor();
 failKey="taskHistory";await Promise.all([page.waitForResponse(r=>r.url().endsWith("/flush")&&r.status()===503),page.locator("[data-quality-finish]").click()]);
 await page.waitForTimeout(100);
 assert.equal(await page.locator("#ccTaskManagerModal").isVisible(),true);
 failKey="";await page.locator("[data-quality-finish]").click();
 await page.waitForFunction(()=>document.querySelector("#ccTaskManagerModal")?.style.display==="none");
 assert.equal(histories.taskHistory.filter(h=>h.taskId.includes(":3")).length,1);
 for(const key of ["tasks","taskHistory"]){
  const id="quota-"+key;
  await page.evaluate(async id=>{
   const s=crmGetLocalState();s.tasks.push({id,title:"Recette stockage",status:"À faire"});
   set("tasks",s.tasks);await crmFlushState("tasks");openTaskAction(id);
  },id);
  await page.locator('#modalForm [name="summary"]').fill("Compte rendu unique");
  await page.evaluate(key=>window.failLocalKey="capsule_"+key,key);
  await page.locator('#modalForm button[type="submit"]').click();
  await page.waitForFunction(()=>document.querySelector("#toast")?.textContent.includes("Stockage saturé"));
  const localId=await page.evaluate(id=>crmGetLocalState().taskHistory.find(h=>h.taskId===id)?.id,id);
  assert.ok(localId);
  await page.evaluate(()=>window.failLocalKey="");
  await page.locator('#modalForm button[type="submit"]').click();
  await page.waitForFunction(()=>!document.querySelector("#modalbg").classList.contains("open"));
  assert.equal(histories.taskHistory.filter(h=>h.taskId===id).length,1);
  assert.equal(histories.taskHistory.find(h=>h.taskId===id).id,localId);
 }
 console.log("Index réel : écoute et coaching séparés, trois échecs de sauvegarde/reprises, historique unique, statut terminal et deux contextes ; API simulée.");
}finally{await browser?.close();server.close()}

