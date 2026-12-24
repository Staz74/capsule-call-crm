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
const role=new URL(location.href).searchParams.get("role")||"chef_plateau";
const user={id:role==="admin"?"test-admin":"test-user",app_metadata:{role}},session={user};
const profile={id:user.id,username:"test",display_name:"Test",role,is_active:true};
const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Zurich"}).format(new Date());
const tasks=[{id:"old",status:"Terminée",completedOn:"2026-12-22",completionSourceKind:"record"},
  {id:"auto:listen:1:2026-12-22:1",status:"Annulée",cancelled_reason:"daily_reset_confirmed"}];
const state=()=>({...window.crmGetLocalState(),tasks,trainingThemes:[{id:"theme-test"}],
 trainingObservationArchive:[],trainingObservationArchiveInitialized:true,appointmentReviewHistory:[]});
const client={
 auth:{onAuthStateChange(cb){window.testTokenRefresh=()=>cb("TOKEN_REFRESHED",session)},getSession:async()=>({data:{session:sessionStorage.getItem("testSession")?session:null}}),
 signInWithPassword:async()=>{sessionStorage.setItem("testSession","1");return {data:{session}}},
 refreshSession:async()=>{sessionStorage.setItem("testRefreshes",String(1+Number(sessionStorage.getItem("testRefreshes")||0)));return {data:{session}}},
 signOut:async()=>{sessionStorage.removeItem("testSession");return {}}},
 rpc:async(name,args)=>{
   if(name==="crm_my_role_access")return {data:{moduleAccess:{chef_plateau:["dashboard","tasks","quality"]}}};
   if(name==="crm_merge_state"){sessionStorage.setItem("testMerges",String(1+Number(sessionStorage.getItem("testMerges")||0)));return {error:{code:"PT409",message:"Ancienne tâche annulée"}}}
   return {data:true};
 },
 functions:{invoke:async()=>({data:{},error:null})},
 channel:()=>({on(){return this},subscribe(){return this}}),
 from:table=>{
   let cols="",filter="",value="",mode="";
   const q={select(c){cols=c;return this},eq(k,v){filter=k;value=v;return this},neq(){mode="meta";return this},
     in(k,v){mode="rows";return this},limit(){return this},
     maybeSingle:async()=>{
       if(table==="crm_profiles"){if(!sessionStorage.getItem("testProfile401")){sessionStorage.setItem("testProfile401","1");return {status:401,error:{message:"Token expired"}}}return {data:profile}}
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
 if(path==="/release.json")return res.writeHead(200,{"content-type":"application/json"}).end('{"build":"test"}');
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
   const owner=mode===2?"test-admin":"test-user";
   localStorage.setItem("capsule__pendingCloudWrites:"+owner,JSON.stringify({
     tasks:{userId:owner,base:[{id:"old",status:"À faire"}],
       payload:[{id:"old",status:"À faire",note:"Brouillon conservé"},
         ...(mode===1?[{id:"auto:listen:1:2026-12-22:1",status:"Annulée",cancelled_reason:"daily_reset_confirmed"}]:[])],deleted:false}
   }));
 },pending);
 const errors=[];
 page.on("pageerror",e=>errors.push(e.stack||String(e)));
 page.on("console",m=>{if(m.type()==="error"&&!m.text().includes("404"))errors.push(m.text())});
 await page.goto("http://crm.test:"+server.address().port+(pending===2?"?role=admin":""));
 await page.route("**/release.json?*",route=>route.fulfill({json:{build:"new-release"}}));
 assert.equal(await page.evaluate(()=>crmEnsureCurrentRelease()),true);
 assert.equal(await page.evaluate(()=>Boolean(document.querySelector('[role="status"][style*="2147483000"]'))),false);
 await page.unroute("**/release.json?*");
 await page.route("**/release.json?*",route=>route.fulfill({status:503,json:{error:"indisponible"}}));
 assert.equal(await page.locator("#crmLoginModeSelector").count(),0);
 // Browser autofill and application-generated events on hidden fields
 // must not be interpreted as a user draft before authentication.
 await page.evaluate(()=>{
   const hidden=document.querySelector("#modalForm input");
   hidden?.dispatchEvent(new Event("input",{bubbles:true}));
   document.querySelector("#loginPassword").dispatchEvent(new Event("change",{bubbles:true}));
 });
 assert.equal(await page.evaluate(()=>window.crmHasLocalDraft()),false);
 await page.locator("#loginUsername").fill("test");
 await page.locator("#loginPassword").fill("test-password");
 await page.locator('#loginForm button[type="submit"]').click();
 try{await page.waitForFunction(()=>document.getElementById("authGate")?.hidden,null,{timeout:12000})}
 catch(e){console.error(errors,await page.locator("#loginMessage").textContent(),await page.evaluate(()=>({url:location.pathname,merges:sessionStorage.getItem("testMerges")})));throw e}
 assert.equal(await page.locator("#crmRetrySession").count(),0);
 assert.equal(await page.evaluate(()=>Number(sessionStorage.getItem("testRefreshes")||0)),1);
 assert.doesNotMatch(await page.locator("#loginMessage").textContent(),/version|recharger|réessayer le chargement/i);
 assert.equal(await page.evaluate(()=>Number(sessionStorage.getItem("testMerges")||0)),pending===1?1:0);
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem("capsule_tasks")).length),2);
 assert.equal(await page.evaluate(()=>window.crmGetLocalState().tasks.length),2);
 assert.equal(await page.evaluate(()=>window.crmCurrentRole()),pending===2?"admin":"chef_plateau");
 assert.equal(await page.evaluate(()=>[...Object.values(localStorage),...Object.values(sessionStorage)].some(v=>v.includes("test-password"))),false);
 assert.equal(await page.evaluate(()=>Boolean(document.querySelector('[role="status"][style*="2147483000"]'))),false);
 if(pending){
   const saved=await page.evaluate(owner=>Object.keys(localStorage).filter(k=>k.startsWith("capsule__cloudConflict:"+owner+":")).length,pending===2?"test-admin":"test-user");
   assert.ok(saved>=1);
 }
 await page.close();
 }
 // A genuine edit after login still blocks a reload and remains in its form.
 const context=await browser.newContext({reducedMotion:"reduce"});
 const first=await context.newPage(),base="http://crm.test:"+server.address().port;
 await first.goto(base);
 await first.locator("#loginUsername").fill("test");
 await first.locator("#loginPassword").fill("test-password");
 await first.locator('#loginForm button[type="submit"]').click();
 await first.waitForFunction(()=>document.getElementById("authGate")?.hidden,null,{timeout:15000});
 await first.evaluate(()=>openModal("coaching"));
 const objective=first.locator('#modalForm [name="objective"]');
 await objective.click();await objective.fill("Saisie réelle à conserver");
 assert.equal(await first.evaluate(()=>crmHasLocalDraft()),true);
 await first.evaluate(()=>testTokenRefresh());
 assert.equal(await objective.inputValue(),"Saisie réelle à conserver");
 assert.equal(await first.evaluate(()=>crmRequestSafeReload("remote-state")),false);
 const second=await context.newPage();
 await second.goto(base+"?role=admin");
 await second.locator("#loginUsername").fill("test");
 await second.locator("#loginPassword").fill("test-password");
 await second.locator('#loginForm button[type="submit"]').click();
 await second.waitForFunction(()=>document.getElementById("authGate")?.hidden,null,{timeout:15000});
 assert.equal(await objective.inputValue(),"Saisie réelle à conserver");
 await context.close();
 const caller=await browser.newPage({reducedMotion:"reduce"});
 await caller.route("**/release.json?*",route=>route.fulfill({status:503,json:{error:"indisponible"}}));
 await caller.goto(base+"?role=caller");
 assert.equal(await caller.locator("#crmLoginModeSelector").count(),0);
 await caller.locator("#loginUsername").fill("test");await caller.locator("#loginPassword").fill("test-password");
 await caller.locator('#loginForm button[type="submit"]').click();
 await caller.waitForFunction(()=>document.getElementById("authGate")?.hidden&&sessionStorage.getItem("testSalary")==="test",null,{timeout:15000});
 await caller.close();
 console.log("OK : connexion en un clic, rôles automatiques, renouvellement du jeton et brouillons conservés.");
}finally{await browser?.close();server.close()}
