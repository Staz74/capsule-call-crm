import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const [migration, payroll, auth, phase8, syncMigration, brokerlinkSync, taskAuditMigration, taskManager, index, authVisual, brokerLogo] = await Promise.all([
  read("../supabase/migrations/20261214120000_cc03_module_permission_guards.sql"),
  read("../supabase/functions/payroll-overview/index.ts"),
  read("../src/auth.js"),
  read("../src/phase8-reporting.js"),
  read("../supabase/migrations/20261214121000_cc06_brokerlink_sync_window_lock.sql"),
  read("../supabase/functions/brokerlink-sync/index.ts"),
  read("../supabase/migrations/20261214122000_cc05_atomic_task_audit.sql"),
  read("../src/task-manager.js"),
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
const menuPages = [...index.matchAll(/data-page=["']([^"']+)["']/g)].map(([, page]) => page);
assert.ok(menuPages.length > 0, "the navigation menu must expose pages");
for (const page of new Set(menuPages)) {
  assert.ok(index.includes(`id="screen-${page}"`), `menu page ${page} must map to a screen`);
}
assert.match(phase8, /ccPhase8ReportingLoaded/);
assert.match(syncMigration, /date - 29/);
assert.match(syncMigration, /date - 9/);
assert.match(syncMigration, /enable row level security/i);
assert.match(syncMigration, /grant execute on function public\.crm_brokerlink_sync_claim\(integer,text\) to service_role/i);
assert.match(syncMigration, /lock_key in \('recent','history'\)/i);
assert.match(syncMigration, /crm_brokerlink_appointment_sync_merge/);
assert.match(brokerlinkSync, /p_lock_key: lockKey/);
assert.match(brokerlinkSync, /crm_brokerlink_appointment_sync_merge/);
assert.match(syncMigration, /grant execute on function public\.crm_brokerlink_sync_release\(uuid\) to service_role/i);
assert.match(brokerlinkSync, /crm_brokerlink_sync_claim/);
assert.match(brokerlinkSync, /crm_brokerlink_sync_release/);
assert.match(brokerlinkSync, /scheduledSyncLock/);

assert.match(taskAuditMigration, /client_request_id uuid/);
assert.match(taskAuditMigration, /unique index if not exists crm_manager_task_events_request_idx/);
assert.match(taskAuditMigration, /after insert or update on public\.crm_manager_tasks/i);
assert.match(taskAuditMigration, /security definer[\s\S]*set search_path = ''/i);
assert.match(taskManager, /if\(submitting\)return/);
assert.match(taskManager, /client_request_id:values\.request_id/);
assert.match(taskManager, /audit_request_id=requestId/);
assert.match(taskManager, /legacyHistoryTasks/);
assert.match(taskManager, /tasks=\[\.\.\.structuredTasks,\.\.\.legacyTasks\]/);
assert.match(taskManager, /window\.renderTaskHistory\?\.\(\)/);
console.log("Security boundary, module wiring, and Brokerlink sync guards passed.");
assert.ok(!index.includes("data:image/png;base64,"));
assert.ok(index.includes("./assets/capsule-call-emblem.png"), "the optimized Capsule Call emblem must be referenced as a cacheable static asset.");
assert.ok(!index.includes("./assets/kc-logo-transparent.png"), "the unrelated Karmine Corp emblem must not be shown as Capsule Call identity.");
assert.ok(index.includes("./assets/brokerlink-logo.svg"));
assert.ok(authVisual.includes("data:image/webp;base64,"));
assert.ok(brokerLogo.includes("data:image/webp;base64,"));

const [taskRecurrence, recruitmentHandoff, recruitment] = await Promise.all([
  read("../src/task-recurrence.js"),
  read("../src/recruitment-handoff.js"),
  read("../src/recruitment.js")
]);
const scriptPosition = (file) => index.indexOf(`<script defer src="./src/${file}`);
const taskScripts = ["task-recurrence.js", "task-workspace-view.js", "task-manager.js"];
let previousTaskScript = -1;
for (const file of taskScripts) {
  const marker = `<script defer src="./src/${file}`;
  const position = scriptPosition(file);
  assert.ok(position > previousTaskScript, `Task dependency ${file} must load in order.`);
  assert.equal(index.split(marker).length - 1, 1, `Task dependency ${file} must load once.`);
  previousTaskScript = position;
}
assert.ok(scriptPosition("recruitment-handoff.js") >= 0, "recruitment handoff must be loaded.");
assert.ok(scriptPosition("crm-time.js") >= 0 && scriptPosition("crm-time.js") < scriptPosition("recruitment.js"), "recruitment date helpers must load before the module.");
assert.ok(scriptPosition("recruitment-model.js") >= 0 && scriptPosition("recruitment-model.js") < scriptPosition("recruitment.js"), "recruitment data helpers must load before the module.");
assert.ok(scriptPosition("recruitment-handoff.js") < scriptPosition("recruitment.js"), "recruitment handoff must load before the module.");
assert.match(taskRecurrence, /function dateRangeFrom/);
assert.match(taskManager, /window\.ccTaskRecurrence/);
assert.match(recruitmentHandoff, /function prepare/);
assert.match(recruitment, /\.rpc\("crm_recruitment_handoff"/);

const deployWorkflow = await read("../.github/workflows/deploy.yml");
const publishBoundary = deployWorkflow.indexOf("      - name: Configure GitHub Pages");
assert.ok(publishBoundary > 0, "Pages deployment step must be present.");
assert.ok(deployWorkflow.includes("image: postgres:16-alpine"), "Deployment must have an isolated PostgreSQL service for behavior tests.");
for (const requiredStep of [
  "Run automated tests",
  "Test atomic task audit migration and retry behavior",
  "Test isolated Phase 8 meeting and reporting lifecycle",
  "Test shared objectives, unique XP and recurrence idempotency",
  "Check security boundaries and module wiring"
]) {
  const step = deployWorkflow.indexOf(`- name: ${requiredStep}`);
  assert.ok(step >= 0 && step < publishBoundary, `Deployment is missing pre-publish gate: ${requiredStep}`);
}
