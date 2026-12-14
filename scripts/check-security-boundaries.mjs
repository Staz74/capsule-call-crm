import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const [migration, payroll, auth, phase8, syncMigration, brokerlinkSync, index, authVisual, brokerLogo] = await Promise.all([
  read("../supabase/migrations/20261214120000_cc03_module_permission_guards.sql"),
  read("../supabase/functions/payroll-overview/index.ts"),
  read("../src/auth.js"),
  read("../src/phase8-reporting.js"),
  read("../supabase/migrations/20261214121000_cc06_brokerlink_sync_window_lock.sql"),
  read("../supabase/functions/brokerlink-sync/index.ts"),
  read("../index.html"),
  read("../assets/auth-visual.svg"),
  read("../assets/brokerlink-logo.svg")
]);

for (const table of [
  "crm_manager_tasks",
  "crm_manager_task_events",
  "crm_phase8_meetings",
  "crm_phase8_preparations",
  "crm_phase8_commitments"
]) {
  assert.match(migration, new RegExp("cc_module_guard_" + table));
}
assert.match(migration, /crm_role_has_module\(p\.role,'tasks'\)/);
assert.match(migration, /crm_role_has_module\(actor\.role,'reports'\)/);
assert.match(migration, /crm_role_has_module\(actor_role,'reports'\)/);
assert.match(migration, /crm_manager_task_assignment_ok[\s\S]*crm_role_has_module/);

const managementStart = payroll.indexOf("const managementPayroll =");
const managementEnd = payroll.indexOf("const myriamTerm", managementStart);
assert.ok(managementStart >= 0 && managementEnd > managementStart);
const managementSource = payroll.slice(managementStart, managementEnd);
assert.match(managementSource, /contractTerms/);
assert.match(managementSource, /cc_historical_management/);
assert.doesNotMatch(managementSource, /name\s*:\s*["'][^"']+["'][\s\S]{0,100}salary\s*:/);
assert.match(payroll, /from\(["']crm_payroll_contract_terms["']\)/);

assert.match(auth, /ensurePhase8ReportingModule/);
assert.match(auth, /crmCanPage\?\.\(["']reports["']\)/);
assert.match(phase8, /ccPhase8ReportingLoaded/);
assert.match(syncMigration, /date - 29/);
assert.match(syncMigration, /date - 9/);
assert.match(syncMigration, /enable row level security/i);
assert.match(syncMigration, /grant execute on function public\.crm_brokerlink_sync_claim\(integer\) to service_role/i);
assert.match(syncMigration, /grant execute on function public\.crm_brokerlink_sync_release\(uuid\) to service_role/i);
assert.match(brokerlinkSync, /crm_brokerlink_sync_claim/);
assert.match(brokerlinkSync, /crm_brokerlink_sync_release/);
assert.match(brokerlinkSync, /scheduledSyncLock/);
assert.doesNotMatch(index, /data:image\\/png;base64,/i);
assert.match(index, /\\.\\/assets\\/auth-visual\\.svg/);
assert.match(index, /\\.\\/assets\\/brokerlink-logo\\.svg/);
assert.match(authVisual, /data:image\\/webp;base64,/i);
assert.match(brokerLogo, /data:image\\/webp;base64,/i);
console.log("Security boundary, module wiring, and Brokerlink sync guards passed.");
