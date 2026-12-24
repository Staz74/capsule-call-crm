// Called only with a disposable local PostgreSQL database and PostgREST.
import {readFile,mkdir} from "node:fs/promises";
import {spawn,spawnSync} from "node:child_process";
import {createServer} from "node:http";
import {createServer as socketServer} from "node:net";
import {createHmac} from "node:crypto";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import assert from "node:assert/strict";
if(!process.env.TRAINING_PG_URL||(!process.env.POSTGREST_BIN&&!process.env.TRAINING_POSTGREST_DOCKER)||!process.env.PLAYWRIGHT_MODULE||!process.env.CHROME_BIN)
  throw Error("Recette navigateur locale incomplète");
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const free=socketServer();await new Promise(r=>free.listen(0,"127.0.0.1",r));const port=free.address().port;await new Promise(r=>free.close(r));
const secret="local-training-fixture-secret-at-least-32-characters";
const token=(n,role)=>{
  const enc=x=>Buffer.from(JSON.stringify(x)).toString("base64url");
  const body=enc({alg:"HS256",typ:"JWT"})+"."+enc({role:"authenticated",sub:"00000000-0000-0000-0000-00000000000"+n,app_metadata:{role}});
  return body+"."+createHmac("sha256",secret).update(body).digest("base64url");
};
const tokens={formation:token(1,"responsable_formation"),quality:token(2,"chef_plateau"),rh:token(3,"rh")};
const {default:pg}=await import(pathToFileURL(process.env.PG_MODULE).href);
const storageDb=new pg.Client({connectionString:process.env.TRAINING_PG_URL});
await storageDb.connect();
let loseUploadReply=true,loseMetadataReply=true;
const dockerName="capsule-training-"+crypto.randomUUID();
const restEnv={...process.env,
 Path:process.env.PG_BIN+path.delimiter+(process.env.Path||process.env.PATH),
 PGRST_DB_URI:process.env.TRAINING_PG_URL,
 PGRST_DB_SCHEMAS:"public",PGRST_DB_ANON_ROLE:"anon",PGRST_JWT_SECRET:secret,PGRST_SERVER_HOST:"127.0.0.1",PGRST_SERVER_PORT:String(port)};
const rest=process.env.TRAINING_POSTGREST_DOCKER
 ?spawn("docker",["run","--rm","--network","host","--name",dockerName,
   ...["PGRST_DB_URI","PGRST_DB_SCHEMAS","PGRST_DB_ANON_ROLE","PGRST_JWT_SECRET","PGRST_SERVER_HOST","PGRST_SERVER_PORT"].flatMap(k=>["-e",k]),
   "postgrest/postgrest:v12.2.3"],{stdio:["ignore","pipe","pipe"],env:restEnv})
 :spawn(process.env.POSTGREST_BIN,[],{windowsHide:true,stdio:["ignore","pipe","pipe"],env:restEnv});
