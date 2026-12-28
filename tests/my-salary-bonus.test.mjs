import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import * as calculations from "../supabase/functions/_shared/payroll-calculations.ts";

const edge = (await readFile(new URL("../supabase/functions/my-salary/index.ts", import.meta.url), "utf8"))
  .replace(/^import .*;\r?\n/gm, "");
const ui = await readFile(new URL("../src/salary.js", import.meta.url), "utf8");
const js = stripTypeScriptTypes(edge, { mode: "strip" });
const instant = Date.parse("2026-12-23T12:00:00Z");
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [instant])); }
  static now() { return instant; }
}

function handler(count, closed = false) {
  const state = {
    employees: [{ id: "fixture", name: "Fixture", status: "autonome" }],
    kpiRows: [{ date: "2026-12-21", collaborateur: "Fixture", rdv_pris: count, ouvertures_confirmees: 1 }],
    controlRules: { salary: { rdvTarget: 3, rdvBonusPerExtra: 10 } },
    qualityHistory: [], appointmentReviewHistory: [], onboardingHistory: {}, salaryAdjustments: []
  };
  const snapshot = { entries: [{ employeeId: "fixture", name: "Fixture", salary: 777, malus: 12 }] };
  const Deno = { env: { get: () => "{}" }, serve: fn => { route = fn; } };
  let route;
  function createClient(_url, _key, options) {
    if (options?.global) return { auth: { getUser: async () => ({
      data: { user: { id: "fixture-user", app_metadata: { role: "caller" } } }, error: null
    }) } };
    return { from(table) {
      let keys;
      const result = () => {
        if (table === "crm_profiles") return { data: { id: "fixture-user", role: "caller", is_active: true, employee_id: "fixture" }, error: null };
        if (table === "crm_payroll_periods") return { data: closed ? { period_status: "closed", snapshot } : null, error: null };
        if (table === "crm_state") return { data: (keys || Object.keys(state)).filter(k => k in state).map(k => ({ state_key: k, payload: state[k] })), error: null };
        if (table === "crm_brokerlink_appointment_sync") return { data: { covered_from: "2026-12-01", covered_to: "2026-12-23" }, error: null };
        return { data: [], error: null };
      };
      return {
        select() { return this; }, eq() { return this; }, gte() { return this; }, lte() { return this; }, or() { return this; },
        in(_key, values) { keys = values; return this; },
        maybeSingle() { const r = result(); if (Array.isArray(r.data)) r.data = r.data[0] ?? null; return Promise.resolve(r); },
        then(resolve, reject) { return Promise.resolve(result()).then(resolve, reject); }
      };
    } };
  }
  const bindings = { ...calculations, ranks: calculations.autonomousRanks };
  new Function("Deno", "createClient", "Date", ...Object.keys(bindings), js)(Deno, createClient, FixedDate, ...Object.values(bindings));
  return { snapshot, call: () => route(new Request("https://example.invalid", {
    method: "POST", body: JSON.stringify({ month: "2026-12" })
  })) };
}

async function mountSalary(count, closed = false) {
  const api = handler(count, closed), elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: id === "#salaryMonth" ? "2026-12" : "", innerHTML: "", textContent: "",
      classList: { add() {}, remove() {} }, replaceChildren() {},
      parentElement: { querySelector: element }
    });
    return elements.get(id);
  };
  const host = { querySelector: element, querySelectorAll: () => [], classList: { add() {}, remove() {} } };
  const document = {
    getElementById: id => id === "crmSalaryPortal" ? host : element("#" + id),
    addEventListener() {}
  };
  let result;
  const window = {
    setInterval: () => 1,
    crmSupabase: { functions: { async invoke(name, options) {
      assert.equal(name, "my-salary"); assert.equal(options.body.month, "2026-12");
      const response = await api.call();
      result = await response.json();
      return response.ok ? { data: result, error: null } : { data: null, error: { status: response.status } };
    } } }
  };
  runInNewContext(ui, { window, document, Date: FixedDate, setTimeout });
  window.crmMountSalary({ username: "fixture" });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(result, "the Mon salaire page requested its data");
  return { result, elements, snapshot: api.snapshot };
}

test("Mon salaire renders a production bonus", async () => {
  const { result, elements } = await mountSalary(4);
  assert.equal(result.productionBonuses, 10);
  assert.equal(result.bonuses.find(x => x.kind === "rdvBonus").extraAppointments, 1);
  assert.match(elements.get("#salaryBonuses").innerHTML, /au-delà de l’objectif/);
  assert.ok(!elements.get("#salaryNotice").className?.includes("error"));
});
test("Mon salaire renders a day without a bonus", async () => {
  const { result, elements } = await mountSalary(3);
  assert.equal(result.productionBonuses, 0);
  assert.match(elements.get("#salaryBonuses").innerHTML, /Aucun bonus/);
});
test("closed snapshot is returned unchanged without recalculation", async () => {
  const api = handler(4, true);
  const response = await api.call(), data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.currentRankEstimate, 777);
  assert.equal(data.totalDeductions, 12);
  assert.equal(data.salaryIsFinal, true);
  assert.deepEqual(api.snapshot.entries[0], { employeeId: "fixture", name: "Fixture", salary: 777, malus: 12 });
});
