import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const script = read("src/motion-presentation.js");
test("presentation is wired once and respects reduced motion", () => {
  const html = read("index.html");
  assert.equal((html.match(/src\/motion-presentation\.js/g) || []).length, 1);
  assert.equal((html.match(/src\/motion-presentation\.css/g) || []).length, 1);
  assert.match(script, /prefers-reduced-motion/);
  assert.match(read("src/motion-presentation.css"), /prefers-reduced-motion/);
});
test("presentation does not call business services or change form actions", () => {
  assert.doesNotMatch(script, /\b(fetch|XMLHttpRequest|supabase|rpc|stopPropagation)\b/);
  assert.match(script, /if \(event\.key === "Escape"\) \{\s*event\.preventDefault\(\)/);
  assert.match(script, /pointer: fine/);
  assert.match(script, /aria-hidden/);
});
