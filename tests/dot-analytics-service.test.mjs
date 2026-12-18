import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {dotAnalyticsAccess} from "../supabase/functions/_shared/dot-policy.mjs";
import {dashboardProjection,selectDashboardScope,restrictDashboardPeriod,compareDashboard} from "../supabase/functions/_shared/dashboard-analytics.mjs";

const identity={auth_user_id:"service",enabled:true,revoked_at:null,scopes:["analytics.read"]};
test("lecture autonome réservée à l’identité authentifiée et au droit explicite",()=>{
  assert.deepEqual(dotAnalyticsAccess(identity,"service"),{quality:false,people:false});
  for(const [record,caller] of [[identity,"human"],[null,"service"],[{...identity,enabled:false},"service"],
    [{...identity,revoked_at:"2026-12-18"},"service"],[{...identity,scopes:["metrics.lpp.read"]},"service"]])
    assert.equal(dotAnalyticsAccess(record,caller),null);
  assert.deepEqual(dotAnalyticsAccess({...identity,scopes:["analytics.read","analytics.quality.read","analytics.people.read"]},"service"),
    {quality:true,people:true});
});
const state={employees:[
  {id:"1",occupation:"teleprospection",brokerlinkEmail:"hash1"},
  {id:"2",occupation:"conseiller",name:"Conseiller test"}],archived:[],
  daily:[{email:"hash1"},{email:"hash3"}],reviews:[{employeeId:"1"},{employeeId:"3"}]};
test("filtres individuels autorisés et croisement non pris en charge refusé",()=>{
  assert.throws(()=>selectDashboardScope(state,{callerId:"1"},{people:false}),/people_denied/);
  assert.throws(()=>selectDashboardScope(state,{callerId:"2"},{people:true}),/unknown_person/);
  assert.throws(()=>selectDashboardScope(state,{callerId:"1",counselorId:"2"},{people:true}),/intersection_unsupported/);
  for(const value of ["",42,"../secret",{}]) assert.throws(()=>selectDashboardScope(state,{callerId:value},{people:true}),/invalid_id/);
  const selected=selectDashboardScope(state,{callerId:"1"},{people:true});
  assert.equal(selected.state.employees.length,1);
  assert.equal(selected.state.daily.length,1);
  assert.equal(selected.state.reviews.length,1);
  assert.throws(()=>selectDashboardScope(state,{source:"partenaire"},{quality:false}),/quality_denied/);
  assert.throws(()=>selectDashboardScope(state,{source:"client"},{quality:true}),/invalid_source/);
  const partner=selectDashboardScope(state,{source:"partenaire"},{quality:true});
  assert.equal(partner.selection.source,"partenaire");
});
test("les indicateurs non attribuables ne deviennent pas des zéros ni des comparaisons",()=>{
  const result=dashboardProjection({from:"2026-12-17",to:"2026-12-17",employees:state.employees,
    includeCounselors:true,rows:[{row_type:"sync"}],
    internalRows:[{row_type:"counselor",employee_id:"2",feedback_summary:{eligibleArgumented:2,eligibleSigned:1}}]});
  const scoped=restrictDashboardPeriod(result,{counselorId:"2"});
  assert.equal(scoped.metrics.booked.value,null);
  assert.equal(scoped.counselors[0].employeeId,"2");
  assert.equal(compareDashboard(scoped,scoped).booked.available,false);
  const partner=restrictDashboardPeriod(result,{source:"partenaire"});
  assert.equal(partner.metrics.counselorTransformation.value,null);
  assert.deepEqual(Object.keys(partner.offTargetBySource),["partenaire"]);
});
test("l’accès autonome ne dépend pas d’un fil et ne modifie aucun droit",()=>{
  const api=readFileSync(new URL("../supabase/functions/dot-api/index.ts",import.meta.url),"utf8");
  const route=api.slice(api.indexOf('if (body.action === "dot-analytics")'),api.indexOf('if (body.action === "metrics-lpp")'));
  assert.match(route,/dotAnalyticsAccess\(identity,userId\)/);
  assert.doesNotMatch(route,/messageId|threadId|dotAccess\(/);
  assert.match(route,/dateRange\(body\)/);
  const migration=readFileSync(new URL("../supabase/migrations/20261218080859_dot_analytics_read.sql",import.meta.url),"utf8");
  assert.doesNotMatch(migration,/update\s+public\.crm_dot_identities|insert\s+into/i);
});
