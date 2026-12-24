// Full index and native form handlers, with an isolated in-memory API.
import {readFile} from "node:fs/promises";
import {createServer} from "node:http";
import {pathToFileURL} from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
const root=path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/,"$1")),"..");
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
let html=await readFile(path.join(root,"index.html"),"utf8");
html=html.replace(/<script\b[^>]*\bsrc=["'][^"']+["'][^>]*><\/script>/gi,"");
const setup=`<script>
window.crmCanPage=()=>true;window.crmCurrentRole=()=>"chef_plateau";window.crmCurrentProfile=()=>({id:"fixture-chef"});window.crmGo=go;
document.querySelector("#authGate").hidden=true;
window.ccOccupationalTrack={valid:x=>x||""};
const fixtureRows=["detail","review","task"].map(id=>({etag:"v1",session:{id,managedSchedule:true,status:"completed",title:id,actualDate:"2026-12-22",employeeIds:["1"],employeeNames:["A"],presentEmployeeIds:["1"],taxonomyKeys:["quality:objection"],followup:{}}}));
fixtureRows.push({etag:"old",session:{id:"legacy",title:"Archive",status:"completed",date:"2026-12-20",employeeIds:["1"],employeeNames:["A"],presentEmployeeIds:["1"],librarySnapshot:{title:"Support ancien",description:"Version originale"},caseIds:["case"],questId:"quest",focusObservations:[{notes:"Constat ancien"}],details:"Préparation ancienne",location:"Salle"}});
window.fixtureCalls=[];
window.crmSupabase={rpc:async(n,p)=>{
 if(n==="crm_training_schedule_read")return {data:structuredClone(fixtureRows)};
 if(n==="crm_training_schedule_options")return {data:{employees:[{id:"1",name:"A"}],trainers:[],taxonomy:[{key:"quality:objection",label:"Objection"}]}};
 if(n==="crm_training_recording_options")return {data:[]};
 if(n==="crm_training_session_resources")return {data:{}};
 if(n==="crm_training_review"){window.fixtureCalls.push(p);const row=fixtureRows.find(x=>x.session.id===p.p_session);
 if(!row||row.session.followup[p.p_employee])return {error:{message:"Déjà validé"}};
 row.session.followup[p.p_employee]={outcome:p.p_outcome,observationId:"obs"};return {data:{}}}
 return {error:{message:n}};
},from:()=>({select(){return this},order(){return this},limit:async()=>({data:[]})}),
channel:()=>({on(){return this},subscribe(){return this}}),removeChannel:()=>{}};
</script><script src="/src/training-simplified.js"></script>`;
html=html.replace("</body>",setup+"</body>");
const server=createServer(async(req,res)=>{
 const u=new URL(req.url,"http://localhost");
 if(u.pathname==="/"){res.writeHead(200,{"content-type":"text/html; charset=utf-8"}).end(html);return}
 const file=path.resolve(root,"."+u.pathname);
 if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return}
 try{const content=await readFile(file);res.writeHead(200,{"content-type":u.pathname.endsWith(".js")?"text/javascript":"text/css"}).end(content)}
 catch{res.writeHead(404).end()}
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true});
 const page=await browser.newPage();
 page.setDefaultTimeout(8000);
 await page.addInitScript(()=>{localStorage.setItem("capsule_employees",JSON.stringify([{id:1,name:"A",status:"Autonome",role:"Appointment setter LPP"}]));localStorage.setItem("capsule_trainingHistory",JSON.stringify([{eventId:"legacy",employeeId:"1",title:"Archive",notes:"Bilan historique",status:"completed"}]))});
 await page.goto("http://127.0.0.1:"+server.address().port);
 await page.evaluate(()=>go("formationAgenda"));
 await page.locator('[data-st-tab="history"]').click();
 await page.locator('[data-st-open="detail"]').click();
 await page.locator('dialog[open] [data-st-review]').click();
 await page.locator('#modalForm [name="notes"]').fill("Observation détail");
 await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>fixtureCalls.length===1);
 await page.locator('[data-st-tab="review"]').click();
 await page.locator('[data-st-review="review"]').click();
 await page.locator('#modalForm [name="notes"]').fill("Observation entrée");
 await page.locator('#modalForm [name="category"]').press("Enter");
 await page.waitForFunction(()=>fixtureCalls.length===2);
 await page.evaluate(()=>ccOpenTrainingReview("task","1"));
 await page.locator('#modalForm [name="notes"]').fill("Observation tâche");
 await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>fixtureCalls.length===3);
 assert.deepEqual(await page.evaluate(()=>fixtureCalls.map(x=>x.p_session)),["detail","review","task"]);
 await page.locator('#modalbg').waitFor({state:"hidden"});
 await page.evaluate(()=>go("formationAgenda"));
 await page.locator('[data-st-tab="history"]').click();
 await page.locator('[data-st-open="legacy"]').click();
 await page.locator('dialog[open]').getByText("Bilan historique",{exact:false}).waitFor();
 await page.locator('dialog[open] [data-st-session-preview]').click();
 await page.locator('dialog[open]').last().getByText("Version originale",{exact:false}).waitFor();
 await page.locator('dialog[open]').last().getByRole("button",{name:"Fermer"}).click();
 await page.locator('dialog[open] [data-st-close]').click();
 await page.evaluate(()=>{go("profile");renderProfile(1,"quality")});
 await page.locator('#ccProfileTrainingHistory').getByText("Bilan historique",{exact:false}).waitFor();
 await page.evaluate(()=>openModal("quality"));
 await page.locator('#modalForm [name="employee"]').selectOption("A");
 await page.locator('#modalForm button[type="submit"]').click();
 await page.waitForFunction(()=>crmGetLocalState().qualityHistory.length===1);
 assert.equal(await page.evaluate(()=>fixtureCalls.length),3);
 console.log("Index réel : clic détail, Entrée à valider, entrée tâche via callback ; 3 RPC simulées.");
}finally{await browser?.close();server.close()}
