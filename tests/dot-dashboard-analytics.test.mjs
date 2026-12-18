import test from "node:test";
import assert from "node:assert/strict";
import { dashboardProjection, previousPeriod, compareDashboard } from "../supabase/functions/_shared/dashboard-analytics.mjs";
import { readFileSync } from "node:fs";

const now=Date.parse("2026-12-18T12:00:00Z");
const sync={row_type:"sync",covered_from:"2026-12-01",covered_to:"2026-12-18",
  last_success_at:"2026-12-18T11:50:00Z",unmapped_callers:0,unmapped_counselors:0,
  feedback_summary:{unknownSource:0}};
const caller={row_type:"caller",employee_id:"1",honored:8,signed:2,no_show:2,reports:1,feedback_summary:{qualityRefusalsExcluded:1}};
const counselor={row_type:"counselor",employee_id:"2",honored:4,signed:1,no_show:1,
  feedback_summary:{eligibleArgumented:3,eligibleSigned:1,incompleteFeedback:0}};
const employees=[{id:1,role:"Appointment setter LPP",occupation:"teleprospection",brokerlinkEmail:"private@example.test"},
  {id:2,role:"Conseiller LPP",occupation:"conseiller",brokerlinkEmail:"other@example.test"}];
const daily=[{source:"brokerlink-api",date:"2026-12-17",email:"private@example.test",rdv_pris:10,
  ouvertures_lpp:3,signatures_lca:2,appels_passes:30,appels_repondus:12}];
const appointments=[
  {id:"a",date:"2026-12-17",status:"effectue_non_signe",source:"interne",motif:"hors_cible",received:true,contact:"oui",argumentation:"oui",result:"non_signe"},
  {id:"b",date:"2026-12-17",status:"effectue_signe",source:"partenaire",motif:"prix",received:true,contact:"oui",argumentation:"oui",result:"signe"},
  {id:"c",date:"2026-12-17",status:"effectue_non_signe",source:"interne",received:false},
  {id:"rejected",date:"2026-12-17",status:"effectue_signe",source:"interne",motif:"hors_cible"}
];
const input={from:"2026-12-17",to:"2026-12-17",now,rows:[sync,caller],internalRows:[sync,counselor],
  employees,daily,dailyUpdatedAt:"2026-12-18T11:50:00Z",appointments,
  reviews:[{employeeId:1,date:"2026-12-17",status:"invalid",brokerlinkAppointmentId:"rejected"}],includeCounselors:true};

test("same-period dashboard counts, separate signature dates and eligible counselor rate",()=>{
  const result=dashboardProjection(input);
  assert.equal(result.metrics.booked.value,10);
  assert.equal(result.metrics.openingsLpp.value,3);
  assert.equal(result.metrics.signedAppointments.value,2);
  assert.equal(result.metrics.presence.value,80);
  assert.equal(result.metrics.signedPerHonored.value,25);
  assert.equal(result.metrics.counselorTransformation.numerator,1);
  assert.equal(result.metrics.counselorTransformation.denominator,3);
  assert.equal(result.metrics.signatureDate.available,false);
  assert.equal(result.metrics.validation.value,null);
  assert.equal(result.metrics.qualityReviewValidation.denominator,1);
  assert.equal(result.offTargetBySource.interne.rate.value,100);
  assert.equal(result.offTargetBySource.interne.known,1);
  assert.equal(result.offTargetBySource.partenaire.rate.value,0);
  assert.equal(result.counselors[0].employeeId,"2");
  assert.doesNotMatch(JSON.stringify(result),/private@example|other@example/);
});

test("missing, stale, unmapped and unmeasured data never become a zero result",()=>{
  const result=dashboardProjection({...input,rows:[{...sync,unmapped_callers:3},caller],
    internalRows:[{...sync,feedback_summary:{unknownSource:1}},counselor],dailyUpdatedAt:"2026-12-17T08:00:00Z",
    appointments:null});
  assert.equal(result.metrics.presence.value,null);
  assert.equal(result.metrics.booked.value,null);
  assert.equal(result.metrics.counselorTransformation.value,null);
  assert.equal(result.offTargetBySource.interne.rate.value,null);
  assert.equal(result.counselors[0].signed,null);
});

test("duplicate daily rows and missing employee days suppress daily totals",()=>{
  assert.equal(dashboardProjection({...input,daily:[...daily,...daily]}).metrics.booked.value,null);
  assert.equal(dashboardProjection({...input,employees:[...employees,{id:3,role:"Appointment setter LPP",brokerlinkEmail:"third@example.test"}]}).metrics.booked.value,null);
});

test("previous periods have equal inclusive day counts and comparisons preserve missing values",()=>{
  assert.deepEqual(previousPeriod("2026-03-01","2026-03-03"),{from:"2026-02-26",to:"2026-02-28"});
  const current=dashboardProjection(input), previous=dashboardProjection({...input,rows:[sync,{...caller,honored:4,no_show:6}]});
  assert.equal(compareDashboard(current,previous).presence.change,40);
  assert.equal(compareDashboard(current,previous).validation.change,null);
});

test("reader opt-in and server scope checks protect the new projection",()=>{
  const api=readFileSync(new URL("../supabase/functions/dot-api/index.ts",import.meta.url),"utf8");
  const reader=readFileSync(new URL("../src/dot-reader.js",import.meta.url),"utf8");
  assert.match(api,/access\?\.role_at_grant!=="admin"/);
  assert.match(api,/topicAllowed\("performance",access\?\.topics\)/);
  assert.match(api,/crm_dot_question_context/);
  assert.match(reader,/message\.authorRole === "admin"/);
});
