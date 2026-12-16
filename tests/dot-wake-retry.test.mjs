import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("retry requires the Vault credential and is restricted to the service role", {skip:!process.env.PGLITE_MODULE}, async () => {
  const {PGlite}=await import(process.env.PGLITE_MODULE);
  const db=new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema vault; create table vault.decrypted_secrets(name text,decrypted_secret text);
      insert into vault.decrypted_secrets values('dot_wake_retry_secret',repeat('a',64));`);
    const file=new URL("../supabase/migrations/20261216121248_dot_wake_retry_guard.sql",import.meta.url);
    await db.exec(await readFile(file,"utf8"));
    assert.equal((await db.query("select crm_dot_wake_retry_allowed($1) ok",["a".repeat(64)])).rows[0].ok,true);
    assert.equal((await db.query("select crm_dot_wake_retry_allowed($1) ok",["b".repeat(64)])).rows[0].ok,false);
    await db.exec("set role authenticated");
    await assert.rejects(db.query("select crm_dot_wake_retry_allowed($1)",["a".repeat(64)]));
  } finally { await db.close(); }
});
