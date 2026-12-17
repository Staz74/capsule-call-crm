import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { hasDotScope } from "../supabase/functions/_shared/dot-policy.mjs";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");
const api = await read("supabase/functions/dot-api/index.ts");
const sql = await read("supabase/migrations/20261216075042_dot_private_threads.sql");
const reader = await read("src/dot-reader.js");

test("messaging scopes remain separate from LPP and revocable", () => {
  const identity = { enabled: true, revoked_at: null, scopes: ["metrics.lpp.read"] };
  for (const scope of ["threads.publish", "alerts.publish", "threads.read", "threads.reply"]) {
    assert.equal(hasDotScope(identity, scope), false);
    assert.equal(hasDotScope({ ...identity, scopes: [scope] }, scope), true);
    assert.equal(hasDotScope({ ...identity, scopes: [scope], enabled: false }, scope), false);
  }
});

test("private transport checks scopes and explicitly acknowledges messages", () => {
  for (const action of ["dot-recipients", "dot-send", "dot-inbox", "dot-ack", "dot-reply"]) {
    assert.ok(api.includes('body.action === "' + action + '"'));
    assert.ok(reader.includes('"' + action + '"') || action === "dot-reply" || action === "dot-ack");
  }
  assert.match(sql, /published_by_dot=p_actor/);
  assert.match(sql, /r\.enabled/);
  assert.match(sql, /on conflict\(dedupe_key\) do nothing/);
  assert.match(sql, /dot_read_at is null/);
  assert.match(sql, /from public, anon, authenticated/);
});

test("validation remains server protected and the widget uses claim and private replies", async () => {
  const widget = await read("src/dot-assistant.js");
  const validation = await read("supabase/migrations/20261216081305_dot_validate_alert.sql");
  assert.match(api, /body\.action === "inbox-validate"/);
  assert.match(validation, /v_thread\.claimed_by is distinct from p_actor/);
  assert.match(validation, /from public, anon, authenticated/);
  assert.match(widget, /invoke\("inbox-claim", \{ threadId: thread\.id \}\)/);
  assert.match(widget, /invoke\("inbox-reply", \{ threadId: thread\.id, message, topic: pending\.topic, idempotencyKey: pending\.key \}\)/);
  assert.match(widget, /invoke\("inbox-validate", \{ threadId: thread\.id \}\)/);
  assert.match(widget, /result\.confirmed !== true \|\| result\.threadId !== thread\.id/);
  assert.match(api, /body\.action === "inbox-history"/);
  assert.match(api, /\.eq\("kind", "alert"\)\.eq\("status", "resolved"\)/);
  assert.match(reader, /dotAction\("dot-send", lastPublication\)/);
});
