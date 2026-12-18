import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
if(!process.env.PGLITE_MODULE){
  test("quality closure SQL",{skip:"Set PGLITE_MODULE to an isolated PGlite installation"},()=>{});
}else{
  const {PGlite}=await import(process.env.PGLITE_MODULE),db=new PGlite();
  const run=sql=>db.exec(sql),rows=async sql=>(await db.query(sql)).rows;
  await run(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema storage;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('test.jwt',true),''),'{}')::jsonb$$;
    create table crm_profiles(id uuid primary key,role text,is_active boolean);
    create table crm_training_library(id uuid primary key default gen_random_uuid(),content jsonb default '{}',
      taxonomy_keys text[] default '{}',archived_at timestamptz,validated_at timestamptz,validated_by uuid,updated_at timestamptz);
    create table crm_training_materials(training_id uuid);
    create table crm_quest_taxonomy_links(taxonomy_key text primary key,archived_at timestamptz);
    create table storage.objects(bucket_id text,name text,metadata jsonb);
    create table crm_quests(id uuid primary key default gen_random_uuid(),quest_type text,scope text,parent_quest_id uuid,
      title text,description text,objective text,success_criteria text,category text,xp_reward int,creator_id uuid,
      owner_profile_ids uuid[],participant_profile_ids uuid[],affected_employee_ids text[],status text,origin text,
      taxonomy_key text,taxonomy_label text,occupational_track text);
    create table crm_quest_links(quest_id uuid,link_type text,source_id text,created_by uuid,unique(quest_id,link_type,source_id));
    create table crm_quest_events(quest_id uuid,actor_id uuid,event_type text,body text,payload jsonb);
    create table crm_quality_problem_cases(id uuid primary key,employee_id text,quest_id uuid);
    create table crm_manager_tasks(id uuid primary key default gen_random_uuid(),task_type text,title text,description text,
      creator_id uuid,assigned_to_profile_id uuid,assigned_to_role text,due_at date,status text,origin text,
      related_entity_type text,related_entity_id text,quest_id uuid,source_key text unique,metadata jsonb,updated_at timestamptz default now());
    create table crm_state(state_key text primary key,payload jsonb);
    create table crm_dot_comparison_settings(singleton boolean primary key,approved boolean,min_days int,min_cases int,min_coverage numeric);
    insert into crm_dot_comparison_settings values(true,false,null,null,null);
    create table crm_brokerlink_appointments(appointment_date date,campaign text,status_value text,
      feedback_details jsonb,caller_employee_id text,counselor_employee_id text,brokerlink_appointment_id text);
    create table crm_dot_identities(auth_user_id uuid primary key,enabled boolean,revoked_at timestamptz,scopes text[],
      constraint crm_dot_identity_scopes_allowlist check(scopes <@ array['metrics.lpp.read','metrics.read','threads.publish',
      'threads.read','threads.reply','alerts.publish','signals.read','followups.read']::text[]));
    create table crm_dot_threads(id uuid primary key,kind text,status text,claimed_by uuid,claimed_at timestamptz,
      updated_at timestamptz,title text,summary text,suggested_action text);
    create table crm_dot_signal_versions(version bigint primary key,signal_key text,payload jsonb);
    create table crm_dot_signal_threads(thread_id uuid,last_version bigint);
    create table crm_dot_thread_recipients(thread_id uuid,profile_id uuid);
    create function crm_quality_can_manage() returns boolean language sql stable as
      $$select exists(select 1 from public.crm_profiles where id=auth.uid() and is_active and role in ('admin','responsable_formation'))$$;
    create function crm_role_has_module(text,text) returns boolean language sql stable as
      $$select coalesce(nullif(current_setting('test.documents',true),'')::boolean,true)$$;
    create function crm_quest_can_read(uuid) returns boolean language sql stable as $$select true$$;
    create function crm_training_reconcile_tasks(uuid) returns void language sql as $$select$$;
    create function crm_dot_thread_allowed(uuid,uuid) returns boolean language sql stable as
      $$select exists(select 1 from crm_dot_thread_recipients where profile_id=$1 and thread_id=$2)$$;
    create function crm_dot_recipient_allowed(uuid,text,text) returns boolean language sql stable as $$select true$$;
    create function crm_dot_training_comparison(uuid) returns jsonb language sql stable as
      $$select coalesce((select metadata->'test_comparison' from crm_manager_tasks where id=$1),'{}')$$;
  `);
  const migration=await readFile(new URL("../supabase/migrations/20261218030358_quality_closure_dot_followup.sql",import.meta.url),"utf8");
  await run(migration);
  await run(await readFile(new URL("../supabase/migrations/20261218034500_training_private_pdf_access.sql",import.meta.url),"utf8"));
  const admin="00000000-0000-0000-0000-000000000001",anna="00000000-0000-0000-0000-000000000002",
    dot="00000000-0000-0000-0000-000000000003",quest="10000000-0000-0000-0000-000000000001",
    training="20000000-0000-0000-0000-000000000001";
  await run(`insert into crm_profiles values ('${admin}','responsable_formation',true),('${anna}','chef_plateau',true);
    select set_config('test.uid','${admin}',false);
    select set_config('test.jwt','{"app_metadata":{"role":"responsable_formation"}}',false);
    insert into crm_quests(id,quest_type,scope,parent_quest_id,title,xp_reward,owner_profile_ids,participant_profile_ids,
      affected_employee_ids,status,taxonomy_key,taxonomy_label) values
      ('${quest}','side','operations','10000000-0000-0000-0000-000000000002','Correction',100,array['${anna}']::uuid[],
       '{}',array['11','12','13'],'active','quality:test','Test');
    insert into crm_quality_problem_cases values
      ('30000000-0000-0000-0000-000000000001','11','${quest}'),
      ('30000000-0000-0000-0000-000000000002','12','${quest}'),
      ('30000000-0000-0000-0000-000000000003','13','${quest}');
    insert into crm_quest_taxonomy_links values ('quality:test',null);
    insert into crm_training_library(id,content,taxonomy_keys) values
      ('${training}','{}',array['quality:test']);
    insert into crm_state values ('trainingAgenda','[{"id":"session-1","title":"Formation","status":"completed",
      "actualDate":"2026-12-01","followupDate":"2026-12-12","followupIndicator":"presence","libraryId":"${training}",
      "employeeIds":["11","12","13"],"presentEmployeeIds":["11","12"],
      "caseIds":["30000000-0000-0000-0000-000000000001","30000000-0000-0000-0000-000000000002",
      "30000000-0000-0000-0000-000000000003"]}]');
    insert into crm_dot_identities values ('${dot}',true,null,array['followups.read','followups.relaunch']);`);
  test("private PDF must exist with PDF metadata before validation",async()=>{
    await assert.rejects(run(`select crm_training_validate_library('${training}')`));
    await run(`insert into storage.objects values ('crm-documents','formation/test.pdf','{"mimetype":"application/pdf"}');
      select set_config('test.documents','false',false);`);
    await assert.rejects(run(`update crm_training_library set content='{"document_path":"formation/test.pdf"}' where id='${training}'`));
    await run(`select set_config('test.documents','true',false);
      update crm_training_library set content='{"document_path":"formation/test.pdf"}' where id='${training}';
      select set_config('test.documents','false',false);
      select crm_training_validate_library('${training}')`);
    assert.equal((await rows("select crm_training_document_can_read('formation/test.pdf') ok"))[0].ok,true);
    assert.equal((await rows("select crm_training_document_can_read('other/private.pdf') ok"))[0].ok,false);
    await run("select set_config('test.documents','true',false)");
    assert.ok((await rows("select validated_at from crm_training_library"))[0].validated_at);
  });
  test("two attendees create two controls, replay does not duplicate and absent remains untrained",async()=>{
    assert.equal((await rows("select crm_training_create_controls('session-1') n"))[0].n,2);
    assert.equal((await rows("select crm_training_create_controls('session-1') n"))[0].n,0);
    assert.deepEqual((await rows("select metadata->'dot_followup'->'participants'->>0 employee from crm_manager_tasks order by employee")).map(x=>x.employee),["11","12"]);
  });
  test("claim creates one targeted listening task only for the authorized recipient",async()=>{
    const thread="40000000-0000-0000-0000-000000000001";
    await run(`insert into crm_dot_threads(id,kind,status,title,summary,suggested_action)
      values ('${thread}','alert','unread','Signal','Vérifier les écoutes ciblées','Organiser des écoutes ciblées.');
      insert into crm_dot_signal_versions values (1,'signal-1','{"rule":"off_target"}');
      insert into crm_dot_signal_threads values ('${thread}',1);
      insert into crm_dot_thread_recipients values ('${thread}','${anna}');`);
    await assert.rejects(run(`select crm_dot_claim_with_listen('${admin}','${thread}')`));
    await run(`select crm_dot_claim_with_listen('${anna}','${thread}');select crm_dot_claim_with_listen('${anna}','${thread}')`);
    assert.equal((await rows("select count(*)::int n from crm_manager_tasks where source_key like 'dot-listen:%'"))[0].n,1);
    const feed=(await rows(`select crm_dot_read_listen_followups('${dot}') r`))[0].r;
    assert.equal(feed.length,1);assert.equal(feed[0].thread_id,thread);
    await assert.rejects(run(`select crm_dot_read_listen_followups('${anna}')`));
  });
  test("closure requires every participant's conclusive review, independently of KPI",async()=>{
    await assert.rejects(run(`update crm_quests set status='completed' where id='${quest}'`));
    await run(`update crm_manager_tasks set status='done',metadata=metadata||'{"control":{"behavior":"improved","observation_id":"obs"}}'
      where source_key like 'training-effectiveness:%'`);
    await run(`insert into crm_quest_events values
      ('${quest}','${admin}','observation_added','Contrôle','{"observation_id":"obs","employee_id":"11","observed_at":"2026-12-15"}'),
      ('${quest}','${admin}','observation_added','Contrôle','{"observation_id":"obs","employee_id":"12","observed_at":"2026-12-15"}'),
      ('${quest}','${admin}','observation_added','Contrôle','{"observation_id":"obs2","employee_id":"13","observed_at":"2026-12-15"}')`);
    await assert.rejects(run(`update crm_quests set status='completed' where id='${quest}'`));
    await run(`insert into crm_manager_tasks(task_type,title,creator_id,assigned_to_profile_id,status,quest_id,source_key,metadata)
      values('operations','Dernier contrôle','${admin}','${anna}','done','${quest}','training-effectiveness:session-2:13',
      '{"dot_followup":{"participants":["13"],"actualDate":"2026-12-01"},"control":{"behavior":"persistent","observation_id":"obs2"}}')`);
    await assert.rejects(run(`update crm_quests set status='completed' where id='${quest}'`));
    await run(`update crm_manager_tasks set metadata=jsonb_set(metadata,'{control,behavior}','"improved"')
      where source_key='training-effectiveness:session-2:13';
      update crm_quests set status='completed' where id='${quest}'`);
  });
  test("comparison uses matched working days and leaves unapproved thresholds unmeasurable",async()=>{
    const task=(await rows("select id from crm_manager_tasks where source_key like 'training-effectiveness:%' order by source_key limit 1"))[0].id;
    await run(`update crm_manager_tasks set metadata=metadata||jsonb_build_object('dot_followup',
      jsonb_build_object('actualDate',(current_date-2)::text,'indicator','presence','participants',array['11']))
      where id='${task}';
      insert into crm_state values ('employees','[{"id":"11","occupation":"teleprospection","brokerlinkEmail":"test@example.invalid"}]'),
        ('kpiRows',jsonb_build_array(jsonb_build_object('date',(current_date-3)::text,'brokerlink_email','test@example.invalid','appels_passes',1),
          jsonb_build_object('date',(current_date-1)::text,'brokerlink_email','test@example.invalid','appels_passes',1)));
      insert into crm_brokerlink_appointments values
        (current_date-3,'LPP','lapin','{}','11',null,'1'),
        (current_date-1,'LPP','effectue_signe','{}','11',null,'2');`);
    assert.equal((await rows(`select crm_dot_training_comparison('${task}') c`))[0].c.comparison,"Impact non mesurable");
    await run("update crm_dot_comparison_settings set approved=true,min_days=1,min_cases=1,min_coverage=1");
    const c=(await rows(`select crm_dot_training_comparison('${task}') c`))[0].c;
    assert.equal(c.available,true);assert.equal(c.comparison,"amélioration observée");
    assert.equal(c.before.den,1);assert.equal(c.after.num,1);assert.ok(c.periods.beforeFrom);
    const feed=(await rows(`select crm_dot_read_followups('${dot}') r`))[0].r;
    assert.ok(feed.some(item=>item.id===task && item.impact.available));
    await assert.rejects(run(`select crm_dot_read_followups('${anna}')`));
  });
  test("relaunch is disabled by default, rejects insufficient impact and is idempotent when enabled",async()=>{
    await run(`create or replace function crm_dot_training_comparison(p_task uuid) returns jsonb language sql stable as
      $$select coalesce((select metadata->'test_comparison' from public.crm_manager_tasks where id=$1),'{}')$$;
      update crm_manager_tasks set metadata=jsonb_set(metadata,'{dot_followup,actualDate}','"2026-12-01"')
        where source_key like 'training-effectiveness:session-1:%';`);
    const task=(await rows("select id from crm_manager_tasks where source_key like 'training-effectiveness:%' order by source_key limit 1"))[0].id;
    await assert.rejects(run(`select crm_dot_create_training_relaunch('${dot}','${task}')`));
    await run("update crm_dot_training_relaunch_settings set enabled=true");
    await assert.rejects(run(`select crm_dot_create_training_relaunch('${dot}','${task}')`));
    await run(`update crm_manager_tasks set metadata=metadata||'{"test_comparison":{"available":true,"comparison":"pas d’amélioration observée","indicator":"presence","before":{"num":4,"den":10},"after":{"num":3,"den":10},"actualDate":"2026-12-01"}}' where id='${task}'`);
    const first=(await rows(`select crm_dot_create_training_relaunch('${dot}','${task}') r`))[0].r;
    const again=(await rows(`select crm_dot_create_training_relaunch('${dot}','${task}') r`))[0].r;
    assert.equal(first.created,true);assert.equal(again.created,false);assert.equal(first.questId,again.questId);
    assert.equal((await rows(`select status from crm_quests where id='${quest}'`))[0].status,"completed");
    await assert.rejects(run(`select crm_dot_create_training_relaunch('${anna}','${task}')`));
  });
  test.after(()=>db.close());
}
