import {readFile} from "node:fs/promises";
import {join} from "node:path";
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
const prior=new Date(today+"T12:00:00Z");prior.setUTCDate(prior.getUTCDate()-1);const yesterday=prior.toISOString().slice(0,10);
const next=new Date(today+"T12:00:00Z");next.setUTCDate(next.getUTCDate()+1);const tomorrow=next.toISOString().slice(0,10);
const tasks=[{id:"old",status:"Terminée",completedOn:"2026-12-22",completionSourceKind:"record"},
  {id:"auto:listen:1:2026-12-22:1",status:"Annulée",cancelled_reason:"daily_reset_confirmed"}];
const permissions={admin:["formationAgenda","quality"],chef_plateau:["dashboard","tasks","quality","formationAgenda"],responsable_formation:["dashboard","quality","formationAgenda"],rh:["dashboard","formationAgenda"],caller:[]};
const state=()=>({...window.crmGetLocalState(),employees:[{id:"e1",name:"Test A",status:"Actif"},{id:"e2",name:"Test B",status:"Actif"}],appPermissions:{moduleAccess:permissions,_formationAgendaAccessMigrated:true,_questJournalAccessMigrated:true},tasks,trainingThemes:[{id:"theme-test"}],
 trainingObservationArchive:[],trainingObservationArchiveInitialized:true,appointmentReviewHistory:[]});
