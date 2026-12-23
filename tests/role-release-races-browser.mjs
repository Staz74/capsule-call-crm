import {readFile} from "node:fs/promises";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createServer} from "node:http";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
const root=new URL("../",import.meta.url);
const read=p=>readFile(new URL(p,root),"utf8");
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const auth=await read("src/auth.js"),watch=await read("src/crm-release-watch.js");
function section(a,b){const x=auth.indexOf(a),y=auth.indexOf(b,x);assert.ok(x>=0&&y>x);return auth.slice(x,y)}
const refresh=section("  async function applyRemoteCollaboratorRefresh()","  // Une réponse d’arrivée");
const blockedExpression=auth.match(/const blocked=\(\)=>([^;]+);/)[1];
const setup=`(()=>{
let currentUser={id:"A"},currentProfile={role:"chef_plateau"},cloudReady=true,localWriteVersion=0,remoteRefreshGeneration=0;
let liveCollaboratorRefreshPending=false,liveCollaboratorRefreshTimer=null;
const liveCollaboratorRefreshKeys=new Set(),cloudSaveQueued=new Map(),cloudSaveRunning=new Map(),queues=new Map();
const cloudBase=new Map(),liveStateVersions=new Map(),waiting=[],applied=[];
const $=id=>document.getElementById(id);
const readPendingCloudWrites=()=>({});
const isBusinessCloudConflict=()=>false;
const setSync=()=>{};
const flushCloudSave=async()=>true;
const renderRemoteStateChanges=()=>{};
const applyRemotePayloadToMemory=(key,payload)=>{applied.push([key,payload]);crmGetLocalState()[key].splice(0,Infinity,...payload)};
const client={from:()=>({select(){return this},in(){return new Promise(resolve=>waiting.push(resolve))}})};
window.crmFlushAllPending=async()=>true;
window.crmCurrentProfile=()=>currentUser;
window.crmCloudIsReady=()=>true;
window.testRace={
 blocked(){return Boolean(${blockedExpression})},
 start(keys){remoteRefreshGeneration++;liveCollaboratorRefreshPending=true;for(const k of keys)liveCollaboratorRefreshKeys.add(k);void applyRemoteCollaboratorRefresh()},
 resolve(value){waiting.shift()?.({data:[{state_key:"qualityHistory",payload:[value],updated_at:value}],error:null})},
 resolveAt(index,value){waiting.splice(index,1)[0]?.({data:[{state_key:"qualityHistory",payload:[value],updated_at:value}],error:null})},
 change(){currentUser={id:"B"}},
 write(){localWriteVersion++},
 state(){return {waiting:waiting.length,applied:[...applied],pending:liveCollaboratorRefreshPending,keys:[...liveCollaboratorRefreshKeys]}}
};
${refresh}
})();
`;
let html=(await read("index.html")).replace(/<script\b[^>]*\bsrc=["'][^"']+["'][^>]*><\/script>/gi,"");
html=html.replace("</body>",`<script>document.getElementById("authGate").hidden=true;</script>
<script src="/watch.js?v=test"></script><script src="/race.js"></script></body>`);
const server=createServer((req,res)=>{
 const path=new URL(req.url,"http://localhost").pathname;
 if(path==="/")res.writeHead(200,{"content-type":"text/html"}).end(html);
 else if(path==="/watch.js"||path==="/race.js")res.writeHead(200,{"content-type":"text/javascript"}).end(path==="/watch.js"?watch:setup);
 else if(path==="/release.json")res.writeHead(200,{"content-type":"application/json"}).end('{"build":"test"}');
 else res.writeHead(404).end();
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true});
 const page=await browser.newPage({viewport:{width:1600,height:1200}});
 await page.goto("http://127.0.0.1:"+server.address().port);
 await page.locator("#globalSearch").fill("recherche");
 assert.equal(await page.evaluate(()=>crmHasLocalDraft()),false);
 await page.evaluate(()=>testRace.start(["qualityHistory"]));
 await page.waitForFunction(()=>testRace.state().waiting===1);
 await page.evaluate(()=>openModal("coaching"));
 await page.locator('#modalForm [name="objective"]').click();
 await page.locator('#modalForm [name="objective"]').fill("Brouillon à conserver");
 await page.evaluate(()=>testRace.resolve("ancien"));
 await page.waitForFunction(()=>testRace.state().pending);
 assert.deepEqual(await page.evaluate(()=>testRace.state().applied),[]);
 assert.equal(await page.locator('#modalForm [name="objective"]').inputValue(),"Brouillon à conserver");
 await page.locator("#cancel").click();
 await page.waitForFunction(()=>!crmHasLocalDraft());
 await page.evaluate(()=>testRace.start(["qualityHistory"]));
 await page.waitForFunction(()=>testRace.state().waiting===1);
 await page.evaluate(()=>testRace.resolve("nouveau"));
 await page.waitForFunction(()=>testRace.state().applied.length===1);
 await page.evaluate(()=>testRace.start(["qualityHistory"]));
 await page.waitForFunction(()=>testRace.state().waiting===1);
 await page.evaluate(()=>{testRace.change();testRace.resolve("autre compte")});
 await page.waitForTimeout(100);
 assert.equal(await page.evaluate(()=>testRace.state().applied.length),1);
 await page.evaluate(()=>testRace.start(["qualityHistory"]));
 await page.waitForFunction(()=>testRace.state().waiting===1);
 await page.evaluate(()=>{testRace.write();testRace.resolve("écriture concurrente")});
 await page.waitForFunction(()=>testRace.state().pending);
 assert.equal(await page.evaluate(()=>testRace.state().applied.length),1);
 await page.evaluate(()=>testRace.start(["qualityHistory"]));
 await page.waitForFunction(()=>testRace.state().waiting===1);
 await page.evaluate(()=>testRace.start(["qualityHistory"]));
 await page.waitForFunction(()=>testRace.state().waiting===2);
 await page.evaluate(()=>testRace.resolveAt(1,"réponse récente"));
 await page.waitForFunction(()=>testRace.state().applied.length===2);
 await page.evaluate(()=>testRace.resolveAt(0,"réponse périmée"));
 await page.waitForTimeout(100);
 assert.deepEqual(await page.evaluate(()=>testRace.state().applied.map(x=>x[1][0])),["nouveau","réponse récente"]);
 await page.evaluate(()=>{
   const f=document.createElement("form");f.id="editorFixture";f.dataset.draftContext="employee:A";f.innerHTML='<input name="note">';document.body.append(f);
 });
 await page.locator("#editorFixture input").click();
 await page.locator("#editorFixture input").fill("Saisie détachée");
 await page.evaluate(()=>{
   const old=document.querySelector("#editorFixture");const next=old.cloneNode(false);next.dataset.draftContext="employee:B";next.innerHTML='<input name="note">';old.replaceWith(next);crmNotifyDraftBlocked();
 });
 await page.getByRole("button",{name:"Restaurer les saisies"}).click();
 assert.equal(await page.locator("#editorFixture input").inputValue(),"");
 await page.locator("#editorFixture").evaluate(f=>f.dataset.draftContext="employee:A");
 await page.getByRole("button",{name:"Restaurer les saisies"}).click();
 assert.equal(await page.locator("#editorFixture input").inputValue(),"Saisie détachée");
 assert.equal(await page.evaluate(()=>crmHasLocalDraft()),true);
 assert.equal(await page.evaluate(()=>testRace.blocked()),true);
 await page.locator("#editorFixture").evaluate(f=>f.reset());
 await page.waitForFunction(()=>!crmHasLocalDraft());
 await page.evaluate(()=>openModal("coaching"));
 assert.equal(await page.evaluate(()=>testRace.blocked()),true);
 await page.locator('#modalForm [name="objective"]').click();
 await page.locator('#modalForm [name="objective"]').fill("Note de la fiche A");
 await page.evaluate(()=>{openModal("coaching");crmNotifyDraftBlocked()});
 await page.getByRole("button",{name:"Restaurer les saisies"}).click();
 assert.equal(await page.locator('#modalForm [name="objective"]').inputValue(),"");
 await page.evaluate(()=>openModal("quality"));
 const chooserPromise=page.waitForEvent("filechooser");
 await page.locator('#modalForm [name="recording"]').click();
 const chooser=await chooserPromise;
 const dir=await mkdtemp(join(tmpdir(),"crm-browser-")),file=join(dir,"ecoute-test.wav");
 await writeFile(file,"audio de recette");
 await chooser.setFiles(file);
 await rm(dir,{recursive:true,force:true});
 await page.evaluate(()=>{openModal("quality");crmNotifyDraftBlocked()});
 const downloadPromise=page.waitForEvent("download");
 await page.getByRole("button",{name:"Récupérer les fichiers détachés"}).click();
 const download=await downloadPromise;
 assert.equal(download.suggestedFilename(),"ecoute-test.wav");
 const guard=await browser.newPage();
 let build="test";
 await guard.route("**/release.json?*",route=>route.fulfill({json:{build}}));
 await guard.goto("http://127.0.0.1:"+server.address().port);
 await guard.evaluate(()=>{window.crmFlushAllPending=async()=>false;window.reloadCallback=false});
 assert.equal(await guard.evaluate(()=>crmRequestSafeReload("remote-state",()=>window.reloadCallback=true)),false);
 assert.equal(await guard.evaluate(()=>window.reloadCallback),false);
 build="new";
 assert.equal(await guard.evaluate(()=>crmEnsureCurrentRelease()),false);
 await guard.waitForTimeout(100);
 assert.equal(await guard.evaluate(()=>window.reloadCallback),false);
 assert.equal(await guard.evaluate(()=>location.search.includes("_ccv")),false);
 await guard.evaluate(()=>{document.querySelector("#loginForm").dataset.submitting="true";window.crmFlushAllPending=async()=>true});
 // An active login still blocks a general remote-state reload.\n assert.equal(await guard.evaluate(()=>crmRequestSafeReload("remote-state",()=>window.reloadCallback=true)),false);
 assert.equal(await guard.evaluate(()=>window.reloadCallback),false);
 await guard.close();
 console.log("Index réel : recherche, brouillon pendant lecture, annulation/reprise, session, écriture concurrente et restauration vérifiés sur API simulée.");
}finally{await browser?.close();server.close()}


