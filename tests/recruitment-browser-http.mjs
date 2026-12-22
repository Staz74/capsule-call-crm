import {readFile,mkdtemp,rm} from "node:fs/promises";
import {createServer} from "node:http";
import {spawn} from "node:child_process";
import {tmpdir} from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
export async function browserRecipe(req,root,channelId){
 const server=createServer(async(r,s)=>{
  try{
   const u=new URL(r.url,"http://127.0.0.1"),role=/\brole=(admin|rh|employee)\b/.exec(r.headers.cookie||"")?.[1];
   if(u.searchParams.has("role")){const v=u.searchParams.get("role");if(!["admin","rh","employee"].includes(v)){s.writeHead(403).end();return;}s.setHeader("Set-Cookie","role="+v+"; HttpOnly; SameSite=Strict; Path=/");}
   if(u.pathname==="/state"){
    if(!role){s.writeHead(401).end();return;}
    if(r.method==="POST"){
     let b="";for await(const c of r)b+=c;const x=JSON.parse(b);
     const calls={channel:["crm_publication_save_channel",{p_id:x.id,p_data:x.data}],record:["crm_publication_record",{p_job:x.id,p_data:x.data,p_request:x.request}],comments:["crm_publication_comments",{p_campaign:x.id,p_total:x.total}],link:["crm_publication_link",{p_campaign:x.id,p_job:x.job}]};
     const call=calls[x.op];if(!call){s.writeHead(400).end();return;}
     const result=await req(role,"/rpc/"+call[0],call[1]);s.writeHead(result.status,{"Content-Type":"application/json"}).end(JSON.stringify(result.data));return;
    }
    const tables=["crm_recruitment_channels","crm_recruitment_channel_jobs","crm_recruitment_publication_events","crm_recruitment_campaigns"];
    const results=await Promise.all(tables.map(t=>req(role,"/"+t+"?select=*")));
    if(results.some(x=>x.status!==200)){s.writeHead(403).end();return;}
    s.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(Object.fromEntries(["channels","jobs","events","campaigns"].map((k,i)=>[k,results[i].data]))));return;
   }
   const files={"/component.js":path.join(root,"src/recruitment-publications.js"),"/fixture.js":path.join(root,"tests/recruitment-publications-fixture.js")};
   if(files[u.pathname]){s.writeHead(200,{"Content-Type":"text/javascript"}).end(await readFile(files[u.pathname]));return;}
   s.writeHead(200,{"Content-Type":"text/html; charset=utf-8"}).end('<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/component.js"></script><script src="/fixture.js"></script>');
  }catch(e){s.writeHead(500).end(String(e));}
 });
 await new Promise(r=>server.listen(0,"127.0.0.1",r));
 const url="http://127.0.0.1:"+server.address().port+"/";
 const profile=await mkdtemp(path.join(tmpdir(),"capsule-recruitment-http-browser-"));
 const chrome=spawn(process.env.CHROME_BIN||"chromium",["--headless=new","--disable-gpu","--no-first-run","--remote-debugging-port=0","--user-data-dir="+profile,"about:blank"],{windowsHide:true,stdio:["ignore","ignore","pipe"]});
 let ws;
 try{
  const endpoint=await new Promise((resolve,reject)=>{let b="";const timer=setTimeout(()=>reject(Error("Chromium indisponible")),20000);chrome.stderr.on("data",x=>{b+=x;const m=b.match(/DevTools listening on (ws:\/\/[^\s]+)/);if(m){clearTimeout(timer);resolve(m[1]);}});chrome.on("exit",c=>{clearTimeout(timer);reject(Error("Chromium arrêté "+c));});});
  ws=new WebSocket(endpoint);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
  let seq=0;const pending=new Map(),errors=[];
  ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==="Runtime.exceptionThrown")errors.push(m.params.exceptionDetails.text);if(m.id&&pending.has(m.id)){const [r,j]=pending.get(m.id);pending.delete(m.id);m.error?j(Error(m.error.message)):r(m.result);}};
  const cdp=(method,params={},sessionId)=>new Promise((r,j)=>{const n=++seq;pending.set(n,[r,j]);ws.send(JSON.stringify({id:n,method,params,...(sessionId?{sessionId}:{})}));});
  const evaluate=async(session,expression)=>{const r=await cdp("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true},session);if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;};
  const wait=async(session,expr)=>{for(let n=0;n<150;n++){try{if(await evaluate(session,expr))return;}catch{}await new Promise(r=>setTimeout(r,80));}throw Error("Attente expirée : "+expr+" "+errors.join());};
  const page=async role=>{const {browserContextId}=await cdp("Target.createBrowserContext");const {targetId}=await cdp("Target.createTarget",{url:"about:blank",browserContextId});const {sessionId}=await cdp("Target.attachToTarget",{targetId,flatten:true});await cdp("Page.enable",{},sessionId);await cdp("Runtime.enable",{},sessionId);await cdp("Page.navigate",{url:url+"?role="+role},sessionId);await wait(sessionId,"!!document.querySelector('[data-pub-action=record]')");return sessionId;};
  const a=await page("admin"),b=await page("rh");
  const selector="[data-pub-channel='"+channelId+"'] ";
  const click=(session,action)=>evaluate(session,"document.querySelector("+JSON.stringify(selector+"[data-pub-action="+action+"]")+").click()");
  await click(a,"edit");await wait(a,"!!document.querySelector('dialog[open]')");
  await evaluate(a,"document.querySelector('dialog [name=cadence]').value='14';document.querySelector('dialog form').requestSubmit()");
  await wait(a,"!document.querySelector('dialog[open]')");
  let jobs=await req("rh","/crm_recruitment_channel_jobs?channel_id=eq."+channelId);assert.equal(jobs.data[0].cadence_days,14);
  await click(a,"record");await wait(a,"!!document.querySelector('dialog[open]')");
  await evaluate(a,"document.querySelector('dialog [name=type]').value='new';document.querySelector('dialog [name=type]').dispatchEvent(new Event('change'));document.querySelector('dialog form').requestSubmit()");
  await wait(a,"!document.querySelector('dialog[open]')");
  await cdp("Page.reload",{},b);await wait(b,"!!document.querySelector("+JSON.stringify(selector+"[data-pub-action=comments]")+")");
  await click(b,"comments");await wait(b,"!!document.querySelector('dialog[open]')");
  await evaluate(b,"document.querySelector('dialog [name=comments]').value='9';document.querySelector('dialog form').requestSubmit()");
  await wait(b,"!document.querySelector('dialog[open]')");
  const ads=await req("admin","/crm_recruitment_campaigns?channel_job_id=eq."+jobs.data[0].id);assert.equal(ads.data[0].facebook_comments_total,9);
  await click(b,"record");await wait(b,"!!document.querySelector('dialog[open]')");
  await evaluate(b,"document.querySelector('dialog [name=type]').value='renewed';document.querySelector('dialog [name=type]').dispatchEvent(new Event('change'));document.querySelector('dialog [name=campaign_id]').value="+JSON.stringify(ads.data[0].id)+";document.querySelector('dialog form').requestSubmit()");
  await wait(b,"!document.querySelector('dialog[open]')");
  await evaluate(b,"document.querySelector('[data-pub-action=add]').click()");await wait(b,"!!document.querySelector('dialog[open]')");
  await evaluate(b,"document.querySelector('dialog [data-close]').click()");await wait(b,"!document.querySelector('dialog[open]')");
  await evaluate(b,"document.querySelector('[data-pub-action=add]').click()");await wait(b,"!!document.querySelector('dialog[open]')");
  await evaluate(b,`(()=>{const f=document.querySelector('dialog form');f.elements.country.value='Pays recette';f.elements.name.value='Site recette navigateur';f.elements.url.value='https://example.org/emploi';f.elements.job.value='Conseiller';f.elements.occupation.value='conseiller';f.requestSubmit()})()`);
  await wait(b,"!document.querySelector('dialog[open]')");
  const saved=await req("rh","/crm_recruitment_channels?name=eq.Site%20recette%20navigateur");assert.equal(saved.data.length,1,JSON.stringify(saved));
  assert.ok(await evaluate(b,"Array.from(document.querySelector('[data-pub-country]').options).some(o=>o.value==='Pays recette')"),"Pays absent du filtre après enregistrement");
  await evaluate(b,"document.querySelector('[data-pub-country]').value='Pays recette';document.querySelector('[data-pub-country]').dispatchEvent(new Event('change',{bubbles:true}))");
  await wait(b,"document.querySelectorAll('[data-pub-channel]').length===1 && document.querySelector('[data-pub-channel] summary').textContent.includes('Site recette navigateur')");
  const events=await req("rh","/crm_recruitment_publication_events?job_id=eq."+jobs.data[0].id);assert.equal(events.data.length,2);
  console.log("Chromium + PostgREST JWT admin/RH : édition, cadence, publication, renouvellement, commentaires, ajout/annulation et lecture autre session OK.");
 }finally{
  ws?.close();chrome.kill();server.close();await new Promise(r=>setTimeout(r,500));
  if(path.dirname(profile)===tmpdir()&&path.basename(profile).startsWith("capsule-recruitment-http-browser-"))await rm(profile,{recursive:true,force:true,maxRetries:5}).catch(()=>{});
 }
}
