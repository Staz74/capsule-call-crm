import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, existsSync} from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const index = read("index.html");
const ui = read("src/people-modules-v2.js");
const css = read("src/people-modules-v2.css");

test("people V2 assets and presentation are wired once", () => {
  for (const file of ["src/employees-v2.css", "src/people-modules-v2.css", "src/people-modules-v2.js"]) {
    assert.equal(index.split(file).length - 1, 1, file);
  }
  for (const name of ["collaborateurs", "onboarding", "performance", "qualite"]) {
    const file = "assets/" + name + "-hero.webp";
    assert.ok(existsSync(new URL("../" + file, import.meta.url)), file);
    const bytes = readFileSync(new URL("../" + file, import.meta.url));
    assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
    assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
    assert.ok(css.includes(name + "-hero.webp"), file);
  }
});

test("existing controls and salary visibility remain connected", () => {
  for (const id of ["empSearch", "statusFilter", "roleFilter", "profileContent", "onboardingTable",
    "onboardingDetail", "performanceFrom", "performanceTo", "qualityEmployeeFilter"]) {
    assert.equal(index.split('id="' + id + '"').length - 1, 1, id);
  }
  assert.match(index, /crmCanPage\?\.\("payroll"\)===true/);
  for (const selector of ["data-onboard-status", "data-onboard-note", "data-enter-production",
    "data-validate-autonomy", "data-profile-tab", "data-quality-tab"]) {
    assert.ok(index.includes(selector), selector);
  }
});

test("the presentation reuses onboarding actions and does not access a database", () => {
  assert.match(ui, /originalDetail\.call/);
  assert.match(ui, /originalList\.apply/);
  assert.match(ui, /aria-expanded/);
  assert.match(ui, /MutationObserver/);
  assert.doesNotMatch(ui, /fetch\(|\b(?:db|supabase|client)\.(?:from|rpc)\(|createClient\(/);
  assert.match(css, /prefers-reduced-motion/);
});
