import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require=createRequire(import.meta.url);
const recurrence=require("../src/task-recurrence.js");
const handoff=require("../src/recruitment-handoff.js");

test("recurring task dates preserve due weekdays and omit the root date",()=>{
  const dates=recurrence.dateRangeFrom("2026-12-01","2026-12-14",{frequency:"weekly",weekdays:[1,3,5],includeStart:false});
  assert.deepEqual(dates,["2026-12-02","2026-12-04","2026-12-07","2026-12-09","2026-12-11","2026-12-14"]);
});

test("monthly recurrence clamps to the last day and handles leap years",()=>{
  assert.deepEqual(recurrence.dateRangeFrom("2026-01-31","2026-03-31",{frequency:"monthly",month_day:31,includeStart:false}),["2026-02-28","2026-03-31"]);
  assert.deepEqual(recurrence.dateRangeFrom("2028-01-31","2028-02-29",{frequency:"monthly",month_day:31,includeStart:false}),["2028-02-29"]);
});

test("replaying recurrence generation skips dates that already exist",()=>{
  const dates=["2026-12-07","2026-12-08","2026-12-09"];
  assert.deepEqual(recurrence.missingDates(dates,[{due_at:"2026-12-08"}]),["2026-12-07","2026-12-09"]);
  assert.deepEqual(recurrence.missingDates(dates,dates),[]);
});

test("retained candidate handoff persists onboarding before linking",async()=>{
  const candidate={id:"candidate-fixture-1",status:"retained",first_name:"Test",last_name:"Candidate",job_title:"Téléprospecteur"};
  const calls=[];
  const saved=await handoff.transfer({
    candidate,legacyCandidates:[],now:Date.parse("2026-12-14T12:00:00Z"),
    persistCandidates:async rows=>{calls.push("persist");assert.equal(rows.length,1)},
    saveLink:async id=>{calls.push("link");assert.ok(id>0)}
  });
  assert.equal(saved.created,true);
  assert.equal(saved.candidate.sourceCandidateId,candidate.id);
  assert.deepEqual(calls,["persist","link"]);
});

test("handoff retries after a link failure without duplicating the onboarding record",async()=>{
  const candidate={id:"candidate-fixture-2",status:"retained",first_name:"Test",last_name:"Retry"};
  const now=Date.parse("2026-12-14T12:00:00Z");
  let candidates=[],persistCount=0,linkCount=0;
  await assert.rejects(handoff.transfer({
    candidate,legacyCandidates:candidates,now,
    persistCandidates:async rows=>{persistCount++;candidates=rows},
    saveLink:async()=>{linkCount++;throw new Error("simulated network failure")}
  }),/simulated network failure/);
  const retry=await handoff.transfer({
    candidate,legacyCandidates:candidates,now:now+5000,
    persistCandidates:async rows=>{persistCount++;candidates=rows},
    saveLink:async id=>{linkCount++;assert.equal(id,candidates[0].id)}
  });
  assert.equal(retry.created,false);
  assert.equal(retry.candidates.length,1);
  assert.equal(persistCount,1);
  assert.equal(linkCount,2);
});

test("failed onboarding persistence never writes a dangling candidate link",async()=>{
  const candidate={id:"candidate-fixture-3",status:"retained",first_name:"Test",last_name:"Failure"};
  let linkCount=0;
  await assert.rejects(handoff.transfer({
    candidate,legacyCandidates:[],persistCandidates:async()=>{throw new Error("state flush failed")},
    saveLink:async()=>{linkCount++}
  }),/state flush failed/);
  assert.equal(linkCount,0);
});

test("handoff links an existing onboarding row without duplicating it",async()=>{
  const candidate={id:"candidate-fixture-4",status:"retained",legacy_candidate_id:42};
  const existing=[{id:42,sourceCandidateId:candidate.id,name:"Fixture"}];
  let persistCount=0,linkedId=0;
  const result=await handoff.transfer({
    candidate,legacyCandidates:existing,now:Date.parse("2026-12-14T12:00:00Z"),
    persistCandidates:async()=>{persistCount++},saveLink:async id=>{linkedId=id}
  });
  assert.equal(result.created,false);
  assert.equal(result.legacyId,42);
  assert.equal(result.candidates.length,1);
  assert.equal(result.candidate,existing[0]);
  assert.equal(persistCount,0);
  assert.equal(linkedId,42);
});

test("a non-retained candidate is not transferred",async()=>{
  let called=false;
  const result=await handoff.transfer({
    candidate:{id:"candidate-fixture-5",status:"interview"},legacyCandidates:[],
    persistCandidates:async()=>{},saveLink:async()=>{called=true}
  });
  assert.equal(result,null);
  assert.equal(called,false);
});
