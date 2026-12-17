import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {webcrypto} from "node:crypto";
const read=p=>readFileSync(new URL("../src/"+p,import.meta.url),"utf8");
const quality=read("quality-training.js"),tasks=read("task-manager.js");
const part=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i);assert.ok(i>=0&&j>i);return s.slice(i,j)};
test("document identifier is stable and distinct",async()=>{
  const source=part(quality,"  async function documentTrainingId(","  async function openDocumentTraining(");
  const f=vm.runInNewContext(source+";documentTrainingId",{crypto:webcrypto,TextEncoder});
  const a=await f("formation/a.pdf");
  assert.match(a,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(a,await f("formation/a.pdf"));
  assert.notEqual(a,await f("formation/b.pdf"));
});
test("reuse cancels preparation and keeps delivery; multiple choices stay unselected",async()=>{
  const rows=[
    {id:"a",quest_id:"q",metadata:{phase:"create",taxonomy_key:"one"}},
    {id:"b",quest_id:"q",metadata:{phase:"deliver",taxonomy_key:"one"}},
    {id:"c",quest_id:"r",metadata:{phase:"deliver",taxonomy_key:"two"}},
    {id:"d",quest_id:"s",metadata:{phase:"create",taxonomy_key:"other"}}
  ];
  const library=[{id:"x",taxonomy_keys:["one","two"]},{id:"y",taxonomy_keys:["two"]}];
  const updates=[],links=[],window={};
  const supabase=()=>({from:name=>name==="crm_training_library"
    ? {select:async()=>({data:library})}
    : {select:()=>({like:()=>({in:async()=>({data:rows})})})}});
  const source=part(tasks,"  window.ccReconcileQualityTrainingTasks=","  async function openQualityTrainingTask");
  vm.runInNewContext(source,{window,supabase,updateTask:async(t,p)=>updates.push([t.id,p]),linkExistingTraining:async(q,id)=>links.push([q,id])});
  await window.ccReconcileQualityTrainingTasks(["one","two"]);
  assert.equal(updates.length,3);
  assert.equal(updates[0][1].status,"cancelled");
  assert.equal(updates[1][1].metadata.selected_library_id,"x");
  assert.equal(updates[2][1].metadata.selected_library_id,null);
  assert.equal(JSON.stringify(links),JSON.stringify([["q","x"],["q","x"]]));
});
