import test from "node:test";
import assert from "node:assert/strict";
import {normalizeAppointment,validDate,collectAppointments} from "../supabase/functions/_shared/brokerlink-appointments.mjs";
import {analyzeAppointments,filterAppointments,feedbackOf} from "../src/brokerlink-analytics.mjs";

const coded=value=>({value,label:"Libellé ignoré"});
const fixture={id:"fixture-1",email:"CALLER@example.test",conseiller_email:"advisor@example.test",
  conseiller:"Conseiller fictif",client:"Nom client à ne pas stocker",
  pris_le:"2026-11-03T09:00:00+01:00",date_rdv:"2026-12-03",heure:"14:30",
  campagne:"LPP",type:"visio",statut:coded("effectue_non_signe"),
  feedback:{contact:coded("oui"),argumentation:coded("oui"),resultat:coded("non_signe"),
    raison_non_signe:coded("impossible"),motif:coded("hors_cible"),
    impossible_precision:coded("ai"),source:"partenaire",submitted_at:"2026-12-04T09:00:00+01:00",
    deplace_date:null,delai_date:"2026-12-07",delai_heure:"10:00"}};
const ids=new Map([["caller@example.test","1"],["advisor@example.test","2"]]);
test("pagination reconciles both date cohorts and moved appointments without duplicates",async()=>{
  const calls=[],pauses=[];
  const result=await collectAppointments({from:"2026-11-01",to:"2026-12-31",employeeIdByEmail:ids,
    pause:async n=>pauses.push(n),fetchPage:async(type,page)=>{calls.push([type,page]);
      const rows=type==="rdv"?(page===1?[fixture]:[{...fixture,id:"second"}]):[fixture];
      return {data:rows,meta:{page,last_page:type==="rdv"?2:1,total:type==="rdv"?2:1}};}});
  assert.equal(result.collected.size,2);assert.equal(result.sourceRows,3);
  assert.deepEqual(calls,[["rdv",1],["rdv",2],["prise",1]]);assert.ok(pauses.every(n=>n>=1500));
});
test("incomplete, duplicate and out-of-range API pages fail before storage",async()=>{
  for(const data of [[fixture,fixture],[{...fixture,date_rdv:"2027-01-01"}]])
    await assert.rejects(()=>collectAppointments({from:"2026-11-01",to:"2026-12-31",employeeIdByEmail:ids,
      pause:async()=>{},fetchPage:async()=>({data,meta:{page:1,last_page:1,total:data.length}})}));
  await assert.rejects(()=>collectAppointments({from:"2026-11-01",to:"2026-12-31",employeeIdByEmail:ids,
    pause:async()=>{},fetchPage:async()=>({data:[fixture],meta:{page:1,last_page:1,total:2}})}));
});
test("normalizes documented fields without storing client identity",()=>{
  const row=normalizeAppointment(fixture,ids);
  assert.equal(row.caller_employee_id,"1");assert.equal(row.counselor_employee_id,"2");
  assert.equal(row.booked_date,"2026-11-03");assert.equal(row.appointment_date,"2026-12-03");
  assert.equal(row.feedback_details.impossible_precision,"ai");assert.equal(row.feedback_details.source,"partenaire");
  assert.equal(row.feedback_submitted_at,"2026-12-04T08:00:00.000Z");
  assert.equal(JSON.stringify(row).includes(fixture.client),false);
});
test("missing feedback, unknown campaigns and partner identities remain unknown",()=>{
  const row=normalizeAppointment({...fixture,feedback:null,conseiller_email:null,campagne:null},ids);
  assert.equal(row.feedback_received,false);assert.equal(row.feedback_details,null);
  assert.equal(row.counselor_employee_id,null);assert.equal(row.campaign,null);
  assert.equal(validDate("2026-02-30"),null);
  assert.throws(()=>normalizeAppointment({...fixture,date_rdv:"2026-02-30"},ids));
});
test("invalid codes and timestamps cannot become data",()=>{
  const row=normalizeAppointment({...fixture,statut:coded("unexpected"),feedback:{motif:coded("<script>"),submitted_at:"invalid"}},ids);
  assert.equal(row.status_value,null);assert.equal(row.feedback_details.motif,null);
  assert.equal(row.feedback_submitted_at,null);
});
test("rates use compatible denominators and exclude out-of-target cases",()=>{
  const excluded=normalizeAppointment(fixture,ids);
  const signed=normalizeAppointment({...fixture,id:"fixture-2",statut:coded("effectue_signe"),
    feedback:{contact:coded("oui"),argumentation:coded("oui"),resultat:coded("signe"),source:"interne"}},ids);
  const a=analyzeAppointments([excluded,signed,{status_value:"lapin",feedback_received:false},
    {status_value:"pending",feedback_received:false},{status_value:"annule",feedback_received:false}]);
  assert.equal(a.count.honored,2);assert.equal(a.count.noShow,1);
  assert.equal(a.rates.presence,200/3);assert.equal(a.count.eligible,1);
  assert.equal(a.rates.transformation,100);assert.equal(a.count.signed,1);
  assert.equal(analyzeAppointments([]).rates.presence,null);
});
test("legacy data is not reported as missing feedback or complete coverage",()=>{
  const old={status_value:"pending",feedback_contact:"oui"};
  assert.equal(feedbackOf(old).contact,"oui");
  assert.equal(analyzeAppointments([old]).rates.coverage,null);
  assert.equal(filterAppointments([old],{feedback:"no"}).length,0);
  assert.equal(filterAppointments([old],{feedback:"unknown"}).length,1);
});
test("quality refusals do not contribute to operational rates",()=>{
  const a=analyzeAppointments([{status_value:"lapin",quality_refused:true,feedback_received:false},
    {status_value:"effectue_signe",feedback_received:true,feedback_details:{contact:"oui",argumentation:"oui"}}]);
  assert.equal(a.count.total,2);assert.equal(a.count.qualityRefused,1);
  assert.equal(a.count.noShow,0);assert.equal(a.rates.presence,100);
});
test("combined filters use stable IDs and structured codes",()=>{
  const row=normalizeAppointment(fixture,ids);
  assert.equal(filterAppointments([row],{caller_employee_id:"1",motif:"hors_cible",source:"partenaire"}).length,1);
  assert.equal(filterAppointments([row],{caller_employee_id:"2",motif:"hors_cible"}).length,0);
});
