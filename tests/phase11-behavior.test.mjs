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

test("retained candidate handoff creates one onboarding record",()=>{
  const candidate={id:"candidate-fixture-1",status:"retained",first_name:"Test",last_name:"Candidate",job_title:"Téléprospecteur"};
  const first=handoff.prepare(candidate,[],Date.parse("2026-12-14T12:00:00Z"));
  assert.equal(first.created,true);
  assert.equal(first.candidates.length,1);
  assert.equal(first.candidate.sourceCandidateId,candidate.id);
  assert.equal(first.candidate.status,"En attente");
});

test("handoff retry after state save reuses the same onboarding row and id",()=>{
  const candidate={id:"candidate-fixture-2",status:"retained",first_name:"Test",last_name:"Retry"};
  const now=Date.parse("2026-12-14T12:00:00Z");
  const first=handoff.prepare(candidate,[],now);
  const retry=handoff.prepare(candidate,first.candidates,now+5000);
  assert.equal(retry.created,false);
  assert.equal(retry.legacyId,first.legacyId);
  assert.equal(retry.candidates.length,1);
});

test("handoff links an existing onboarding row without duplicating it",()=>{
  const candidate={id:"candidate-fixture-3",status:"retained",legacy_candidate_id:42};
  const existing=[{id:42,sourceCandidateId:candidate.id,name:"Fixture"}];
  const result=handoff.prepare(candidate,existing,Date.parse("2026-12-14T12:00:00Z"));
  assert.equal(result.created,false);
  assert.equal(result.legacyId,42);
  assert.equal(result.candidates.length,1);
  assert.equal(result.candidate,existing[0]);
});
