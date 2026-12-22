const test=require("node:test");
const assert=require("node:assert/strict");
globalThis.ccOccupationalTrack=require("../src/occupational-track.js");
const {prepare,transfer}=require("../src/recruitment-handoff.js");
const candidate={id:"source-1",status:"retained",first_name:"Test",last_name:"Recette"};

test("reprise après échec du lien sans seconde fiche",async()=>{
  let rows=[];
  await assert.rejects(()=>transfer({candidate,legacyCandidates:rows,now:100,
    persistCandidates:async next=>{rows=next;},saveLink:async()=>{throw Error("réseau");}}));
  let linked;
  await transfer({candidate,legacyCandidates:rows,now:101,persistCandidates:async()=>assert.fail("doublon"),saveLink:async id=>{linked=id;}});
  assert.equal(rows.length,1);assert.equal(linked,rows[0].id);
});
test("lien existant conservé, conflits et archives protégés",()=>{
  const p=prepare({...candidate,legacy_candidate_id:12},[{id:12,name:"Existant"}],100);
  assert.equal(p.legacyId,12);assert.equal(p.candidates.length,1);assert.equal(p.candidate.sourceCandidateId,candidate.id);
  assert.throws(()=>prepare({...candidate,legacy_candidate_id:12},[{id:12,sourceCandidateId:"autre"}],100));
  assert.throws(()=>prepare(candidate,[],100,[{id:12,sourceCandidateId:candidate.id}]));
  assert.throws(()=>prepare({...candidate,legacy_candidate_id:12},[],100));
  assert.equal(prepare(candidate,[],100,[{id:500}]).legacyId,501);
});

test("métier divergent conservé pour arbitrage",()=>{
 assert.throws(()=>prepare({...candidate,occupation:"teleprospection",legacy_candidate_id:12},[{id:12,occupation:"conseiller"}]),/métier/);
});
