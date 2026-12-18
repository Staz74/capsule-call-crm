-- Quality closure and statistical follow-up are independent.
-- No Dot write capability is enabled by this migration.
grant insert (id) on public.crm_training_library to authenticated;
create unique index crm_training_library_private_document_unique
  on public.crm_training_library ((content->>'document_path'))
  where archived_at is null and nullif(content->>'document_path','') is not null;
alter table public.crm_dot_identities drop constraint crm_dot_identity_scopes_allowlist;
alter table public.crm_dot_identities add constraint crm_dot_identity_scopes_allowlist check
  (scopes <@ array['metrics.lpp.read','metrics.read','threads.publish','threads.read','threads.reply',
    'alerts.publish','signals.read','followups.read','followups.relaunch']::text[]);

create table public.crm_dot_training_relaunch_settings (
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false
);
insert into public.crm_dot_training_relaunch_settings values(true,false);
create table public.crm_dot_training_relaunches (
  task_id uuid primary key references public.crm_manager_tasks(id),
  original_quest_id uuid not null references public.crm_quests(id),
  relaunch_quest_id uuid not null references public.crm_quests(id),
  created_by uuid not null references public.crm_dot_identities(auth_user_id),
  comparison jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.crm_dot_training_relaunch_settings enable row level security;
alter table public.crm_dot_training_relaunches enable row level security;
revoke all on public.crm_dot_training_relaunch_settings,public.crm_dot_training_relaunches from public,anon,authenticated;
grant all on public.crm_dot_training_relaunch_settings,public.crm_dot_training_relaunches to service_role;

-- A signed URL in the browser proves access for the current user; the server
-- additionally checks the actual private object before approving a reference.
create or replace function public.crm_training_validate_library(p_training uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (select auth.uid()); v_training public.crm_training_library%rowtype;
  v_path text;
begin
  if not public.crm_quality_can_manage() or not exists (
    select 1 from public.crm_profiles p where p.id=v_actor and p.is_active
      and p.role=((select auth.jwt())->'app_metadata'->>'role')
      and p.role in ('admin','responsable_formation')
  ) then raise exception 'Validation non autorisée'; end if;
  select * into v_training from public.crm_training_library where id=p_training for update;
  if not found or v_training.archived_at is not null then raise exception 'Formation indisponible'; end if;
  if cardinality(v_training.taxonomy_keys)=0 or exists (
    select 1 from unnest(v_training.taxonomy_keys) k
    left join public.crm_quest_taxonomy_links t on t.taxonomy_key=k
    where t.taxonomy_key is null or t.archived_at is not null
  ) then raise exception 'Associer des problématiques existantes et actives'; end if;
  v_path:=nullif(v_training.content->>'document_path','');
  if v_path is not null then
    if not public.crm_role_has_module(((select auth.jwt())->'app_metadata'->>'role'),'documents')
      or not exists(select 1 from storage.objects o where o.bucket_id='crm-documents' and o.name=v_path
        and lower(coalesce(o.metadata->>'mimetype',''))='application/pdf')
    then raise exception 'Support PDF privé inaccessible ou absent'; end if;
  end if;
  if not (coalesce(btrim(v_training.content->>'explanations'),'')<>''
    or coalesce(btrim(v_training.content->>'examples'),'')<>''
    or coalesce(btrim(v_training.content->>'exercises'),'')<>''
    or v_path is not null
    or exists(select 1 from public.crm_training_materials where training_id=p_training))
  then raise exception 'Ajouter un contenu pédagogique ou un support'; end if;
  update public.crm_training_library set validated_at=now(),validated_by=v_actor,updated_at=now() where id=p_training;
  perform public.crm_training_reconcile_tasks(p_training);
  return p_training;
end $$;
revoke all on function public.crm_training_validate_library(uuid) from public,anon;
grant execute on function public.crm_training_validate_library(uuid) to authenticated;

-- Only a claimed, authorized alert whose original action requests listening
-- may create this task. The claim and unique source key share one transaction.
create function public.crm_dot_claim_with_listen(p_actor uuid,p_thread uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare t public.crm_dot_threads%rowtype; s record; k text;
begin
  if not public.crm_dot_thread_allowed(p_actor,p_thread) then
    raise exception 'thread_denied' using errcode='42501'; end if;
  select * into t from public.crm_dot_threads where id=p_thread for update;
  if not found or t.kind<>'alert' or t.status='resolved' or
    (t.claimed_by is not null and t.claimed_by<>p_actor) then
    raise exception 'thread_denied' using errcode='42501'; end if;
  update public.crm_dot_threads set status='claimed',claimed_by=p_actor,
    claimed_at=coalesce(claimed_at,now()),updated_at=now() where id=p_thread;
  select v.payload,v.signal_key into s from public.crm_dot_signal_threads l
    join public.crm_dot_signal_versions v on v.version=l.last_version where l.thread_id=p_thread;
  if found and t.suggested_action='Organiser des écoutes ciblées.'
    and s.payload->>'rule' in ('presence','off_target','quality_case','training_followup')
    and public.crm_dot_recipient_allowed(p_actor,'quality','notify')
    and exists(select 1 from public.crm_profiles where id=p_actor and is_active and role='chef_plateau')
  then
    k:='dot-listen:'||p_thread;
    insert into public.crm_manager_tasks(task_type,title,description,creator_id,assigned_to_profile_id,
      assigned_to_role,due_at,status,origin,related_entity_type,related_entity_id,source_key,metadata)
    values('operations','Écoute ciblée · '||left(t.title,180),
      left(t.summary||E'\nVérifier les cas indiqués dans l’alerte.',3000),p_actor,p_actor,
      'chef_plateau',case when s.payload->>'dueAt' ~ '^\d{4}-\d{2}-\d{2}$'
        then (s.payload->>'dueAt')::date else null end,'todo','Dot','dot_alert',p_thread::text,k,
      jsonb_build_object('dot_thread_id',p_thread,'dot_signal_key',s.signal_key,'dot_badge',true))
    on conflict(source_key) do nothing;
  end if;
  return true;
end $$;
revoke all on function public.crm_dot_claim_with_listen(uuid,uuid) from public,anon,authenticated;
grant execute on function public.crm_dot_claim_with_listen(uuid,uuid) to service_role;

-- A reliable, completed individual comparison can create only a linked
-- quality re-examination. The original quest is never modified.
create function public.crm_dot_create_training_relaunch(p_actor uuid,p_task uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare t public.crm_manager_tasks%rowtype; q public.crm_quests%rowtype;
  c jsonb; existing uuid; new_id uuid; owner uuid; reason text; session jsonb;
begin
  if not exists(select 1 from public.crm_dot_identities where auth_user_id=p_actor and enabled
    and revoked_at is null and scopes @> array['followups.read','followups.relaunch']::text[])
    or not (select enabled from public.crm_dot_training_relaunch_settings where singleton)
  then raise exception 'scope_denied' using errcode='42501'; end if;
  select * into t from public.crm_manager_tasks where id=p_task and source_key like 'training-effectiveness:%'
    and status='done' and metadata->'control'->>'behavior'='improved';
  if not found then raise exception 'ineligible_control' using errcode='22023'; end if;
  select * into q from public.crm_quests where id=t.quest_id and quest_type='side'
    and scope='operations' and status='completed' for update;
  if not found then raise exception 'quest_not_completed' using errcode='22023'; end if;
  select x into session from public.crm_state s cross join lateral jsonb_array_elements(
    case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) x
    where s.state_key='trainingAgenda' and x->>'id'=t.related_entity_id;
  if session is null or session->>'status'<>'completed'
    or session->>'actualDate' is distinct from t.metadata->'dot_followup'->>'actualDate'
    or session->>'followupIndicator' is distinct from t.metadata->'dot_followup'->>'indicator'
    or not coalesce(session->'presentEmployeeIds','[]'::jsonb) ? (t.metadata->'dot_followup'->'participants'->>0)
    or not exists(select 1 from public.crm_quality_problem_cases pc
      where pc.quest_id=q.id and pc.employee_id=t.metadata->'dot_followup'->'participants'->>0
        and coalesce(session->'caseIds','[]'::jsonb) ? pc.id::text)
  then raise exception 'invalid_training_link' using errcode='22023'; end if;
  select relaunch_quest_id into existing from public.crm_dot_training_relaunches where task_id=p_task;
  if found then return jsonb_build_object('created',false,'questId',existing); end if;
  c:=public.crm_dot_training_comparison(p_task);
  if coalesce((c->>'available')::boolean,false) is false or c->>'comparison'<>'pas d’amélioration observée'
    or c->>'comparison' is null then raise exception 'impact_not_eligible' using errcode='22023'; end if;
  select p.id into owner from public.crm_profiles p where p.id=t.assigned_to_profile_id
    and p.is_active and p.role='chef_plateau'
    and public.crm_dot_recipient_allowed(p.id,'quality','read');
  if owner is null then raise exception 'quality_owner_unavailable' using errcode='42501'; end if;
  select r.relaunch_quest_id into existing from public.crm_dot_training_relaunches r
    join public.crm_quests x on x.id=r.relaunch_quest_id
    where r.original_quest_id=q.id and x.status='active' limit 1;
  if found then
    insert into public.crm_dot_training_relaunches values(p_task,q.id,existing,p_actor,c,now());
    return jsonb_build_object('created',false,'questId',existing);
  end if;
  reason:='Pas d’évolution sur '||(c->>'indicator')||' après la formation. Avant : '||
    (c->'before')::text||' ; après : '||(c->'after')::text||' ; date de formation : '||(c->>'actualDate');
  insert into public.crm_quests(quest_type,scope,parent_quest_id,title,description,objective,
    success_criteria,category,xp_reward,creator_id,owner_profile_ids,participant_profile_ids,
    affected_employee_ids,status,origin,taxonomy_key,taxonomy_label,occupational_track)
  values('side','operations',q.parent_quest_id,left('Relance de la quête : '||q.title,200),reason,
    'Réexaminer la cause avec une écoute qualité.','Constat qualité documenté.',
    'individual_correction',q.xp_reward,p_actor,array[owner],array[owner],
    coalesce(array(select jsonb_array_elements_text(t.metadata->'dot_followup'->'participants')),'{}'::text[]),
    'active','manual',q.taxonomy_key,q.taxonomy_label,q.occupational_track) returning id into new_id;
  insert into public.crm_dot_training_relaunches values(p_task,q.id,new_id,p_actor,c,now());
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload)
    values(new_id,p_actor,'created',reason,jsonb_build_object('originalQuestId',q.id,
      'sessionId',t.related_entity_id,'bilanTaskId',t.id,'comparison',c));
  if t.related_entity_id is not null then
    insert into public.crm_quest_links(quest_id,link_type,source_id,created_by)
      values(new_id,'training',t.related_entity_id,p_actor) on conflict do nothing;
  end if;
  return jsonb_build_object('created',true,'questId',new_id);
end $$;
revoke all on function public.crm_dot_create_training_relaunch(uuid,uuid) from public,anon,authenticated;
grant execute on function public.crm_dot_create_training_relaunch(uuid,uuid) to service_role;

-- Closing a training quest requires a conclusive behavioral review for every
-- affected person. Statistical comparison is deliberately not a prerequisite.
create function public.crm_quest_training_closure_guard()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare employee text;
begin
  if new.status<>'completed' or old.status='completed' or new.quest_type<>'side' then return new; end if;
  if not exists(select 1 from public.crm_manager_tasks t where t.quest_id=new.id
    and t.source_key like 'training-effectiveness:%')
    and not exists(select 1 from public.crm_quest_links l where l.quest_id=new.id and l.link_type='training')
  then return new; end if;
  if cardinality(new.affected_employee_ids)=0 then raise exception 'Participants de la quête à vérifier'; end if;
  foreach employee in array new.affected_employee_ids loop
    if not exists(select 1 from public.crm_manager_tasks t where t.quest_id=new.id
      and t.source_key like 'training-effectiveness:%:%' and t.status='done'
      and t.metadata->'dot_followup'->'participants'->>0=employee
      and t.metadata->'control'->>'behavior'='improved'
      and exists(select 1 from public.crm_quest_events e where e.quest_id=new.id
        and e.event_type='observation_added'
        and e.payload->>'observation_id'=t.metadata->'control'->>'observation_id'
        and e.payload->>'employee_id'=employee
        and left(e.payload->>'observed_at',10)>t.metadata->'dot_followup'->>'actualDate'))
    then raise exception 'Une formation ou une réécoute concluante reste nécessaire pour un participant'; end if;
  end loop;
  return new;
end $$;
create trigger crm_quest_training_closure_guard before update of status on public.crm_quests
  for each row execute function public.crm_quest_training_closure_guard();

create function public.crm_training_control_resolution_guard()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
  if new.source_key like 'training-effectiveness:%:%' and new.status='done'
    and old.status is distinct from 'done' and
    (new.metadata->'control'->>'behavior') is distinct from 'improved'
  then raise exception 'Contrôle à poursuivre : conserve la tâche en cours et documente le résultat'; end if;
  return new;
end $$;
create trigger crm_training_control_resolution_guard before update of status on public.crm_manager_tasks
  for each row execute function public.crm_training_control_resolution_guard();

-- New individual controls use the existing task table and source keys. A
-- completed session is not itself proof of attendance for every participant.
create function public.crm_training_create_controls(p_session text)
returns integer language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor uuid; session jsonb; employee text; qid uuid; owner uuid; n integer:=0; inserted integer;
  case_ids jsonb; key text;
begin
  if not public.crm_quality_can_manage() or not exists(select 1 from public.crm_profiles p
    where p.id=(select auth.uid()) and p.is_active and p.role in ('admin','responsable_formation')
      and p.role=((select auth.jwt())->'app_metadata'->>'role'))
  then raise exception 'Validation non autorisée' using errcode='42501'; end if;
  actor:=(select auth.uid());
  select x into session from public.crm_state s cross join lateral jsonb_array_elements(
    case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) x
    where s.state_key='trainingAgenda' and x->>'id'=p_session;
  if session is null or session->>'status'<>'completed'
    or coalesce(session->>'actualDate','') !~ '^\d{4}-\d{2}-\d{2}$'
    or coalesce(session->>'followupDate','') !~ '^\d{4}-\d{2}-\d{2}$'
    or coalesce(session->>'followupIndicator','') not in ('presence','off_target','validation','transformation')
    or jsonb_typeof(session->'presentEmployeeIds') is distinct from 'array'
  then raise exception 'Séance réalisée et présences requises'; end if;
  if exists(select 1 from public.crm_manager_tasks where source_key='training-effectiveness:'||p_session)
  then return 0; end if;
  for employee in select distinct value from jsonb_array_elements_text(session->'presentEmployeeIds')
    where value in (select jsonb_array_elements_text(coalesce(session->'employeeIds','[]'::jsonb)))
  loop
    select min(c.quest_id::text)::uuid,coalesce(jsonb_agg(c.id),'[]'::jsonb) into qid,case_ids
      from public.crm_quality_problem_cases c where c.employee_id=employee
        and c.id::text in (select jsonb_array_elements_text(coalesce(session->'caseIds','[]'::jsonb)));
    if qid is null then raise exception 'Problématique ou quête manquante pour un participant'; end if;
    select min(p.id::text)::uuid into owner from public.crm_profiles p
      join public.crm_quests q on q.id=qid
      where p.is_active and p.role='chef_plateau'
        and (p.id=any(q.owner_profile_ids) or p.id=any(q.participant_profile_ids))
      having count(*)=1;
    if owner is null then
      select min(p.id::text)::uuid into owner from public.crm_profiles p
        where p.is_active and p.role='chef_plateau' having count(*)=1;
    end if;
    if owner is null then raise exception 'Responsable des écoutes à préciser'; end if;
    key:='training-effectiveness:'||p_session||':'||employee;
    insert into public.crm_manager_tasks(task_type,title,description,creator_id,assigned_to_profile_id,
      assigned_to_role,due_at,status,origin,related_entity_type,related_entity_id,quest_id,source_key,metadata)
    values('operations',left('Vérifier l’efficacité · '||coalesce(session->>'title','Formation'),200),
      'Documenter le comportement observé pour ce participant après la formation.',actor,owner,'chef_plateau',
      (session->>'followupDate')::date,'todo','Formation','training',p_session,qid,key,
      jsonb_build_object('case_ids',case_ids,'problem_key',session->>'problemKey','dot_badge',true,
        'dot_followup',jsonb_build_object('actualDate',session->>'actualDate','indicator',session->>'followupIndicator',
          'participants',jsonb_build_array(employee),'trainingId',session->>'libraryId','reason',session->>'problemKey')))
    on conflict(source_key) do nothing;
    get diagnostics inserted=row_count; n:=n+inserted;
  end loop;
  return n;
end $$;
revoke all on function public.crm_training_create_controls(text) from public,anon;
grant execute on function public.crm_training_create_controls(text) to authenticated;

-- A bounded, incremental feed for the listening tasks created on claim.
create function public.crm_dot_read_listen_followups(p_actor uuid,p_after timestamptz default null,p_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if not exists(select 1 from public.crm_dot_identities where auth_user_id=p_actor and enabled
    and revoked_at is null and scopes @> array['followups.read']::text[])
  then raise exception 'scope_denied' using errcode='42501'; end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by changed_at,id),'[]'::jsonb) into result from (
    select * from (
      select t.id,t.quest_id,t.status,t.due_at,t.metadata->>'dot_thread_id' thread_id,
        greatest(t.updated_at,case when t.status in ('todo','in_progress') and
          t.due_at<(now() at time zone 'Europe/Zurich')::date
          then (t.due_at+1)::timestamp at time zone 'Europe/Zurich' else t.updated_at end) changed_at,
        (t.status in ('todo','in_progress') and t.due_at<(now() at time zone 'Europe/Zurich')::date) overdue
      from public.crm_manager_tasks t where t.source_key like 'dot-listen:%'
        and public.crm_dot_recipient_allowed(t.assigned_to_profile_id,'quality','read')
        and exists(select 1 from public.crm_dot_thread_recipients r
          where r.thread_id::text=t.metadata->>'dot_thread_id' and r.profile_id=t.assigned_to_profile_id)
    ) c where p_after is null or (changed_at,id)>(p_after,coalesce(p_id,'00000000-0000-0000-0000-000000000000'::uuid))
    order by changed_at,id limit 100
  ) x;
  return result;
end $$;
revoke all on function public.crm_dot_read_listen_followups(uuid,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.crm_dot_read_listen_followups(uuid,timestamptz,uuid) to service_role;

-- Only readers of the quest can see its statistical summary.
create function public.crm_training_impact_summary(p_quest uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if not public.crm_quest_can_read(p_quest) or not exists(select 1 from public.crm_profiles p
    where p.id=(select auth.uid()) and p.is_active
      and p.role=((select auth.jwt())->'app_metadata'->>'role'))
  then raise exception 'Accès refusé' using errcode='42501'; end if;
  select jsonb_build_object('controls',coalesce(jsonb_agg(jsonb_build_object(
    'taskId',t.id,'status',t.status,'comparison',public.crm_dot_training_comparison(t.id)
  )),'[]'::jsonb)) into result from public.crm_manager_tasks t
  where t.quest_id=p_quest and t.source_key like 'training-effectiveness:%';
  return result;
end $$;
revoke all on function public.crm_training_impact_summary(uuid) from public,anon;
grant execute on function public.crm_training_impact_summary(uuid) to authenticated;

-- Compare matched evidenced working days; J+10 is a review point.
create or replace function public.crm_dot_training_comparison(p_task uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare meta jsonb; settings record; actual date; indicator text; result jsonb; participants int;
begin
  select metadata->'dot_followup' into meta from public.crm_manager_tasks
    where id=p_task and source_key like 'training-effectiveness:%';
  if meta is null or coalesce(meta->>'actualDate','') !~ '^\d{4}-\d{2}-\d{2}$'
    or jsonb_typeof(meta->'participants') is distinct from 'array' then
    return jsonb_build_object('comparison','trop tôt pour conclure','available',false); end if;
  actual:=(meta->>'actualDate')::date; indicator:=meta->>'indicator';
  participants:=jsonb_array_length(meta->'participants');
  if participants=0 or participants>100 or indicator not in ('presence','off_target','transformation') then
    return jsonb_build_object('comparison','Impact non mesurable','available',false); end if;
  select * into settings from public.crm_dot_comparison_settings where singleton;
  with people as (
    select distinct value id from jsonb_array_elements_text(meta->'participants')
  ), employees as (
    select x from public.crm_state s cross join lateral jsonb_array_elements(
      case when jsonb_typeof(s.payload)='array' then s.payload else '[]' end) x where s.state_key='employees'
  ), mapped as (
    select p.id,min(e.x->>'occupation') occupation,lower(min(e.x->>'brokerlinkEmail')) email
    from people p join employees e on e.x->>'id'=p.id
    group by p.id having count(*)=1 and min(e.x->>'occupation') in ('teleprospection','conseiller')
      and nullif(min(e.x->>'brokerlinkEmail'),'') is not null
      and (indicator<>'transformation' or min(e.x->>'occupation')='conseiller')
  ), kpis as (
    select x from public.crm_state s cross join lateral jsonb_array_elements(
      case when jsonb_typeof(s.payload)='array' then s.payload else '[]' end) x where s.state_key='kpiRows'
  ), worked as (
    select distinct m.id,m.occupation,(k.x->>'date')::date as work_day
    from mapped m join kpis k on lower(k.x->>'brokerlink_email')=m.email
    where k.x->>'date' ~ '^\d{4}-\d{2}-\d{2}$'
      and ((case when k.x->>'fiches_traitees' ~ '^\d+(\.\d+)?$' then (k.x->>'fiches_traitees')::numeric else 0 end)>0
        or (case when k.x->>'appels_passes' ~ '^\d+(\.\d+)?$' then (k.x->>'appels_passes')::numeric else 0 end)>0)
      and k.x->>'date' between (actual-90)::text and least(actual+90,(now() at time zone 'Europe/Zurich')::date-1)::text
      and k.x->>'date'<>actual::text
      and (select count(*) from employees e2 where lower(e2.x->>'brokerlinkEmail')=m.email)=1
  ), ranked as (
    select *,work_day<actual as before,row_number() over(partition by id,(work_day<actual)
      order by case when work_day<actual then -extract(epoch from work_day::timestamp) else extract(epoch from work_day::timestamp) end) rn
    from worked
  ), paired as (
    select id,least(count(*) filter(where before),count(*) filter(where not before)) n from ranked group by id
  ), matched as (
    select r.* from ranked r join paired p using(id) where r.rn<=least(p.n,greatest(coalesce(settings.min_days,10),10))
  ), excluded as (
    select distinct x->>'brokerlinkAppointmentId' id from public.crm_state s
    cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]' end) x
    where s.state_key='appointmentReviewHistory' and lower(coalesce(x->>'status','')) in ('invalid','refused','rejected')
  ), facts as (
    select w.before,a.status_value,a.feedback_details,
      a.status_value in ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente') honored
    from matched w join public.crm_brokerlink_appointments a on a.appointment_date=w.work_day and a.campaign='LPP'
      and case when w.occupation='teleprospection' then a.caller_employee_id=w.id
        else a.counselor_employee_id=w.id and a.feedback_details->>'source'='interne' end
    left join excluded e on e.id=a.brokerlink_appointment_id where e.id is null
      and coalesce(a.status_value,'') not in ('deplace','annule')
  ), measures as (
    select before,count(*) total,
      count(*) filter(where case indicator when 'presence' then honored or status_value='lapin'
        when 'off_target' then honored and (feedback_details->>'raison_non_signe'='impossible'
          or feedback_details->>'motif' in ('hors_cible','prix','deja_couvert','pas_interesse','refuse_ecouter','pas_le_temps','reflexion','autre'))
        when 'transformation' then status_value in ('effectue_signe','effectue_non_signe') and
          feedback_details->>'contact'='oui' and feedback_details->>'argumentation'='oui'
          and ((status_value='effectue_signe' and feedback_details->>'resultat'='signe')
            or (status_value='effectue_non_signe' and feedback_details->>'resultat'='non_signe'))
          and coalesce(feedback_details->>'motif','')<>'hors_cible'
          and coalesce(feedback_details->>'raison_non_signe','')<>'impossible'
          and coalesce(feedback_details->>'impossible_precision','')<>'ai' end) den,
      count(*) filter(where case indicator when 'presence' then honored
        when 'off_target' then honored and (feedback_details->>'motif'='hors_cible' or feedback_details->>'raison_non_signe'='impossible')
        when 'transformation' then status_value='effectue_signe' and feedback_details->>'resultat'='signe'
          and feedback_details->>'contact'='oui' and feedback_details->>'argumentation'='oui'
          and coalesce(feedback_details->>'motif','')<>'hors_cible'
          and coalesce(feedback_details->>'raison_non_signe','')<>'impossible'
          and coalesce(feedback_details->>'impossible_precision','')<>'ai' end) num
    from facts group by before
  )
  select jsonb_build_object('available',false,'indicator',indicator,'actualDate',actual,
    'matchedParticipants',(select count(*) from paired where n>0),
    'matchedDays',(select coalesce(sum(n),0) from paired),
    'afterWorkedDays',(select coalesce(min(n),0) from (
      select p.id,count(r.work_day) filter(where not r.before) n from people p left join ranked r using(id) group by p.id
    ) d),
    'periods',jsonb_build_object(
      'beforeFrom',(select min(work_day) from matched where before),
      'beforeTo',(select max(work_day) from matched where before),
      'afterFrom',(select min(work_day) from matched where not before),
      'afterTo',(select max(work_day) from matched where not before)),
    'minimumMatchedDays',(select coalesce(min(n),0) from paired),
    'before',(select to_jsonb(z)-'before' from measures z where before),
    'after',(select to_jsonb(z)-'before' from measures z where not before),
    'comparison','trop tôt pour conclure') into result;
  if settings.approved and (result->>'matchedParticipants')::int=participants
    and (result->>'minimumMatchedDays')::int>=settings.min_days
    and coalesce((result->'before'->>'den')::int,0)>=settings.min_cases
    and coalesce((result->'after'->>'den')::int,0)>=settings.min_cases
    and (result->'before'->>'den')::numeric/nullif((result->'before'->>'total')::numeric,0)>=settings.min_coverage
    and (result->'after'->>'den')::numeric/nullif((result->'after'->>'total')::numeric,0)>=settings.min_coverage then
    result:=result||jsonb_build_object('available',true,
      'comparison',case when (indicator='off_target' and
        (result->'after'->>'num')::numeric/(result->'after'->>'den')::numeric <
        (result->'before'->>'num')::numeric/(result->'before'->>'den')::numeric)
        or (indicator<>'off_target' and
        (result->'after'->>'num')::numeric/(result->'after'->>'den')::numeric >
        (result->'before'->>'num')::numeric/(result->'before'->>'den')::numeric)
        then 'amélioration observée' else 'pas d’amélioration observée' end,
      'changePoints',round(100.0*(result->'after'->>'num')::numeric/(result->'after'->>'den')::numeric
        -100.0*(result->'before'->>'num')::numeric/(result->'before'->>'den')::numeric,1));
  end if;
  if not coalesce((result->>'available')::boolean,false) and
    (not coalesce(settings.approved,false) or (result->>'afterWorkedDays')::int>=10) then
    result:=result||jsonb_build_object('comparison','Impact non mesurable');
  end if;
  return result;
exception when invalid_datetime_format or datetime_field_overflow then
  return jsonb_build_object('comparison','trop tôt pour conclure','available',false);
end $$;

-- Limit the authorized page before calculating individual comparisons.
create or replace function public.crm_dot_read_followups(p_actor uuid,p_after timestamptz default null,p_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if not exists(select 1 from public.crm_dot_identities where auth_user_id=p_actor and enabled and revoked_at is null
    and scopes @> array['followups.read']::text[]) then raise exception 'scope_denied' using errcode='42501'; end if;
  with page as materialized (
    select * from (
      select t.id,t.quest_id,t.due_at,t.status,
        greatest(t.updated_at,case when t.status in ('todo','in_progress') and t.due_at<(now() at time zone 'Europe/Zurich')::date
          then (t.due_at+1)::timestamp at time zone 'Europe/Zurich' else t.updated_at end) changed_at,
        t.metadata->'dot_followup'->>'actualDate' actual_date,t.metadata->'dot_followup'->>'indicator' indicator,
        t.metadata->'control'->>'behavior' behavior_review,
        case when jsonb_typeof(t.metadata->'dot_followup'->'participants')='array'
          then jsonb_array_length(t.metadata->'dot_followup'->'participants') end participant_count,
        (t.status in ('todo','in_progress') and t.due_at<(now() at time zone 'Europe/Zurich')::date) overdue
      from public.crm_manager_tasks t where t.source_key like 'training-effectiveness:%' and t.metadata ? 'dot_followup'
        and (public.crm_dot_recipient_allowed(t.assigned_to_profile_id,'training','read')
          or public.crm_dot_recipient_allowed(t.assigned_to_profile_id,'quality','read'))
    ) c where p_after is null or (changed_at,id)>(p_after,coalesce(p_id,'00000000-0000-0000-0000-000000000000'::uuid))
    order by changed_at,id limit 100
  ), measured as materialized (
    select p.*,public.crm_dot_training_comparison(p.id) impact from page p
  )
  select coalesce(jsonb_agg(to_jsonb(m)||jsonb_build_object('comparison',m.impact->>'comparison')
    order by m.changed_at,m.id),'[]'::jsonb) into result from measured m;
  return result;
end $$;
