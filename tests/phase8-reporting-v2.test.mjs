import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("Rapports & réunions V2 is connected to the existing page and visual assets", async () => {
  const [index, module, css] = await Promise.all([
    read("../index.html"), read("../src/phase8-reporting.js"), read("../src/phase8-reporting-v2.css")
  ]);
  assert.match(index, /src\/phase8-reporting\.js\?v=/);
  assert.match(index, /id="screen-reports"/);
  assert.equal((index.match(/src\/phase8-reporting\.js/g) || []).length, 1);
  assert.match(module, /phase8-reporting-v2\.css\?v=20261215-reports/);
  assert.match(module, /link\[href\*="phase8-reporting-v2\.css"\]/);
  assert.match(module, /stylesheet\.rel\s*=\s*"stylesheet"/);
  assert.match(css, /rapports-meetings-hero\.webp/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /focus-visible/);
  const image = await stat(new URL("../assets/rapports-meetings-hero.webp", import.meta.url));
  assert.ok(image.size > 10_000 && image.size < 300_000, `Unexpected hero image size: ${image.size}`);
});

test("the V2 presentation retains the existing report shortcuts and weekly meetings", async () => {
  const [index, module] = await Promise.all([
    read("../index.html"), read("../src/phase8-reporting.js")
  ]);
  for (const label of ["Rapport journalier", "Réunion du matin", "Réunion du soir", "Réunion formation", "Réunion urgence"]) {
    assert.ok(index.includes(label), `Missing existing shortcut: ${label}`);
  }
  assert.match(module, /Réunion hebdomadaire/);
  assert.match(module, /cc-p8-shortcuts-slot/);
  assert.match(module, /legacyActionGrid\|\|\s*\$\("\.report-actions-grid"/);
  assert.match(module, /cc-p8-history-slot/);
});

test("meeting preparation, KPI snapshots, decisions, and history still use the existing Phase 8 sources", async () => {
  const module = await read("../src/phase8-reporting.js");
  for (const table of ["crm_phase8_meetings", "crm_phase8_preparations", "crm_phase8_commitments"]) {
    assert.ok(module.includes(`\"${table}\"`), `Missing existing source ${table}`);
  }
  for (const hook of ["data-p8-prep", "data-p8-minutes", "data-p8-commitment", "data-p8-snapshot", "data-p8-cancel", "data-p8-reschedule"]) {
    assert.ok(module.includes(hook), `Missing existing interaction ${hook}`);
  }
  assert.match(module, /crm_phase8_initialize_preparations/);
  assert.match(module, /crm_phase8_participants/);
  assert.match(module, /kpi_snapshot/);
  assert.match(module, /recorded_at/);
  assert.match(module, /linked_task_id/);
  assert.match(module, /linked_quest_id/);
  assert.match(module, /cc:phase9-sources-updated/);
  assert.match(module, /function historySection\(\)/);
});

test("V2 preserves the established report permissions and does not create a parallel store", async () => {
  const module = await read("../src/phase8-reporting.js");
  assert.match(module, /const direction\s*=\s*\(\)\s*=>\s*\["admin","directeur_operationnel","imperator"\]/);
  assert.match(module, /const relevant\s*=\s*\(\)\s*=>\s*\["admin","directeur_operationnel","imperator","chef_plateau","responsable_formation","rh"\]/);
  assert.match(module, /const form=direction\(\)&&m&&m\.status!=="cancelled"/);
  assert.match(module, /actions\.hidden=\["rh","responsable_formation"\]\.includes\(role\(\)\)/);
  assert.doesNotMatch(module, /createClient\s*\(|\.channel\([^)]*phase8-v2|from\("crm_phase8_v2_/);
});

test("report rendering does not force a refresh for every class mutation", async () => {
  const module = await read("../src/phase8-reporting.js");
  assert.match(module, /new MutationObserver\(\(\)=>refreshVisiblePhase8\(\)\)/);
  assert.match(module, /!reportsScreen\.classList\.contains\("cc-p8-screen-v2"\)/);
  assert.match(module, /Array\.isArray\(snapshot\.metrics\)/);
});