const client={
 auth:{onAuthStateChange(cb){window.testTokenRefresh=()=>cb("TOKEN_REFRESHED",session)},getSession:async()=>({data:{session:sessionStorage.getItem("testSession")?session:null}}),
 signInWithPassword:async()=>{sessionStorage.setItem("testSession","1");return {data:{session}}},
 signOut:async()=>{sessionStorage.removeItem("testSession");return {}}},
 rpc:async(name,args)=>{
   if(name==="crm_my_role_access")return {data:{moduleAccess:permissions}};
   if(name==="crm_training_schedule_read")return {data:[{etag:"v1",session:{id:"s1",title:"Séance test",date:today,time:"09:00",duration:60,trainerId:"t1",employeeIds:["e1","e2"],presentEmployeeIds:["e1"],recordingIds:["a1"],status:"completed",managedSchedule:true,followup:{}}},{etag:"v2",session:{id:"s2",title:"Créneau occupé",date:today,time:"10:00",duration:90,trainerId:"t1",employeeIds:["e1"],status:"planned",managedSchedule:true}},{etag:"v0",session:{id:"s0",title:"Séance passée",date:yesterday,time:"08:00",duration:30,trainerId:"t1",employeeIds:["e2"],status:"planned",managedSchedule:true}},{etag:"v3",session:{id:"s3",title:"Séance future",date:tomorrow,time:"09:00",duration:30,trainerId:"t1",employeeIds:["e2"],status:"scheduled",managedSchedule:true}},{etag:"v4",session:{id:"s4",title:"Historique terminé",date:yesterday,time:"11:00",duration:30,trainerId:"t1",employeeIds:["e2"],status:"completed",managedSchedule:true}}]};
   if(name==="crm_training_schedule_options")return {data:{employees:[{id:"e1",name:"Test A"},{id:"e2",name:"Test B"}],trainers:[{id:"t1",name:"Formatrice"}],taxonomy:[{key:"k1",label:"Sujet test"}]}};
   if(name==="crm_training_recording_options")return {data:[]};
   if(name==="crm_training_session_resources")return {data:{librarySnapshot:{title:"Support historique",materials:[{id:"a1",name:"Vocal test",mime_type:"audio/wav",storage_path:"test/audio.wav"}]},recordings:[]}};
   if(name==="crm_merge_state"){sessionStorage.setItem("testMerges",String(1+Number(sessionStorage.getItem("testMerges")||0)));return {data:true}}
   return {data:true};
 },
 functions:{invoke:async()=>({data:{},error:null})},
 storage:{from:()=>({createSignedUrl:async()=>{if(window.holdSigned)await new Promise(r=>window.releaseSigned=r);return {data:{signedUrl:"https://example.invalid/audio.wav"}}}})},
 channel:name=>({name,on(){return this},subscribe(){if(name.startsWith("simplified-training-"))window.testChannels=(window.testChannels||0)+1;return this}}),
 removeChannel:c=>{if(c.name.startsWith("simplified-training-"))window.testChannels=(window.testChannels||0)-1;return Promise.resolve()},
 from:table=>{
   let cols="",filter="",value="",mode="";
   if(table==="crm_training_library"||table==="crm_training_materials")return {select(){return this},order(){return this},limit(){return this},eq(){return this},then(resolve,reject){return Promise.resolve({data:[],error:null}).then(resolve,reject)}};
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
})();</script><script src="/watch.js?v=test"></script><script src="/auth.js"></script>`;
html=html.replace("</body>",mock+"</body>");
const server=createServer((req,res)=>{
 const path=new URL(req.url,"http://crm.test").pathname;
 if(["/src/occupational-track.js","/src/employee-lifecycle.js","/src/training-simplified.js","/src/quality-training.js","/src/training-simplified.css"].includes(path)){
   void read(path.slice(1)).then(s=>res.writeHead(200,{"content-type":path.endsWith(".css")?"text/css":"text/javascript"}).end(s));return;
 }
 if(path==="/")return res.writeHead(200,{"content-type":"text/html"}).end(html);
 if(path==="/auth.js"||path==="/watch.js")return res.writeHead(200,{"content-type":"text/javascript"}).end(path==="/auth.js"?auth:watch);
 if(path==="/release.json")return res.writeHead(200,{"content-type":"application/json"}).end('{"build":"test"}');
 res.writeHead(404).end();
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,args:["--host-resolver-rules=MAP crm.test 127.0.0.1","--no-proxy-server","--unsafely-treat-insecure-origin-as-secure=http://crm.test:"+server.address().port]});
 for(const role of ["admin","chef_plateau","responsable_formation","rh"]){
  const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:"reduce"});
  page.setDefaultTimeout(12000);
  page.on("console",m=>{if(m.type()==="error"&&!m.text().includes("404"))console.error(m.text())});
  const errors=[];page.on("pageerror",e=>errors.push(String(e)));
  await page.goto("http://crm.test:"+server.address().port+"/?role="+role);
  await page.locator("#loginUsername").fill("test");await page.locator("#loginPassword").fill("test-password");
  await page.locator('#loginForm button[type="submit"]').click();await page.locator("#crmRetrySession").click();
  try{await page.waitForFunction(()=>document.querySelector("#authGate")?.hidden,null,{timeout:15000})}
  catch(e){console.error(role,errors,await page.locator("#loginMessage").textContent());throw e}
  const nav=page.locator('#nav [data-page="formationAgenda"]');
  if(role==="rh"){assert.equal(await nav.isVisible(),false);await page.close();continue}
  await nav.waitFor({state:"visible"});assert.match(await nav.innerText(),/Formations/);
  assert.match(await page.locator('#nav [data-page="quality"]').innerText(),/Écoutes qualité/);
  await nav.click();await page.locator('#screen-formationAgenda.active').waitFor();
  await page.getByText("À traiter · séance passée").waitFor();
  const formation=page.locator("#screen-formationAgenda");
  assert.equal(await formation.locator(".st-stats > div").nth(1).locator("strong").innerText(),"2");
  assert.equal(await formation.locator('[data-st-open="s0"]').evaluate(el=>el.closest("section").querySelector("h2").textContent),"Séances passées à traiter");
  assert.equal(await formation.locator('[data-st-open="s2"]').isVisible(),true);
  assert.equal(await formation.locator('[data-st-open="s3"]').isVisible(),true);
  assert.equal(await formation.locator('[data-st-open="s4"]').count(),0);
  if(process.env.SCREENSHOT_DIR&&role==="responsable_formation")await page.screenshot({path:join(process.env.SCREENSHOT_DIR,"formations-recette.png")});
  await page.getByRole("button",{name:"Programmer une formation"}).click();
  await page.locator('[data-st-schedule]').waitFor();await page.locator('[data-st-schedule] [name="employeeIds"]').selectOption("e1");
  if(process.env.SCREENSHOT_DIR&&role==="responsable_formation")await page.screenshot({path:join(process.env.SCREENSHOT_DIR,"programmation-recette.png")});
  await page.waitForFunction(()=>document.querySelector('[data-st-schedule] [name="time"] option[value="10:00"]')?.disabled===true);
  await page.locator('[data-st-schedule] [data-st-close]').click();
  await page.getByRole("button",{name:"Programmer une formation"}).click();
  const title=page.locator('[data-st-schedule] [name="title"]');
  await title.fill("Brouillon privé");
  await page.evaluate(()=>crmApplyPermissions("caller"));
  assert.equal(await page.locator('dialog.st-dialog[open]').count(),0);
  assert.equal(await page.locator('input[value="Brouillon privé"]').count(),0);
  assert.equal(await page.evaluate(()=>window.testChannels),0);
  assert.equal(await page.evaluate(async()=>{try{await ccOpenTrainingReview("s1","e1");return false}catch{return true}}),true);
  await page.evaluate(r=>{window.savedProfileReader=window.crmCurrentProfile;window.crmCurrentProfile=()=>({id:"other-account"});crmApplyPermissions(r)},role);
  assert.equal(await page.getByRole("button",{name:"Reprendre ma saisie de formation"}).count(),0);
  await page.evaluate(r=>{window.crmCurrentProfile=window.savedProfileReader;crmApplyPermissions(r)},role);
  await nav.click();
  await page.getByRole("button",{name:"Reprendre ma saisie de formation"}).click();
  assert.equal(await title.inputValue(),"Brouillon privé");
  await page.locator('[data-st-schedule] [data-st-close]').click();
  await page.locator('[data-st-tab="review"]').click();
  if(process.env.SCREENSHOT_DIR&&role==="responsable_formation")await page.screenshot({path:join(process.env.SCREENSHOT_DIR,"suivi-recette.png")});
  await page.getByRole("button",{name:"Documenter l’écoute"}).click();
  await page.locator('#modalForm[data-st-review]').waitFor();
  await page.locator('#modalForm [name="notes"]').fill("Observation privée");
  await page.evaluate(()=>crmApplyPermissions("caller"));
  assert.equal(await page.locator('#modalbg.open').count(),0);
  assert.equal(await page.locator('#modalForm [name="notes"]').count(),0);
  await page.evaluate(r=>crmApplyPermissions(r),role);await nav.click();
  await page.getByRole("button",{name:"Reprendre ma saisie de formation"}).click();
  assert.equal(await page.locator('#modalForm [name="notes"]').inputValue(),"Observation privée");
  await page.evaluate(()=>closeModal());
  await page.locator('[data-st-tab="history"]').click();
  assert.equal(await page.locator('[data-st-open="s4"]').isVisible(),true);
  await page.locator('[data-st-open="s1"]').click();
  await page.evaluate(()=>window.holdSigned=true);
  await page.locator('[data-st-session-preview="s1"]').click();
  await page.waitForFunction(()=>typeof window.releaseSigned==="function");
  await page.evaluate(()=>{crmApplyPermissions("caller");window.releaseSigned();window.holdSigned=false});
  await page.waitForTimeout(100);
  assert.equal(await page.locator('dialog.st-dialog,audio').count(),0);
  await page.evaluate(r=>crmApplyPermissions(r),role);await nav.click();
  await page.locator('[data-st-tab="history"]').click();await page.locator('[data-st-open="s1"]').click();
  await page.locator('[data-st-session-preview="s1"]').click();await page.locator('audio').waitFor();
  await page.evaluate(()=>crmApplyPermissions("caller"));
  assert.equal(await page.locator('dialog.st-dialog,audio').count(),0);
  await page.evaluate(r=>crmApplyPermissions(r),role);
  await nav.click();
  await page.locator('[data-st-tab="history"]').click();
  await page.locator('[data-st-open="s1"]').click();
  await page.locator('[data-st-session-preview="s1"]').click();await page.locator('audio').waitFor();
  await page.locator('dialog[open] button[aria-label="Fermer"]').last().click();
  await page.locator('dialog[open] [data-st-close]').click();
  await page.evaluate(r=>{crmApplyPermissions("caller");crmApplyPermissions(r)},role);
  await nav.waitFor({state:"visible"});
  assert.equal(await page.locator('#ccQualityProblemsPanel').count(),0);
  assert.deepEqual(errors,[]);await page.close();
 }
 console.log("Navigation réelle index/auth : admin, chef, formation ; refus RH sans quality, agenda, conflit, suivi, audio, révocation/restauration.");
}finally{await browser?.close();server.close()}

