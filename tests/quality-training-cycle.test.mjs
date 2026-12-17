import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
if (!process.env.PGLITE_MODULE) {
  test('quality training cycle SQL', {skip:'Set PGLITE_MODULE to an isolated PGlite installation'}, ()=>{});
} else {
const { PGlite } = await import(process.env.PGLITE_MODULE);
const db = new PGlite();
const run = (sql) => db.exec(sql);
const rows = async (sql) => (await db.query(sql)).rows;
const migration = await readFile(new URL('../supabase/migrations/20261217094338_quality_training_cycle.sql', import.meta.url), 'utf8');
await run(`
  create role anon; create role authenticated;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as
    $$select nullif(current_setting('test.uid',true),'')::uuid$$;
  create function auth.jwt() returns jsonb language sql stable as
    $$select coalesce(nullif(current_setting('test.jwt',true),''),'{}')::jsonb$$;
  create table crm_profiles(id uuid primary key,role text,is_active boolean);
  create table crm_quests(id uuid primary key,scope text,quest_type text);
  create function public.crm_quest_can_read(uuid) returns boolean language sql stable as $$select false$$;
  create function public.crm_role_has_module(text,text) returns boolean language sql stable as $$select true$$;
  create table crm_quest_taxonomy_links(taxonomy_key text primary key,taxonomy_group text not null,
    taxonomy_label text not null,parent_quest_id uuid references crm_quests(id) not null,
    created_by uuid references crm_profiles(id) not null,created_at timestamptz default now(),updated_at timestamptz default now());
  create table crm_quality_problem_cases(id uuid primary key default gen_random_uuid(),taxonomy_key text not null);
  create function crm_quality_can_manage() returns boolean language sql stable as
    $$select exists(select 1 from public.crm_profiles where id=auth.uid() and is_active
      and role=(auth.jwt()->'app_metadata'->>'role') and role in ('admin','responsable_formation','chef_plateau'))$$;
  create table crm_training_library(
    id uuid primary key default gen_random_uuid(),title text not null,description text default '',
    objectives text[] default '{}',content jsonb default '{}',taxonomy_keys text[] default '{}',
    created_by uuid references crm_profiles(id),created_at timestamptz default now(),
    updated_at timestamptz default now(),archived_at timestamptz);
  create table crm_training_materials(id uuid primary key default gen_random_uuid(),
    training_id uuid references crm_training_library(id));
  create table crm_manager_tasks(id uuid primary key default gen_random_uuid(),
    source_key text,metadata jsonb,status text,cancelled_reason text,updated_at timestamptz,
    quest_id uuid,outcome text);
  create table crm_quest_events(quest_id uuid,event_type text,payload jsonb);
  grant usage on schema public,auth to authenticated;
  grant select on crm_profiles to authenticated;
  grant select,insert,update on crm_training_library to authenticated;
  insert into crm_profiles values
    ('00000000-0000-0000-0000-000000000001','responsable_formation',true),
    ('00000000-0000-0000-0000-000000000002','chef_plateau',true);
`);
await run(migration);
await run(`
  select set_config('test.uid','00000000-0000-0000-0000-000000000001',false);
  select set_config('test.jwt','{"app_metadata":{"role":"responsable_formation"}}',false);
  insert into crm_quest_taxonomy_links(taxonomy_key,taxonomy_group,taxonomy_label)
    values ('quality:test','Test','Test'),('quality:empty','Test','Vide');
  insert into crm_training_library(id,title,content,taxonomy_keys,created_by) values
    ('10000000-0000-0000-0000-000000000001','Premier support','{"explanations":"Contenu"}',array['quality:test'],auth.uid()),
    ('10000000-0000-0000-0000-000000000002','Deuxième support','{"explanations":"Autre contenu"}',array['quality:test'],auth.uid()),
    ('10000000-0000-0000-0000-000000000003','Vide','{}',array['quality:empty'],auth.uid());
  insert into crm_manager_tasks(source_key,metadata,status) values
    ('quality-training:q:create','{"phase":"create","taxonomy_key":"quality:test"}','in_progress'),
    ('quality-training:q:deliver','{"phase":"deliver","taxonomy_key":"quality:test"}','todo');
`);
test('drafts are not available; validation requires pedagogical content', async () => {
  assert.deepEqual((await rows("select crm_training_candidates('quality:test') as c"))[0].c.available, []);
  await assert.rejects(run("select crm_training_validate_library('10000000-0000-0000-0000-000000000003')"));
});
test('case D reuses a newly validated training and keeps the cancelled preparation', async () => {
  await run("select crm_training_validate_library('10000000-0000-0000-0000-000000000001')");
  const choice=(await rows("select crm_training_candidates('quality:test') as c"))[0].c;
  assert.equal(choice.selected,'10000000-0000-0000-0000-000000000001');
  const tasks=await rows("select status,metadata from crm_manager_tasks order by source_key");
  assert.equal(tasks[0].status,'cancelled');
  assert.equal(tasks[1].metadata.selected_library_id,choice.selected);
});
test('multiple validated trainings require a choice; edits invalidate approval', async () => {
  await run("select crm_training_validate_library('10000000-0000-0000-0000-000000000002')");
  const choice=(await rows("select crm_training_candidates('quality:test') as c"))[0].c;
  assert.equal(choice.available.length,2);
  assert.equal(choice.selected,null);
  await run("update crm_training_library set content='{}' where id='10000000-0000-0000-0000-000000000002'");
  assert.equal((await rows("select crm_training_candidates('quality:test') as c"))[0].c.available.length,1);
});
test('quality manager cannot approve a training', async () => {
  await run(`select set_config('test.uid','00000000-0000-0000-0000-000000000002',false);
    select set_config('test.jwt','{"app_metadata":{"role":"chef_plateau"}}',false);`);
  await assert.rejects(run("select crm_training_validate_library('10000000-0000-0000-0000-000000000002')"));
});
test('renaming a category preserves its ID and training association', async () => {
  const before=(await rows("select id from crm_quest_taxonomy_links where taxonomy_key='quality:test'"))[0].id;
  await run("update crm_quest_taxonomy_links set taxonomy_label='Libellé modifié' where taxonomy_key='quality:test'");
  const linked=await rows("select taxonomy_id from crm_training_taxonomy_links where training_id='10000000-0000-0000-0000-000000000001'");
  assert.equal(linked[0].taxonomy_id,before);
  await assert.rejects(run("update crm_quest_taxonomy_links set taxonomy_key='changed' where taxonomy_key='quality:test'"));
});
test('unknown or archived categories cannot be attached to new training', async () => {
  await assert.rejects(run("insert into crm_training_library(title,taxonomy_keys) values ('Inconnu',array['unknown'])"));
  await run("update crm_quest_taxonomy_links set archived_at=now() where taxonomy_key='quality:empty'");
  await assert.rejects(run("insert into crm_training_library(title,taxonomy_keys) values ('Archivé',array['quality:empty'])"));
});
test('changing a support revokes its approval', async () => {
  await run("insert into crm_training_materials(training_id) values ('10000000-0000-0000-0000-000000000001')");
  assert.equal((await rows("select validated_at from crm_training_library where id='10000000-0000-0000-0000-000000000001'"))[0].validated_at,null);
});
test('individual control needs a later listen for the same attendee', async () => {
  await run(`insert into crm_manager_tasks(id,source_key,metadata,status,quest_id,outcome) values (
    '20000000-0000-0000-0000-000000000001','training-effectiveness:session:42',
    '{"dot_followup":{"actualDate":"2026-12-01","participants":["42"]}}','todo',
    '30000000-0000-0000-0000-000000000001','Compte rendu');
    insert into crm_quest_events values ('30000000-0000-0000-0000-000000000001','observation_added',
      '{"employee_id":"43","observation_id":"listen","observed_at":"2026-12-04T12:00:00Z"}');`);
  const update=`update crm_manager_tasks set status='done',
    metadata=metadata||'{"control":{"behavior":"improved","observation_id":"listen"}}'
    where id='20000000-0000-0000-0000-000000000001'`;
  await assert.rejects(run(update));
  await run(`insert into crm_quest_events values ('30000000-0000-0000-0000-000000000001','observation_added',
    '{"employee_id":"42","observation_id":"listen","observed_at":"2026-12-04T12:00:00Z"}');`);
  await run(update);
  assert.equal((await rows("select metadata->'control'->>'behavior' as b from crm_manager_tasks where source_key='training-effectiveness:session:42'"))[0].b,'improved');
});
test('inconclusive control can be documented without inventing a listen', async () => {
  await run(`insert into crm_manager_tasks(source_key,metadata,status,outcome) values (
    'training-effectiveness:session:44',
    '{"dot_followup":{"actualDate":"2026-12-01","participants":["44"]}}','todo','Aucun appel disponible');`);
  await run(`update crm_manager_tasks set status='done',metadata=metadata||'{"control":{"behavior":"inconclusive"}}'
    where source_key='training-effectiveness:session:44'`);
});
test.after(async()=>db.close());
}
