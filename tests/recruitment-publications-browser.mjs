// Chromium et stockage fictif sur boucle locale uniquement.
import {readFile,mkdtemp,rm} from "node:fs/promises";
import {createServer} from "node:http";
import {spawn} from "node:child_process";
import {tmpdir} from "node:os";
import {randomUUID} from "node:crypto";
import path from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
if(!process.env.CHROME_BIN)throw Error("CHROME_BIN requis");
const dir=path.dirname(fileURLToPath(import.meta.url)),id=randomUUID;
const day=new Date().toISOString().slice(0,10);
const channel={id:id(),country:"Recette",name:"Groupe",kind:"facebook",url:"https://www.facebook.com/groups/123",state:"active"};
const job={id:id(),channel_id:channel.id,job:"Téléprospection",occupation:"teleprospection",cadence_days:7,enabled:true,progress:"todo",next_due_on:day};
const state={channels:[channel],jobs:[job],events:[],campaigns:[]};
const server=createServer(async(req,res)=>{
 try{
  const url=new URL(req.url,"http://localhost").pathname;
  if(url==="/state"){
   if(req.method==="POST"){
    let b="";for await(const c of req)b+=c;const x=JSON.parse(b);
    if(x.op==="channel"){
     const c=state.channels.find(c=>c.id===x.id)||{id:id()};if(!x.id)state.channels.push(c);
     Object.assign(c,x.data);delete c.jobs;
     for(const j of x.data.jobs){const old=state.jobs.find(v=>v.id===j.id);if(old)Object.assign(old,j);else state.jobs.push({...j,id:id(),channel_id:c.id,progress:"todo",next_due_on:day});}
    }
    if(x.op==="record"){
     const j=state.jobs.find(j=>j.id===x.id);
     if(x.data.type==="new"){state.campaigns.filter(a=>a.channel_job_id===j.id).forEach(a=>a.status="ended");state.campaigns.push({id:id(),title:"Annonce de recette",channel_job_id:j.id,status:"active"});}
     j.progress=x.data.type==="review"?"review":"done";
     state.events.push({id:id(),job_id:j.id,event_type:x.data.type,event_on:x.data.date,created_at:new Date().toISOString()});
    }
    if(x.op==="comments")state.campaigns.find(a=>a.id===x.id).facebook_comments_total=x.total;
    if(x.op==="link")state.campaigns.find(a=>a.id===x.id).channel_job_id=x.job;
   }
   res.setHeader("Content-Type","application/json");res.end(JSON.stringify(state));return;
  }
  const files={"/component.js":"../src/recruitment-publications.js","/fixture.js":"recruitment-publications-fixture.js"};
  if(files[url]){res.setHeader("Content-Type","text/javascript");res.end(await readFile(path.join(dir,files[url])));return;}
  res.setHeader("Content-Type","text/html; charset=utf-8");
  res.end('<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/component.js"></script><script src="/fixture.js"></script>');
 }catch{res.writeHead(500).end();}
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const url="http://127.0.0.1:"+server.address().port+"/";
const profile=await mkdtemp(path.join(tmpdir(),"capsule-recruitment-browser-"));
const chrome=spawn(process.env.CHROME_BIN,["--headless=new","--disable-gpu","--no-first-run","--remote-debugging-port=0","--user-data-dir="+profile,"about:blank"],{windowsHide:true,stdio:["ignore","ignore","pipe"]});
let ws;
try{
 const endpoint=await new Promise((resolve,reject)=>{
  let b="";const timer=setTimeout(()=>reject(Error("Chromium indisponible")),20000);
  chrome.stderr.on("data",x=>{b+=x;const m=b.match(/DevTools listening on (ws:\/\/[^\s]+)/);if(m){clearTimeout(timer);resolve(m[1]);}});
  chrome.on("exit",c=>{clearTimeout(timer);reject(Error("Chromium arrêté "+c));});
 });
 ws=new WebSocket(endpoint);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
 let seq=0;const pending=new Map(),errors=[];
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==="Runtime.exceptionThrown")errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(m.id&&pending.has(m.id)){const [r,j]=pending.get(m.id);pending.delete(m.id);m.error?j(Error(m.error.message)):r(m.result);}};
 const cdp=(method,params={},sessionId)=>new Promise((r,j)=>{const n=++seq;pending.set(n,[r,j]);ws.send(JSON.stringify({id:n,method,params,...(sessionId?{sessionId}:{})}));});
 const evaluate=async(session,expression)=>{const r=await cdp("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true},session);if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;};
 const wait=async(session,expr)=>{for(let n=0;n<100;n++){try{if(await evaluate(session,expr))return;}catch{}await new Promise(r=>setTimeout(r,80));}throw Error("Attente expirée : "+expr+" "+errors.join());};
 const page=async()=>{const {browserContextId}=await cdp("Target.createBrowserContext");const {targetId}=await cdp("Target.createTarget",{url:"about:blank",browserContextId});const {sessionId}=await cdp("Target.attachToTarget",{targetId,flatten:true});await cdp("Page.enable",{},sessionId);await cdp("Runtime.enable",{},sessionId);await cdp("Page.navigate",{url},sessionId);await wait(sessionId,"!!document.querySelector('[data-pub-action=record]')");return sessionId;};
 const a=await page(),b=await page();
 await evaluate(a,"document.querySelector('[data-pub-action=edit]').click()");
 await wait(a,"!!document.querySelector('dialog[open]')");
 await evaluate(a,"document.querySelector('dialog [name=cadence]').value='14';document.querySelector('dialog form').requestSubmit()");
 await wait(a,"!document.querySelector('dialog[open]')");assert.equal(state.jobs[0].cadence_days,14);
 await evaluate(a,"document.querySelector('[data-pub-action=record]').click()");
 await wait(a,"!!document.querySelector('dialog[open]')");
 await evaluate(a,"document.querySelector('dialog [name=type]').value='new';document.querySelector('dialog [name=type]').dispatchEvent(new Event('change'));document.querySelector('dialog form').requestSubmit()");
 await wait(a,"!document.querySelector('dialog[open]')");assert.equal(state.campaigns.length,1);
 await wait(a,"!!document.querySelector('[data-pub-action=comments]')");
 await evaluate(a,"document.querySelector('[data-pub-action=comments]').click()");
 await wait(a,"!!document.querySelector('dialog[open]')");
 await evaluate(a,"document.querySelector('dialog [name=comments]').value='9';document.querySelector('dialog form').requestSubmit()");
 await wait(a,"!document.querySelector('dialog[open]')");assert.equal(state.campaigns[0].facebook_comments_total,9);
 await cdp("Page.reload",{},b);await wait(b,"!!document.querySelector('[data-pub-action=comments]')");
 assert.equal(await evaluate(b,"document.querySelector('[data-pub-action=comments]').textContent"),"Commentaires du post");
 await evaluate(b,"document.querySelector('[data-pub-action=add]').click()");
 await wait(b,"!!document.querySelector('dialog[open]')");
 await evaluate(b,"document.querySelector('dialog [data-close]').click()");
 await wait(b,"!document.querySelector('dialog[open]')");
 assert.equal(state.events.length,1);
 console.log("Chromium : édition, publication, commentaires, ajout/annulation et seconde session vérifiés sur adaptateur fictif.");
}finally{
 ws?.close();chrome.kill();server.close();await new Promise(r=>setTimeout(r,500));
 if(path.dirname(profile)===tmpdir()&&path.basename(profile).startsWith("capsule-recruitment-browser-"))await rm(profile,{recursive:true,force:true,maxRetries:5}).catch(()=>{});
}
