import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

const auth=await readFile(new URL("../src/auth.js",import.meta.url),"utf8");
const watch=await readFile(new URL("../src/crm-release-watch.js",import.meta.url),"utf8");
const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
function section(source,a,b){
  const start=source.indexOf(a),end=source.indexOf(b,start);
  assert.ok(start>=0&&end>start,a);return source.slice(start,end);
}
const normal=section(auth,"  function normalizeTaskList(","  // Use the same representation");
const taskSync=section(auth,'    if (Array.isArray(remote.get("tasks")))','    const crmEmployees =');

test("replay protects cancelled task identity, status and reason",()=>{
  const helper=section(auth,"  function wouldReopenCancelledTasks(","  async function replayPendingCloudWrites(");
  const ctx={};vm.createContext(ctx);vm.runInContext(helper,ctx);
  const task={id:"t",employeeId:1,status:"Annulée",cancelled_reason:"Décision administrative"};
  const check=next=>vm.runInContext("wouldReopenCancelledTasks",ctx)([task],next);
  assert.equal(check([{...task}]),false);
  for(const next of [[],[{...task,status:"À faire"}],[{...task,status:"Terminée"}],
    [{...task,employeeId:2}],[{...task,cancelled_reason:""}],null])assert.equal(check(next),true);
});

test("fresh login never removes historical or cancelled tasks or sends a merge",async()=>{
  const tasks=[
    ...Array.from({length:3},(_,id)=>({id:"old-"+id,status:"Terminée",completedOn:"2026-12-22",completionSourceKind:"record"})),
    ...Array.from({length:10},(_,id)=>({id:"cancel-"+id,status:"Annulée",cancelled_reason:"Décision administrative"})),
    {id:"today",status:"À faire"}
  ];
  let calls=0;
  const ctx={remote:new Map([["tasks",tasks]]),cloudBase:new Map(),currentProfile:{role:"chef_plateau"},
    taskBoardDate:()=>"2026-12-23",client:{rpc:async()=>{calls++;return {error:Error("guard")}}}};
  vm.createContext(ctx);
  await vm.runInContext("(async()=>{"+normal+taskSync+"})()",ctx);
  assert.equal(calls,0);
  assert.equal(ctx.remote.get("tasks"),tasks);
  assert.equal(ctx.cloudBase.size,0);
  assert.equal(tasks.length,14);
});

test("startup never prunes or generates tasks before cloud hydration",()=>{
  const startup=section(html,"function pruneCompletedTasks(){","function openQualityDetail(");
  let generated=0,ready=false;
  const ctx={window:{crmCloudIsReady:()=>ready,ccGenerateDailyRoleTasks:()=>generated++}};
  vm.createContext(ctx);vm.runInContext(startup,ctx);
  vm.runInContext("pruneCompletedTasks();ensureMandatoryTasks()",ctx);
  assert.equal(generated,0);ready=true;
  vm.runInContext("ensureMandatoryTasks()",ctx);assert.equal(generated,1);
});

test("initial reload accepts only fully journaled conflicts and never calls them synced",()=>{
  const helper=section(auth,"  window.crmCanReloadWithPreservedConflicts =","  window.crmFlushAllPending =");
  const values=new Map(),storage={get length(){return values.size},key:i=>[...values.keys()][i],getItem:k=>values.get(k)??null};
  const pending={tasks:{userId:"A",base:[1],payload:[2]}};
  const ctx={window:{},currentUser:{id:"A"},cloudReady:true,failedCloudSaves:new Map(),
    cloudSaveQueued:new Map(),cloudSaveRunning:new Map(),queues:new Map(),cloudIntentKeys:()=>new Set(),
    localStorage:storage,readPendingCloudWrites:()=>({tasks:{...pending.tasks,conflict:true}}),
    conflictPrefix:o=>"conflict:"+o+":",pendingAccountKey:o=>"pending:"+o,pendingWritesStorageKey:"legacy",
    sameCloudPayload:(a,b)=>JSON.stringify(a)===JSON.stringify(b)};
  vm.createContext(ctx);vm.runInContext(helper,ctx);
  const can=()=>ctx.window.crmCanReloadWithPreservedConflicts();
  values.set("pending:A",JSON.stringify(pending));
  assert.equal(can(),false);
  values.set("conflict:A:1",JSON.stringify({userId:"A",key:"tasks",base:[1],payload:[2]}));
  assert.equal(can(),true);
  ctx.cloudSaveRunning.set("tasks",1);assert.equal(can(),false);ctx.cloudSaveRunning.clear();
  values.set("pending:A",JSON.stringify({tasks:{...pending.tasks,payload:[3]}}));assert.equal(can(),false);
  values.set("pending:A",JSON.stringify(pending));ctx.currentUser={id:"B"};assert.equal(can(),false);
});

test("watcher reload preserves normal safeguards and only bypasses flush on initial hydration",async()=>{
  const code=section(watch,"  async function reload(initial=false)","  async function read()");
  let preserved=true,safe=true,flushes=0,reloads=0,callbacks=0;
  const ctx={window:{crmCanReloadWithPreservedConflicts:()=>preserved,crmFlushAllPending:async()=>{flushes++;return false}},
    safe:()=>safe,display:()=>{},reloading:false,remote:false,beforeRemote:null,latest:"",
    location:{reload:()=>reloads++}};
  vm.createContext(ctx);vm.runInContext(code,ctx);
  assert.equal(await ctx.window.crmRequestSafeReload("initial-hydration",()=>callbacks++),true);
  assert.equal(reloads,1);assert.equal(callbacks,1);assert.equal(flushes,0);
  assert.equal(await ctx.window.crmRequestSafeReload("remote-state"),false);
  assert.equal(flushes,1);safe=false;
  assert.equal(await ctx.window.crmRequestSafeReload("initial-hydration"),false);
  assert.equal(reloads,1);
});
