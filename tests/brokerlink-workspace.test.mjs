import test from "node:test";
import assert from "node:assert/strict";
import {appointmentMetrics,selectMetricRows,crossAppointments,compareAppointmentMetrics,dotAppointmentProjection,filterAppointments,counselorKey} from "../src/brokerlink-analytics.mjs";
const clock={day:"2026-12-16",time:"12:00"};
const row=(id,status,feedback={},extra={})=>({brokerlink_appointment_id:id,appointment_date:"2026-12-10",appointment_time:"10:00",status_value:status,caller_employee_id:"1",counselor_employee_id:"2",feedback_received:true,feedback_details:feedback,...extra});
const rows=[
 row("s","effectue_signe",{contact:"oui",argumentation:"oui",resultat:"signe"}),
 row("n","effectue_non_signe",{contact:"oui",argumentation:"oui",resultat:"non_signe",motif:"prix"}),
 row("r","effectue_delai",{contact:"oui",argumentation:"oui",resultat:null}),
 row("na","non_argumente",{contact:"oui",argumentation:"non",resultat:"non_signe"}),
 row("l","lapin",{contact:"non"}),
 row("h","effectue_non_signe",{contact:"oui",argumentation:"oui",resultat:"non_signe",motif:"hors_cible"}),
 row("ai","effectue_non_signe",{contact:"oui",argumentation:"oui",resultat:"non_signe",raison_non_signe:"impossible",impossible_precision:"ai"}),
 row("c","annule",{}, {feedback_received:false}),
 row("m","deplace",{}, {feedback_received:false}),
 row("f","effectue_signe",{}, {appointment_date:"2026-12-20",feedback_received:false}),
 row("p","pending",{}, {feedback_received:false}),
 row("u","pending",{}, {feedback_received:null}),
 row("x","effectue_signe",{contact:"oui",argumentation:"oui",resultat:"signe"},{quality_refused:true})
];
test("independent expected cohorts and exclusions",()=>{
 const m=appointmentMetrics(rows,clock);
 assert.equal(m.booked.value,12);assert.equal(m.honored.value,6);assert.equal(m.noShow.value,1);
 assert.equal(m.presence.numerator,6);assert.equal(m.presence.denominator,7);
 assert.equal(m.argumentation.numerator,3);assert.equal(m.argumentation.denominator,4);
 assert.equal(m.transformation.numerator,1);assert.equal(m.transformation.denominator,5);
 assert.equal(m.eligibleTransformation.numerator,1);assert.equal(m.eligibleTransformation.denominator,2);
 assert.equal(m.offTarget.value,2);assert.equal(m.missing.value,1);
 assert.equal(m.coverage.numerator,7);assert.equal(m.coverage.denominator,8);
 assert.equal(m.postponed.value,1);assert.equal(m.cancelled.value,1);
 assert.deepEqual(selectMetricRows(rows,"presence",clock).map(r=>r.brokerlink_appointment_id),["s","n","r","na","l","h","ai"]);
});
test("drill downs, unknown data and comparisons",()=>{
 assert.equal(selectMetricRows(rows,"presence",clock).length,7);
 assert.equal(appointmentMetrics([],clock).presence.value,null);
 assert.equal(compareAppointmentMetrics(rows,rows,"presence",{minDenominator:10,comparable:true},clock).reliable,false);
 assert.equal(compareAppointmentMetrics(rows,rows,"presence",{minDenominator:5,comparable:true},clock).change,0);
 const updated=rows.map(r=>r.brokerlink_appointment_id==="p"?{...r,status_value:"effectue_signe",feedback_received:true,feedback_details:{contact:"oui",argumentation:"oui",resultat:"signe"}}:r);
 assert.equal(appointmentMetrics(updated,clock).signed.value,2);
});
test("cross keeps partners and new counselors separate; filters combine",()=>{
 const list=[...rows.slice(0,2),row("new","lapin",{}, {counselor_employee_id:"99"}),row("ext","lapin",{}, {counselor_employee_id:null,counselor_name:"Cabinet fictif"}),row("none","pending",{}, {counselor_employee_id:null})];
 const x=crossAppointments(list,"presence",clock);
 assert.equal(x.counselors.length,4);assert.ok(x.cells.has(JSON.stringify(["1","99"])));
 assert.equal(counselorKey(list[3]),"external:Cabinet fictif");
 assert.equal(filterAppointments(list,{caller_employee_id:"1",counselor_employee_id:"99"}).length,1);
});
test("Dot projection contains only aggregates and shares the same calculation",()=>{
 const p=dotAppointmentProjection(rows,{clock,period:["2026-12-01","2026-12-16"],complete:false});
 assert.equal(p.coverage,"partial");assert.equal(p.metrics.presence.denominator,7);
 assert.ok(!JSON.stringify(p).includes("brokerlink_appointment_id"));
});
