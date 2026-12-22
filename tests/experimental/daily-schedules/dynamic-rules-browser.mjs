// Navigateur Chromium réel, interface CRM extraite, serveur de recette fictif.
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const dir=path.dirname(fileURLToPath(import.meta.url));
if(!process.env.CHROME_BIN)throw Error('CHROME_BIN requis');
const local=existsSync(path.join(dir,'frontend/index.html'));
const index=await readFile(path.join(dir,local?'frontend/index.html':'../../../index.html'),'utf8');
const source=await readFile(path.join(dir,local?'frontend/synthesis.js':'../../../src/synthesis.js'),'utf8');
const auth=await readFile(path.join(dir,'../../../src/auth.js'),'utf8');
const extract=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i);if(i<0||j<0)throw Error('Bloc absent');return s.slice(i,j)};
const ui=extract(index,'function renderControlModule(){','function pruneCompletedTasks(){');
const schedules=extract(source,'  function defaultDays(count)','  let ccPhase8LoadPromise;');
const refresh=extract(auth,'  window.crmRefreshScheduleTasks = async () => {','  async function applyRemoteCollaboratorRefresh()');
const salary=Object.fromEntries(['base','rdvTarget','rdv2','rdv1','rdv0','rdvBonusPerExtra','lateGreen','lateOrange','lateRed','absenceHalf','absenceFull'].map(k=>[k,0]));
let rules={quality:{beginner:{listens:5,coaching:5,listenDays:[1,2,3,4,5],coachingDays:[1,2,3,4,5]},
 autonomy:{listens:2,coaching:2,listenDays:[2,4],coachingDays:[2,4]}},
 required:{dailyReport:false,morning:false,evening:false,trainingMeeting:false,urgentMeeting:false,
 dailyReportDays:[4],morningDays:[1],eveningDays:[],trainingMeetingDays:[],urgentMeetingDays:[]},
 salary,occupationAlerts:{teleprospection:{},conseiller:{}}};
