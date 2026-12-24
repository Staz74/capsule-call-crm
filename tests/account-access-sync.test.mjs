import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const source=readFileSync(new URL("../src/auth.js",import.meta.url),"utf8");
function section(start,end) {
  const a=source.indexOf(start),b=source.indexOf(end,a);
  assert.ok(a>=0&&b>a); return source.slice(a,b);
}
const sync=section("  async function syncState()","  async function refreshAppStateIfStale(");
const access=section("  let accountAccessFlight = null,","  async function pollRemoteCollaboratorChanges(");
const permissions=section("  function applyPermissions(role)","  window.crmApplyPermissions =");
const roles={
  rh:["candidates","contracts","formationAgenda","tasks","quests","recruitment","reports"],
  chef_plateau:["dashboard","employees","profile","onboarding","performance","quality","tasks","reports","synthesis","formationAgenda","quests","candidates"],
  responsable_formation:["dashboard","employees","profile","onboarding","performance","quality","tasks","formationAgenda","quests","reports"],
  imperator:["dashboard","candidates","employees","employee-archive","profile","onboarding","performance","quality","tasks","reports","synthesis","formationAgenda","quests","recruitment"],
  directeur_operationnel:["dashboard","candidates","employees","employee-archive","profile","onboarding","performance","quality","tasks","reports","synthesis","formationAgenda","quests"]
};
function fixture(role="rh") {
  const values=new Map([["capsule_appPermissions",JSON.stringify({moduleAccess:{rh:["payroll"],chef_plateau:["recruitment"]}})]]);
  const storage={get length(){return values.size},key:i=>[...values.keys()][i]??null,getItem:k=>values.get(k)??null,
    setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k)};
  const nav=["dashboard","recruitment","formationAgenda","quality","tasks","payroll","settings","control","contracts","reports","salary"].map(page=>({dataset:{page},hidden:false}));
  const nodes=new Map();
  function node(tag) {
    const children=[],handlers={};
    return {tag,style:{},dataset:{},open:false,hidden:false,textContent:"",setAttribute(){},
      append(...items){children.push(...items)},addEventListener:(k,fn)=>handlers[k]=fn,
      querySelector:s=>children.find(c=>c.tag===s),showModal(){this.open=true},close(){this.open=false}};
  }
  const document={body:{appendChild(n){nodes.set(n.id,n)},classList:{remove(){}}},head:{appendChild(){}},
    createElement:node,getElementById:id=>nodes.get(id)||null,
    querySelectorAll:s=>s==="#nav [data-page]"?nav:[],querySelector:()=>null};
  let projectionRole=role,modules=roles[role]||[],failure="",serverRole=role,active=true;
  const window={CrmRequestTools:{retryRead:fn=>fn()},crmGetLocalState:()=>({appPermissions:JSON.parse(storage.getItem("capsule_appPermissions")),tasks:[]}),
    refreshAppPermissions(){},dispatchEvent(){}};
  const events=[];
  const client={rpc:async()=>failure==="rpc"?{error:Error("offline")}:{data:{moduleAccess:{[projectionRole]:modules}}},
    auth:{signOut:async()=>events.push("signout")},
    from:()=>({select:()=>({neq:async()=>({data:[{state_key:"tasks",updated_at:"v1"}]}),
      in:async()=>({data:[{state_key:"tasks",payload:[]}]}),
      eq:()=>({maybeSingle:async()=>failure==="profile"?{error:Error("offline")}:{data:{id:"u",role:serverRole,is_active:active}}})})})};
  const context=vm.createContext({window,document,client,localStorage:storage,sessionStorage:storage,
    currentUser:{id:"u"},currentProfile:{role},cloudReady:true,
    storedOriginal:{call:(_,k,v)=>storage.setItem(k,v)},removedOriginal:{call:(_,k)=>storage.removeItem(k)},
    dataKeys:["appPermissions","tasks"],cloudBase:new Map(),liveStateVersions:new Map(),
    setSync(){},cloudKeyHasLocalWork:()=>false,normalizeTaskList:x=>x,replayPendingCloudWrites:async()=>true,currentKpiCacheScope:()=>"",
    ensureKpiCacheScope:()=>false,refreshRemoteKpiRows:async()=>{},startKpiCachePolling(){},
    scheduleRemoteStateRefresh:k=>events.push("refresh:"+k),pauseCloudForSessionIssue(){events.push("paused");context.currentUser=null;context.cloudReady=false},
    Event:class{},console:{warn(){},error(){}},location:{reload(){events.push("reload")}}});
  vm.runInContext(access+sync+permissions+";globalThis.run=syncState;globalThis.apply=applyPermissions;globalThis.refresh=refreshMyAccountAccess;",context);
  return {context,storage,nav,nodes,events,setModules:v=>modules=v,setFailure:v=>failure=v,setServerRole:v=>serverRole=v,setActive:v=>active=v};
}
test("all configured staff roles retain their own projection through hydration and cache damage",async()=>{
  for(const [role,modules] of Object.entries(roles)) {
    const f=fixture(role),before=f.storage.getItem("capsule_appPermissions");
    await f.context.run();f.context.apply(role);
    assert.equal(f.storage.getItem("capsule_appPermissions"),before);
    for(const n of f.nav) if(["recruitment","formationAgenda","quality","tasks","payroll","settings","control","contracts"].includes(n.dataset.page))
      assert.equal(n.hidden,!(modules.includes(n.dataset.page)||(role==="imperator"&&n.dataset.page==="payroll")),role+" "+n.dataset.page);
    f.storage.setItem("capsule_appPermissions",JSON.stringify({moduleAccess:{[role]:["payroll"]}}));
    await f.context.refresh();f.context.apply(role);
    assert.equal(f.nav.find(n=>n.dataset.page==="control").hidden,true);
  }
});
test("revoked modules disappear and a failed API locks until verification succeeds",async()=>{
  const f=fixture();await f.context.run();f.context.apply("rh");
  f.setModules(["tasks"]);assert.equal(await f.context.refresh(),true);
  assert.equal(f.nav.find(n=>n.dataset.page==="recruitment").hidden,true);
  f.setFailure("rpc");await f.context.refresh();assert.equal(f.nodes.get("crmAccessVerificationGate").open,true);
  f.setFailure("");await f.context.refresh();assert.equal(f.nodes.get("crmAccessVerificationGate").open,false);
});
test("inactive and changed roles stop the session, without deleting local drafts",async()=>{
  for(const change of [f=>f.setActive(false),f=>f.setServerRole("admin")]){
    const f=fixture();f.storage.setItem("capsule__pendingCloudWrites:u","draft");
    await f.context.run();change(f);assert.equal(await f.context.refresh(),true);
    assert.deepEqual(f.events.slice(-2),["paused","signout"]);
    assert.equal(f.storage.getItem("capsule__pendingCloudWrites:u"),"draft");
    assert.equal(f.nodes.get("crmAccessVerificationGate").open,true);
  }
});
test("admin and caller never use another role projection",async()=>{
  for(const role of ["admin","caller"]){
    const f=fixture(role);f.context.apply(role);
    if(role==="caller")assert.equal(f.nav.find(n=>n.dataset.page==="recruitment").hidden,true);
    assert.equal(await f.context.refresh(),false);
  }
});
test("missing projection and account switch during hydration fail closed",async()=>{
  const f=fixture();f.setModules(null);await assert.rejects(f.context.run(),/Autorisations du compte indisponibles/);
  const g=fixture();const original=g.context.client.rpc;
  g.context.client.rpc=async(...args)=>{g.context.currentUser={id:"other"};return original(...args)};
  await assert.rejects(g.context.run(),/Compte modifié/);
  assert.equal(g.context.window.crmOwnRoleAccess(),null);
});
test("Formation loader and pending journals remain protected",()=>{
  assert.match(source,/script\.src = "\.\/src\/training-simplified\.js/);
  assert.match(source,/pendingCloudWrites\|cloudConflict\|cloudIntent\|reviewedCloudConflict/);
});
