import test from "node:test";
import assert from "node:assert/strict";
import {reviewCounts,canFinishAppointmentReview} from "../src/appointment-reviews.js";

test("missing recordings are accounted for without a rejection",()=>{
  const rows=[{status:"valid"},{status:"unavailable"},{status:"invalid"}];
  assert.deepEqual(reviewCounts(rows),{total:3,valid:1,invalid:1,unavailable:1,pending:0});
  assert.equal(canFinishAppointmentReview(rows),true);
  assert.equal(canFinishAppointmentReview([...rows,{status:"pending"}]),false);
  assert.equal(canFinishAppointmentReview([]),false);
  assert.equal(canFinishAppointmentReview([{status:"unknown"}]),false);
});
