import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import test from "node:test";

const url=process.env.POSTGREST_URL,secret=process.env.POSTGREST_JWT_SECRET;
if(!url||!secret||!["127.0.0.1","localhost"].includes(new URL(url).hostname))
  throw Error("Recette PostgREST locale uniquement.");
const b64=value=>Buffer.from(JSON.stringify(value)).toString("base64url");
function token(sub,role,activeRole=role){
  const body=b64({alg:"HS256",typ:"JWT"})+"."+b64({role:"authenticated",sub,app_metadata:{role:activeRole},exp:Math.floor(Date.now()/1000)+3600});
  return body+"."+createHmac("sha256",secret).update(body).digest("base64url");
}
const chef=token("11111111-1111-4111-8111-111111111111","chef_plateau");
const admin=token("22222222-2222-4222-8222-222222222222","admin");
async function request(path,{jwt=chef,method="GET",body}={}){
  const res=await fetch(url+path,{method,headers:{...(jwt?{Authorization:"Bearer "+jwt}:{}),
    ...(body!==undefined?{"Content-Type":"application/json"}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const text=await res.text();return {status:res.status,data:text?JSON.parse(text):null};
}
async function state(key){
  const r=await request("/crm_state?state_key=eq."+key+"&select=payload");
  assert.equal(r.status,200,JSON.stringify(r));return r.data[0].payload;
}
async function complete(task,record,complete=true,jwt=chef){
  return request("/rpc/crm_complete_daily_task_record",{method:"POST",jwt,body:{
    p_task_id:task.id,p_kind:task.id.startsWith("auto:listen:")?"quality":"coaching",p_record:record,p_complete:complete}});
}
function record(task,notes="Compte rendu"){
  const base={id:"draft:"+task.id,date:task.due,employee:task.employee,employeeId:task.employeeId};
  return task.id.startsWith("auto:listen:")
    ?{...base,qualityTaskId:task.id,listenType:"progression",category:"Qualification",score:85,evaluator:"Chef",notes,positives:"",corrections:"",followup:"",coach:"Effectué"}
    :{...base,coachingTaskId:task.id,coach:"Chef",category:"Qualification",objective:"Objectif",content:notes,result:"Acquis"};
}
test("daily completion: permissions, failure, retry, concurrency, legacy clients and late work",async()=>{
  const initial=await state("tasks");
  const listens=initial.filter(t=>t.id.startsWith("auto:listen:101:")&&t.due===initial.find(x=>x.id.startsWith("auto:listen:101:")).due)
    .sort((a,b)=>Number(a.id.split(":").at(-1))-Number(b.id.split(":").at(-1)));
  const coach=initial.find(t=>t.id.startsWith("auto:coach:101:"));
  assert.equal(listens.length,12);assert.ok(coach);
  for(const jwt of [
    token("33333333-3333-4333-8333-333333333333","rh"),
    token("44444444-4444-4444-8444-444444444444","chef_plateau"),
    token("11111111-1111-4111-8111-111111111111","chef_plateau","admin"),null
  ]){
    const r=await complete(listens[0],record(listens[0]),true,jwt);
    assert.ok([401,403,404].includes(r.status),JSON.stringify(r));
  }
  for(const task of listens.slice(0,4)){
    const r=await complete(task,record(task));assert.equal(r.status,200,JSON.stringify(r));
    assert.equal(r.data.task.status,"Terminée");assert.equal(r.data.history.taskId,task.id);
  }
  const failed=await complete(listens[4],record(listens[4],"__fail_journal__"));
  assert.equal(failed.status,503,JSON.stringify(failed));
  assert.equal((await state("qualityHistory")).filter(r=>r.qualityTaskId===listens[4].id).length,0);
  assert.equal((await state("taskHistory")).filter(r=>r.taskId===listens[4].id).length,0);
  for(const task of listens.slice(5,11)){
    const r=await complete(task,record(task));assert.equal(r.status,200,JSON.stringify(r));
  }
  // An existing observation can be linked and then completed without duplicating it.
  const existing={...record(listens[4]),id:"existing-observation"};
  delete existing.qualityTaskId;
  const sources=await state("qualityHistory");
  const patch=await request("/crm_state?state_key=eq.qualityHistory",{method:"PATCH",body:{payload:[existing,...sources]}});
  assert.equal(patch.status,204,JSON.stringify(patch));
  const linked=await complete(listens[4],existing,false);
  assert.equal(linked.status,200,JSON.stringify(linked));assert.equal(linked.data.task.status,"En cours");
  const done=await complete(listens[4],linked.data.record);
  assert.equal(done.status,200,JSON.stringify(done));
  const retry=await complete(listens[4],{...linked.data.record,observedAt:"different"});
  assert.equal(retry.status,200,JSON.stringify(retry));assert.equal(retry.data.record.id,"existing-observation");
  const contenders=await Promise.all(["A","B"].map(note=>complete(listens[11],record(listens[11],note))));
  assert.equal(contenders.filter(r=>r.status===200).length,1,JSON.stringify(contenders));
  const losing=contenders[0].status===200?"B":"A";
  const conflict=await complete(listens[11],record(listens[11],losing));
  assert.equal(conflict.status,409,JSON.stringify(conflict));
  const coaching=await complete(coach,record(coach));assert.equal(coaching.status,200,JSON.stringify(coaching));
  const coachingRetry=await complete(coach,record(coach));assert.equal(coachingRetry.status,200,JSON.stringify(coachingRetry));
  const [tasks,quality,history,coachingRows]=await Promise.all(["tasks","qualityHistory","taskHistory","coachingHistory"].map(state));
  for(const task of [...listens,coach]){
    assert.equal(tasks.find(t=>t.id===task.id).status,"Terminée");
    assert.equal(history.filter(h=>h.taskId===task.id).length,1);
    assert.equal((task.id.includes(":listen:")?quality:coachingRows).filter(r=>(r.qualityTaskId||r.coachingTaskId)===task.id).length,1);
  }
  // An older browser cannot replace a completed task, its proof, or its journal.
  for(const [key,old,changed] of [
    ["tasks",tasks.find(t=>t.id===listens[0].id),t=>({...t,status:"À faire"})],
    ["qualityHistory",quality.find(t=>t.qualityTaskId===listens[0].id),t=>({...t,notes:"ancien onglet"})],
    ["taskHistory",history.find(t=>t.taskId===listens[0].id),t=>({...t,summary:"ancien onglet"})]
  ]){
    const r=await request("/rpc/crm_merge_state",{method:"POST",jwt:admin,body:{p_state_key:key,p_base:[old],p_next:[changed(old)]}});
    assert.equal(r.status,409,JSON.stringify([key,r]));
  }
});
