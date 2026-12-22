import fs from "node:fs/promises";
import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
// Exécuter uniquement dans PGlite en mémoire, jamais sur une base distante.
const modulePath=process.env.PGLITE_MODULE;
const {PGlite}=await import(modulePath?pathToFileURL(modulePath).href:"@electric-sql/pglite");
const db=new PGlite();
const exec=s=>db.exec(s), q=async(s,p=[])=> (await db.query(s,p)).rows;
await exec(`
create role anon; create role authenticated;
create schema auth;
grant usage on schema auth to authenticated;
create table auth.users(id uuid primary key);
insert into auth.users values ('a3013e8a-506d-4dc8-9a32-25dd3ef5ecfa');
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
create function auth.jwt() returns jsonb language sql stable as $$select jsonb_build_object('app_metadata',jsonb_build_object('role',current_setting('test.role',true)))$$;
create function auth.role() returns text language sql stable as $$select 'authenticated'::text$$;
create function public.crm_recruitment_can_manage() returns boolean language sql stable as $$select auth.uid() is not null and current_setting('test.role',true) in ('admin','rh','imperator')$$;
create function public.crm_recruitment_can_manage_calendar() returns boolean language sql stable as $$select auth.uid() is not null and current_setting('test.role',true) in ('admin','rh')$$;
create table public.crm_recruitment_campaigns(
 id uuid primary key default gen_random_uuid(),title text not null,job_title text,occupation text,platform text,
 published_on date,ad_url text,ad_text text default '',cost numeric check(cost>=0),currency text,status text,
 created_by uuid references auth.users(id),published_timezone text,updated_at timestamptz default now(),applications_received_total integer default 0,
 applications_counter_version bigint default 0,applications_last_observed_at timestamptz,applications_last_observed_by uuid
);
grant select on public.crm_recruitment_campaigns to authenticated;
create function public.crm_role_can_write_state(r text,k text) returns boolean language sql stable as $fn$select r in ('admin','rh','imperator') and k='candidates'$fn$;
create function public.crm_role_can_read_state(r text,k text) returns boolean language sql stable as $fn$select r in ('admin','rh','imperator') and k='archivedCandidates'$fn$;
create table public.crm_state(state_key text primary key,payload jsonb,updated_at timestamptz,updated_by uuid);
insert into public.crm_state(state_key,payload) values ('candidates','[]'),('archivedCandidates','[]');
create table public.crm_recruitment_candidates(id uuid primary key default gen_random_uuid(),status text not null,updated_at timestamptz default now(),
 legacy_candidate_id bigint unique,first_name text default 'Test',last_name text default 'Recette',email text default '',phone text default '',
 campaign_id uuid,occupation text default 'teleprospection',notes text default '',job_title text default 'Téléprospection');
create table public.crm_recruitment_interviews(id uuid primary key default gen_random_uuid(),candidate_id uuid references public.crm_recruitment_candidates(id),
 starts_at timestamptz,duration_minutes integer,status text default 'scheduled',meet_url text default '',participants text default '',notes text default '',
 time_zone text default 'UTC',candidate_time_zone text default '',created_by uuid,updated_at timestamptz default now());
grant select on public.crm_recruitment_candidates,public.crm_recruitment_interviews to authenticated;
create unique index on public.crm_recruitment_interviews(candidate_id) where status='scheduled';
create table public.crm_recruitment_application_snapshots(
 id uuid primary key default gen_random_uuid(),campaign_id uuid,previous_total integer,new_total integer,
 delta integer,observed_from timestamptz,observed_at timestamptz default now(),recorded_by uuid,request_id uuid unique
);
`);
const old=await fs.readFile(new URL("../supabase/migrations/20261214160000_phase12_recruitment_announcements_calendar.sql",import.meta.url),"utf8");
const start=old.indexOf("create or replace function public.crm_recruitment_record_application_total");
await exec(old.slice(start,old.indexOf("$$;",start)+3));
const sql=await fs.readFile(new URL("../supabase/migrations/20261221155641_recruitment_publication_reminders.sql",import.meta.url),"utf8");
await exec(sql);
assert.equal(Number((await q("select count(*) n from crm_recruitment_channels"))[0].n),7);
await exec("select set_config('test.uid','a3013e8a-506d-4dc8-9a32-25dd3ef5ecfa',false),set_config('test.role','admin',false); set role authenticated;");
assert.equal((await q("select crm_publication_can_manage() ok"))[0].ok,true);
const job=(await q("select j.id from crm_recruitment_channel_jobs j join crm_recruitment_channels c on c.id=j.channel_id where c.name='Asako'"))[0].id;
const record=async(type,extra={},request=crypto.randomUUID())=>(await q("select crm_publication_record($1,$2::jsonb,$3) id",[job,JSON.stringify({type,date:new Date().toISOString().slice(0,10),...extra}),request]))[0].id;
const req=crypto.randomUUID(),id=await record("new",{zero_known:true},req);
assert.equal(await record("new",{zero_known:true},req),id);
let ad=(await q("select * from crm_recruitment_campaigns"))[0];
const count=async(value,version)=>(await q("select * from crm_recruitment_record_application_total($1,$2,$3,$4)",[ad.id,value,version,crypto.randomUUID()]))[0];
await count(24,0);
await record("renewed",{campaign_id:ad.id});
ad=(await q("select * from crm_recruitment_campaigns"))[0];
assert.equal(ad.applications_received_total,24);
assert.equal(ad.applications_known,true);
assert.equal((await count(27,1)).delta,3);
assert.equal((await count(27,2)).delta,0);
await record("new",{zero_known:false});
assert.equal((await q("select * from crm_recruitment_campaigns")).length,2);
assert.equal((await q("select * from crm_recruitment_campaigns where status='active'")).length,1);
assert.equal((await q("select status from crm_recruitment_campaigns where id=$1",[ad.id]))[0].status,"ended");
await record("review");
const review=(await q("select next_due_on::text next_due_on from crm_recruitment_channel_jobs where id=$1",[job]))[0];
assert.ok(review.next_due_on); 
const last=(await q("select last_event_on from crm_recruitment_channel_jobs where id=$1",[job]))[0].last_event_on;
const activeAd=(await q("select id from crm_recruitment_campaigns where status='active'"))[0].id;
const editJob=(await q("select * from crm_recruitment_channel_jobs where id=$1",[job]))[0];
const channel=(await q("select * from crm_recruitment_channels where id=$1",[editJob.channel_id]))[0];
await q("select crm_publication_save_channel($1,$2::jsonb)",[channel.id,JSON.stringify({...channel,jobs:[{...editJob,cadence_days:14}]})]);
assert.equal((await q("select next_due_on::text next_due_on from crm_recruitment_channel_jobs where id=$1",[job]))[0].next_due_on,review.next_due_on);
await q("select crm_publication_record($1,$2::jsonb,$3)",[job,JSON.stringify({type:"renewed",date:new Date().toISOString().slice(0,10),campaign_id:activeAd}),crypto.randomUUID()]);
const due=(await q("select next_due_on::text due,last_event_on::text last from crm_recruitment_channel_jobs where id=$1",[job]))[0];
assert.equal((Date.parse(due.due)-Date.parse(due.last))/86400000,14);
await record("review");
assert.equal((await q("select progress from crm_recruitment_channel_jobs where id=$1",[job]))[0].progress,"review");
const config={country:"Tunisie",name:"Groupe de recette",kind:"facebook",url:"https://www.facebook.com/groups/123456789",
 state:"active",reference_note:"Recette",jobs:[
  {job:"Téléprospection",occupation:"teleprospection",cadence_days:7,enabled:true},
  {job:"Conseiller",occupation:"conseiller",cadence_days:7,enabled:true}
 ]};
