import {readFile} from "node:fs/promises";
import {createServer} from "node:http";
import {pathToFileURL,fileURLToPath} from "node:url";
import {resolve} from "node:path";
import assert from "node:assert/strict";
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const root=fileURLToPath(new URL("..",import.meta.url));
const fallbacks=[process.env.TEST_APP_FALLBACK,process.env.TEST_APP_STYLES].filter(Boolean);
async function read(path){
  let error;
  for(const base of [root,...fallbacks]){
    try{return await readFile(resolve(base,path),"utf8")}catch(e){error=e}
  }
  throw error;
}
const sourceIndex=await read("index.html");
assert(sourceIndex.indexOf("src/synthesis-read-model.js")>=0);
assert(sourceIndex.indexOf("src/synthesis-read-model.js")<sourceIndex.indexOf("src/synthesis.js"));
let html=sourceIndex.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"");
const fixture=`<script>
const stateFixture={employees:[{id:"e1",name:"Alice Test"},{id:"e2",name:"Benoît Test"}],
qualityHistory:[
 {id:"q1",employee:"Alice Test",date:"2026-12-22",category:"Reformuler",notes:"Premier point"},
 {id:"q2",employee:"Benoît Test",date:"2026-12-23",category:"Reformuler",notes:"Deuxième point"},
 {id:"q3",employee:"Alice Test",date:"2026-12-23",category:"Écouter",notes:"Autre point"},
 {id:"q4",employee:"Alice Test",date:"2026-12-23",category:"Pas besoin de formation"},
 {id:"q5",employee:"Alice Test",date:"2026-12-22",category:"Reformuler",notes:"Ancien point"},
 {id:"q6",employee:"Alice Test",date:"2026-12-22",category:"Écoute active"},
 {id:"q7",employee:"Alice Test",date:"2026-12-23",category:{title:"Écouter"},notes:{detail:"Preuve structurée"}}],
 coachingHistory:[{id:"c1",employee:"Alice Test",date:"2026-12-23",category:"Coaching test",result:"Suivi"}],
 taskHistory:[{id:"t1",employee:"Alice Test",title:"Tâche terminée",date:"2026-12-23"}],
 trainingObservationArchiveInitialized:true,
 trainingObservationArchive:[{observationId:"quality:q5",reason:"formation",trainingTitle:"Ancienne formation",
   observation:{id:"quality:q5",source:"Écoute qualité",employee:"Alice Test",employeeId:"e1",date:"2026-12-22",topic:"Reformuler",text:"Ancien point"}}],
 trainingThemes:[{id:"custom",title:"Thème personnalisé",details:{objectif:"Pratique"},employeeIds:["e1"],observationIds:[]}],
 synthesisActions:[{key:"quality:q1",color:"urgent"},{key:"quality:q5",color:"done",meetingDate:"2026-12-22",meetingSummary:"Suivi passé"},
   {key:"task:t1",color:"done"}],meetings:[],reports:[]};
window.crmGetLocalState=()=>stateFixture;window.crmCurrentProfile=()=>({id:"test",username:"test"});window.crmCanPage=()=>true;
window.ccQualityObservationGroups=[["Relation client",["Reformuler","Écouter"]]];
const setItem=Storage.prototype.setItem;
window.fixtureWrites=0;
Storage.prototype.setItem=function(k,v){if(k.startsWith("capsule_")){window.fixtureWrites++;stateFixture[k.slice(8)]=JSON.parse(v)}return setItem.call(this,k,v)};
</script><script src="/src/synthesis-read-model.js"></script><script src="/src/synthesis.js"></script>`;
html=html.replace("</body>",fixture+"</body>");
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,"http://test").pathname;
  if(path==="/")return res.writeHead(200,{"content-type":"text/html"}).end(html);
  if(!/^\/(?:src|assets)\/[\w./-]+$/.test(path))return res.writeHead(404).end();
  try{const data=await read(path.slice(1));res.writeHead(200,{"content-type":path.endsWith(".css")?"text/css":"text/javascript"}).end(data)}
  catch{res.writeHead(404).end()}
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));let browser;
try{
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,args:["--no-sandbox"]});
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.on("pageerror",e=>errors.push(String(e)));
  await page.goto("http://127.0.0.1:"+server.address().port);
  await page.evaluate(()=>{document.querySelector("#authGate").hidden=true;document.querySelectorAll(".screen.active").forEach(n=>n.classList.remove("active"));document.querySelector("#screen-synthesis").classList.add("active");crmRenderSynthesis()});
  assert.equal(await page.evaluate(()=>window.fixtureWrites),0);
  const model=await page.evaluate(()=>{
    const data=crmGetLocalState(),catalog=ccQualityObservationGroups,m=CcSynthesisReadModel.build(data,catalog);
    const uninitialized=CcSynthesisReadModel.build({...data,trainingObservationArchiveInitialized:false},catalog);
    return {active:m.active.map(x=>x.id),archived:m.archived.map(x=>x.id),groups:m.groups.map(g=>g.title),
      structured:m.active.find(x=>x.id==="quality:q7")?.text,pending:uninitialized.pending.length,uninitialized:uninitialized.active.length};
  });
  assert(!model.active.includes("quality:q4")&&!model.active.includes("quality:q5"));
  assert.deepEqual(model.archived,["quality:q5"]);assert(model.groups.includes("Écoute et relation client"));
  assert(model.groups.includes("Thème personnalisé"));assert.match(model.structured,/Preuve structurée/);
  assert.equal(model.uninitialized,0);assert(model.pending>0);
  const extra=await page.evaluate(()=>{
    const base=crmGetLocalState(),q=base.qualityHistory[0];
    const m=CcSynthesisReadModel.build({...base,qualityHistory:Array.from({length:6},(_,i)=>({...q,id:"p"+i})),
      reports:[{id:"r1",date:"2026-12-23",summary:"Alice Test et Benoît Test"}]},ccQualityObservationGroups);
    return {priority:m.groups.find(g=>g.title==="Relation client")?.topics[0].priority,
      reports:m.active.filter(x=>x.source==="Rapport").map(x=>[x.id,x.key])};
  });
  assert.equal(extra.priority,"high");assert.deepEqual(extra.reports,[["rapport:r1:e1","Rapport / réunion:r1"],["rapport:r1:e2","Rapport / réunion:r1"]]);
  const outcomes=await page.evaluate(()=>{
    const base=crmGetLocalState(),training=[
      {id:"trained-acquired",employee:"Alice Test",date:"2026-12-23",category:"Reformuler",
        trainingSessionId:"session-1",qualityOutcome:"acquired"},
      {id:"trained-rework",employee:"Alice Test",date:"2026-12-23",category:"Reformuler",
        trainingSessionId:"session-1",qualityOutcome:"rework"}
    ];
    return CcSynthesisReadModel.build({...base,qualityHistory:[...base.qualityHistory,...training]},ccQualityObservationGroups).active
      .filter(x=>x.id==="quality:trained-acquired"||x.id==="quality:trained-rework").map(x=>x.id);
  });
  assert.deepEqual(outcomes,["quality:trained-rework"]);
  assert.equal(await page.evaluate(()=>window.fixtureWrites),0);
  assert.equal(await page.locator(".sy-history").count(),2);
  assert.equal(await page.locator(".sy-other-action").count(),1);
  const group=page.locator('[data-sy-group="relation client"]');
  await group.waitFor();assert.equal(await group.locator(".sy-topic").count(),2);
  assert.match(await group.locator(".sy-group-meta").innerText(),/4 observation\(s\) · 2 collaborateur\(s\)/);
  assert.equal(await group.locator(".sy-person:visible").count(),2);
  assert.equal(await group.locator(".sy-topic>summary:visible").count(),2);
  await page.locator('.sy-history[data-sy-group="history"] summary').click();
  assert.equal(await page.getByText("Traité en formation · Ancienne formation").isVisible(),true);
  await page.locator('.sy-history[data-sy-group="history"] summary').click();
  if(process.env.SYNTHESIS_SCREENSHOT_DIR){
    const {join}=await import("node:path");
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:join(process.env.SYNTHESIS_SCREENSHOT_DIR,"synthese-large.png"),fullPage:false});
    await page.setViewportSize({width:1024,height:900});
    assert.equal(await group.locator(".sy-topic>summary:visible").count(),2);
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:join(process.env.SYNTHESIS_SCREENSHOT_DIR,"synthese-etroite.png"),fullPage:false});
    await page.setViewportSize({width:1440,height:1000});
  }
  const topic=group.locator(".sy-topic").filter({hasText:"Reformuler"});
  await topic.locator("summary").click();assert.equal(await topic.locator(".synthesis-card").count(),2);
  if(process.env.SYNTHESIS_SCREENSHOT)await page.screenshot({path:process.env.SYNTHESIS_SCREENSHOT});
  await topic.locator('[data-synthesis-color="quality:q1"]').selectOption("followup");
  assert.equal(await page.evaluate(()=>crmGetLocalState().synthesisActions[0].color),"followup");
  assert.equal(await topic.getAttribute("open"),"");
  await page.locator("#synthesisColorFilter").selectOption("followup");
  assert.equal(await page.locator(".synthesis-card").count(),1);
  await page.locator("#synthesisColorFilter").selectOption("all");
  await page.locator("#synthesisDateFrom").fill("2026-12-23");
  await page.locator("#synthesisDateFrom").dispatchEvent("change");
  assert.equal(await page.locator(".sy-group .synthesis-card").count(),4);
  const finalGroup=page.locator('[data-sy-group="relation client"]');
  const finalTopic=finalGroup.locator(".sy-topic").first();
  if(!(await finalTopic.evaluate(n=>n.open)))await finalTopic.locator("summary").click();
  const meeting=finalTopic.locator(".synthesis-meeting-form").first();
  await meeting.locator('[name="date"]').fill("2026-12-24");
  await meeting.locator('[name="summary"]').fill("Suivi test");
  await meeting.locator("button").click();
  assert.equal(await page.evaluate(()=>crmGetLocalState().meetings.length),1);
  assert.deepEqual(errors,[]);
  console.log("Synthèse : thèmes, problématiques, couleurs, filtres, conservation des groupes ouverts et réunion vérifiés.");
}finally{await browser?.close();server.close()}
