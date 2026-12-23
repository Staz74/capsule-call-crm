import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";

const auth=await readFile(new URL("../src/auth.js",import.meta.url),"utf8");
const index=await readFile(new URL("../index.html",import.meta.url),"utf8");
function section(source,start,end){
 const a=source.indexOf(start),b=source.indexOf(end,a);
 assert.ok(a>=0&&b>a);return source.slice(a,b);
}
function fixture(){
 const raw=new Map(),sent=[];let failure="",cloud=true;
 class Storage{
  getItem(key){if(failure==="security")throw new DOMException("Denied","SecurityError");return raw.get(key)??null}
  setItem(key,value){if(failure)throw new DOMException("Storage unavailable",failure==="security"?"SecurityError":"QuotaExceededError");raw.set(key,String(value))}
  removeItem(key){raw.delete(key)}
 }
 const storage=new Storage(),win={dispatchEvent(){},crmCloudSave:async(k,v)=>{sent.push([k,JSON.stringify(v)]);return cloud}};
 const ctx={Storage,localStorage:storage,window:win,Event:class{},DOMException,JSON,Map,Set,
  currentProfile:{role:"chef_plateau"},dashboardZurichDate:()=>"2026-12-23",Error,console};
 vm.createContext(ctx);
 const code=section(auth,"  function normalizeEmployeeStatuses","  Storage.prototype.removeItem =")+
  "\nlet taskFormLocalWrites=null;\n"+section(index,"const get=(k,f)","let employees=get(")+
  section(index,"async function recoverTaskFormLocalWrites","window.ccAssociateDailyQualityRecord=")+
  "\nwindow.stage=(baseline)=>{taskFormLocalWrites=new Map();taskFormLocalWrites.baseline=baseline;return taskFormLocalWrites};"+
  "window.write=set;window.end=()=>{taskFormLocalWrites=null};window.recover=recoverTaskFormLocalWrites;";
 vm.runInContext(code,ctx);
 return {win,raw,sent,fail:v=>{failure=v},cloud:v=>{cloud=v}};
}
const old={id:1,title:"Coaching Camille",status:"Terminée",completedOn:"2026-12-20"};
const open={id:2,title:"Écoute Camille",status:"À faire"};
test("quota puis échec cloud : reprise canonique avec le vrai wrapper",async()=>{
 const f=fixture(),baseline={tasks:[old,open]};
 f.raw.set("capsule_tasks",JSON.stringify([old,open]));
 const writes=f.win.stage(baseline);
 f.fail("quota");f.win.write("tasks",[old,{...open,status:"Terminée",completedOn:"2026-12-23"}]);f.win.end();
 assert.equal(writes.size,1);f.fail("");f.cloud(false);
 await assert.rejects(f.win.recover({localWrites:writes}));
 const expected=JSON.stringify([old,{...open,status:"Terminée",completedOn:"2026-12-23"}]);
 assert.equal(f.raw.get("capsule_tasks"),expected);
 f.cloud(true);await f.win.recover({localWrites:writes});
 assert.equal(writes.size,0);assert.ok(f.sent.every(([,v])=>v===expected));
});
test("lecture et écriture interdites : reprise sur état initial vérifié",async()=>{
 const f=fixture();f.raw.set("capsule_tasks",JSON.stringify([old,open]));
 const writes=f.win.stage({tasks:[old,open]});
 f.fail("security");f.win.write("tasks",[old,{...open,status:"En cours"}]);f.win.end();
 assert.equal(writes.get("tasks").previous,undefined);
 f.fail("");await f.win.recover({localWrites:writes});
 assert.equal(writes.size,0);assert.equal(JSON.parse(f.raw.get("capsule_tasks"))[1].status,"En cours");
});
test("lecture initiale interdite et modification concurrente : aucune écriture",async()=>{
 const f=fixture();f.raw.set("capsule_tasks",JSON.stringify([open]));
 const writes=f.win.stage({tasks:[open]});
 f.fail("security");f.win.write("tasks",[{...open,status:"En cours"}]);f.win.end();f.fail("");
 const concurrent=JSON.stringify([{...open,title:"Autre saisie"}]);f.raw.set("capsule_tasks",concurrent);
 await assert.rejects(f.win.recover({localWrites:writes}),/autre saisie/);
 assert.equal(f.raw.get("capsule_tasks"),concurrent);assert.equal(writes.size,1);assert.equal(f.sent.length,0);
});
test("suppression concurrente après lecture initiale interdite : aucune recréation",async()=>{
 for(const baseline of [[open],[]]){
  const f=fixture();f.raw.set("capsule_tasks",JSON.stringify(baseline));
  const writes=f.win.stage({tasks:baseline});
  f.fail("security");f.win.write("tasks",[{...open,status:"En cours"}]);f.win.end();
  f.fail("");f.raw.delete("capsule_tasks");
  await assert.rejects(f.win.recover({localWrites:writes}),/autre saisie/);
  assert.equal(f.raw.has("capsule_tasks"),false);assert.equal(writes.size,1);assert.equal(f.sent.length,0);
 }
});
test("absence initiale effectivement constatée : reprise possible",async()=>{
 const f=fixture(),writes=f.win.stage({tasks:[]});
 f.fail("quota");f.win.write("tasks",[open]);f.win.end();
 assert.equal(writes.get("tasks").previous,null);
 f.fail("");await f.win.recover({localWrites:writes});
 assert.equal(writes.size,0);assert.equal(f.raw.get("capsule_tasks"),JSON.stringify([open]));
});
