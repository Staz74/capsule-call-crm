import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
const src=await readFile(new URL("../src/auth.js",import.meta.url),"utf8");
function section(a,b){const x=src.indexOf(a),y=src.indexOf(b,x);assert.ok(x>=0&&y>x);return src.slice(x,y)}
const code=section("  const pendingWritesStorageKey","  function clearPendingCloudWrite")+
 section("  const failedCloudSaves","  function flushCloudSave")+
 section("  window.crmCloudSave =","    window.crmCloudDelete =")+
 section("  window.crmFlushAllPending =","  const kpiCacheScopeStorageKey");
function fixture(){
 const values=new Map(),sent=[];let fail="";
 const storage={get length(){return values.size},key:i=>[...values.keys()][i],getItem:k=>values.get(k)??null};
 const ctx={window:{},localStorage:storage,crypto:globalThis.crypto,Date,Map,Set,Promise,JSON,console,
  storedOriginal:function(k,v){if(fail&&k.includes(fail))throw Error("storage");values.set(k,v)},
  removedOriginal:function(k){values.delete(k)},currentUser:{id:"A"},currentProfile:{role:"chef_plateau"},
  pendingSessionUserId:null,isCloudStateKey:()=>true,cloudBase:new Map(),queues:new Map(),
  setSync:()=>{},scheduleCloudSaveFlush:()=>{},clearPendingCloudWrite:()=>{},clearCloudIntents:()=>{},
  flushCloudSave:async key=>{const q=ctx.q.get(key);if(!q)return true;
    ctx.block(key,q.userId,q.intentIds,q.base,q.payload);sent.push(q.payload);ctx.q.delete(key);
    ctx.base.set(key,q.payload);ctx.clearIntents(q.intentIds,q.userId);
    const w=ctx.read()[key];if(w){const all=ctx.read();delete all[key];ctx.persist(all)}return true}};
 vm.createContext(ctx);
 vm.runInContext(code+";globalThis.q=cloudSaveQueued;globalThis.base=cloudBase;globalThis.read=readPendingCloudWrites;globalThis.persist=persistPendingCloudWrites;globalThis.clearIntents=clearCloudIntents;globalThis.block=blockCompetingCloudIntents;globalThis.intent=preserveCloudIntent;",ctx);
 return {ctx,values,sent,fail:s=>{fail=s}};
}
test("échec avant la file puis reprise exacte, sans doublon",async()=>{
 for(const failure of ["pendingCloudWrites","cloudIntent"]){
  const f=fixture();f.fail(failure);
  assert.equal(await f.ctx.window.crmCloudSave("qualityHistory",[{id:1}]),false);
  assert.equal(await f.ctx.window.crmFlushAllPending(),false);
  assert.equal(await f.ctx.window.crmFlushState("qualityHistory"),false);
  f.fail("");assert.equal(await f.ctx.window.crmFlushState("qualityHistory"),true);
  assert.equal(f.sent.length,1);assert.equal(JSON.stringify(f.sent[0]),'[{"id":1}]');
  assert.equal(f.values.size,1); // file vide persistée
 }
});
test("suppression en attente et intention d’un autre onglet ne sont jamais envoyées comme save null",async()=>{
 const f=fixture();
 f.ctx.persist({tasks:{userId:"A",base:[1],payload:null,deleted:true}});
 assert.equal(await f.ctx.window.crmFlushState("tasks"),false);
 assert.equal(await f.ctx.window.crmFlushAllPending(),false);
 assert.equal(f.sent.length,0);
 const g=fixture();g.ctx.intent("qualityHistory",null,[{id:1}],"A");
 assert.equal(await g.ctx.window.crmFlushAllPending(),false);
 assert.equal(await g.ctx.window.crmCloudSave("qualityHistory",[{id:1}]),false);
 assert.equal(await g.ctx.window.crmFlushAllPending(),false);
 assert.equal(g.sent.length,0);
});
test("une intention divergente reste protégée",async()=>{
 const f=fixture();f.fail("pendingCloudWrites");
 await f.ctx.window.crmCloudSave("taskHistory",[{id:1}]);f.fail("");
 assert.equal(await f.ctx.window.crmCloudSave("taskHistory",[{id:2}]),false);
 assert.equal(await f.ctx.window.crmFlushState("taskHistory"),false);
 assert.equal([...f.values.keys()].filter(k=>k.includes("cloudConflict")).length,2);
 assert.equal(f.sent.length,0);
});

