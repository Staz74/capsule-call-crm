const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const source=fs.readFileSync(require("node:path").join(__dirname,"../src/auth.js"),"utf8");
const start=source.indexOf("  // Une réponse d’arrivée"),end=source.indexOf("  window.crmEmployeeArchiveTransition",start);
assert.ok(start>=0&&end>start);
const code=source.slice(start,end);
function fixture(){
 const state={employees:[],candidates:[{id:1}],onboardingHistory:{}},applied=[],timers=[],queued=new Map(),running=new Map(),queues=new Map(),pending={};
 let resolve;const response=new Promise(r=>resolve=r);
 const ctx={currentUser:{id:"a"},currentProfile:{role:"admin"},cloudReady:true,cloudSaveQueued:queued,cloudSaveRunning:running,queues,
  cloudBase:new Map(),liveStateVersions:new Map(),readPendingCloudWrites:()=>pending,
  applyRemotePayloadToMemory:(k,v)=>{state[k]=v;applied.push(k)},renderRemoteStateChanges:()=>{},setSync:()=>{},
  client:{rpc:async name=>name==="crm_candidate_arrival_allowed"?{data:true}:response,
   from:()=>({select:()=>({in:async()=>({data:Object.entries({employees:[{id:2}],candidates:[{id:1,convertedEmployeeId:2}],onboardingHistory:{2:[]}}).map(([state_key,payload])=>({state_key,payload,updated_at:"v2"}))})})})},
  window:{crmGetLocalState:()=>state,crmFlushState:async()=>true,setTimeout:fn=>timers.push(fn)},console};
 vm.createContext(ctx);vm.runInContext(code,ctx);
 return {ctx,state,applied,timers,queued,pending,resolve:()=>resolve({data:{employees:[{id:2}],candidates:[{id:1,convertedEmployeeId:2}],onboardingHistory:{2:[]}}})};
}
const turn=()=>new Promise(r=>setImmediate(r));
test("arrivée différée : une édition locale reste intacte et l’actualisation est différée",async()=>{
 const f=fixture(),p=f.ctx.window.crmConfirmCandidateArrival(1);await turn();
 f.state.candidates[0].note="brouillon";f.queued.set("candidates",{});f.resolve();
 const result=await p;assert.equal(result.committed,true);assert.equal(result.refreshPending,true);
 assert.equal(f.state.candidates[0].note,"brouillon");assert.equal(f.applied.length,0);
 f.timers.shift()();await turn();assert.equal(f.applied.length,0);
});
test("arrivée différée : changement de session sans application au nouveau compte",async()=>{
 const f=fixture(),p=f.ctx.window.crmConfirmCandidateArrival(1);await turn();
 f.ctx.currentUser={id:"a"};f.resolve();const result=await p;
 assert.equal(result.sessionChanged,true);assert.equal(f.applied.length,0);assert.equal(f.timers.length,0);
});
test("arrivée stable : application unique des trois états",async()=>{
 const f=fixture(),p=f.ctx.window.crmConfirmCandidateArrival(1);await turn();f.resolve();await p;
 assert.deepEqual(f.applied,["employees","candidates","onboardingHistory"]);
});
test("actualisation différée : attente et changement de compte ne remplacent rien",async()=>{
 const f=fixture(),p=f.ctx.window.crmConfirmCandidateArrival(1);await turn();
 f.pending.candidates={userId:"a"};f.resolve();await p;
 f.timers.shift()();await turn();assert.equal(f.applied.length,0);
 f.ctx.currentUser={id:"b"};f.timers.shift()();await turn();assert.equal(f.applied.length,0);
});
test("actualisation différée : édition pendant la lecture conservée puis reprise sûre",async()=>{
 const f=fixture(),p=f.ctx.window.crmConfirmCandidateArrival(1);await turn();
 f.pending.candidates={userId:"a"};f.resolve();await p;
 delete f.pending.candidates;
 let finish;const delayed=new Promise(r=>finish=r);
 const original=f.ctx.client.from;
 f.ctx.client.from=()=>({select:()=>({in:()=>delayed})});
 f.timers.shift()();await turn();f.state.candidates[0].note="édition tardive";
 finish({data:[{state_key:"employees",payload:[]},{state_key:"candidates",payload:[{id:1}]},{state_key:"onboardingHistory",payload:{}}]});
 await turn();assert.equal(f.applied.length,0);assert.equal(f.state.candidates[0].note,"édition tardive");
 f.ctx.client.from=original;f.timers.shift()();await turn();
 assert.deepEqual(f.applied,["employees","candidates","onboardingHistory"]);
});
