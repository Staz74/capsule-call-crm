import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const helperSource = read("../src/lpp-data.js");
const browser = { window: {} };
runInNewContext(helperSource, browser);
const lppData = browser.window.ccLppData;

test("Brokerlink date validation accepts date-only ISO values without timezone shifts", () => {
  assert.equal(lppData.isValidIsoDate("2026-12-14"), true);
  assert.equal(lppData.isValidIsoDate("2024-02-29"), true);
  assert.equal(lppData.isValidIsoDate("2026-02-29"), false);
  assert.equal(lppData.isValidIsoDate("2026-13-01"), false);
  assert.equal(lppData.isValidIsoDate("2026-12-14T00:00:00Z"), false);
  assert.equal(lppData.isValidIsoDate(""), false);
});

test("LPP opening extraction never substitutes LCA or combined Brokerlink signatures", () => {
  assert.equal(lppData.openingValue({
    source: "brokerlink-api",
    ouvertures_lpp: 4,
    signatures_lca: 7,
    signatures_confirmees: 11
  }), 4);
  assert.equal(lppData.openingValue({
    source: "brokerlink-api",
    signatures_lca: 7,
    signatures_confirmees: 7
  }), null);
  assert.equal(lppData.openingValue({ source: "brokerlink-api", ouvertures_lpp: null, signatures_lca: 2 }), null);
  assert.equal(lppData.openingValue({ source: "legacy", ouvertures_lpp: 2, signatures_lca: 9 }), 2);
  assert.equal(lppData.openingValue({ source: "legacy", signatures_lca: 9 }), null);
  assert.equal(lppData.openingValue({ source: "legacy", signatures_confirmees: 9, signatures_lca: 2 }), null);
});

test("KPI cache scope separates users, roles and link sets without storing addresses", () => {
  const a = lppData.cacheScope({ userId: "fixture-user-a", role: "admin", links: ["a@example.test", "b@example.test"] });
  const reordered = lppData.cacheScope({ userId: "fixture-user-a", role: "admin", links: ["B@example.test", "a@example.test"] });
  const otherUser = lppData.cacheScope({ userId: "fixture-user-b", role: "admin", links: ["a@example.test", "b@example.test"] });
  const otherRole = lppData.cacheScope({ userId: "fixture-user-a", role: "chef_plateau", links: ["a@example.test", "b@example.test"] });
  const otherLinks = lppData.cacheScope({ userId: "fixture-user-a", role: "admin", links: ["a@example.test"] });
  assert.equal(a, reordered);
  assert.notEqual(a, otherUser);
  assert.notEqual(a, otherRole);
  assert.notEqual(a, otherLinks);
  assert.equal(a.includes("@example.test"), false);
});

test("application wires the verified email save and scoped cache", () => {
  const auth = read("../src/auth.js");
  const index = read("../index.html");
  assert.match(index, /src\/lpp-data\.js[\s\S]*src\/auth\.js/);
  assert.match(auth, /data-employee-id="'\+employeeId\+'/);
  assert.match(auth, /Number\(form\.dataset\.employeeId\)/);
  assert.match(auth, /await window\.crmFlushState\("employees"\)/);
  assert.match(auth, /cloudBase\.get\("employees"\)/);
  assert.match(auth, /currentKpiCacheScope\(\)/);
  assert.match(auth, /cloudBase\.set\("kpiRows", filtered\)/);
});

test("performance and payroll use explicit LPP data for Brokerlink API rows", () => {
  const performance = read("../src/performance-assiduity.js");
  const assiduity = read("../src/assiduity.js");
  const payroll = read("../supabase/functions/payroll-overview/index.ts");
  const sync = read("../supabase/functions/brokerlink-sync/index.ts");
  assert.ok(performance.includes("if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(date)"));
  assert.match(assiduity, /sumLppOpenings\(matchingKpis\)/);
  assert.match(payroll, /Object\.prototype\.hasOwnProperty\.call\(row \|\| \{\}, "ouvertures_lpp"\)/);
  assert.match(payroll, /Object\.prototype\.hasOwnProperty\.call\(row \|\| \{\}, "signatures_lca"\)/);
  const payrollAliases = payroll.match(/const openingAliases = \[([^\]]+)\]/)?.[1] || "";
  assert.doesNotMatch(payrollAliases, /signatures_lca/);
  assert.match(sync, /const signatures = lpp;/);
  assert.match(sync, /signatures_confirmees: signatures/);
});

test("quest results remain unavailable without reliable measurements and details explain the source", () => {
  const journal = read("../src/quest-journal.js");
  const context = { module: { exports: {} } };
  context.globalThis = context;
  runInNewContext(read("../src/quest-operational-progress.js"), context);
  const progress = context.module.exports;

  const incomplete = progress.forQuest("phase4:main:presence", {
    rates: { presence: { complete: false, value: 0, reason: "Rattachements incomplets." } }
  });
  assert.equal(incomplete.status, "unavailable");
  assert.equal(incomplete.value, "Indisponible");
  assert.match(incomplete.detail, /Rattachements incomplets/);

  const unlinked = progress.forQuest("objective-without-source");
  assert.equal(unlinked.status, "unavailable");
  assert.equal(unlinked.value, "Aucune source opérationnelle reliée");
  assert.equal(unlinked.value.includes("0"), false);

  assert.match(journal, /function shortUnavailable\(q,op\)/);
  assert.match(journal, /Données indisponibles/);
  assert.match(journal, /Résultat opérationnel/);
  assert.match(journal, /<details class="qj-source-details">/);
  assert.match(journal, /esc\(op\.detail\)/);
  assert.match(journal, /questOperationalDisplay\(q,objectiveRows\)/);
  assert.match(journal, /const opValue=hasOperationalTarget\?formatOperational\(op\.metricValue,op\.unit\):shortUnavailable\(q,op\)/);
  assert.match(journal, /esc\(opValue\)/);
});
