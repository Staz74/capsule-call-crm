import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

test("les doublons historiques restent intacts sans bloquer une clôture indépendante", { skip: !process.env.PGLITE_MODULE }, async () => {
  const mod = process.env.PGLITE_MODULE;
  const { PGlite } = await import(mod.startsWith("file:") ? mod : pathToFileURL(mod).href);
  const sql = await readFile(new URL("../supabase/migrations/20261228144500_preserve_legacy_task_history.sql", import.meta.url), "utf8");
  const prior = await readFile(new URL("../supabase/migrations/20261224050050_atomic_daily_task_completion.sql", import.meta.url), "utf8");
  const start = prior.indexOf("create or replace function public.crm_guard_daily_completion_evidence()");
  const end = prior.indexOf("create trigger crm_guard_daily_completion_evidence", start);
  assert.ok(start >= 0 && end > start);
  const original = prior.slice(start, end);
  const db = new PGlite();
  try {
    await db.exec("create table public.crm_state(state_key text primary key,payload jsonb not null)");
    const a = {id:"history-a",taskId:"auto:listen:fixture:2026-12-01:1",details:{sourceId:"source-a"}};
    const b = {id:"history-b",taskId:a.taskId,details:{sourceId:"source-b"}};
    const c = {id:"history-c",taskId:"auto:coach:fixture:2026-12-02:1",details:{sourceId:"source-c"}};
    const d = {id:"history-d",taskId:"auto:listen:fixture:2026-12-03:1",details:{sourceId:"source-d"}};
    const update = async items => db.query("update public.crm_state set payload=$1::jsonb where state_key='taskHistory'", [JSON.stringify(items)]);
    await db.query("insert into public.crm_state values ('taskHistory',$1::jsonb)", [JSON.stringify([a,b,c])]);
    await db.exec(original);
    await db.exec("create trigger guard before update of payload on public.crm_state for each row execute function public.crm_guard_daily_completion_evidence()");
    await assert.rejects(() => update([a,b,c,d]), /Compte rendu quotidien ambigu/);
    await db.exec(sql);
    await update([a,b,c,d]);
    const actual = (await db.query("select payload from public.crm_state where state_key='taskHistory'")).rows[0].payload;
    assert.deepEqual(actual,[a,b,c,d]);
    for (const changed of [[a,c,d], [{...a,details:{sourceId:"changed"}},b,c,d],
      [a,b,c,d,{...b,id:"new-id"}], [a,b,c,d,{...d,id:"new-id"}], [a,b,{...c,id:"changed"},d]]) {
      await assert.rejects(() => update(changed), /Compte rendu quotidien (ambigu|protégé)/);
    }
    await db.query("insert into public.crm_state values ('qualityHistory',$1::jsonb)", [JSON.stringify([
      {id:"q1",qualityTaskId:a.taskId},{id:"q2",qualityTaskId:a.taskId}
    ])]);
    await assert.rejects(() => db.query("update public.crm_state set payload=payload || '[{}]'::jsonb where state_key='qualityHistory'"), /Compte rendu quotidien ambigu/);
  } finally { await db.close(); }
});

test("un doublon identique ne peut pas être réduit lors d’un ajout", { skip: !process.env.PGLITE_MODULE }, async () => {
  const mod = process.env.PGLITE_MODULE;
  const { PGlite } = await import(mod.startsWith("file:") ? mod : pathToFileURL(mod).href);
  const sql = await readFile(new URL("../supabase/migrations/20261228144500_preserve_legacy_task_history.sql", import.meta.url), "utf8");
  const db = new PGlite();
  try {
    await db.exec("create table public.crm_state(state_key text primary key,payload jsonb not null)");
    const a={id:"a",taskId:"auto:coach:fixture:2026-12-01:1"};
    const b={id:"b",taskId:"auto:coach:fixture:2026-12-01:2"};
    await db.query("insert into public.crm_state values ('taskHistory',$1::jsonb)",[JSON.stringify([a,a])]);
    await db.exec(sql);
    await db.exec("create trigger guard before update of payload on public.crm_state for each row execute function public.crm_guard_daily_completion_evidence()");
    const update=items=>db.query("update public.crm_state set payload=$1::jsonb where state_key='taskHistory'",[JSON.stringify(items)]);
    await assert.rejects(()=>update([a,b]),/Compte rendu quotidien ambigu/);
    await update([a,a,b]);
    assert.deepEqual((await db.query("select payload from public.crm_state where state_key='taskHistory'")).rows[0].payload,[a,a,b]);
  } finally { await db.close(); }
});
