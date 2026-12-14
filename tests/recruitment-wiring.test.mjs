import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../src/recruitment.js", import.meta.url), "utf8");
const pagePath = new URL("../index.html", import.meta.url);
const page = fs.existsSync(pagePath) ? fs.readFileSync(pagePath, "utf8") : null;
const migration = fs.readFileSync(new URL("../supabase/migrations/20261214160000_phase12_recruitment_announcements_calendar.sql", import.meta.url), "utf8");

test("the date helper and recruitment model load before the recruitment app", t => {
  if (!page) { t.skip("the isolated local checkout contains no application shell; the CI checkout tests index.html"); return; }
  const time = page.indexOf("src/crm-time.js");
  const model = page.indexOf("src/recruitment-model.js");
  const app = page.indexOf("src/recruitment.js");
  assert.ok(time >= 0 && model >= 0 && app >= 0);
  assert.ok(time < app && model < app);
});

test("the recruitment module exposes exactly the four requested tabs", () => {
  const nav = source.match(/<div class="cc-rec-tabs"[\s\S]*?<\/div>/)?.[0] || "";
  const tabs = [...nav.matchAll(/data-rec-tab="(overview|candidates|acquisition|calendar)"/g)].map(match => match[1]);
  assert.deepEqual(tabs, ["overview", "candidates", "acquisition", "calendar"]);
  assert.doesNotMatch(source, /data-rec-tab="(?:tasks|quests|actions)"/);
});

test("campaign and candidate creation are safe to retry after an uncertain response", () => {
  assert.match(source, /name="creation_request_id"/);
  assert.match(source, /name="submission_request_id"/);
  assert.match(source, /creation_request_id:requestId/);
  assert.match(source, /submission_request_id:requestId/);
  assert.match(migration, /crm_recruitment_campaigns_creation_request_id_key/);
  assert.match(migration, /crm_recruitment_candidates_submission_request_id_key/);
});

test("an existing task is mapped to the agenda rather than created again", () => {
  assert.match(source, /activity_type:type,title:task\?\.title/);
  assert.match(source, /task_id:taskId\|\|null/);
  assert.match(migration, /crm_recruitment_agenda_activities_active_task_key/);
  assert.doesNotMatch(source, /from\("crm_manager_tasks"\)\.insert/);
});

test("Ghazi can read the shared agenda but only Sahra/admin can mutate it", () => {
  assert.match(source, /canEditCalendar=\(\)=>\["admin","rh"\]/);
  assert.match(migration, /crm_recruitment_can_manage_calendar\(\)/);
  assert.match(migration, /for insert to authenticated with check \(public\.crm_recruitment_can_manage_calendar\(\)\)/);
  assert.match(migration, /for update to authenticated using \(public\.crm_recruitment_can_manage_calendar\(\)\)/);
});

test("the undefined todayZurich reference is absent from recruitment", () => {
  assert.doesNotMatch(source, /todayZurich/);
  assert.match(source, /todayLocal\(\)/);
});

test("calendar input, storage and display use one UTC instant with local rendering", () => {
  assert.match(source, /localDateTimeToInstant\?\.\(value,zone\)/);
  assert.match(source, /starts_at:start\.toISOString\(\)/);
  assert.match(source, /dateTime\(i\.starts_at\)/);
  assert.doesNotMatch(source, /Heures affichées selon le fuseau suisse/);
});

