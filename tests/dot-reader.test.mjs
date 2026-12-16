import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../dot-reader.html", import.meta.url), "utf8");
const script = await readFile(new URL("../src/dot-reader.js", import.meta.url), "utf8");

test("Dot reader is a minimal static sign-in shell with a restrictive policy", () => {
  assert.match(html, /name="robots" content="noindex,nofollow,noarchive"/);
  assert.match(html, /script-src 'self'/);
  assert.match(html, /connect-src https:\/\/sfetljjrbwlxigcneiib\.supabase\.co/);
  assert.match(html, /src\/dot-reader\.js/);
  assert.doesNotMatch(html, /<script\s+nonce=/i);
  assert.doesNotMatch(html, /<input[^>]+value=/i);
});

test("Dot reader calls only the scoped LPP action and does not inject stored data as HTML", () => {
  assert.match(script, /action: "metrics-lpp"/);
  assert.match(script, /Authorization: `Bearer \$\{session\.access_token\}`/);
  assert.match(script, /localStorage\.setItem\(storageKey/);
  assert.match(script, /localStorage\.removeItem\(storageKey/);
  assert.doesNotMatch(script, /\binnerHTML\b|\beval\s*\(|console\.(?:log|info|error)/);
  assert.doesNotMatch(script, /salary|payroll|crm_state/i);
});
