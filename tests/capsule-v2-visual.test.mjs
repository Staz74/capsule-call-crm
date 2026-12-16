import test from "node:test";
import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("V2 visual layer is wired once and uses the Capsule Call identity assets", async () => {
  const [index, ui, css] = await Promise.all([
    read("../index.html"), read("../src/capsule-v2-ui.js"), read("../src/capsule-v2.css")
  ]);
  assert.match(index, /<body class="cc-v2">/);
  assert.match(index, /src\/capsule-v2\.css\?v=/);
  assert.match(index, /src\/capsule-v2-ui\.js\?v=/);
  assert.match(index, /assets\/capsule-call-emblem\.png/);
  assert.equal((index.match(/src\/capsule-v2\.css/g) || []).length, 1);
  assert.equal((index.match(/src\/capsule-v2-ui\.js/g) || []).length, 1);
  assert.match(ui, /cc-nav-collapsed/);
  assert.doesNotMatch(ui, /crmSupabase|fetch\(|\.from\(|\.rpc\(/);
  assert.match(css, /sakura-landscape\.jpg/);
  assert.match(css, /prefers-reduced-motion/);
});

test("the redesign retains the existing CRM pages and separates quest operations from XP", async () => {
  const [index, quests, css] = await Promise.all([
    read("../index.html"), read("../src/quest-journal.js"), read("../src/capsule-v2.css")
  ]);
  const screens = [...index.matchAll(/id="screen-[a-z0-9-]+"/g)].map(match => match[0]);
  assert.ok(screens.length >= 17, `Expected the existing CRM pages, found ${screens.length}`);
  assert.match(quests, /qj-scope-\$\{scope\}/);
  assert.match(quests, /qj-objectives-layout/);
  assert.match(quests, /qj-detail-panel/);
  assert.match(quests, /qj-operational-fill/);
  assert.match(quests, /qj-xp-line/);
  assert.match(css, /qj-operational-fill/);
  assert.match(css, /qj-operational-rest/);
  assert.match(css, /qj-bar i/);
  assert.match(css, /qj-main\.selected/);
});

test("quest summary counts respect visible objective scope when the selection changes", async () => {
  const quests = await read("../src/quest-journal.js");
  assert.match(quests, /visibleMainIds=new Set\(visibleMain\.map\(q=>String\(q\.id\)\)\)/);
  assert.match(quests, /activeSide=quests\.filter\(q=>q\.quest_type==="side"&&q\.status==="active"&&visibleMainIds\.has\(String\(q\.parent_quest_id\)\)\)/);
  assert.match(quests, /activeMainCount=visibleMain\.filter\(q=>q\.status==="active"\)\.length/);
  assert.match(quests, /Quêtes principales actives/);
  assert.match(quests, /Quêtes annexes actives/);
  assert.doesNotMatch(quests, /activeVisible/);
});

test("the live overview uses existing permissioned snapshots and preserves real-versus-XP progress", async () => {
  const [dashboard, questJournal, styles] = await Promise.all([
    read("../src/phase9-dashboard.js"), read("../src/quest-journal.js"), read("../src/dashboard-v2.css")
  ]);
  assert.match(dashboard, /\[\["overview","Vue d’ensemble"\]/);
  assert.match(dashboard, /crmCanPage\?\.\(route\)/);
  assert.match(dashboard, /src\.dailyTotals\(day,day,ctx\)/);
  assert.match(dashboard, /x\.result\?\.complete&&x\.result\.values\?\.ouvertures_lpp!=null/);
  assert.match(dashboard, /op\?\.metricValue!=null&&op\?\.targetValue!=null&&op\?\.progressPct!=null/);
  assert.match(dashboard, /ccPhase8DashboardSnapshot\?\.\(\)/);
  assert.match(dashboard, /ccPhase3DashboardTasks\?\.\(\)/);
  assert.match(dashboard, /ccQuestDashboardSnapshot\?\.\(\)/);
  assert.match(questJournal, /ccQuestDashboardProgress = id => .*questOperationalDisplay/);
  assert.match(styles, /#ff9acb/);
  assert.match(styles, /#ffd166/);
  assert.match(styles, /#80e95a/);
  assert.doesNotMatch(dashboard, /fetch\(|WebSocket\(|\.rpc\(/);
});

test("the RH overview stays within recruitment scope and cannot open leadership pilotage", async () => {
  const dashboard = await read("../src/phase9-dashboard.js");
  assert.match(dashboard, /recruitmentOnly=isRh\(\)\|\|!window\.crmCanPage\?\.\("performance"\)/);
  assert.match(dashboard, /isRh\(\)\?recruitmentFlow\(\)/);
  assert.match(dashboard, /q\.scope==="recruitment"/);
  assert.match(dashboard, /q\.scope==="operations"/);
  assert.match(dashboard, /crmCanPage\?\.\("recruitment"\).*nextInterviews/);
  assert.match(dashboard, /filter\(dashboardTaskInScope\)/);
  assert.match(dashboard, /isRh\(\)\?\{\}:\(window\.ccPhase8DashboardSnapshot/);
  assert.doesNotMatch(dashboard, /page==="pilotage"&&\(isDir\(\)\|\|isOps\(\)\|\|isRh\(\)\)/);
  assert.match(dashboard, /cc-recruitment-flow/);
});

test("the local browser preview has an explicit offline fixture and isolated screen navigation", async t => {
  try { await access(new URL("../visual-preview.html", import.meta.url)); } catch { t.skip("Local-only preview excluded from release"); return; }
  const [html, fixture, server] = await Promise.all([
    read("../visual-preview.html"), read("../scripts/local-visual-preview-fixture.js"), read("../scripts/local-visual-preview-server.mjs")
  ]);
  for (const screen of ["quests", "dashboard", "tasks", "performance", "quality", "recruitment", "team", "training", "reports"])
    assert.match(html, new RegExp(`id="screen-${screen}"`));
  assert.doesNotMatch(html, /\b(?:Anna|Myriam|Sahra|Wael|Ghazi|Ambinintsoa|Rakotamo|Rakotomavo|Takaly|Razafitsialonina)\b/i,
    "the visual fixture must not contain real team identities");
  assert.doesNotMatch(html, /\b(?:salary|salaire|rémunération|paie)\b/i,
    "the visual fixture must not contain compensation data");
  assert.match(html, /accès réseau désactivé/);
  assert.match(html, /id="sidebarToggle"/, "the preview must exercise the real collapsible-navigation hook");
  assert.match(fixture, /data-preview-show/);
  assert.match(server, /127\.0\.0\.1/);
  assert.match(server, /sakura-banner\.svg/);
  assert.doesNotMatch(fixture, /fetch\(|WebSocket\(|\.rpc\(/);
});
