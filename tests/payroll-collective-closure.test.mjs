import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import * as calculations from "../supabase/functions/_shared/payroll-calculations.ts";

// Run both actual Edge handlers against an in-memory, read-only fake API.
const fixedTime = Date.parse("2027-01-05T12:00:00Z");
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [fixedTime])); }
  static now() { return fixedTime; }
}
const id = "fixture-worker";
const employee = { id, name: "Fixture", role: "Téléprospecteur", status: "autonome" };
const rules = { rdvTarget: 3, rdv0: 60, rdv1: 40, rdv2: 20, rdvBonusPerExtra: 10, absenceFull: 80 };
const closure = new Set(["2026-12-25", "2026-12-31", "2027-01-01"]);
function fixture({ omit = [], closed = false } = {}) {
  const rows = [];
  for (let d = new Date("2026-12-01T12:00:00Z"); d <= new Date("2027-01-04T12:00:00Z"); d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6 || omit.includes(date)) continue;
    const count = date === "2026-12-24" || date === "2026-12-28" ? 1 :
      date === "2026-12-31" ? 4 : closure.has(date) || date === "2026-12-29" ? 0 : 3;
    rows.push({ date, collaborateur: "Fixture", rdv_pris: count, ouvertures_confirmees: 1 });
  }
  const state = {
    employees: [employee], archivedEmployees: [], kpiRows: rows,
    controlRules: { salary: rules }, onboardingHistory: {}, salaryAdjustments: [],
    qualityHistory: [], appointmentReviewHistory: [],
    ["local:cc_attendance_" + id]: { absences: [{ date: "2026-12-29" }], lates: [] }
  };
  const tables = {
    crm_profiles: { id: "fixture-user", role: "caller", is_active: true, employee_id: id },
    crm_payroll_periods: closed ? { period_status: "closed", revision: 2,
      snapshot: { entries: [{ employeeId: id, name: "Fixture", salary: 777, malus: 12 }], marker: "unchanged" } } : null,
    crm_brokerlink_appointment_sync: { covered_from: "2026-12-01", covered_to: "2027-01-05" },
    crm_brokerlink_appointments: [{ brokerlink_appointment_id: "fixture-appointment", caller_employee_id: id,
      appointment_date: "2026-12-25", status_value: "effectue_signe" }]
  };
  return { state, tables };
}
async function run(which, month, data) {
  const path = which === "admin" ? "../supabase/functions/payroll-overview/index.ts" : "../supabase/functions/my-salary/index.ts";
  const source = (await readFile(new URL(path, import.meta.url), "utf8")).replace(/^import .*;\r?\n/gm, "");
  const js = stripTypeScriptTypes(source, { mode: "strip" });
  let handler;
  const Deno = { env: { get: () => "{}" }, serve: fn => { handler = fn; } };
  function createClient(_url, _key, options) {
    if (options?.global) return { auth: { getUser: async () => ({
      data: { user: { id: "fixture-user", app_metadata: { role: which === "admin" ? "admin" : "caller" } } }, error: null
    }) } };
    return { from(table) {
      let keys;
      const result = () => {
        if (table === "crm_state") return { data: (keys || Object.keys(data.state)).filter(k => k in data.state)
          .map(k => ({ state_key: k, payload: data.state[k] })), error: null };
        if (table === "crm_profiles") return { data: { ...data.tables.crm_profiles, role: which === "admin" ? "admin" : "caller" }, error: null };
        return { data: data.tables[table] ?? [], error: null };
      };
      const query = {
        select() { return this; }, eq() { return this; }, gte() { return this; }, lte() { return this; },
        or() { return this; }, in(_column, values) { if (table === "crm_state") keys = values; return this; },
        maybeSingle() { const r = result(); if (Array.isArray(r.data)) r.data = r.data[0] ?? null; return Promise.resolve(r); },
        then(resolve, reject) { return Promise.resolve(result()).then(resolve, reject); }
      };
      return query;
    } };
  }
  const bindings = { ...calculations, ranks: calculations.autonomousRanks };
  new Function("Deno", "createClient", "Date", ...Object.keys(bindings), js)(Deno, createClient, FixedDate, ...Object.values(bindings));
  const response = await handler(new Request("https://example.invalid", { method: "POST", body: JSON.stringify({ month }) }));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

test("collective closures exclude only objective shortfalls; actual work and absence remain", async () => {
  const data = fixture({ omit: ["2026-12-30"] });
  const admin = (await run("admin", "2026-12", data)).entries[0];
  const mine = await run("mine", "2026-12", data);
  assert.equal(admin.malusBreakdown.production, 80);
  assert.equal(mine.malusBreakdown.production, 80);
  assert.equal(admin.malusBreakdown.absence, 80);
  assert.equal(mine.malusBreakdown.absence, 80);
  assert.deepEqual(admin.missingDailyStatsDates, ["2026-12-30"]);
  assert.ok(mine.completeness.missing.includes("1 journée(s) de travail sans statistique quotidienne"));
  assert.equal(admin.bonusBreakdown.production, 10);
  assert.equal(mine.bonusBreakdown.production, 10);
  assert.equal(admin.honoredAppointmentCount, 1);
  assert.equal(mine.honoredAppointmentCount, 1);
  assert.equal(admin.bonusBreakdown.honoredAppointments, mine.bonusBreakdown.honoredAppointments);
  assert.deepEqual(admin.malusEvents.filter(x => x.detail.includes("rendez-vous")).map(x => x.date), ["2026-12-24", "2026-12-28"]);
});

test("closed dates need no daily rows, while ordinary weekdays do; weekends remain excluded", async () => {
  const data = fixture({ omit: [...closure, "2026-12-24"] });
  const admin = (await run("admin", "2026-12", data)).entries[0];
  const mine = await run("mine", "2026-12", data);
  assert.deepEqual(admin.missingDailyStatsDates, ["2026-12-24"]);
  assert.ok(mine.completeness.missing.includes("1 journée(s) de travail sans statistique quotidienne"));
  for (const role of ["admin", "mine"]) {
    const result = await run(role, "2027-01", data);
    const row = role === "admin" ? result.entries[0] : result;
    assert.equal(row.malusBreakdown.production, 0);
    if (role === "admin") assert.deepEqual(row.missingDailyStatsDates, []);
    else assert.ok(!row.completeness.missing.some(x => x.includes("sans statistique quotidienne")));
  }
});

test("closed snapshots are returned unchanged without recalculation", async () => {
  const data = fixture({ closed: true });
  const admin = await run("admin", "2026-12", data);
  const mine = await run("mine", "2026-12", data);
  assert.equal(admin.marker, "unchanged");
  assert.equal(admin.entries[0].salary, 777);
  assert.equal(mine.currentRankEstimate, 777);
  assert.equal(mine.totalDeductions, 12);
  assert.equal(mine.salaryIsFinal, true);
  assert.equal(data.tables.crm_payroll_periods.snapshot.entries[0].salary, 777);
});
