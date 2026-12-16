import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");
const [auth, recruitment, quests, reports, dashboard, taskManager, migration, archiveIndex] = await Promise.all([
  read("../src/auth.js"),
  read("../src/recruitment.js"),
  read("../src/quest-journal.js"),
  read("../src/phase8-reporting.js"),
  read("../src/phase9-dashboard.js"),
  read("../src/task-manager.js"),
  read("../supabase/migrations/20261214005000_phase11_recruitment_cleanup_guard.sql"),
  read("../supabase/migrations/20261214005200_phase11_archive_lookup_index.sql")
]);

for (const [name, source] of Object.entries({auth,recruitment,quests,reports,dashboard,taskManager})) {
  assert.doesNotThrow(() => new Function(source), name + " must parse");
}
assert.equal((auth.match(/createClient\s*\(/g)||[]).length, 1, "reuse one Supabase client");
assert.equal((auth.match(/onAuthStateChange\s*\(/g)||[]).length, 1, "register one Auth listener");
assert.doesNotMatch(recruitment, /DOMContentLoaded[^;]{0,100}shell\(\)/, "recruitment must not eagerly load on DOM ready");
assert.match(recruitment, /ccInitRecruitment\s*=\s*shell/, "router remains the lazy entry point");
assert.match(recruitment, /busy\)\{realtimePending=true;return;?\}/, "do not lose changes during an in-flight read");
assert.match(recruitment, /recruitmentRelevantVisible\(\)/, "refresh only while recruitment is needed");
assert.match(recruitment, /removeChannel\(channel\)/, "close the hidden recruitment channel");
assert.match(reports, /select\("status"\)\.limit\(1000\)/, "dashboard preparations use a narrow projection");
assert.match(reports, /ccLoadPhase8DashboardSnapshot\s*=\s*loadDashboardSnapshot/, "dashboard retains meeting follow-up counts");
assert.match(reports, /phase8ScreenVisible\(\)/, "reports Realtime is page-scoped");
assert.match(reports, /removeChannel\(realtimeChannel\)/, "close hidden reports channel");
assert.match(taskManager, /removeChannel\(channel\)/, "close hidden task channel");
assert.match(taskManager, /if\(loading\)\{pendingTaskRefresh=true;pendingTaskWritesAllowed \|\|= !readOnly;return\}/, "deduplicate simultaneous task reads without losing write intent");
assert.match(taskManager, /crypto\.randomUUID\(\)/, "task retries use request identifiers");
assert.match(quests, /classList\.contains\("active"\).*crmCloudIsReady/, "quest Realtime requires active visible journal");
assert.match(quests, /removeChannel\(channel\)/, "close hidden quest channel");
assert.match(dashboard, /ccLoadPhase8DashboardSnapshot/, "dashboard requests compact meeting data");
assert.match(migration, /return null;/, "empty retention schedule skips the Edge Function");
assert.match(migration, /interval '72 hours'/, "retention eligibility remains 72 hours");
assert.doesNotMatch(migration, /\b(delete|truncate|drop)\b/i, "migration must not delete data or schema");
assert.match(archiveIndex, /create index if not exists brokerlink_kpi_archive_email_date_idx/i, "archive lookup index is included");
assert.ok(archiveIndex.includes("on private.brokerlink_kpi_archive (brokerlink_email, stat_date)"), "archive index matches the linked-email/date filter");
console.log("Phase 11 static guardrails: passed");
