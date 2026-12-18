import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {changedBrokerlinkRows,flatRowFingerprint,frameFlatRow} from "../supabase/functions/_shared/brokerlink-fingerprints.mjs";
const require=createRequire(import.meta.url);
const delta=require("../src/state-delta.js"),status=require("../src/employee-status.js");
test("delta sends only changes and preserves explicit deletions",()=>{
  const before=[{id:1,value:"a"},{id:2,value:"b"},{id:3,value:"c"}];
  const after=[{id:1,value:"z"},{id:3,value:"c"},{id:4,value:"d"}];
  assert.deepEqual(delta.build("tasks",before,after),{
    p_base:[before[0],before[1]],p_next:[after[0],after[2]],empty:false
  });
  assert.equal(delta.build("tasks",before,[before[1],before[0]]),null);
  assert.equal(delta.build("tasks",[],[{id:1},{id:1}]),null);
  assert.equal(delta.build("employees",before,after),null);
  assert.deepEqual(delta.build("onboardingHistory",{a:1,b:2},{b:2,c:3}),{
    p_base:{a:1},p_next:{c:3},empty:false
  });
});
test("fingerprints skip identical rows and send changes and unknowns",async()=>{
  const row={email:"a@example.test",date:"2026-12-17",name:"Élodie",count:3,flag:true,missing:null};
  const hash=await flatRowFingerprint(row);
  const stored=[{email:row.email,date:row.date,hash}];
  assert.deepEqual(await changedBrokerlinkRows([row],stored),[]);
  const changed={...row,count:4};
  assert.deepEqual(await changedBrokerlinkRows([changed],stored),[changed]);
  assert.deepEqual(await changedBrokerlinkRows([row],null),[row]);
  assert.deepEqual(await changedBrokerlinkRows([row],[...stored,...stored]),[row]);
  assert.equal(frameFlatRow({...row,nested:{a:1}}),null);
});
test("autonomy requires explicit status; conflicting history is flagged",()=>{
  assert.equal(status.progress("Autonome",{}),5);
  assert.equal(status.progress("Débutant",{0:"completed",1:"completed",2:"completed",3:"completed",4:"completed"}),4);
  const confirmed=[["2026-12-17","Autonomie validée par le responsable","Statut passé à Autonome"]];
  assert.equal(status.needsReview({status:"Débutant"},confirmed),true);
  assert.equal(status.needsReview({status:"Débutant"},[["2026-12-18","Statut passé à Débutant",""],...confirmed]),false);
  assert.equal(status.needsReview({status:"Débutant"},[]),false);
});
