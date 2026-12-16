import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { wakeBody, wakeConfig, githubWake, privateKeyDer } from "../supabase/functions/_shared/dot-wake.mjs";
import { generateKeyPairSync, createPrivateKey } from "node:crypto";

test("accepts GitHub RSA PEM and PKCS8", () => {
  const {privateKey} = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const rsa = privateKey.export({type:"pkcs1",format:"pem"});
  const pkcs8 = privateKey.export({type:"pkcs8",format:"pem"});
  for (const value of [rsa, rsa.replace(/\n/g,"\\n"), pkcs8]) {
    const restored = createPrivateKey({key:Buffer.from(privateKeyDer(value)),format:"der",type:"pkcs8"});
    assert.deepEqual(restored.export({format:"der",type:"pkcs8"}),privateKey.export({format:"der",type:"pkcs8"}));
  }
});

test("neutral wake and disabled by default", () => {
  assert.equal(wakeConfig(() => undefined), null);
  assert.deepEqual(wakeConfig(name => name === "DOT_WAKE_APP_PKCS8" ? "fixture" : undefined),
    {pr:3,app:"6247412",installation:"193609740",key:"fixture"});
  assert.equal(wakeConfig(name => name === "DOT_WAKE_APPROVED" ? "false" : "fixture"), null);
  assert.throws(() => wakeBody("not-a-nonce"));
  assert.equal(wakeBody("11111111-1111-4111-8111-111111111111"), "Nouveau message disponible dans le CRM.\n\n<!-- delivery:11111111-1111-4111-8111-111111111111 -->");
});

test("private app target and retry reconciliation", async () => {
  const pair = await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
  const key = Buffer.from(await crypto.subtle.exportKey("pkcs8",pair.privateKey)).toString("base64");
  const cfg={pr:3,app:"12",installation:"34",key};
  const nonce="11111111-1111-4111-8111-111111111111";
  const comments=[]; let posts=0;
  const fetcher=async (url,opts) => {
    const path=new URL(url).pathname;
    const result=x=>new Response(JSON.stringify(x));
    if(path.includes("/access_tokens")) { assert.deepEqual(JSON.parse(opts.body),{repositories:["capsule-call-agent-coordination"],permissions:{issues:"write",pull_requests:"read"}}); return result({token:"fixture"}); }
    if(path.endsWith("/pulls/3")) return result({state:"open",draft:true,head:{ref:"dot-wake-only"}});
    if(path.endsWith("/comments")) {
      if(opts.method==="POST") { posts++; const c={body:JSON.parse(opts.body).body,performed_via_github_app:{id:12}};comments.push(c);return result(c); }
      return result(comments);
    }
    return result({private:true});
  };
  await githubWake(cfg,nonce,fetcher); await githubWake(cfg,nonce,fetcher);
  assert.equal(posts,1); assert.equal(comments[0].body,wakeBody(nonce));
  await assert.rejects(githubWake(cfg,nonce,async (url,opts) => url.endsWith("/capsule-call-agent-coordination") ? new Response('{"private":false}') : fetcher(url,opts)));
});

test("database wake is human-only and idempotent", {skip:!process.env.PGLITE_MODULE}, async () => {
  const {PGlite}=await import(process.env.PGLITE_MODULE); const db=new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema cron; create function cron.schedule(text,text,text) returns bigint language sql as 'select 1::bigint';
      create table crm_dot_identities(auth_user_id uuid,enabled boolean,revoked_at timestamptz,scopes text[]);
      create table crm_profiles(id uuid,is_active boolean);
      create table crm_dot_recipients(profile_id uuid,enabled boolean);
      create table crm_dot_threads(id uuid primary key,published_by_dot uuid,status text);
      create table crm_dot_thread_recipients(thread_id uuid,profile_id uuid);
      create table crm_dot_messages(id uuid primary key,thread_id uuid,sender_kind text,sender_auth_user_id uuid);
      create function crm_dot_ack(uuid,uuid) returns boolean language sql as 'select true';`);
    await db.exec(await readFile(new URL("../supabase/migrations/20261216101520_dot_private_wake.sql",import.meta.url),"utf8"));
    const t="11111111-1111-4111-8111-111111111111", d="22222222-2222-4222-8222-222222222222", w="33333333-3333-4333-8333-333333333333", m="44444444-4444-4444-8444-444444444444";
    await db.query("insert into crm_dot_threads values($1,$2,'open')",[t,d]);
    await db.query("insert into crm_dot_messages(id,thread_id,sender_kind,sender_auth_user_id,dot_topic) values($1,$2,'crm_user',$3,'statistics')",[m,t,w]);
    await db.query("insert into crm_dot_messages(id,thread_id,sender_kind,sender_auth_user_id) values(gen_random_uuid(),$1,'dot',$2)",[t,d]);
    await db.query("insert into crm_dot_messages(id,thread_id,sender_kind,sender_auth_user_id) values(gen_random_uuid(),$1,'crm_user',$2)",[t,w]);
    assert.equal(Number((await db.query("select count(*) n from crm_dot_wake_outbox")).rows[0].n),1);
    const claimed=await db.query("select * from crm_dot_claim_wakes()"); assert.equal(claimed.rows.length,1);
    assert.equal((await db.query("select * from crm_dot_claim_wakes()")).rows.length,0);
    await db.query("select crm_dot_finish_wake($1,true)",[m]);
    assert.equal((await db.query("select * from crm_dot_claim_wakes()")).rows.length,0);
  } finally { await db.close(); }
});

