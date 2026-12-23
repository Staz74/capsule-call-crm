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
let html=(await read("index.html")).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"");
const fixture=`<script>
const stateFixture={employees:[{id:"e1",name:"Alice Test"},{id:"e2",name:"Benoît Test"}],
qualityHistory:[
 {id:"q1",employee:"Alice Test",date:"2026-12-22",category:"Reformuler",notes:"Premier point"},
 {id:"q2",employee:"Benoît Test",date:"2026-12-23",category:"Reformuler",notes:"Deuxième point"},
 {id:"q3",employee:"Alice Test",date:"2026-12-23",category:"Écouter",notes:"Autre point"}],
 coachingHistory:[{id:"c1",employee:"Alice Test",date:"2026-12-23",category:"Coaching test",result:"Suivi"}],
 synthesisActions:[{key:"quality:q1",color:"urgent"}],meetings:[],reports:[]};
window.crmGetLocalState=()=>stateFixture;window.crmCurrentProfile=()=>({username:"test"});
window.ccQualityObservationGroups=[["Relation client",["Reformuler","Écouter"]]];
const setItem=Storage.prototype.setItem;
Storage.prototype.setItem=function(k,v){if(k.startsWith("capsule_"))stateFixture[k.slice(8)]=JSON.parse(v);return setItem.call(this,k,v)};
</script><script src="/src/synthesis.js"></script>`;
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
  const group=page.locator('[data-sy-group="relation client"]');
  await group.waitFor();assert.equal(await group.locator(".sy-topic").count(),2);
  await group.locator("summary").first().click();
  const topic=group.locator(".sy-topic").filter({hasText:"Reformuler"});
  await topic.locator("summary").click();assert.equal(await topic.locator(".synthesis-card").count(),2);
  if(process.env.SYNTHESIS_SCREENSHOT)await page.screenshot({path:process.env.SYNTHESIS_SCREENSHOT});
  await topic.locator('[data-synthesis-color="quality:q1"]').selectOption("followup");
  assert.equal(await page.evaluate(()=>crmGetLocalState().synthesisActions[0].color),"followup");
  assert.equal(await group.getAttribute("open"),"");
  await page.locator("#synthesisColorFilter").selectOption("followup");
  assert.equal(await page.locator(".synthesis-card").count(),1);
  await page.locator("#synthesisColorFilter").selectOption("all");
  await page.locator("#synthesisDateFrom").fill("2026-12-23");
  await page.locator("#synthesisDateFrom").dispatchEvent("change");
  assert.equal(await page.locator(".synthesis-card").count(),3);
  const finalGroup=page.locator('[data-sy-group="relation client"]');
  if(!(await finalGroup.evaluate(n=>n.open)))await finalGroup.locator("summary").first().click();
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