let restLog="";for(const stream of [rest.stdout,rest.stderr])stream.on("data",c=>{restLog=(restLog+c).slice(-2000)});
rest.on("exit",c=>{restLog+=" exit="+c});
let browser,server;
try {
  let ready=false;
  for(let i=0;i<150;i++){try{if((await fetch("http://127.0.0.1:"+port)).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100))}
  if(!ready)throw Error("PostgREST local indisponible : "+restLog);
  const html=`<!doctype html><meta charset="utf-8"><style>:root{--bg:#171414;--ink:#ede4e2;--line:#3d3333;--muted:#b8aaa7}body{background:var(--bg);color:var(--ink)}[hidden]{display:none!important}.screen:not(.active){display:none}</style>
  <nav id="nav"><button data-page="quality">Qualité</button></nav><div class="page"><section id="screen-quality" class="screen"><div class="head"><h1>Qualité</h1></div></section></div><div id="crumb"></div>
  <div id="nativeModal" hidden><h2 id="modalTitle"></h2><form id="modalForm"></form></div>
  <script>
  window.openModal=()=>{const f=document.querySelector("#modalForm");f.innerHTML='<div class="field"><select name="employee"><option>A</option><option>B</option><option>C</option></select></div><div class="field"><select name="category"></select></div><div class="field"><textarea name="notes"></textarea></div><div class="field"><input name="score"></div><button type="submit">Enregistrer</button>';document.querySelector("#nativeModal").hidden=false};
  window.closeModal=()=>{document.querySelector("#nativeModal").hidden=true};
  const who=new URLSearchParams(location.search).get("who")||"formation";
  window.crmCurrentRole=()=>({formation:"responsable_formation",quality:"chef_plateau",rh:"rh"})[who];
  window.crmCanPage=()=>who!=="rh";window.crmCurrentProfile=()=>({id:"00000000-0000-0000-0000-00000000000"+({formation:1,quality:2,rh:3})[who]});
  window.crmGetLocalState=()=>({qualityHistory:[]});window.crmToast=()=>{};
  window.crmSupabase={rpc:async(name,args)=>{const r=await fetch("/api/rpc/"+name+"?who="+who,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(args)});const d=await r.json();return r.ok?{data:d}:{error:d}},
   from:table=>{let method="GET",body,params=new URLSearchParams(),single=false;
     const run=async()=>{params.set("who",who);const r=await fetch("/api/"+table+"?"+params,{method,
       headers:{"content-type":"application/json",Prefer:"return=representation"},...(body?{body:JSON.stringify(body)}:{})});
       const d=await r.json();return r.ok?{data:single?d[0]:d,error:null}:{error:d}};
     return {select(cols){params.set("select",cols);return this},order(){return this},eq(k,v){params.set(k,"eq."+v);return this},
       insert(v){method="POST";body=v;return this},update(v){method="PATCH";body=v;return this},
       single(){single=true;return run()},maybeSingle(){single=true;return run()},limit(){return run()},
       then(resolve,reject){return run().then(resolve,reject)}}},
   storage:{from:bucket=>({upload:async(path,file)=>{
     const r=await fetch("/storage?bucket="+bucket+"&path="+encodeURIComponent(path),{method:"POST",headers:{"content-type":file.type},body:file});
     const d=await r.json();return r.ok?{data:d}:{error:d};
   }})},
   channel:()=>({on(){return this},subscribe(){return this}}),removeChannel:()=>{}};
  document.addEventListener("click",e=>{const b=e.target.closest("[data-page]");if(b){document.querySelectorAll(".screen").forEach(s=>s.classList.toggle("active",s.id==="screen-"+b.dataset.page))}});
  </script><script src="/src/training-simplified.js"></script>`;
  server=createServer(async(req,res)=>{
    try {
      const u=new URL(req.url,"http://localhost"),who=u.searchParams.get("who")||"formation";
      if(u.pathname==="/"){res.setHeader("content-type","text/html; charset=utf-8");res.end(html);return}
      if(u.pathname==="/favicon.ico"){res.writeHead(204).end();return}
      if(u.pathname==="/storage"&&req.method==="POST"){
        const bucket=u.searchParams.get("bucket"),name=u.searchParams.get("path");
        if(bucket!=="crm-training-files"||!name)throw Error("storage fixture");
        let size=0;for await(const chunk of req)size+=chunk.length;
        const exists=await storageDb.query("select 1 from storage.objects where bucket_id=$1 and name=$2",[bucket,name]);
        if(exists.rowCount){res.writeHead(409,{"content-type":"application/json"}).end(JSON.stringify({code:"Duplicate",message:"Already exists"}));return}
        await storageDb.query("insert into storage.objects values ($1,$2,$3)",[bucket,name,JSON.stringify({mimetype:req.headers["content-type"],size})]);
        if(loseUploadReply){loseUploadReply=false;res.writeHead(503,{"content-type":"application/json"}).end(JSON.stringify({message:"Réponse interrompue"}));return}
        res.writeHead(200,{"content-type":"application/json"}).end("{}");return;
      }
      if(u.pathname.startsWith("/api/")){
        if(!tokens[who])throw Error("role");
        const chunks=[];for await(const c of req)chunks.push(c);
        const query=new URLSearchParams(u.searchParams);query.delete("who");
        const response=await fetch("http://127.0.0.1:"+port+u.pathname.slice(4)+(query.size?"?"+query:""),{method:req.method,
          headers:{authorization:"Bearer "+tokens[who],"content-type":"application/json",Prefer:"return=representation"},
          ...(["GET","HEAD"].includes(req.method)?{}:{body:Buffer.concat(chunks)})});
        if(u.pathname==="/api/crm_training_materials"&&req.method==="POST"&&response.ok&&loseMetadataReply){
          loseMetadataReply=false;res.writeHead(503,{"content-type":"application/json"}).end(JSON.stringify({message:"Réponse interrompue"}));return;
        }
        res.writeHead(response.status,{"content-type":"application/json"});res.end(await response.text());return;
      }
      if(!["/src/training-simplified.js","/src/training-simplified.css"].includes(u.pathname))throw Error("path");
      res.setHeader("content-type",u.pathname.endsWith(".js")?"text/javascript":"text/css");
      res.end(await readFile(path.join(root,u.pathname)));
    }catch(e){console.error("Proxy local:",e.message,e.cause?.message,restLog);res.writeHead(500).end("{}")}
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  const url="http://127.0.0.1:"+server.address().port;
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true});
  const first=await browser.newPage(),second=await browser.newPage();
  for(const page of [first,second]){
    page.setDefaultTimeout(10000);
    page.on("console",m=>{if(m.type()==="error")console.error("Chrome:",m.text())});
    page.on("pageerror",e=>console.error("Chrome:",e.message));
    page.on("response",r=>{if(r.status()>=400)console.error("HTTP",r.status(),new URL(r.url()).pathname)});
  }
  await first.goto(url+"?who=formation");await second.goto(url+"?who=quality");
  await first.locator('[data-page="formationAgenda"]').click();
  const screenshot=async(page,name)=>{if(process.env.TRAINING_SCREENSHOT_DIR){await mkdir(process.env.TRAINING_SCREENSHOT_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.TRAINING_SCREENSHOT_DIR,name+".png"),fullPage:true})}};
  await first.locator('.st-tabs [data-st-tab="agenda"]').click();await screenshot(first,"agenda-local");
  await first.setViewportSize({width:390,height:844});
  await first.locator('[data-st-day]').first().waitFor();
  assert.equal(await first.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await screenshot(first,"agenda-mobile-local");
  await first.setViewportSize({width:1280,height:800});
  await first.locator('.st-tabs [data-st-tab="upcoming"]').click();
  await first.locator("[data-st-new]").click();
  await screenshot(first,"programmation-locale");
  await first.locator('[name="title"]').fill("Séance navigateur");
  await first.locator('[name="employeeIds"]').selectOption(["1","2"]);
  await first.locator('[name="time"]').selectOption("12:00");
  await first.locator("[data-st-draft-support]").click();
  await first.locator('[data-st-library-form] [name="keys"]').selectOption(["quality:objection"]);
  await first.locator('[name="explanations"]').fill("Contenu pédagogique");
  await first.locator('[data-st-library-form] button[type="submit"]').click();
  await first.locator('[data-st-schedule]').waitFor();
  assert.equal(await first.locator('[name="time"]').inputValue(),"12:00");
  assert.deepEqual(await first.locator('[name="employeeIds"]').evaluate(el=>[...el.selectedOptions].map(o=>o.value)),["1","2"]);
  await first.locator('[data-st-schedule] button[type="submit"]').click();
  await first.locator('tr').filter({hasText:"Séance navigateur"}).locator('[data-st-open]').waitFor();
  await second.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await second.locator('[data-page="formationAgenda"]').click();
  await second.locator('tr').filter({hasText:"Séance navigateur"}).locator('[data-st-open]').click();
  await second.locator('[name="present"][value="2"]').uncheck();
  await second.locator('[data-st-complete] button[type="submit"]').click();
  await second.locator('.st-tabs [data-st-tab="history"]').click();
  await second.locator('[data-st-open]').filter({hasText:"Séance navigateur"}).click();
  await second.locator('dialog[open] [data-st-review]').first().click();
  assert.equal(await second.locator('dialog.st-dialog[open]').count(),0);
  await second.locator('#modalForm [name="notes"]').fill("Comportement observé");
  await screenshot(second,"ecoute-locale");
  assert.equal(await second.locator('#modalForm').evaluate(f=>f.checkValidity()),true,
    JSON.stringify(await second.locator('#modalForm').evaluate(f=>[...f.elements].filter(e=>!e.validity.valid).map(e=>[e.name,e.validationMessage]))));
  assert.ok(await second.locator('#modalForm').getAttribute('data-st-review'));
  const reviewResponse=second.waitForResponse(r=>r.url().includes('crm_training_review'),{timeout:10000});
  await second.locator('#modalForm button[type="submit"]').click();
  const response=await reviewResponse;
  assert.equal(response.status(),200,await response.text());
  await second.locator('#nativeModal').waitFor({state:"hidden"});
  await second.locator('.st-tabs [data-st-tab="history"]').click();
  await second.locator('[data-st-open]').filter({hasText:"Séance navigateur"}).click();
  await second.locator('[data-st-evidence]').waitFor();
  await second.locator('[data-st-retrain]').waitFor();
  assert.equal(await second.locator('dialog[open] [data-st-review]').count(),0);
  await second.locator('[data-st-session-preview]').click();
  await second.locator('dialog').last().getByText("Contenu pédagogique",{exact:false}).waitFor();
  const denied=await fetch("http://127.0.0.1:"+port+"/rpc/crm_training_schedule_read",{method:"POST",headers:{authorization:"Bearer "+tokens.rh,"content-type":"application/json"},body:"{}"});
  assert.equal(denied.status,403);
  // A lost upload response and a lost metadata response must reuse the same file and support.
  await first.locator('.st-tabs [data-st-tab="supports"]').click();
  await first.locator('[data-st-lib-new]').click();
  const form=first.locator('[data-st-library-form]');
  await form.locator('[name="title"]').fill("Support importé");
  await form.locator('[name="keys"]').selectOption(["quality:objection"]);
  await form.locator('[name="files"]').setInputFiles({name:"cours.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-fixture")});
  await form.locator('button[type="submit"]').click();
  await first.waitForFunction(()=>document.querySelector('[data-st-library-form]')?.dataset.id);
  await form.locator('button[type="submit"]').click();
  await form.waitFor({state:"hidden"});
  const saved=await storageDb.query("select count(*)::int n from crm_training_materials where name='cours.pdf'");
  const objects=await storageDb.query("select count(*)::int n from storage.objects where bucket_id='crm-training-files' and name like '%cours.pdf'");
  assert.equal(saved.rows[0].n,1);assert.equal(objects.rows[0].n,1);
  console.log("OK : Chrome, deux rôles, PostgREST réel, séance et validation ; import simulé avec deux réponses perdues, un seul fichier et rattachement ; RH refusé");
} finally {
  await browser?.close();server?.close();rest.kill();await storageDb.end();
  if(process.env.TRAINING_POSTGREST_DOCKER)spawnSync("docker",["rm","-f",dockerName],{stdio:"ignore",timeout:15000});
}
