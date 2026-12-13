import test from "node:test";
import assert from "node:assert/strict";
import { autonomousRanks, counselorTiers, rankFor, counselorGridRuleForMonth, counselorGridStartForMonth, counselorTierFor, dailyProductionAdjustment, salaryBeforeCoefficient, salaryAfterCoefficient, payrollCompleteness, dedupeAppointmentReviews, qualityPenaltyForMonth } from "../supabase/functions/_shared/payroll-calculations.ts";

test("autonomous rank thresholds and coefficients", () => {
  const cases = [[0,"IRON",.25],[4,"IRON",.25],[5,"GOLD",.5],[9,"GOLD",.5],[10,"DIAMOND",.75],[14,"DIAMOND",.75],[15,"MASTER",.9],[19,"MASTER",.9],[20,"CHALLENGER",1]];
  for (const [openings,name,coefficient] of cases) {
    const rank = rankFor(openings);
    assert.equal(rank.name,name);
    assert.equal(rank.coefficient,coefficient);
  }
  assert.equal(autonomousRanks.length,5);
});

test("daily production maluses, neutral target, and incremental bonuses", () => {
  const rules={rdvTarget:3,rdv0:60000,rdv1:40000,rdv2:20000,rdvBonusPerExtra:10000};
  assert.deepEqual([0,1,2,3,4,5,6,7].map(count=>dailyProductionAdjustment(count,rules)),[-60000,-40000,-20000,0,10000,20000,30000,40000]);
  assert.equal(dailyProductionAdjustment(2,rules)+dailyProductionAdjustment(4,rules),-10000);
});

test("phase 7 example uses bonuses and maluses before coefficient", () => {
  assert.equal(salaryBeforeCoefficient(2000000,600000+480000,720000),2360000);
  assert.equal(salaryAfterCoefficient(2000000,600000+480000,720000,.9),2124000);
});

test("counselor salary thresholds", () => {
  const cases=[[19,"Rouge",1000000],[20,"Orange I",1250000],[24,"Orange I",1250000],[25,"Orange II",1500000],[29,"Orange II",1500000],[30,"Vert I",2000000],[34,"Vert I",2000000],[35,"Vert II",2500000],[39,"Vert II",2500000],[40,"Vert clair I",3000000],[44,"Vert clair I",3000000],[45,"Vert clair II",3500000],[49,"Vert clair II",3500000],[50,"Gold I",4000000],[54,"Gold I",4000000],[55,"Gold II",4500000],[59,"Gold II",4500000],[60,"Master",5000000]];
  for(const [openings,name,salary] of cases){const tier=counselorTierFor(openings);assert.equal(tier.name,name);assert.equal(tier.salary,salary);}
  assert.equal(counselorTiers.length,10);
  assert.equal(counselorTierFor(40).salary+10*30000,3300000);
});

test("missing sources and coverage cannot be labelled complete", () => {
  assert.equal(payrollCompleteness({hasAppointments:true,hasOpenings:true,syncCoverageComplete:true}).status,"complete");
  assert.equal(payrollCompleteness({hasAppointments:false,hasOpenings:true,syncCoverageComplete:true}).status,"incomplete");
  assert.equal(payrollCompleteness({hasAppointments:true,hasOpenings:true,missingDailyDays:1,syncCoverageComplete:true}).status,"incomplete");
  assert.equal(payrollCompleteness({hasAppointments:true,hasOpenings:true,unknownStatuses:1,syncCoverageComplete:true}).status,"incomplete");
  assert.equal(payrollCompleteness({hasAppointments:true,hasOpenings:true,syncCoverageComplete:false}).status,"incomplete");
});

test("a quality refusal is deduplicated across quality and appointment-review logs", () => {
  const rows=dedupeAppointmentReviews([{id:"quality-1",appointmentId:"A-1"},{id:"review-1",brokerlinkAppointmentId:"A-1"},{id:"quality-2",appointmentId:"A-2"}]);
  assert.equal(rows.length,2);
  assert.deepEqual(rows.map(row=>row.appointmentId||row.brokerlinkAppointmentId),["A-1","A-2"]);
});

test("quality penalty stays at the old amount through December and changes in January", () => {
  const versions=[
    {version:1,effective_from:"2026-11-10",effective_to:"2026-12-31",rules:{amount:30000}},
    {version:2,effective_from:"2027-01-01",effective_to:null,rules:{amount:20000}}
  ];
  assert.equal(qualityPenaltyForMonth("2026-11",versions).amount,30000);
  assert.equal(qualityPenaltyForMonth("2026-12",versions).amount,30000);
  assert.equal(qualityPenaltyForMonth("2027-01",versions).amount,20000);
});


test("counselor grid takes effect on November 10, 2026", () => {
  const versions=[{version:1,effective_from:"2026-11-10",effective_to:null,rules:{tiers:counselorTiers}}];
  assert.equal(counselorGridRuleForMonth("2026-10",versions),null);
  const november=counselorGridRuleForMonth("2026-11",versions);
  assert.equal(november.effectiveFrom,"2026-11-10");
  assert.equal(counselorGridStartForMonth("2026-11",november.effectiveFrom),"2026-11-10");
  assert.equal(counselorGridStartForMonth("2026-12",november.effectiveFrom),"2026-12-01");
  assert.equal(counselorTierFor(40,november.tiers).salary+10*30000,3300000);
});
