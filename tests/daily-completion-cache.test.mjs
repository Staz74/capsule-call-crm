import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

const auth=await readFile(new URL("../src/auth.js",import.meta.url),"utf8");
const helper=auth.slice(auth.indexOf("  function cloudKeyHasLocalWork("),auth.indexOf("  const cloudSaveQueued ="));
const start=auth.indexOf("  async function syncState() {");
const end=auth.indexOf("    cloudBase.clear();",start);
assert.ok(helper.includes("cloudIntentKeys(owner)")&&end>start);
const sync=auth.slice(start,end)+"\nreturn {remote,changedKeys};\n}";

async function run({dirty="",scope=true}={}){
  const queued=new Map(),running=new Map(),queues=new Map(),failed=new Map(),pending={},intents=new Set();
  const key="tasks",owner="chef";
  if(dirty==="queued")queued.set(key,{});
  if(dirty==="running")running.set(key,{});
  if(dirty==="queue")queues.set(key,{});
  if(dirty==="failed")failed.set(key,{});
  if(dirty==="pending")pending[key]={userId:owner};
  if(dirty==="intent")intents.add(key);
  const requests=[],cacheScope=JSON.stringify([owner,"admin",null,[]]);
  const storage={capsule__stateCacheScope:scope?cacheScope:"other",capsule__stateUpdatedAt:'{"tasks":"v1"}',capsule_tasks:'["local"]'};
  const client={from(table){return {select(){return this},neq(){return Promise.resolve({data:[{state_key:key,updated_at:"v1"}]})},
    in(_,keys){requests.push(...keys);return Promise.resolve({data:[{state_key:key,payload:["server"],updated_at:"v1"}]})}}}};
  const context={currentUser:{id:owner},currentProfile:{role:"admin"},appliedRoleAccess:[],client,
    localStorage:{getItem:k=>storage[k]??null},removedOriginal:{call(){}},setSync(){},
    window:{CrmRequestTools:{retryRead:fn=>fn()},crmGetLocalState:()=>({})},
    cloudSaveQueued:queued,cloudSaveRunning:running,queues,failedCloudSaves:failed,
    readPendingCloudWrites:()=>pending,cloudIntentKeys:()=>intents};
  vm.runInNewContext(helper+sync+"\nthis.runSync=syncState;",context);
  const result=await context.runSync();return {value:JSON.stringify(result.remote.get(key)),requests};
}
test("Un cache propre peut réutiliser la version serveur",async()=>{
  assert.deepEqual(await run(),{value:'["local"]',requests:[]});
});
test("Chaque forme de saisie en attente force une lecture serveur",async()=>{
  for(const dirty of ["queued","running","queue","failed","pending","intent"])
    assert.deepEqual(await run({dirty}),{value:'["server"]',requests:["tasks"]},dirty);
});
test("Un autre compte ne réutilise pas le cache",async()=>{
  assert.deepEqual(await run({scope:false}),{value:'["server"]',requests:["tasks"]});
});

test("Une lecture de tâches tardive ne rétablit ni une ancienne session ni une ancienne version",async()=>{
  const start=auth.indexOf("  let scheduleRefreshGeneration="),end=auth.indexOf("  window.addEventListener(\"cc:local-drafts-cleared\"",start);
  const source=auth.slice(start,end);assert.ok(end>start);
  for(const change of ["epoch","role","ready","version","unchanged"]){
    let resolve,applied=0;
    const response=new Promise(r=>resolve=r),context={window:{},currentUser:{id:"u"},currentProfile:{role:"chef_plateau"},
      cloudReady:true,cloudSessionEpoch:1,localWriteVersion:1,cloudKeyHasLocalWork:()=>false,
      liveStateVersions:new Map([["tasks","2026-12-24T12:00:00Z"]]),cloudBase:new Map(),
      applyRemotePayloadToMemory:()=>applied++,renderRemoteStateChanges(){},
      client:{from:()=>({select(){return this},eq(){return this},maybeSingle:()=>response})}};
    vm.runInNewContext(source,context);
    const pending=context.window.crmRefreshScheduleTasks();
    if(change==="epoch")context.cloudSessionEpoch++;
    if(change==="role")context.currentProfile.role="rh";
    if(change==="ready")context.cloudReady=false;
    resolve({data:{payload:[],updated_at:change==="version"?"2026-12-24T11:00:00Z":"2026-12-24T12:00:00Z"}});
    assert.equal(await pending,change==="unchanged",change);assert.equal(applied,change==="unchanged"?1:0,change);
  }
});

test("Une lecture lancée avant la clôture ne rouvre pas la tâche confirmée",async()=>{
  const a=auth.indexOf("  window.crmApplyDailyCompletion ="),b=auth.indexOf("  function renderRemoteStateChanges(",a);
  const c=auth.indexOf("  let scheduleRefreshGeneration="),d=auth.indexOf("  window.addEventListener(\"cc:local-drafts-cleared\"",c);
  let resolve,applied=0;const response=new Promise(r=>resolve=r);
  const id="auto:listen:101:2026-12-24:1",state={tasks:[{id,status:"À faire"}],qualityHistory:[],taskHistory:[]};
  const context={window:{crmGetLocalState:()=>state,dispatchEvent(){}},currentUser:{id:"u"},currentProfile:{role:"chef_plateau"},
    cloudReady:true,cloudSessionEpoch:1,localWriteVersion:1,cloudKeyHasLocalWork:()=>false,cloudBase:new Map(),liveStateVersions:new Map(),
    storedOriginal:{call(){}},localStorage:{},recordCloudConflict:()=>true,CustomEvent:class{},renderRemoteStateChanges(){},
    applyRemotePayloadToMemory:()=>applied++,client:{from:()=>({select(){return this},eq(){return this},maybeSingle:()=>response})}};
  vm.runInNewContext(auth.slice(a,b)+auth.slice(c,d),context);
  const pending=context.window.crmRefreshScheduleTasks();
  assert.equal(context.window.crmApplyDailyCompletion({record:{id:"r",qualityTaskId:id},task:{id,status:"Terminée"}},"u","chef_plateau"),true);
  resolve({data:{payload:[{id,status:"À faire"}],updated_at:"v1"}});
  assert.equal(await pending,false);assert.equal(applied,0);assert.equal(state.tasks[0].status,"Terminée");
});
