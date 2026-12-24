import {readFile} from "node:fs/promises";
import {runInNewContext} from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";

const auth=await readFile(new URL("../src/auth.js",import.meta.url),"utf8");
const start=auth.indexOf("  async function refreshAppStateIfStale(");
const end=auth.indexOf("  function setupModuleBrowserHistory(",start);
assert.ok(start>=0&&end>start);
const fn=auth.slice(start,end);

for(const role of ["admin","chef_plateau"])test("hydratation initiale avec clés de stockage seules : "+role,async()=>{
  const state={tasks:[],appPermissions:{}};
  const values={tasks:[{id:"t"}],appPermissions:{admin:["quality"]},trainingThemes:[{}],
    trainingObservationArchive:[],trainingObservationArchiveInitialized:true,appointmentReviewHistory:[]};
  const context={window:{crmGetLocalState:()=>state},currentProfile:{role},
    dataKeys:Object.keys(values),cloudKeyHasLocalWork:()=>false,localStorage:{getItem:k=>JSON.stringify(values[k.slice(8)])},
    sessionStorage:{removeItem(){}},applyRemotePayloadToMemory:(key,value)=>{
      assert.ok(Object.hasOwn(state,key),"clé absente des références : "+key);state[key]=value;
    }};
  const hydrate=runInNewContext(fn+";refreshAppStateIfStale",context);
  assert.equal(await hydrate(true),false);
  assert.equal(state.tasks[0].id,"t");
  assert.equal(Boolean(state.appPermissions.admin),role==="admin");
});
