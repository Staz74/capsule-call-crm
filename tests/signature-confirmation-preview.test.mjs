import test from "node:test";
import assert from "node:assert/strict";
import {applyConfirmation,countConfirmations} from "../scripts/preview-signature-confirmations.mjs";

const empty=()=>({records:[],events:[],coverage:{from:"2026-12-01",to:"2026-12-31",complete:true}});
const confirmation={kind:"confirm",operationId:"op1",signatureKey:"signature1",receivedOn:"2026-12-19"};
test("confirmation reçue le 19, saisie le 20, rendez-vous le 17",()=>{
  const ledger=applyConfirmation(empty(),{...confirmation,appointmentOn:"2026-12-17",enteredOn:"2026-12-20"});
  assert.equal(countConfirmations(ledger,"2026-12-19","2026-12-19"),1);
  assert.equal(countConfirmations(ledger,"2026-12-17","2026-12-17"),0);
  assert.equal(countConfirmations(ledger,"2026-12-20","2026-12-20"),0);
});
test("rejeu, correction datée et historique sans double compte",()=>{
  const first=applyConfirmation(empty(),confirmation);
  assert.equal(applyConfirmation(first,confirmation),first);
  assert.throws(()=>applyConfirmation(first,{...confirmation,operationId:"op2"}));
  assert.throws(()=>applyConfirmation(first,{...confirmation,receivedOn:"2026-12-20"}));
  const correction={kind:"correct",operationId:"op3",signatureKey:"signature1",receivedOn:"2026-12-20",expectedVersion:1};
  const corrected=applyConfirmation(first,correction);
  assert.equal(applyConfirmation(corrected,correction),corrected);
  assert.equal(countConfirmations(corrected,"2026-12-19","2026-12-19"),0);
  assert.equal(countConfirmations(corrected,"2026-12-20","2026-12-20"),1);
  assert.equal(corrected.events.length,2);
  assert.throws(()=>applyConfirmation(corrected,{...correction,operationId:"op4"}));
});
test("date ou référence absente refusée sans reconstruction",()=>{
  for(const change of [{receivedOn:null},{receivedOn:"2026-02-30"},{signatureKey:""},{operationId:""}])
    assert.throws(()=>applyConfirmation(empty(),{...confirmation,...change}));
  assert.equal(countConfirmations({records:[],events:[]},"2026-12-19","2026-12-19"),null);
  assert.equal(countConfirmations(empty(),"2026-11-01","2026-12-19"),null);
});
