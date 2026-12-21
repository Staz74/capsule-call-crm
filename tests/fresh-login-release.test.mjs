import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../src/crm-release-watch.js", import.meta.url), "utf8");
function fixture(build, { flush = true, ok = true } = {}) {
  const calls = [], window = {
    crmFlushAllPending: async () => flush,
    setInterval() {}, addEventListener() {}
  };
  const location = { href:"https://capsule-call.com/?x=1#tasks", replace: url => calls.push(url) };
  const document = {
    currentScript: { src:"https://capsule-call.com/src/crm-release-watch.js?v=old" },
    baseURI: "https://capsule-call.com/", visibilityState: "hidden", addEventListener() {}
  };
  const fetch = async (url, options) => {
    calls.push({ url:String(url), options });
    return { ok, json:async () => ({ build }) };
  };
  vm.runInNewContext(source, { window, document, location, fetch, URL, Date });
  return { window, calls };
}
test("every login checks the uncached release", async () => {
  const f = fixture("old");
  assert.equal(await f.window.crmEnsureCurrentRelease(), true);
  assert.equal(await f.window.crmEnsureCurrentRelease(), true);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].options.cache, "no-store");
});
test("an outdated page reloads without losing the route", async () => {
  const f = fixture("new");
  assert.equal(await f.window.crmEnsureCurrentRelease(), false);
  assert.match(f.calls[1], /_ccv=/);
  assert.match(f.calls[1], /#tasks$/);
});
test("unsynced changes prevent reloading", async () => {
  const f = fixture("new", { flush:false });
  await assert.rejects(() => f.window.crmEnsureCurrentRelease(), /synchroniser/);
  assert.equal(f.calls.length, 1);
});
test("an unavailable release check does not claim freshness", async () => {
  const f = fixture("old", { ok:false });
  await assert.rejects(() => f.window.crmEnsureCurrentRelease(), /Impossible de vérifier/);
});