const cid=(await q("select crm_publication_save_channel(null,$1::jsonb) id",[JSON.stringify(config)]))[0].id;
const js=await q("select * from crm_recruitment_channel_jobs where channel_id=$1 order by job",[cid]);
assert.equal(js.length,2);
config.state="paused";config.jobs=js.map(j=>({...j}));
await q("select crm_publication_save_channel($1,$2::jsonb)",[cid,JSON.stringify(config)]);
assert.equal((await q("select state from crm_recruitment_channels where id=$1",[cid]))[0].state,"paused");
await q("select crm_publication_record($1,$2::jsonb,$3)",[js[0].id,JSON.stringify({type:"new",date:new Date().toISOString().slice(0,10)}),crypto.randomUUID()]);
const fb=(await q("select id from crm_recruitment_campaigns where channel_job_id=$1",[js[0].id]))[0].id;
await q("select crm_publication_comments($1,9)",[fb]);
assert.equal((await q("select facebook_comments_total from crm_recruitment_campaigns where id=$1",[fb]))[0].facebook_comments_total,9);
assert.equal((await q("select applications_received_total from crm_recruitment_campaigns where id=$1",[fb]))[0].applications_received_total,0);
await exec("reset role");
const candidate=(await q("insert into crm_recruitment_candidates(status) values('preselected') returning id"))[0].id;
await exec("set role authenticated");
const interview=(await q("select (crm_recruitment_save_interview(null,$1,$2::jsonb)).id id",[candidate,JSON.stringify({starts_at:new Date().toISOString(),duration_minutes:45})]))[0].id;
assert.equal((await q("select status from crm_recruitment_candidates where id=$1",[candidate]))[0].status,"interview_scheduled");
await q("select crm_recruitment_interview_status($1,'postponed')",[interview]);
assert.equal((await q("select status from crm_recruitment_candidates where id=$1",[candidate]))[0].status,"preselected");
await q("select crm_recruitment_save_interview($1,$2,$3::jsonb)",[interview,candidate,JSON.stringify({starts_at:new Date().toISOString(),duration_minutes:60})]);
await q("select crm_recruitment_interview_status($1,'completed')",[interview]);
assert.equal((await q("select status from crm_recruitment_candidates where id=$1",[candidate]))[0].status,"interview_done");
await exec("reset role");
await q("update crm_recruitment_candidates set status='retained' where id=$1",[candidate]);
await exec("set role authenticated");
const handoff=(await q("select crm_recruitment_handoff($1) id",[candidate]))[0].id;
assert.equal((await q("select crm_recruitment_handoff($1) id",[candidate]))[0].id,handoff);
await exec("reset role");
assert.equal((await q("select jsonb_array_length(payload) n from crm_state where state_key='candidates'"))[0].n,1);
await q("update crm_state set payload=(select payload from crm_state where state_key='candidates') where state_key='archivedCandidates'");
await exec("set role authenticated");
await assert.rejects(()=>q("select crm_recruitment_handoff($1)",[candidate]),/candidate_archived/);
await exec("select set_config('test.role','employee',false)");
await assert.rejects(()=>q("select crm_recruitment_interview_status($1,'cancelled')",[interview]),/not_allowed/);
await assert.rejects(()=>q("select crm_recruitment_edit_campaign($1,'{}')",[activeAd]),/not_allowed/);
await assert.rejects(()=>record("new"),/not_allowed/);
assert.equal((await q("select * from crm_recruitment_channels")).length,0);
await exec("select set_config('test.role','rh',false)");
assert.equal((await q("select crm_publication_can_manage() ok"))[0].ok,true);
await db.close();
console.log("SQL : 7 canaux, droits admin/RH, refus tiers, rejeu, renouvellement et validation vérifiés.");
