import test from "node:test";
import assert from "node:assert/strict";
import { wakeBody, wakeConfig, githubWake } from "../supabase/functions/_shared/dot-wake.mjs";

test("wake payload contains no CRM data and requires explicit configuration", () => {
  const body = wakeBody("11111111-1111-4111-8111-111111111111");
  assert.match(body,/^Nouveau message disponible dans le CRM\./);
  assert.throws(() => wakeBody("crm-id"));
  assert.equal(wakeConfig(() => undefined),null);
});

test("GitHub wake validates private draft target and reconciles a lost response", async () => {
  const pair=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,
    publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
  const bytes=new Uint8Array(await crypto.subtle.exportKey("pkcs8",pair.privateKey));
  const key="-----BEGIN PRIVATE KEY-----\n"+Buffer.from(bytes).toString("base64")+"\n-----END PRIVATE KEY-----";
  const config={pr:3,app:"12",installation:"34",key};
  const nonce="11111111-1111-4111-8111-111111111111";
  let posts=0, stored=[];
  const fetcher=async(url,options)=>{
    const p=new URL(url).pathname;
    const result=x=>new Response(JSON.stringify(x),{status:200});
    if(p.includes("/access_tokens"))return result({token:"fixture"});
    if(p.endsWith("/pulls/3"))return result({state:"open",draft:true,head:{ref:"dot-wake-only"}});
    if(p.endsWith("/comments")){
      if(options.method==="POST"){posts++;const body=JSON.parse(options.body).body;
        stored.push({body,performed_via_github_app:{id:12}});return result(stored.at(-1));}
      return result(stored);
    }
    return result({private:true});
  };
  await githubWake(config,nonce,fetcher);
  await githubWake(config,nonce,fetcher);
  assert.equal(posts,1);
  assert.equal(stored[0].body,wakeBody(nonce));
  await assert.rejects(githubWake(config,nonce,async(url,opts)=>
    url.endsWith("/capsule-call-agent-coordination") ? new Response('{"private":false}') : fetcher(url,opts)));
});

