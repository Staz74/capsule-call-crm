import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../src/dot-reader-operations.js", import.meta.url), "utf8");
function setup() {
  const elements = new Map(), calls = [], storage = new Map();
  class Element {
    constructor() { this.children = []; this.dataset = {}; this.style = {}; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    add(item) { this.children.push(item); if (!this.value) this.value = item.value; }
  }
  const document = {
    getElementById(id) { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); },
    createElement() { return new Element(); },
  };
  const context = { window: {}, document, confirm: () => true,
    Option: function(label, value) { this.label = label; this.value = value; },
    localStorage: { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v) } };
  vm.runInNewContext(source, context);
  const api = context.window.CapsuleDotOperations;
  api.init(async (action, values) => {
    calls.push({ action, values });
    if (action === "dot-recipients") return { recipients: [{ display_name: "Wael", id: "verified-id" }] };
    if (action === "dot-send") return { created: true, threadId: "thread" };
    if (action === "dot-signals") return { signals: [], nextCursor: 0 };
    return { followups: [], nextCursor: null };
  }, () => "00000000-0000-4000-8000-000000000001");
  return { api, calls, el: document.getElementById };
}
test("operational reader makes no calls on initialization and reads scoped endpoints on demand", async () => {
  const { calls, el } = setup();
  assert.equal(calls.length, 0);
  const b = el("readSignals");
  b.onclick({ currentTarget: b });
  await new Promise(resolve => setImmediate(resolve));
  const f = el("readFollowups");
  f.onclick({ currentTarget: f });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(c => c.action), ["dot-signals", "dot-followups"]);
});
test("private diagnostic uses the authorized Wael recipient and a stable idempotency key", async () => {
  const { calls, el } = setup();
  const b = el("testPublication");
  await b.onclick({ currentTarget: b });
  await b.onclick({ currentTarget: b });
  const sends = calls.filter(c => c.action === "dot-send");
  assert.equal(sends.length, 2);
  assert.equal(sends[0].values.recipientId, "verified-id");
  assert.equal(sends[0].values.topic, "general");
  assert.equal(sends[0].values.idempotencyKey, sends[1].values.idempotencyKey);
});
