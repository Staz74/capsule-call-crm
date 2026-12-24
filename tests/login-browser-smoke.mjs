import {readFile} from "node:fs/promises";
import {createServer} from "node:http";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const root=new URL("../",import.meta.url),read=p=>readFile(new URL(p,root),"utf8");
const auth=await read("src/auth.js"),watch=await read("src/crm-release-watch.js");
let html=(await read("index.html")).replace(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*><\/script>/gi,
  (tag,src)=>/\/(occupational-track|employee-lifecycle)\.js/.test(src)?tag:"");
const mock=`<script>(()=>{ 
window.CRM_SUPABASE_CONFIG={url:"https://example.invalid",publishableKey:"test"};
window.CrmPasswordUI={decorate(){}};
window.CrmRequestTools={retryRead:fn=>fn(),singleFlight:()=>{let flight;return (key,fn)=>flight||(flight=Promise.resolve().then(fn).finally(()=>flight=null))}};
const params=new URLSearchParams(location.search),role=params.get("role")||"chef_plateau",pendingMode=Number(params.get("pending")||0);
const user={id:"test-user",app_metadata:{role}},session={user};
const profile={id:user.id,username:"test",display_name:"Test",role,is_active:true};
const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Zurich"}).format(new Date());
const tasks=[{id:"old",status:"Terminée",completedOn:"2026-12-22",completionSourceKind:"record"},
  {id:"auto:listen:1:2026-12-22:1",status:"Annulée",cancelled_reason:"daily_reset_confirmed"}];
const state=()=>({...window.crmGetLocalState(),tasks,...(role==="rh"?{
  controlRules:{salary:{}},employees:[{id:101,name:"Fixture",status:"Autonome"}]
}:params.has("qualityFixture")?{controlRules:{quality:{autonomy:{listens:2,coaching:1},
  beginner:{listens:5,coaching:2}}},employees:[{id:101,name:"Fixture",status:"Autonome"}]}:{})});
const client={
 auth:{onAuthStateChange(){},getSession:async()=>({data:{session:sessionStorage.getItem("testSession")?session:null}}),
 signInWithPassword:async()=>{sessionStorage.setItem("testSignins",String(1+Number(sessionStorage.getItem("testSignins")||0)));sessionStorage.setItem("testSession","1");return {data:{session}}},
 refreshSession:async()=>{sessionStorage.setItem("testRefreshes",String(1+Number(sessionStorage.getItem("testRefreshes")||0)));return {data:{session}}},
 signOut:async()=>{sessionStorage.removeItem("testSession");return {}}},
 rpc:async(name,args)=>{
   if(name==="crm_my_role_access")return {data:{moduleAccess:{[role]:role==="chef_plateau"?["dashboard","tasks","quality"]:role==="rh"?["candidates","contracts","formationAgenda","tasks","quests","recruitment","reports"]:[]}}};
   if(name==="crm_merge_state"){sessionStorage.setItem("testMerges",String(1+Number(sessionStorage.getItem("testMerges")||0)));return pendingMode?{error:{code:"PT409",message:"Ancienne tâche annulée"}}:{data:true}}
   return {data:true};
 },
 functions:{invoke:async()=>({data:{},error:null})},
 channel:()=>({on(){return this},subscribe(){return this}}),
 from:table=>{
   let cols="",filter="",value="",mode="";
   const q={select(c){cols=c;return this},eq(k,v){filter=k;value=v;return this},neq(){mode="meta";return this},
     in(k,v){mode="rows";return this},limit(){return this},
     maybeSingle:async()=>{
       if(table==="crm_profiles"){if(!sessionStorage.getItem("testProfile401")){sessionStorage.setItem("testProfile401","1");return {error:{status:401,message:"Token expired"}}}return {data:profile}}
       return {data:null};
     },
     then(resolve,reject){
       const s=state(),rows=Object.entries(s).map(([state_key,payload])=>({state_key,payload,updated_at:"v1"}));
       const data=mode==="rows"?rows:mode==="meta"?rows.map(({state_key,updated_at})=>({state_key,updated_at})):[];
       return Promise.resolve({data,error:null}).then(resolve,reject);
     }};return q;
 }
};
window.crmSupabase=client;
window.crmMountSalary=profile=>sessionStorage.setItem("testSalary",profile.username);
})();</script><script src="/watch.js?v=test"></script><script src="/auth.js"></script>`;
html=html.replace("</body>",mock+"</body>");
const server=createServer((req,res)=>{
 const path=new URL(req.url,"http://crm.test").pathname;
 if(["/src/occupational-track.js","/src/employee-lifecycle.js"].includes(path)){
   void read(path.slice(1)).then(s=>res.writeHead(200,{"content-type":"text/javascript"}).end(s));return;
 }
 if(path==="/")return res.writeHead(200,{"content-type":"text/html"}).end(html);
 if(path==="/auth.js"||path==="/watch.js")return res.writeHead(200,{"content-type":"text/javascript"}).end(path==="/auth.js"?auth:watch);
 if(path==="/release.json")return res.writeHead(503,{"content-type":"application/json"}).end('{"error":"temporarily unavailable"}');
 res.writeHead(404).end();
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,
   args:["--host-resolver-rules=MAP crm.test 127.0.0.1","--no-proxy-server"]});
 for(const pending of [0,1,2]){
 const page=await browser.newPage({reducedMotion:"reduce"});
 if(pending)await page.addInitScript(mode=>{
   if(sessionStorage.getItem("testSeeded"))return;
   sessionStorage.setItem("testSeeded","1");
   localStorage.setItem("capsule__pendingCloudWrites:test-user",JSON.stringify({
     tasks:{userId:"test-user",base:[{id:"old",status:"À faire"}],
       payload:[{id:"old",status:"À faire",note:"Brouillon conservé"},
         ...(mode===1?[{id:"auto:listen:1:2026-12-22:1",status:"Annulée",cancelled_reason:"daily_reset_confirmed"}]:[])],deleted:false}
   }));
 },pending);
 const errors=[];
 page.on("pageerror",e=>errors.push(e.stack||String(e)));
 page.on("console",m=>{if(m.type()==="error"&&!m.text().includes("404"))errors.push(m.text())});
 await page.goto("http://crm.test:"+server.address().port+"/?pending="+pending);
 assert.equal(await page.locator("#crmLoginModeSelector").count(),0,"Le choix manuel du type de compte ne doit pas bloquer la connexion.");
 await page.locator("#loginUsername").fill("test");
 await page.locator("#loginPassword").fill("test-password");
 await page.locator('#loginForm button[type="submit"]').click();
 await page.waitForFunction(()=>Number(sessionStorage.getItem("testSignins")||0)===1);
 try{await page.waitForFunction(()=>document.getElementById("authGate")?.hidden,null,{timeout:12000})}
 catch(e){console.error(errors,await page.locator("#loginMessage").textContent(),await page.evaluate(()=>({url:location.pathname,merges:sessionStorage.getItem("testMerges")})));throw e}
 assert.equal(await page.locator("#crmRetrySession").count(),0,"Une erreur récupérable ne doit pas imposer un bouton de session distinct.");
 assert.doesNotMatch(await page.locator("#loginMessage").textContent(),/version|recharger|réessayer le chargement/i);
 assert.equal(await page.evaluate(()=>Number(sessionStorage.getItem("testRefreshes")||0)),1);
 assert.equal(await page.evaluate(()=>Number(sessionStorage.getItem("testMerges")||0)),pending===1?1:0);
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem("capsule_tasks")).length),2);
 if(pending){
   const saved=await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith("capsule__cloudConflict:test-user:")).length);
   assert.ok(saved>=1);
 }
 await page.close();
 }
 const caller=await browser.newPage({reducedMotion:"reduce"});
 await caller.goto("http://crm.test:"+server.address().port+"/?role=caller");
 assert.equal(await caller.locator("#crmLoginModeSelector").count(),0);
 await caller.locator("#loginUsername").fill("test");await caller.locator("#loginPassword").fill("test-password");
 await caller.locator('#loginForm button[type="submit"]').click();
 await caller.waitForFunction(()=>document.getElementById("authGate")?.hidden&&sessionStorage.getItem("testSalary")==="test");
 assert.equal(await caller.evaluate(()=>Number(sessionStorage.getItem("testSignins")||0)),1);
 await caller.close();
 const rh=await browser.newPage({reducedMotion:"reduce"});
 await rh.goto("http://crm.test:"+server.address().port+"/?role=rh");
 await rh.locator("#loginUsername").fill("test");await rh.locator("#loginPassword").fill("test-password");
 await rh.locator('#loginForm button[type="submit"]').click();
 await rh.waitForFunction(()=>document.getElementById("authGate")?.hidden);
 const rhRules=await rh.evaluate(()=>{
   window.renderDash();
   return {hasQuality:!!window.crmGetLocalState()?.controlRules?.quality,
     metric:document.querySelector("#listensMetric")?.textContent};
 });
 assert.equal(rhRules.hasQuality,false);
 assert.equal(rhRules.metric,"—",JSON.stringify(rhRules));
 assert.equal(await rh.evaluate(()=>window.crmCanPage("payroll")),false);
 await rh.locator('#nav [data-page="recruitment"]').click();
 assert.ok(await rh.locator("#screen-recruitment").evaluate(el=>el.classList.contains("active")));
 await rh.close();
 const chef=await browser.newPage({reducedMotion:"reduce"});
 await chef.goto("http://crm.test:"+server.address().port+"/?role=chef_plateau&qualityFixture=1");
 await chef.locator("#loginUsername").fill("test");await chef.locator("#loginPassword").fill("test-password");
 await chef.locator('#loginForm button[type="submit"]').click();
 await chef.waitForFunction(()=>document.getElementById("authGate")?.hidden);
 assert.equal(await chef.evaluate(()=>{window.renderDash();return document.getElementById("listensMetric").textContent}),"0 / 2");
 await chef.close();
 console.log("OK : connexion en un clic malgré version indisponible, rôle choisi automatiquement, conflits conservés sans bloquer l’ouverture.");
}finally{await browser?.close();server.close()}