test("database signal, access, deduplication and wake outbox", { skip: !process.env.PGLITE_MODULE }, async () => {
  const { PGlite } = await import(process.env.PGLITE_MODULE);
  const db = new PGlite();
  const sql = (await import("node:fs/promises")).readFile;
  const migration = await sql(new URL("../supabase/migrations/20261216093055_dot_operational_signals.sql",import.meta.url),"utf8");
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema cron;
      create function cron.schedule(text,text,text) returns bigint language sql as 'select 1::bigint';
      create table crm_dot_identities(auth_user_id uuid primary key,enabled boolean,revoked_at timestamptz,scopes text[],
        constraint crm_dot_identity_scopes_allowlist check (scopes is not null));
      create table crm_profiles(id uuid primary key,is_active boolean);
      create table crm_dot_recipients(profile_id uuid primary key,enabled boolean);
      create table crm_dot_threads(id uuid primary key default gen_random_uuid(),dedupe_key text unique,
        source_code text,title text,summary text,period_start date,period_end date,metrics jsonb,
        suggested_action text,related_path text,published_by_dot uuid,status text default 'open',updated_at timestamptz);
      create table crm_dot_thread_recipients(thread_id uuid,profile_id uuid,primary key(thread_id,profile_id));
      create table crm_dot_messages(id uuid primary key default gen_random_uuid(),thread_id uuid,
        sender_kind text,sender_auth_user_id uuid,idempotency_key text unique,body text);
      create table crm_manager_tasks(id uuid primary key,quest_id uuid,due_at date,status text,
        updated_at timestamptz,metadata jsonb,source_key text,assigned_to_profile_id uuid);
      create function crm_dot_ack(uuid,uuid) returns boolean language sql as 'select true';
      create table crm_brokerlink_appointments(appointment_date date,status_value text,
        feedback_non_signature_reason text,synced_at timestamptz,campaign text);
      create function crm_dot_publish_alert(a uuid,k text,c text,t text,s text,f date,e date,m jsonb,
        action text,path text,recipients uuid[]) returns jsonb language plpgsql as $$
      declare id uuid;
      begin
        insert into crm_dot_threads(dedupe_key,source_code,title,summary,published_by_dot)
          values(k,c,t,s,a) returning crm_dot_threads.id into id;
        insert into crm_dot_thread_recipients values(id,recipients[1]);
        return jsonb_build_object('created',true,'threadId',id);
      end $$;
    `);
    await db.exec(migration);
    const dot="11111111-1111-4111-8111-111111111111", wael="22222222-2222-4222-8222-222222222222";
    await db.query("insert into crm_dot_identities values($1,true,null,array['signals.read','alerts.publish','followups.read','threads.read'])",[dot]);
    await db.query("insert into crm_profiles values($1,true)",[wael]);
    await db.query("insert into crm_dot_recipients values($1,true)",[wael]);
    await db.exec(`
      insert into crm_brokerlink_appointments
      select (now() at time zone 'Europe/Zurich')::date-2,
        case when i<=10 then 'effectue_non_signe' else 'lapin' end,
        case when i<=8 then 'impossible' when i<=10 then 'refus' else null end,now(),'LPP'
        from generate_series(1,30) i;
      insert into crm_brokerlink_appointments
      select (now() at time zone 'Europe/Zurich')::date-9,
        case when i<=20 then 'effectue_signe' else 'lapin' end,null,now(),'LPP'
        from generate_series(1,30) i;
      select crm_dot_refresh_signals();
    `);
    const count=async table => Number((await db.query("select count(*) n from "+table)).rows[0].n);
    assert.equal(await count("crm_dot_signal_versions"),0);
    await db.exec("update crm_dot_signal_rules set enabled=true,min_cases=5,min_coverage=0.8,min_change=5; select crm_dot_refresh_signals()");
    assert.equal(await count("crm_dot_signal_versions"),2);
    await db.exec("select crm_dot_refresh_signals()");
    assert.equal(await count("crm_dot_signal_versions"),2);
    const result=await db.query("select crm_dot_read_signals($1,0,50) v",[dot]);
    assert.equal(result.rows[0].v.length,2);
    const version=result.rows[0].v.find(x=>x.payload.rule==="presence").version;
    const publish=()=>db.query("select crm_dot_publish_signal($1,$2,$3,'À examiner','listen') v",[dot,version,wael]);
    const first=(await publish()).rows[0].v, second=(await publish()).rows[0].v;
    assert.equal(first.threadId,second.threadId);
    assert.equal(await count("crm_dot_signal_threads"),1);
    await db.query("insert into crm_dot_messages(thread_id,sender_kind,sender_auth_user_id,idempotency_key,body,dot_topic) values($1,'crm_user',$2,'test-message-1','Question','alert')",[first.threadId,wael]);
    assert.equal(await count("crm_dot_wake_outbox"),1);
    const human=(await db.query("select id from crm_dot_messages where sender_kind='crm_user'")).rows[0].id;
    await db.query("update crm_dot_messages set dot_topic='alert' where id=$1",[human]);
    await assert.rejects(db.query("select crm_dot_ack_after_reply($1,$2)",[dot,human]));
    await db.query("insert into crm_dot_messages(thread_id,sender_kind,sender_auth_user_id,idempotency_key,body,in_reply_to) values($1,'dot',$2,'test-answer-1','Réponse',$3)",[first.threadId,dot,human]);
    assert.equal((await db.query("select crm_dot_ack_after_reply($1,$2) ok",[dot,human])).rows[0].ok,true);
    const task="33333333-3333-4333-8333-333333333333";
    await db.query("insert into crm_manager_tasks values($1,null,current_date-1,'todo',now(),$2,'training-effectiveness:fixture',$3)",
      [task,JSON.stringify({dot_followup:{actualDate:"2026-12-01",indicator:"presence",participants:["fixture"]}}),wael]);
    const followups=(await db.query("select crm_dot_read_followups($1,null,null) v",[dot])).rows[0].v;
    assert.equal(followups.length,1); assert.equal(followups[0].overdue,true);
    assert.equal(followups[0].comparison,"trop tôt pour conclure");
    await db.query("insert into crm_dot_messages(thread_id,sender_kind,sender_auth_user_id,idempotency_key,body) values($1,'dot',$2,'test-message-2','Réponse')",[first.threadId,dot]);
    assert.equal(await count("crm_dot_wake_outbox"),1);
    await db.query("update crm_dot_identities set enabled=false where auth_user_id=$1",[dot]);
    await assert.rejects(db.query("select crm_dot_read_signals($1,0,50)",[dot]));
    await assert.rejects(publish());
  } finally { await db.close(); }
});
