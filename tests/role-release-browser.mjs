// Local Chromium integration. Set PLAYWRIGHT_MODULE and CHROME_BIN.
import {readFile} from "node:fs/promises";
import {createServer} from "node:http";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const root=new URL("../",import.meta.url);
const auth=await readFile(new URL("src/auth.js",root),"utf8");
const index=await readFile(new URL("index.html",root),"utf8");
const watch=await readFile(new URL("src/crm-release-watch.js",root),"utf8");
function section(s,a,b){const x=s.indexOf(a),y=s.indexOf(b,x);assert.ok(x>=0&&y>x);return s.slice(x,y)}
const permissionRefresh=section(index,"function refreshAppPermissions()","\nfunction renderRolePermissionEditor()");
const functions=section(auth,"  let accountAccessFlight = null,","  async function pollRemoteCollaboratorChanges(")
  +section(auth,"  async function syncState()","  function refreshAppStateIfStale(")
  +section(auth,"  function applyPermissions(role)","  window.crmApplyPermissions =");
const modules={rh:["recruitment","tasks","formationAgenda"],chef_plateau:["quality","tasks","formationAgenda"],
  responsable_formation:["quality","formationAgenda"],imperator:["recruitment","tasks"],directeur_operationnel:["tasks","quality"]};
let latest="old",offline=false,profileActive=true;
const pages=["dashboard","recruitment","quality","tasks","formationAgenda","payroll","settings","control","reports","salary"];
function html(url) {
  const build=url.searchParams.has("_ccv")?latest:"old";
  return `<!doctype html><meta charset="utf-8"><style>[hidden]{display:none!important}</style>
  <nav id="nav">${pages.map(p=>`<button data-page="${p}">${p}</button>`).join("")}</nav>
  <div id="authGate" hidden></div><input id="globalSearch" type="search"><select id="statusFilter"><option>all</option><option>active</option></select><div id="modalbg"></div><form id="draft"><textarea name="note"></textarea></form>
  <script>
  let appPermissions={},currentUser={id:"test"},currentProfile={role:new URLSearchParams(location.search).get("role")||"rh"},cloudReady=true;
  const storedOriginal={call:(_,k,v)=>localStorage.setItem(k,v)},removedOriginal={call:(_,k)=>localStorage.removeItem(k)};
  const dataKeys=["appPermissions","tasks"],cloudBase=new Map(),liveStateVersions=new Map();
  const setSync=()=>{},normalizeTaskList=x=>x,replayPendingCloudWrites=async()=>true,currentKpiCacheScope=()=>"",
    ensureKpiCacheScope=()=>false,refreshRemoteKpiRows=async()=>{},startKpiCachePolling=()=>{},scheduleRemoteStateRefresh=()=>{};
  const pauseCloudForSessionIssue=()=>{currentUser=null;cloudReady=false};
  window.CrmRequestTools={retryRead:f=>f()};
  window.crmGetLocalState=()=>({appPermissions,tasks:[]});
  window.crmFlushAllPending=async()=>sessionStorage.getItem("blocked")!=="yes";
  const client={rpc:async()=>{const r=await fetch("/access?role="+currentProfile.role);return r.ok?{data:await r.json()}:{error:Error("offline")}},
    auth:{signOut:async()=>{}},from:()=>({select:()=>({
      neq:async()=>({data:[{state_key:"tasks",updated_at:"v1"}]}),in:async()=>({data:[{state_key:"tasks",payload:[]}]}),
      eq:()=>({maybeSingle:async()=>{const r=await fetch("/profile?role="+currentProfile.role);return r.ok?{data:await r.json()}:{error:Error("offline")}}})
    })})};
  ${permissionRefresh}
  ${functions}
  window.testStart=async()=>{await syncState();applyPermissions(currentProfile.role)};
  window.testRefresh=async()=>refreshMyAccountAccess();
  </script>
  <script src="/watch.js?v=${build}"></script>
  <script>window.testStart();</script>`;
}
const server=createServer((req,res)=>{
  const url=new URL(req.url,"http://localhost");
  if(url.pathname==="/watch.js"){res.writeHead(200,{"content-type":"text/javascript"}).end(watch);return}
  if(url.pathname==="/release.json"){res.writeHead(200,{"content-type":"application/json","cache-control":"no-store"}).end(JSON.stringify({build:latest}));return}
  if(url.pathname==="/access"||url.pathname==="/profile"){
    if(offline){res.writeHead(503).end("{}");return}
    const role=url.searchParams.get("role");
    const data=url.pathname==="/access"?{moduleAccess:{[role]:modules[role]||[]}}:{id:"test",role,is_active:profileActive};
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(data));return;
  }
  res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"}).end(html(url));
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
let browser;
try {
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true});
  const context=await browser.newContext(),base="http://127.0.0.1:"+server.address().port;
  const first=await context.newPage(),second=await context.newPage();
  for(const [page,role] of [[first,"rh"],[second,"chef_plateau"]]){
    await page.goto(base+"/?role="+role);
    await page.waitForFunction(()=>window.crmOwnRoleAccess?.());
  }
  assert.equal(await first.locator('[data-page="recruitment"]').isVisible(),true);
  assert.equal(await second.locator('[data-page="recruitment"]').isVisible(),false);
  await first.locator("#globalSearch").fill("recherche");
  await first.locator("#globalSearch").fill("");
  await first.locator("#statusFilter").selectOption("active");
  assert.equal(await first.evaluate(()=>crmHasLocalDraft()),false);
  await first.evaluate(()=>localStorage.setItem("capsule_appPermissions",JSON.stringify({moduleAccess:{rh:["payroll"]}})));
  await first.evaluate(()=>testRefresh());
  assert.equal(await first.locator('[data-page="payroll"]').isVisible(),false);
  modules.rh=["tasks"];await first.evaluate(()=>testRefresh());
  assert.equal(await first.locator('[data-page="recruitment"]').isVisible(),false);
  offline=true;await first.evaluate(()=>testRefresh());
  await first.locator("#crmAccessVerificationGate[open]").waitFor();
  offline=false;await first.locator("#crmAccessVerificationGate button").click();
  await first.locator("#crmAccessVerificationGate").waitFor({state:"hidden"});
  await second.locator("#draft textarea").fill("Brouillon à conserver");
  latest="new";
  await second.evaluate(()=>crmEnsureCurrentRelease());
  assert.equal(await second.locator("#draft textarea").inputValue(),"Brouillon à conserver");
  assert.equal(new URL(second.url()).searchParams.has("_ccv"),false);
  await second.evaluate(()=>{const form=document.querySelector("#draft");document.activeElement?.blur();window.crmAcknowledgeSavedFields([...form.querySelectorAll("textarea")]);form.remove()});
  await second.evaluate(()=>sessionStorage.setItem("blocked","yes"));
  await second.evaluate(()=>crmEnsureCurrentRelease());
  assert.equal(new URL(second.url()).searchParams.has("_ccv"),false);
  await second.evaluate(()=>sessionStorage.removeItem("blocked"));
  await Promise.all([second.waitForURL(/_ccv=/),second.evaluate(()=>{void window.crmRequestSafeReload("release")})]);
  await second.waitForFunction(()=>window.crmOwnRoleAccess?.());
  assert.equal(new URL(second.url()).searchParams.has("_ccv"),true);
  console.log("OK : Chrome, deux rôles, cache partagé, révocation, panne/reprise, brouillon et mise à jour sûre.");
} finally { await browser?.close();server.close(); }
