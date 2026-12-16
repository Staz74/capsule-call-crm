import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
import progress from "../src/quest-operational-progress.js";

test("validation rate excludes busy and aggregates volumes",()=>{
  const row=(validated,refused,answered,busy)=>({complete:true,validated,refused,answered,busy});
  assert.equal(progress.validationRate([row(11,129,150,10)]).value.toFixed(1),"7.9");
  assert.equal(progress.validationRate([row(10,102,120,8)]).value.toFixed(1),"8.9");
  assert.equal(progress.validationRate([row(11,129,150,10),row(10,102,120,8)]).value,2100/252);
  assert.equal(progress.validationRate([row(0,0,8,8)]),null);
  assert.equal(progress.validationRate([row(1,2,4,0),{complete:false}]),null);
  assert.equal(progress.forQuest("quest:main:appointment-validation-rate",{}).value,"Non disponible");
});

test("audiences, direct access and admin-only deletion", {skip:!process.env.PGLITE_MODULE},async()=>{
  const modulePath=process.env.PGLITE_MODULE;
  const {PGlite}=await import(modulePath.startsWith("file:")?modulePath:pathToFileURL(resolve(modulePath)).href);
  const db=new PGlite();
  const ids={anna:"10000000-0000-4000-8000-000000000001",myriam:"10000000-0000-4000-8000-000000000002",
    sahra:"10000000-0000-4000-8000-000000000003",wael:"10000000-0000-4000-8000-000000000004",
    razi:"10000000-0000-4000-8000-000000000005",other:"10000000-0000-4000-8000-000000000006",
    ops:"20000000-0000-4000-8000-000000000001",rec:"20000000-0000-4000-8000-000000000002",
    side:"20000000-0000-4000-8000-000000000003"};
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth;
      create function auth.jwt() returns jsonb language sql stable as
        $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
      create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
      create function auth.role() returns text language sql stable as $$select auth.jwt()->>'role'$$;
      grant usage on schema auth to authenticated;
      create table auth.users(id uuid primary key);
      create table public.crm_profiles(id uuid primary key,display_name text,role text,is_active boolean);
      create function public.crm_role_has_module(text,text) returns boolean language sql stable as $$select true$$;
      create function public.crm_quest_role_ok(text[]) returns boolean language sql stable security definer as $$
        select exists(select 1 from public.crm_profiles p where p.id=auth.uid() and p.is_active
        and p.role=auth.jwt()->'app_metadata'->>'role' and p.role=any($1))$$;
      create table public.crm_quests(id uuid primary key default gen_random_uuid(),stable_key text unique,
        quest_type text,scope text,parent_quest_id uuid,title text,description text,objective text,
        success_criteria text,metric_key text,status text,origin text,creator_id uuid,
        owner_profile_ids uuid[] default '{}',participant_profile_ids uuid[] default '{}');
      create table public.crm_quest_events(quest_id uuid,actor_id uuid,event_type text,body text);
      create table public.crm_quest_links(quest_id uuid);
      create table public.crm_quest_taxonomy_links(parent_quest_id uuid);
      create function public.crm_quest_create_main(text,text,text,text,text,text[],text)
      returns uuid language plpgsql as $$
        declare result uuid;
        begin
          insert into public.crm_quests(quest_type,scope,title,status)
          values('main',$1,$2,'active') returning id into result;
          return result;
        end $$;
      alter table public.crm_quests enable row level security;
      grant select,insert,update on public.crm_quests to authenticated;
    `);
    const people=[["anna","Anna","chef_plateau"],["myriam","Myriam","responsable_formation"],
      ["sahra","Sahra","rh"],["wael","Wael","admin"],["razi","Razi","admin"],["other","Autre","rh"]];
    for(const [id,name,role] of people){
      await db.query("insert into auth.users values($1)",[ids[id]]);
      await db.query("insert into public.crm_profiles values($1,$2,$3,true)",[ids[id],name,role]);
    }
    await db.query("insert into public.crm_quests(id,stable_key,quest_type,scope,status) values($1,'phase4:main:presence','main','operations','active'),($2,'rec','main','recruitment','active')",[ids.ops,ids.rec]);
    await db.query("insert into public.crm_quests(id,quest_type,scope,parent_quest_id,status) values($1,'side','operations',$2,'active')",[ids.side,ids.ops]);
    await db.exec(await readFile(new URL("../supabase/migrations/20261216160000_quest_journal_final.sql",import.meta.url),"utf8"));
    await db.exec("create policy quest_read on public.crm_quests for select to authenticated using(public.crm_quest_can_read(id)); create policy quest_update on public.crm_quests for update to authenticated using(public.crm_quest_can_manage(id)) with check(public.crm_quest_can_manage(id));");
    const login=async(id,role)=>{
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:ids[id],role:"authenticated",app_metadata:{role}})]);
      await db.exec("set role authenticated");
    };
    const can=async id=>(await db.query("select public.crm_quest_can_read($1) allowed",[ids[id]])).rows[0].allowed;
    for(const [id,,role] of people){
      await login(id,role);
      assert.equal(await can("ops"),["anna","myriam","wael","razi"].includes(id),id+" ops");
      assert.equal(await can("rec"),["sahra","wael","razi"].includes(id),id+" rec");
      const visible=(await db.query("select id from public.crm_quests where id=$1",[ids.ops])).rows.length;
      assert.equal(visible,["anna","myriam","wael","razi"].includes(id)?1:0,id+" direct");
    }
    await login("anna","chef_plateau");
    await assert.rejects(db.query("select public.crm_quest_delete_main($1)",[ids.ops]));
    await assert.rejects(db.query("select public.crm_quest_create_main_with_track('operations','Test','','','',null,null,'conseil')"));
    await login("wael","admin");
    await assert.rejects(db.query("select public.crm_quest_create_main_with_track('operations','Test','','','',null,null,null)"));
    const created=(await db.query("select public.crm_quest_create_main_with_track('operations','Test conseiller','','','',null,null,'conseil') id")).rows[0].id;
    assert.equal((await db.query("select occupational_track from public.crm_quests where id=$1",[created])).rows[0].occupational_track,"conseil");
    await db.query("select public.crm_quest_delete_main($1)",[ids.ops]);
    await db.query("select public.crm_quest_delete_main($1)",[ids.ops]);
    await login("anna","chef_plateau");
    assert.equal(await can("ops"),false);
    assert.equal(await can("side"),true);
    await db.exec("reset role");
    assert.equal((await db.query("select count(*)::int n from public.crm_quest_events")).rows[0].n,1);
  } finally {await db.close();}
});
