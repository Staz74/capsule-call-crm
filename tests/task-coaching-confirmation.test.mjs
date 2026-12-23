import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
const src=await readFile(new URL("../src/task-manager.js",import.meta.url),"utf8");
function section(a,b){const x=src.indexOf(a),y=src.indexOf(b,x);assert.ok(x>=0&&y>x);return src.slice(x,y)}
const code=section("  async function confirmHistoryRecord(","  async function transmitQualityListen(")+
 section("  async function createCoachingFollowup(","  window.ccTransmitQualityListen=");
function fixture({flush=true,history=[{id:1,employee:"A"}],existing=null,readError=null}={}) {
 const calls=[];
 const api={from(table){
  calls.push(table);
  const q={select(){return q},eq(){return q},maybeSingle:async()=>table==="crm_state_secure"
    ?{data:{payload:history},error:readError}:{data:existing,error:null},
    insert(){calls.push("insert");return q},single:async()=>({data:{id:"task"},error:null})};return q;
 }};
 const context={window:{crmFlushState:async()=>{if(flush==="throw")throw Error("offline");return flush}},
   supabase:()=>api,profile:()=>({id:"actor"}),role:()=>"chef_plateau",fetchTasks:async()=>{},Error};
 vm.runInNewContext(code+";globalThis.run=createCoachingFollowup;",context);
 return {run:context.run,calls};
}
test("no task creation for unconfirmed or failed history",async()=>{
 for(const options of [{flush:false},{flush:"throw"},{history:[]},{history:[{id:1,employee:"autre"}]},{readError:Error("offline")}]){
  const f=fixture(options);await assert.rejects(f.run({id:1,employee:"A"},"2026-12-23"));assert.ok(!f.calls.includes("crm_manager_tasks"));
 }
});
test("confirmed history reuses existing task or creates once",async()=>{
 const existing=fixture({existing:{id:"existing"}});
 assert.equal(await existing.run({id:1,employee:"A"},"2026-12-23"),"existing");assert.ok(!existing.calls.includes("insert"));
 const fresh=fixture();assert.equal(await fresh.run({id:1,employee:"A"},"2026-12-23"),"task");
 assert.equal(fresh.calls.filter(x=>x==="insert").length,1);
});

test("JSONB key ordering does not reject the same saved evidence",async()=>{
 const f=fixture({history:[{id:1,evidence:{b:2,a:1}}]});
 assert.equal(await f.run({id:1,evidence:{a:1,b:2}},"2026-12-23"),"task");
});
