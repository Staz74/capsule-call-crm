import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync(new URL("../src/recruitment.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/recruitment-v2.css", import.meta.url), "utf8");
test("candidate creation can open the shared scheduling form after saving", () => {
  assert.match(source, /data-rec-create-schedule/);
  assert.match(source, /event\?\.submitter\?\.hasAttribute\("data-rec-create-schedule"\)/);
  assert.match(source, /calendarInterviewForm\(null,candidate\.id\)/);
  assert.match(source, /await handler\(f,e\)/);
});
test("candidate profile opens the same scheduling form and reuses an existing interview", () => {
  assert.match(source, /data-rec-action="candidate-schedule"/);
  assert.match(source, /case"candidate-schedule":\{const existing=interviews\.find/);
  assert.match(source, /calendarInterviewForm\(existing\|\|null,id\)/);
});
test("Google invitation is prominent and requires a connected account", () => {
  assert.match(source, /class="cc-rec-google-option"/);
  assert.match(source, /googleConnection\?\.status!=="connected"\?"disabled"/);
  assert.match(css, /cc-rec-google-option input\[type=checkbox\]/);
});