// Option de recette intégrée : les lectures et écritures passent par PostgREST local.
const api=process.env.RECIPE_API_URL,token=process.env.RECIPE_API_TOKEN;
async function apiRequest(route,body){
 if(!api||!token)throw Error('API de recette absente');
 const r=await fetch(api+route,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 if(!r.ok)throw Error('PostgREST '+r.status);return r.json();
}
async function readRules(){return (await apiRequest('/crm_state?state_key=eq.controlRules&select=payload'))[0].payload}
async function writeRules(next){const base=await readRules();await apiRequest('/rpc/crm_merge_state',{p_state_key:'controlRules',p_base:base,p_next:next});return readRules()}
if(api){const base=await readRules();await apiRequest('/rpc/crm_merge_state',{p_state_key:'controlRules',p_base:base,p_next:rules});}
let fail=false;
const server=createServer(async(req,res)=>{
 if(req.url==='/tasks'){
   try{const rows=api?await apiRequest('/crm_state?state_key=eq.tasks&select=payload,updated_at'):[{payload:[]}];
     res.setHeader('content-type','application/json');res.end(JSON.stringify(rows[0]||null));}
   catch{res.writeHead(503);res.end('indisponible')}return;
 }
 if(req.url==='/rules'&&req.method==='POST'){
   let body='';for await(const chunk of req)body+=chunk;
   if(fail){res.writeHead(503);res.end('indisponible');return}
   try{const next=JSON.parse(body);rules=api?await writeRules(next):next;res.end('ok')}catch{res.writeHead(409);res.end('conflit')}return;
 }
 if(req.url==='/failure'){fail=true;res.end('ok');return}
 if(api)rules=await readRules();
 const json=JSON.stringify(rules).replace(/</g,'\\u003c');
 res.setHeader('content-type','text/html; charset=utf-8');
 res.end(`<!doctype html><meta charset="utf-8"><div id="qualityRules"></div><div id="meetingRules"></div><div id="salaryRules"></div>
 <button id="leave" onclick="document.getElementById('qualityRules').innerHTML='';document.getElementById('meetingRules').innerHTML='';document.getElementById('salaryRules').innerHTML=''">Quitter</button>
 <button id="reopen" onclick="renderControlModule()">Rouvrir</button>
 <button id="save" onclick="window.lastSave=saveControlModule()">Enregistrer</button>
 <script>
 let controlRules=${json};let currentProfileId=null,currentProfileTab=null;
 const $=s=>document.querySelector(s),toast=msg=>window.lastToast=msg;
 window.crmToast=toast;window.ccOccupationalTrack={labels:{}};
 const currentUser={id:'fixture'},cloudReady=true,cloudSaveQueued=new Map(),cloudBase=new Map(),liveStateVersions=new Map();
 const readPendingCloudWrites=()=>window.pendingTasks?{tasks:{userId:'fixture'}}:{};
 const applyRemotePayloadToMemory=(key,payload)=>{window.lastTaskPayload=payload};
 const renderRemoteStateChanges=keys=>{window.lastRenderedKeys=keys};
 const client={from(name){if(name!=='crm_state_secure')throw Error('Vue inattendue');return {
   select(){return this},eq(){return this},async maybeSingle(){
     if(window.failRefresh)return {error:null,data:null};
     const r=await fetch('/tasks');return r.ok?{data:await r.json()}:{error:Error('Lecture refusée')};
   }} }};
 ${refresh}
 const persistControlRules=()=>localStorage.setItem('capsule_controlRules',JSON.stringify(controlRules));
 window.crmGetLocalState=()=>({controlRules,tasks:[]});
 window.crmFlushState=async key=>{if(key==='tasks')return !window.failFlush;try{return (await fetch('/rules',{method:'POST',body:JSON.stringify(controlRules)})).ok}catch{return false}};
 function ensureMandatoryTasks(){} function renderTasks(){} function renderDash(){} function renderProfile(){}
 ${ui}
 </script>
 <script>(()=>{const $=id=>document.getElementById(id),state=()=>window.crmGetLocalState(),weekdays=[[1,'Lundi'],[2,'Mardi'],[3,'Mercredi'],[4,'Jeudi'],[5,'Vendredi'],[6,'Samedi'],[7,'Dimanche']];${schedules}})();</script>
 <script>document.addEventListener('DOMContentLoaded',()=>renderControlModule());</script>`);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url='http://127.0.0.1:'+server.address().port+'/';
const profile=await mkdtemp(path.join(tmpdir(),'capsule-browser-recipe-'));
const chrome=spawn(process.env.CHROME_BIN,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});
let ws;
try{
 const endpoint=await new Promise((resolve,reject)=>{
   let b='';const timer=setTimeout(()=>reject(Error('Chromium indisponible')),20000);
   chrome.stderr.on('data',x=>{b+=x;const m=b.match(/DevTools listening on (ws:\/\/[^\s]+)/);if(m){clearTimeout(timer);resolve(m[1])}});
   chrome.on('exit',c=>{clearTimeout(timer);reject(Error('Chromium arrêté '+c))});
 });
 ws=new WebSocket(endpoint);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
 let seq=0;const pending=new Map(),errors=[];
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(m.id&&pending.has(m.id)){const [r,j]=pending.get(m.id);pending.delete(m.id);m.error?j(Error(m.error.message)):r(m.result)}};
 const cdp=(method,params={},sessionId)=>new Promise((r,j)=>{const id=++seq;pending.set(id,[r,j]);ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}))});
 const evaluate=async(session,expression)=>{
   const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},session);
   if(r.exceptionDetails)throw Error(r.exceptionDetails.text+' '+(r.exceptionDetails.exception?.description||''));
   return r.result.value;
 };
 const wait=async(session,expr)=>{for(let i=0;i<100;i++){try{if(await evaluate(session,expr))return}catch{}await new Promise(r=>setTimeout(r,100))}throw Error('Attente navigateur expirée '+errors.join(' | '))};
 const page=async()=>{
   const {browserContextId}=await cdp('Target.createBrowserContext');
   const {targetId}=await cdp('Target.createTarget',{url:'about:blank',browserContextId});
   const {sessionId}=await cdp('Target.attachToTarget',{targetId,flatten:true});
   await cdp('Page.enable',{},sessionId);await cdp('Runtime.enable',{},sessionId);
   await cdp('Page.navigate',{url},sessionId);await wait(sessionId,"!!document.querySelector('[data-schedule-path=\"quality.autonomy.listenDays\"]')");
   return sessionId;
 };
 const a=await page(),b=await page();
 const checked=(stage,kind)=>`[...document.querySelectorAll('[data-schedule-path="quality.${stage}.${kind}"] input:checked')].map(x=>+x.value)`;
 assert.deepEqual(await evaluate(a,checked('autonomy','listenDays')),[2,4]);
 await evaluate(a,`for(const k of ['listenDays','coachingDays'])document.querySelector('[data-schedule-path="quality.autonomy.'+k+'"] input[value="2"]').click()`);
 assert.equal(await evaluate(a,"(async()=>{document.querySelector('#save').click();return await window.lastSave})()"),true);
 assert.deepEqual(rules.quality.autonomy,{listens:1,coaching:1,listenDays:[4],coachingDays:[4]});
 await evaluate(a,"document.querySelector('#leave').click();document.querySelector('#reopen').click()");
 assert.deepEqual(await evaluate(a,checked('autonomy','listenDays')),[4]);
 await cdp('Page.reload',{},a);await wait(a,"!!document.querySelector('[data-schedule-path=\"quality.autonomy.listenDays\"]')");
 assert.deepEqual(await evaluate(a,checked('autonomy','coachingDays')),[4]);
 await cdp('Page.reload',{},b);await wait(b,"!!document.querySelector('[data-schedule-path=\"quality.autonomy.listenDays\"]')");
 assert.deepEqual(await evaluate(b,checked('autonomy','listenDays')),[4]);
 assert.deepEqual(await evaluate(b,checked('beginner','listenDays')),[1,2,3,4,5]);
 assert.equal(await evaluate(a,'(async()=>await window.crmRefreshScheduleTasks())()'),true);
 assert.equal(await evaluate(a,'window.lastRenderedKeys?.[0]'),'tasks');
 assert.equal(await evaluate(a,'Array.isArray(window.lastTaskPayload)'),true);
 assert.equal(await evaluate(a,'(async()=>{window.pendingTasks=true;return await window.crmRefreshScheduleTasks()})()'),false);
 await evaluate(a,'window.pendingTasks=false');
 assert.equal(await evaluate(a,'(async()=>{window.failFlush=true;return await window.crmRefreshScheduleTasks()})()'),false);
 await evaluate(a,'window.failFlush=false');
 assert.equal(await evaluate(b,"document.querySelector('[data-rule=\"required.dailyReport\"]').checked"),false);
 // Le rapport seul peut être activé en recette sans activer les réunions.
 await evaluate(a,`document.querySelector('[data-rule="required.dailyReport"]').click()`);
 assert.equal(await evaluate(a,"(async()=>{document.querySelector('#save').click();return await window.lastSave})()"),true);
 assert.equal(rules.required.dailyReport,true);
 for(const key of ['morning','evening','trainingMeeting','urgentMeeting'])assert.equal(rules.required[key],false);
 await cdp('Page.reload',{},b);await wait(b,"!!document.querySelector('[data-schedule-path=\"quality.autonomy.listenDays\"]')");
 assert.equal(await evaluate(b,`document.querySelector('[data-rule="required.dailyReport"]').checked`),true);
 // Une mise à jour distante pendant un brouillon ne doit pas l'écraser.
 await evaluate(b,`document.querySelector('[data-schedule-path="quality.autonomy.listenDays"] input[value="1"]').click();controlRules.quality.autonomy.coachingDays=[5]`);
 assert.equal(await evaluate(b,"(async()=>{document.querySelector('#save').click();return await window.lastSave})()"),false);
 assert.equal(await evaluate(b,`document.querySelector('[data-schedule-path="quality.autonomy.listenDays"] input[value="1"]').checked`),true);
 await evaluate(a,'window.failRefresh=true');
 assert.equal(await evaluate(a,"(async()=>{document.querySelector('#save').click();return await window.lastSave})()"),false);
 assert.match(await evaluate(a,'window.lastToast'),/Actualisation des tâches en attente/);
 await fetch(url+'failure');
 assert.equal(await evaluate(a,"(async()=>{document.querySelector('#save').click();return await window.lastSave})()"),false);
 assert.match(await evaluate(a,'window.lastToast'),/non confirmées/);
 assert.equal(rules.required.dailyReport,true);
 console.log('Chromium'+(api?' + PostgREST réel':'')+' : enregistrement, quitter/rouvrir, rechargement, deux sessions, jeudi, jours débutants et échec de sauvegarde vérifiés.');
}finally{
 ws?.close();chrome.kill();server.close();await new Promise(r=>setTimeout(r,500));
 if(path.dirname(profile)===tmpdir()&&path.basename(profile).startsWith('capsule-browser-recipe-'))await rm(profile,{recursive:true,force:true,maxRetries:5}).catch(()=>{});
}
