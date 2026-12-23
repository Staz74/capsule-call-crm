import {readFile} from "node:fs/promises";
import {createServer} from "node:http";
import {resolve} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import assert from "node:assert/strict";
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const root=fileURLToPath(new URL("..",import.meta.url));
async function read(path){
  for(const dir of [root,process.env.TEST_APP_STYLES].filter(Boolean)){
    try{return await readFile(resolve(dir,path),"utf8")}catch{}
  }
  throw Error("Fichier absent : "+path);
}
const index=await read("index.html"),auth=await read("src/auth.js");
// Test-only entry points inside the real auth closure. No application code is replaced.
const marker="  function renderRemoteStateChanges(keys){";
assert.equal(auth.split(marker).length,2);
const instrumented=auth.replace(marker,`
  window.__recipeStart=async()=>{
    currentUser={id:"recipe-user",app_metadata:{role:"admin"}};
    currentProfile={id:"recipe-user",role:"admin",username:"recipe"};
    cloudReady=true;applyPermissions("admin");await setupLiveCollaboratorSync();
  };
  window.__recipeRole=role=>{currentProfile={...currentProfile,role};applyPermissions(role);};
`+marker);
const fixture=`<script>
window.CRM_SUPABASE_CONFIG={url:"https://example.invalid",publishableKey:"test"};
const base={employees:[{id:"e1",name:"Alice Test"}],archivedEmployees:[],tasks:[],
  taskHistory:[{id:"t1",title:"Journal initial"}],
  qualityHistory:Array.from({length:6},(_,i)=>({id:"q"+i,employee:"Alice Test",
    date:"2026-12-23",category:"Reformuler",notes:"Écoute "+i})),
  coachingHistory:[],reports:[],meetings:[]};
window.crmGetLocalState=()=>base;
const initial={trainingObservationArchiveInitialized:false,trainingObservationArchive:[],
  trainingThemes:[],synthesisActions:[]};
for(const [key,value] of Object.entries(initial))localStorage.setItem("capsule_"+key,JSON.stringify(value));
window.recipeRows={...initial,taskHistory:base.taskHistory};
let realtime;
window.crmSupabase={
  auth:{onAuthStateChange(){},async getSession(){return {data:{session:null}}}},
  functions:{async invoke(){return {data:{needsAdminSetup:false}}}},
  from(){return {select(){return {
    async neq(){return {data:[]}},
    async in(_,keys){return {data:keys.filter(k=>Object.hasOwn(recipeRows,k)).map(k=>({state_key:k,payload:recipeRows[k],updated_at:"v"+Date.now()}))}}
  }}}},
  channel(){return {on(_,filter,callback){if(filter.table==="crm_state")realtime=callback;return this},subscribe(){return this}}}
};
window.recipeEmit=(key,value)=>{recipeRows[key]=value;realtime({new:{state_key:key}})};
</script>`;
let html=index.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"");
html=html.replace("</body>",fixture+`<script src="/src/request-tools.js"></script><script src="/src/account-password-ui.js"></script><script src="/src/auth.js"></script>
<script src="/src/synthesis-read-model.js"></script><script src="/src/synthesis.js"></script></body>`);
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,"http://capsule.test").pathname;
  if(path==="/")return res.writeHead(200,{"content-type":"text/html"}).end(html);
  if(!/^\/(?:src|assets)\/[\w./-]+$/.test(path))return res.writeHead(404).end();
  try{const content=path==="/src/auth.js"?instrumented:await read(path.slice(1));
    res.writeHead(200,{"content-type":path.endsWith(".css")?"text/css":"text/javascript"}).end(content);
  }catch{res.writeHead(404).end()}
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
let browser;
try{
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,
    args:["--no-sandbox","--no-proxy-server","--host-resolver-rules=MAP capsule.test 127.0.0.1"]});
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.on("pageerror",e=>errors.push(e.stack||String(e)));
  await page.goto("http://capsule.test:"+server.address().port);
  await page.evaluate(async()=>{
    await __recipeStart();
    document.querySelector("#authGate").hidden=true;
    document.querySelectorAll(".screen.active").forEach(n=>n.classList.remove("active"));
    document.querySelector("#screen-synthesis").classList.add("active");
    crmRenderSynthesis();
  });
  const emit=async(key,value)=>{await page.evaluate(([k,v])=>recipeEmit(k,v),[key,value]);
    await page.waitForFunction(([k,v])=>JSON.stringify(localStorage.getItem("capsule_"+k)!==null?
      JSON.parse(localStorage.getItem("capsule_"+k)):null)===JSON.stringify(v),[key,value]);};
  assert.equal(await page.locator(".sy-group").count(),0);
  await emit("trainingObservationArchiveInitialized",true);
  await page.locator('.sy-group[data-priority="high"]').first().waitFor();
  assert.match(await page.locator(".sy-group-meta").first().innerText(),/6 observation/);
  await page.locator("#synthesisPriorityFilter").selectOption("high");
  assert.equal(await page.locator('.sy-group[data-priority="high"]').count(),1);
  await page.locator("#synthesisColorFilter").selectOption("urgent");
  assert.equal(await page.locator(".sy-group").count(),0);
  assert.match(await page.locator("#synthesisList").innerText(),/correspond aux filtres/);
  await page.locator("#synthesisColorFilter").selectOption("unclassified");
  assert.equal(await page.locator(".sy-group").count(),1);
  await page.locator("#synthesisColorFilter").selectOption("all");
  await page.locator("#synthesisPriorityFilter").selectOption("all");
  await emit("trainingObservationArchive",[{observationId:"quality:q0",reason:"formation",trainingTitle:"Formation test"}]);
  await page.waitForFunction(()=>document.querySelector(".sy-history")?.textContent.includes("Formation test"));
  assert.equal(await page.locator('.sy-group[data-priority="high"]').count(),0);
  await emit("trainingObservationArchive",[]);
  await page.locator('.sy-group[data-priority="high"]').waitFor();
  await emit("trainingThemes",[{id:"custom",title:"Thème distant",employeeIds:["e1"],observationIds:[]}]);
  await page.getByText("Thème distant",{exact:true}).waitFor();
  await emit("synthesisActions",[{key:"quality:q0",color:"urgent"},{key:"task:t1",color:"done"}]);
  await page.locator("#synthesisColorFilter").selectOption("urgent");
  assert.match(await page.locator(".sy-group-meta").first().innerText(),/1 observation/);
  assert.equal(await page.locator('.sy-group[data-priority="high"]').count(),1);
  await page.locator("#synthesisColorFilter").selectOption("all");
  await emit("taskHistory",[{id:"t1",title:"Journal actualisé"}]);
  assert.match(await page.locator("#synthesisList").textContent(),/Journal actualisé/);
  const topic=page.locator(".sy-topic").first();
  await topic.locator("summary").click();
  const form=topic.locator("form").first();
  await form.locator('[name="date"]').fill("2026-12-24");
  await form.locator('[name="summary"]').fill("Brouillon à conserver");
  await emit("synthesisActions",[{key:"quality:q0",color:"followup"}]);
  assert.equal(await form.locator('[name="summary"]').inputValue(),"Brouillon à conserver");
  await page.evaluate(()=>__recipeRole("caller"));
  assert.equal(await page.locator("#synthesisList").textContent(),"");
  await page.evaluate(()=>{__recipeRole("admin");document.querySelectorAll(".screen.active").forEach(n=>n.classList.remove("active"));document.querySelector("#screen-synthesis").classList.add("active");});
  await page.locator(".sy-group").first().waitFor();
  assert.equal(await page.locator('[data-synthesis-meeting] [name="summary"]').filter({visible:true}).count(),0);
  assert.equal(await page.locator('[data-synthesis-meeting] [name="summary"]').evaluateAll(nodes=>nodes.some(n=>n.value==="Brouillon à conserver")),true);
  assert.deepEqual(errors,[]);
  console.log("Chrome : auth réelle, événements Realtime simulés, archive/baseline/thèmes/actions/journal, filtres, brouillon et révocation validés.");
}finally{await browser?.close();server.close()}
