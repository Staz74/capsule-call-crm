import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateTeleprospecting as calculate, progressiveSignatureBonus, teleprospectingDailyAdjustment,
  teleprospectingTimeline, validTeleprospectingApproval, isTeleprospector,
  teleprospectingDailyRows, readTeleprospectingRows, validPayDate
} from "../supabase/functions/_shared/teleprospecting-payroll.ts";

const employee = { id: "fixture-1", occupation: "teleprospection", role: "Appointment setter LPP", status: "Autonome", actualStart: "2026-09-01" };
const history = [["2026-10-01", "Autonomie validée par le responsable", "Validation fictive"]];
const stamp = "2027-02-01T12:00:00Z";
const event = (type, date, ref, extra = {}) => ({
  employee_id: employee.id, event_type: type, event_date: date, event_status: "confirmed",
  source_reference: ref, justification: "Preuve fictive", created_by: "fixture-admin", created_at: stamp, ...extra
});
const approval = {
  employee_id: employee.id, category: "teleprospecting_fixed_approval", currency: "MGA",
  monthly_amount: 1000000, effective_from: "2026-12-01", effective_to: null, created_by: "fixture-admin",
  details: { directionValidated: true, approvedOn: "2026-12-01", reviewedThrough: "2026-10-31", reference: "fixture-review" }
};
function fixture(month = "2026-12", overrides = {}) {
  const next = month === "2026-12" ? "2027-01-01" : "2027-02-01";
  const daily = [], bookedAppointments = [];
  for (let d = new Date(month + "-01T00:00:00Z"); d.toISOString().slice(0, 10) < next; d.setUTCDate(d.getUTCDate() + 1)) {
    if ([0, 6].includes(d.getUTCDay())) continue;
    const date = d.toISOString().slice(0, 10);
    daily.push({ date, appointments: 3, signatures: 0 });
    for (let i = 0; i < 3; i++) bookedAppointments.push({ brokerlink_appointment_id: date + "-" + i, caller_employee_id: employee.id, booked_date: date });
  }
  const signatureEvents = [event("teleprospecting_source_reconciliation", month + "-01", "fixture-reconciliation", { created_at: next + "T12:00:00Z" })];
  if (month === "2026-12") signatureEvents.push(event("teleprospecting_december_status", "2026-12-01", "fixture-status", {
    activity: overrides.employee?.status || employee.status, created_at: next + "T12:00:00Z"
  }));
  return {
    employee: { ...employee }, history, month, today: next, daily, bookedAppointments,
    approvals: [], invalidReviews: [], absences: [], lates: [], absenceDeduction: 0, adjustments: 0,
    syncComplete: true, attendanceKnown: true,
    signatureEvents,
    ...overrides
  };
}
test("tranches progressives et limites, sans coefficient rétroactif", () => {
  for (const [n, bonus] of [[0,0],[1,25000],[5,125000],[6,175000],[10,375000],[15,875000],[20,1500000],[25,2250000],[30,3125000],[31,3325000],[35,4125000]]) {
    assert.equal(progressiveSignatureBonus(n), bonus);
  }
  assert.throws(() => progressiveSignatureBonus(-1));
  assert.throws(() => progressiveSignatureBonus(1.5));
  assert.deepEqual([0,1,2,3,4,5].map(n => teleprospectingDailyAdjustment(n, true)), [-60000,-40000,-20000,0,10000,20000]);
  assert.equal(teleprospectingDailyAdjustment(0, false), 0);
});
test("décembre : fixe courant proratisé depuis l’entrée réelle, pas de malus", () => {
  const f = fixture("2026-12", { employee: { ...employee, actualStart: "2026-12-10" }, history: [] });
  const r = calculate(f);
  assert.equal(r.fixed, Math.round(800000 * 22 / 31));
  assert.equal(r.productionMalus, 0);
  assert.equal(r.lateMalus, 0);
  assert.equal(r.absenceMalus, 0);
  const beginner = calculate(fixture("2026-12", { employee: { ...employee, status: "Débutant" }, history: [] }));
  assert.equal(beginner.fixed, 650000);
  const absence = calculate(fixture("2026-12", { absences: [{ date: "2026-12-02" }], absenceDeduction: 99999, lates: [{ date: "2026-12-03", minutes: 45 }] }));
  assert.equal(absence.malus, 0);
  assert.equal(absence.salary, null);
  assert.match(absence.issues.join(" "), /Absence/);
});
test("un fixe à 1 M requiert une preuve direction datée et un bilan suffisant", () => {
  const timeline = teleprospectingTimeline(employee, history);
  assert.equal(validTeleprospectingApproval(approval, timeline), true);
  assert.equal(validTeleprospectingApproval({ ...approval, created_by: null }, timeline), false);
  assert.equal(validTeleprospectingApproval({ ...approval, details: { ...approval.details, reviewedThrough: "2026-09-10" } }, timeline), false);
  assert.equal(calculate(fixture("2026-12", { approvals: [approval] })).fixed, 1000000);
  assert.equal(calculate(fixture("2026-12", { approvals: [{ ...approval, created_by: null }] })).fixed, null);
  assert.equal(calculate(fixture("2026-12", { employee: { ...employee, actualStart: "" } })).fixed, null);
  const former = calculate(fixture("2026-12", { endDate: "2026-12-20" }));
  assert.equal(former.salary, null);
  assert.match(former.issues.join(" "), /Départ effectif/);
});
test("le statut de décembre reste figé après changement de statut en janvier", () => {
  const f = fixture("2026-12", { employee: { ...employee, status: "Débutant" }, history: [] });
  const status = f.signatureEvents.find(e => e.event_type === "teleprospecting_december_status");
  status.activity = "Autonome";
  assert.equal(calculate(f).fixed, 800000);
  f.signatureEvents = f.signatureEvents.filter(e => e !== status);
  assert.equal(calculate(f).fixed, null);
  assert.match(calculate(f).issues.join(" "), /Statut de décembre/);
});
test("signature unique à la date d’acquisition, refus sans double retenue", () => {
  const f = fixture();
  f.approvals = [approval];
  f.daily[0].signatures = 10;
  for (let i = 0; i < 10; i++) f.signatureEvents.push(event("teleprospecting_signature", f.daily[0].date, "fixture-signature-" + i, { created_at: "2027-01-01T10:00:00Z" }));
  f.signatureEvents.push({ ...f.signatureEvents.find(e => e.event_type === "teleprospecting_signature") });
  f.invalidReviews = [{ appointmentId: f.bookedAppointments[0].brokerlink_appointment_id, reviewedBy: "fixture" }, { appointmentId: f.bookedAppointments[0].brokerlink_appointment_id, reviewedBy: "fixture" }];
  const r = calculate(f);
  assert.equal(r.signatureCount, 10);
  assert.equal(r.signatureBonus, 375000);
  assert.equal(r.productionMalus, 0);
  assert.equal(r.salary, 1375000);
  f.signatureEvents.push(event("teleprospecting_signature_reversal", f.daily[0].date, "fixture-signature-0", { event_status: "cancelled", created_at: "2027-02-02T00:00:00Z" }));
  const reversed = calculate(f);
  assert.equal(reversed.salary, null);
  assert.match(reversed.issues.join(" "), /Signatures confirmées/);
  assert.match(reversed.issues.join(" "), /Rapprochement source/);
});
test("janvier : prorata des statuts et retenues explicitement validées", () => {
  const f = fixture("2027-01", {
    employee: { ...employee, actualStart: "2027-01-01" },
    history: [["2027-01-15", "Autonomie validée par le responsable"]],
    lates: [{ date: "2027-01-18", minutes: 12 }]
  });
  const day = "2027-01-18";
  f.daily.find(d => d.date === day).appointments = 2;
  f.bookedAppointments = f.bookedAppointments.filter(b => b.brokerlink_appointment_id !== day + "-2");
  let r = calculate(f);
  assert.equal(r.fixed, Math.round((650000 * 14 + 800000 * 17) / 31));
  assert.equal(r.productionMalus, 0);
  assert.equal(r.lateMalus, 0);
  assert.equal(r.salary, null);
  f.signatureEvents.push(event("teleprospecting_daily_malus_validation", day, "fixture-rdv", { activity: "2 RDV valides" }));
  f.signatureEvents.push(event("teleprospecting_late_validation", day, "fixture-late", { activity: "12 min" }));
  r = calculate(f);
  assert.equal(r.productionMalus, 20000);
  assert.equal(r.lateMalus, 20000);
  assert.equal(r.salary, r.fixed - 40000);
});
test("rapprochement incomplet, sources ambiguës et absence de projection hors périmètre", () => {
  const f = fixture();
  assert.equal(calculate({ ...f, employee: { ...employee, occupation: "conseiller" } }), null);
  assert.equal(calculate({ ...f, month: "2026-11" }), null);
  assert.equal(isTeleprospector({ ...employee, role: "Responsable RH" }), false);
  assert.equal(calculate({ ...f, syncComplete: false }).salary, null);
  assert.equal(calculate({ ...f, signatureEvents: [] }).salary, null);
  assert.equal(calculate({ ...f, bookedAppointments: [] }).salary, null);
  assert.equal(calculate({ ...f, invalidReviews: [{ appointmentId: "unknown" }] }).salary, null);
  assert.equal(calculate({ ...f, daily: [...f.daily, f.daily[0]] }).salary, null);
  assert.equal(calculate({ ...f, attendanceKnown: false }).salary, null);
  assert.equal(calculate({ ...f, syncComplete: true, signatureEvents: f.signatureEvents.map(e => ({ ...e, created_at: "2026-12-15T12:00:00Z" })) }).salary, null);
  const unconfirmedDay = fixture();
  unconfirmedDay.daily[0].appointments = 0; unconfirmedDay.daily[0].worked = false;
  unconfirmedDay.bookedAppointments = unconfirmedDay.bookedAppointments.filter(b => b.booked_date !== unconfirmedDay.daily[0].date);
  assert.match(calculate(unconfirmedDay).issues.join(" "), /Journée travaillée non confirmée/);
  assert.equal(calculate({ ...f, adjustments: -1000 }).salary, null);
  assert.equal(validPayDate("2026-02-30"), "");
  assert.deepEqual(teleprospectingDailyRows([{ date: "2026-12-01", rdv_pris: 3, signatures_lca: 8 }], v => v), [{ date: "2026-12-01", appointments: 3, signatures: null, worked: true }]);
});
test("pagination des preuves : refus d’une réponse tronquée ou mouvante", async () => {
  const rows = Array.from({ length: 1001 }, (_, id) => ({ id }));
  const query = () => ({ range: async (a, b) => ({ data: rows.slice(a, b + 1), count: rows.length, error: null }) });
  assert.equal((await readTeleprospectingRows(query)).length, 1001);
  await assert.rejects(() => readTeleprospectingRows(() => ({ range: async () => ({ data: [], count: 1 }) })));
});
test("transition de statut datée et champ appels_passes reconnus sans attribuer le fixe exceptionnel", () => {
  const h = [["2026-10-01", "Statut passé à Autonome", "Débutant → Autonome"]];
  const timeline = teleprospectingTimeline(employee, h);
  assert.equal(timeline.autonomousFrom, "2026-10-01");
  assert.equal(validTeleprospectingApproval({ ...approval, created_by: null }, timeline), false);
  assert.deepEqual(teleprospectingDailyRows([{ date:"2026-12-01", appels_passes:30, rdv_pris:0 }], v => v),
    [{ date:"2026-12-01", appointments:0, signatures:null, worked:true }]);
});
test("sortants de décembre : départ prouvé, signatures éligibles et règlement confirmé", () => {
  const f = fixture("2026-12", { employee:{ ...employee, archivedAt:"2026-12-20" }, endDate:"2026-12-20",
    daily:[{date:"2026-12-01",appointments:0,signatures:2},{date:"2026-12-21",appointments:0,signatures:1}],
    formerAdjustments:[{currency:"MGA",source_period:"2026-11-01",amount:40000,reason:"Dette antérieure validée",created_at:"2026-12-25T12:00:00Z"}],
    adjustmentsPresent:true });
  const review = event("teleprospecting_departure_review","2026-12-01","departure",{
    activity:"2026-12-20|prior_due_confirmed",created_at:"2027-01-01T09:00:00Z" });
  f.signatureEvents.push(review);
  for (const [date,ref] of [["2026-12-01","a"],["2026-12-01","b"],["2026-12-21","after"]])
    f.signatureEvents.push(event("teleprospecting_signature",date,ref,{created_at:"2026-12-22T10:00:00Z"}));
  let r = calculate(f);
  assert.equal(r.signatureCount,2); assert.equal(r.salary,120000); assert.equal(r.fixed,0);
  f.signatureEvents.push(event("teleprospecting_departure_settled","2026-12-01","payment",{
    activity:"120000",created_at:"2027-01-01T13:00:00Z" }));
  r = calculate(f);
  assert.equal(r.salary,0); assert.equal(r.settled,true); assert.equal(r.settledAmount,120000);
  f.signatureEvents.at(-1).activity = "80000";
  r = calculate(f);
  assert.equal(r.salary,null); assert.equal(r.settled,false);
  review.activity = "2026-12-20";
  assert.match(calculate(f).issues.join(" "),/Dettes antérieures/);
  review.activity = "2026-12-20|prior_due_confirmed";
  f.signatureEvents = f.signatureEvents.filter(e => e !== review);
  assert.match(calculate(f).issues.join(" "),/Départ effectif/);
});
test("départ de novembre : aucun dû supposé, solde nul confirmé conservé", () => {
  const f = fixture("2026-12",{employee:{...employee,archivedAt:"2026-11-20"},endDate:"2026-11-20",daily:[],
    signatureEvents:[event("teleprospecting_departure_review","2026-12-01","departure",{
      activity:"2026-11-20",created_at:"2027-01-01T09:00:00Z"})],formerAdjustments:[]});
  assert.equal(calculate(f).salary,0);
  f.signatureEvents.push(event("teleprospecting_departure_settled","2026-12-01","zero",{
    activity:"0",created_at:"2027-01-01T10:00:00Z"}));
  assert.equal(calculate(f).settled,true);
  f.formerAdjustments=[{currency:"MGA",amount:40000,reason:"Sans période"}];
  assert.equal(calculate(f).salary,null);
});
