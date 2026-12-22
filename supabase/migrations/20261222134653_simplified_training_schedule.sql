-- Existing trainingAgenda, training library and manager tasks remain the sources of truth.
-- Install only after review. Existing sessions and quest history are never rewritten.
create or replace function public.crm_training_actor_allowed()
returns boolean language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.crm_profiles p
 where p.id=(select auth.uid()) and p.is_active
 and p.role=((select auth.jwt())->'app_metadata'->>'role')
 and p.role in ('admin','chef_plateau','responsable_formation')
 and public.crm_role_has_module(p.role,'formationAgenda')
 and public.crm_role_has_module(p.role,'quality'))
$$;
revoke all on function public.crm_training_actor_allowed() from public,anon;
grant execute on function public.crm_training_actor_allowed() to authenticated;

-- Approve library content without creating or changing any legacy quest.
create function public.crm_training_approve_content(p_training uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare lib public.crm_training_library%rowtype;
begin
 if not public.crm_training_actor_allowed() then raise exception 'Accès refusé' using errcode='42501'; end if;
 select * into lib from public.crm_training_library where id=p_training for update;
 if not found or lib.archived_at is not null then raise exception 'Formation indisponible'; end if;
 if cardinality(lib.taxonomy_keys)=0 or exists(select 1 from unnest(lib.taxonomy_keys) k
   left join public.crm_quest_taxonomy_links t on t.taxonomy_key=k where t.id is null or t.archived_at is not null)
 then raise exception 'Associer une problématique active'; end if;
 if not (coalesce(btrim(lib.content->>'explanations'),'')<>''
   or coalesce(btrim(lib.content->>'examples'),'')<>'' or coalesce(btrim(lib.content->>'exercises'),'')<>''
   or exists(select 1 from public.crm_training_materials where training_id=p_training)
   or (lib.document_link_verified_at is not null and lib.document_link_verified_by is not null
      and exists(select 1 from storage.objects where bucket_id='crm-documents' and name=lib.content->>'document_path'
        and lower(coalesce(metadata->>'mimetype',''))='application/pdf')))
 then raise exception 'Ajouter un contenu pédagogique'; end if;
 update public.crm_training_library set validated_at=now(),validated_by=(select auth.uid()),updated_at=now()
 where id=p_training;
 return p_training;
end $$;
revoke all on function public.crm_training_approve_content(uuid) from public,anon;
grant execute on function public.crm_training_approve_content(uuid) to authenticated;

-- A legacy client cannot replace the shared agenda after the guarded API is enabled.
create function public.crm_training_agenda_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
 if tg_op='DELETE' then
   if old.state_key in ('trainingAgenda','trainingSessionResources') then raise exception 'Suppression de l’agenda interdite' using errcode='PT409'; end if;
   return old;
 end if;
 if coalesce(new.state_key,old.state_key) in ('trainingAgenda','trainingSessionResources')
 and (tg_op <> 'UPDATE' or new.payload is distinct from old.payload)
 and coalesce(current_setting('crm.training_write',true),'') <> 'on' then
   raise exception 'Agenda modifié ailleurs. Rechargez Capsule Call.' using errcode='PT409';
 end if;
 return new;
end $$;
create trigger crm_training_agenda_guard before insert or update or delete on public.crm_state
 for each row execute function public.crm_training_agenda_guard();

-- Local wall-clock values use the CRM timezone. Endpoints are half-open.
create function public.crm_training_overlap(a jsonb,b jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare a_start timestamp; b_start timestamp; a_duration integer; b_duration integer;
begin
 if coalesce(a->>'status','planned') in ('cancelled','not_done')
 or coalesce(b->>'status','planned') in ('cancelled','not_done') then return false; end if;
 a_start:=((a->>'date')||' '||(a->>'time'))::timestamp;
 b_start:=((b->>'date')||' '||(b->>'time'))::timestamp;
 if a_start is null or b_start is null then return a->>'date'=b->>'date'; end if;
 a_duration:=coalesce((a->>'duration')::integer,60);
 b_duration:=coalesce((b->>'duration')::integer,60);
 return a_start < b_start + make_interval(mins=>b_duration)
    and b_start < a_start + make_interval(mins=>a_duration);
 exception when invalid_datetime_format or invalid_text_representation or datetime_field_overflow then
 -- An incomplete historical booking needs human review before new bookings on its date.
 return a->>'date'=b->>'date';
end $$;
revoke all on function public.crm_training_overlap(jsonb,jsonb) from public,anon,authenticated;

create function public.crm_training_schedule(p_input jsonb,p_expected text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor uuid:=(select auth.uid()); agenda jsonb; item jsonb; old_item jsonb; resources jsonb; snapshot jsonb;
 lib public.crm_training_library%rowtype; trainer uuid; person text; duration integer;
 session_id text; action text; idx integer; result jsonb; stamp text;
begin
 if not public.crm_training_actor_allowed() then raise exception 'Accès refusé' using errcode='42501'; end if;
 perform pg_advisory_xact_lock(hashtext('crm-training-agenda'));
 select payload into agenda from public.crm_state where state_key='trainingAgenda' for update;
 agenda:=coalesce(agenda,'[]'::jsonb);
 if jsonb_typeof(agenda)<>'array' then raise exception 'Agenda invalide'; end if;
 session_id:=nullif(p_input->>'id','');
 action:=coalesce(p_input->>'action','schedule');
 if session_id is not null then
   select x into old_item from jsonb_array_elements(agenda) x where x->>'id'=session_id;
   if old_item is null then raise exception 'Séance introuvable' using errcode='PT404'; end if;
   if p_expected is null or md5(old_item::text)<>p_expected then
     raise exception 'Séance modifiée par un autre utilisateur' using errcode='PT409'; end if;
   if coalesce(old_item->>'managedSchedule','false')<>'true' then
     raise exception 'Séance historique accessible en lecture seule' using errcode='PT409'; end if;
 else
   if action<>'schedule' then raise exception 'Séance requise'; end if;
   if coalesce(p_input->>'requestId','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   then raise exception 'Identifiant de demande requis'; end if;
   select x into old_item from jsonb_array_elements(agenda) x
    where x->>'requestId'=p_input->>'requestId' and x->>'createdById'=actor::text;
   if old_item is not null then
     return jsonb_build_object('session',old_item,'etag',md5(old_item::text)); end if;
   session_id:='training-'||gen_random_uuid()::text;
 end if;
 if action='schedule' then
   if old_item is not null and old_item->>'status' not in ('planned','scheduled') then
     raise exception 'Séance non modifiable'; end if;
   if nullif(p_input->>'libraryId','') is not null then
     select * into lib from public.crm_training_library where id=(p_input->>'libraryId')::uuid
       and archived_at is null and validated_at is not null for share;
     if not found then raise exception 'Support validé requis'; end if;
   elsif length(btrim(coalesce(p_input->>'title',''))) not between 2 and 160 then
     raise exception 'Intitulé requis';
   end if;
   trainer:=(p_input->>'trainerId')::uuid;
   if not exists(select 1 from public.crm_profiles where id=trainer and is_active and role='responsable_formation')
   then raise exception 'Formatrice active requise'; end if;
   duration:=(p_input->>'duration')::integer;
   if duration is null or duration<15 or duration>480
     or coalesce(p_input->>'date','') !~ '^\d{4}-\d{2}-\d{2}$'
     or coalesce(p_input->>'time','') !~ '^([01]\d|2[0-3]):[0-5]\d$'
     or jsonb_typeof(p_input->'employeeIds') is distinct from 'array' then raise exception 'Créneau invalide'; end if;
   perform ((p_input->>'date')||' '||(p_input->>'time'))::timestamp;
   if jsonb_array_length(p_input->'employeeIds') not between 1 and 3
     or (jsonb_array_length(p_input->'employeeIds')=3 and coalesce(p_input->>'exceptional','false')<>'true')
     or (select count(distinct value) from jsonb_array_elements_text(p_input->'employeeIds'))<>jsonb_array_length(p_input->'employeeIds')
   then raise exception 'Sélection de participants invalide'; end if;
   for person in select jsonb_array_elements_text(p_input->'employeeIds') loop
     if not exists(select 1 from public.crm_state s cross join lateral jsonb_array_elements(
       case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) e
       where s.state_key='employees' and e->>'id'=person and coalesce(e->>'archivedAt','')=''
       and coalesce(e->>'status','') not in ('Archivé','Inactif','Départ'))
     then raise exception 'Participant inactif ou inconnu'; end if;
   end loop;
   if jsonb_typeof(coalesce(p_input->'recordingIds','[]'::jsonb))<>'array' then raise exception 'Vocaux invalides'; end if;
   if exists(select 1 from jsonb_array_elements_text(coalesce(p_input->'recordingIds','[]'::jsonb)) r
      where not exists(select 1 from public.crm_manager_tasks t
       where t.source_key='quality-listen:'||r.value and public.crm_manager_task_can_read(t.id)
       and exists(select 1 from jsonb_array_elements(case when jsonb_typeof(t.metadata->'attachments')='array'
         then t.metadata->'attachments' else '[]'::jsonb end) f where f->>'type' like 'audio/%')
       and exists(select 1 from public.crm_state s cross join lateral jsonb_array_elements(
          case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) q
          where s.state_key='qualityHistory' and q->>'id'=r.value))
      and not exists(select 1 from public.crm_training_materials m where m.id::text=r.value
       and m.training_id=lib.id and m.mime_type like 'audio/%'))
   then raise exception 'Enregistrement inaccessible'; end if;
   if exists(select 1 from jsonb_array_elements_text(coalesce(p_input->'taxonomyKeys','[]'::jsonb)) k
      where not exists(select 1 from public.crm_quest_taxonomy_links t where t.taxonomy_key=k.value and t.archived_at is null))
   then raise exception 'Problématique inconnue'; end if;
   item:=jsonb_build_object('id',session_id,'managedSchedule',true,'title',coalesce(lib.title,btrim(p_input->>'title')),
     'libraryId',lib.id,
     'taxonomyKeys',case when lib.id is null then coalesce(p_input->'taxonomyKeys','[]'::jsonb) else to_jsonb(lib.taxonomy_keys) end,
     'trainerId',trainer,'requestId',coalesce(old_item->>'requestId',p_input->>'requestId'),'date',p_input->>'date',
     'time',p_input->>'time','duration',duration,'employeeIds',p_input->'employeeIds',
     'employeeNames',(select jsonb_agg(coalesce(e->>'name','Collaborateur') order by n)
       from jsonb_array_elements_text(p_input->'employeeIds') with ordinality ids(id,n)
       join public.crm_state s on s.state_key='employees'
       cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) e
       where e->>'id'=ids.id),
     'exceptional',coalesce(p_input->'exceptional','false'::jsonb),'recordingIds',coalesce(p_input->'recordingIds','[]'::jsonb),
     'status','planned','createdById',coalesce(old_item->>'createdById',actor::text),
     'createdAt',coalesce(old_item->>'createdAt',now()::text),'updatedAt',now());
   if exists(select 1 from jsonb_array_elements(agenda) x where x->>'id'<>session_id
     and public.crm_training_overlap(item,x)
     and (coalesce(x->>'trainerId',trainer::text)=trainer::text or exists(
       select 1 from jsonb_array_elements_text(item->'employeeIds') a
       join jsonb_array_elements_text(case when jsonb_typeof(x->'employeeIds')='array'
          then x->'employeeIds' else '[]'::jsonb end) b on a.value=b.value)))
   then raise exception 'Créneau occupé. Choisissez une autre heure.' using errcode='PT409'; end if;
 elsif action='cancel' then
   if old_item->>'status' not in ('planned','scheduled') then raise exception 'Annulation impossible'; end if;
   item:=old_item||jsonb_build_object('status','cancelled','updatedAt',now(),'cancelledBy',actor);
 elsif action='complete' then
   if old_item->>'status' not in ('planned','scheduled') then raise exception 'Séance déjà traitée' using errcode='PT409'; end if;
   if jsonb_typeof(p_input->'presentEmployeeIds') is distinct from 'array'
     or jsonb_array_length(p_input->'presentEmployeeIds')=0
     or exists(select 1 from jsonb_array_elements_text(p_input->'presentEmployeeIds') e
       where not (old_item->'employeeIds' ? e.value))
     or (select count(distinct value) from jsonb_array_elements_text(p_input->'presentEmployeeIds'))
       <>jsonb_array_length(p_input->'presentEmployeeIds') then raise exception 'Présences invalides'; end if;
   if coalesce(p_input->>'actualDate','') !~ '^\d{4}-\d{2}-\d{2}$'
     or (p_input->>'actualDate')::date > (now() at time zone 'Europe/Zurich')::date then
     raise exception 'Date réelle invalide'; end if;
   if exists(select 1 from jsonb_array_elements_text(p_input->'presentEmployeeIds') p
     where not exists(select 1 from public.crm_state s cross join lateral jsonb_array_elements(
       case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) e
       where s.state_key='employees' and e->>'id'=p.value and coalesce(e->>'archivedAt','')=''
       and coalesce(e->>'status','') not in ('Archivé','Inactif','Départ')))
   then raise exception 'Participant désormais inactif'; end if;
   item:=old_item||jsonb_build_object('managedSchedule',true,'status','completed','actualDate',p_input->>'actualDate',
      'completedAt',now(),'completedBy',actor,'presentEmployeeIds',p_input->'presentEmployeeIds',
      'followup', '{}'::jsonb,'updatedAt',now());
 else raise exception 'Action inconnue'; end if;
 select coalesce(jsonb_agg(case when x->>'id'=session_id then item else x end order by ord),'[]'::jsonb)
 into result from jsonb_array_elements(agenda) with ordinality as a(x,ord);
 if old_item is null then result:=result||jsonb_build_array(item); end if;
 perform set_config('crm.training_write','on',true);
 if action='schedule' then
   select payload into resources from public.crm_state where state_key='trainingSessionResources' for update;
   resources:=coalesce(resources,'[]'::jsonb);
   select x into snapshot from jsonb_array_elements(resources) x where x->>'id'=session_id;
   if snapshot is null or coalesce(p_input->>'refreshSupportSnapshot','false')='true'
     or old_item->'libraryId' is distinct from item->'libraryId'
     or old_item->'recordingIds' is distinct from item->'recordingIds' then
     snapshot:=jsonb_build_object('id',session_id,'librarySnapshot',case when lib.id is null then null else to_jsonb(lib)||jsonb_build_object(
       'materials',coalesce((select jsonb_agg(to_jsonb(m) order by m.created_at) from public.crm_training_materials m where m.training_id=lib.id),'[]'::jsonb)) end,
       'recordings',coalesce((select jsonb_agg(jsonb_build_object('id',r.value,'taskId',t.id,'attachments',
          (select coalesce(jsonb_agg(f),'[]'::jsonb) from jsonb_array_elements(case
            when jsonb_typeof(t.metadata->'attachments')='array' then t.metadata->'attachments' else '[]'::jsonb end) f where f->>'type' like 'audio/%')))
          from jsonb_array_elements_text(item->'recordingIds') r
          join public.crm_manager_tasks t on t.source_key='quality-listen:'||r.value
          where public.crm_manager_task_can_read(t.id)),'[]'::jsonb));
     select coalesce(jsonb_agg(x),'[]'::jsonb) into resources from jsonb_array_elements(resources) x where x->>'id'<>session_id;
     resources:=resources||jsonb_build_array(snapshot);
     insert into public.crm_state(state_key,payload,updated_by) values('trainingSessionResources',resources,actor)
       on conflict(state_key) do update set payload=excluded.payload,updated_by=actor,updated_at=now();
   end if;
 end if;
 insert into public.crm_state(state_key,payload,updated_by) values('trainingAgenda',result,actor)
 on conflict(state_key) do update set payload=excluded.payload,updated_by=actor,updated_at=now();
 if action='complete' then
   for person in select distinct jsonb_array_elements_text(item->'presentEmployeeIds') loop
     insert into public.crm_manager_tasks(task_type,title,description,creator_id,assigned_to_role,due_at,
       status,origin,related_entity_type,related_entity_id,source_key,metadata)
     values('operations',left('Écoute de suivi · '||(item->>'title'),200),
       'Documenter les acquis individuels après la formation.',actor,'chef_plateau',
       (item->>'actualDate')::date,'todo','listen','training',session_id,
       'training-session-review:'||session_id||':'||person,
       jsonb_build_object('participant_id',person,'library_id',item->>'libraryId','dot_badge',true))
     on conflict(source_key) do nothing;
   end loop;
 end if;
 perform set_config('crm.training_write','off',true);
 return jsonb_build_object('session',item,'etag',md5(item::text));
end $$;
revoke all on function public.crm_training_schedule(jsonb,text) from public,anon;
grant execute on function public.crm_training_schedule(jsonb,text) to authenticated;

create function public.crm_training_schedule_read()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare agenda jsonb; result jsonb;
begin
 if not public.crm_training_actor_allowed() then raise exception 'Accès refusé' using errcode='42501'; end if;
 select payload into agenda from public.crm_state where state_key='trainingAgenda';
 if agenda is not null and jsonb_typeof(agenda)<>'array' then raise exception 'Agenda invalide'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('session',x,'etag',md5(x::text)) order by n),'[]'::jsonb)
 into result from jsonb_array_elements(coalesce(agenda,'[]'::jsonb)) with ordinality a(x,n);
 return result;
end $$;
revoke all on function public.crm_training_schedule_read() from public,anon;
grant execute on function public.crm_training_schedule_read() to authenticated;

create function public.crm_training_session_resources(p_session text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb; recordings jsonb;
begin
 if not public.crm_training_actor_allowed() then raise exception 'Accès refusé' using errcode='42501'; end if;
 select x into result from public.crm_state s cross join lateral jsonb_array_elements(
   case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) x
 where s.state_key='trainingSessionResources' and x->>'id'=p_session;
 if result is null then return '{}'::jsonb; end if;
 select coalesce(jsonb_agg(x),'[]'::jsonb) into recordings from jsonb_array_elements(coalesce(result->'recordings','[]'::jsonb)) x
 where public.crm_manager_task_can_read((x->>'taskId')::uuid);
 return jsonb_set(result,'{recordings}',recordings);
end $$;
revoke all on function public.crm_training_session_resources(text) from public,anon;
grant execute on function public.crm_training_session_resources(text) to authenticated;

create function public.crm_training_recording_options()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
 if not public.crm_training_actor_allowed() then raise exception 'Accès refusé' using errcode='42501'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',q->>'id','employee',q->>'employee','date',q->>'date','category',q->>'category')),'[]'::jsonb)
 into result from public.crm_state s cross join lateral jsonb_array_elements(
   case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) q
 join public.crm_manager_tasks t on t.source_key='quality-listen:'||(q->>'id')
 where s.state_key='qualityHistory' and public.crm_manager_task_can_read(t.id)
 and exists(select 1 from jsonb_array_elements(case when jsonb_typeof(t.metadata->'attachments')='array'
   then t.metadata->'attachments' else '[]'::jsonb end) f where f->>'type' like 'audio/%');
 return result;
end $$;
revoke all on function public.crm_training_recording_options() from public,anon;
grant execute on function public.crm_training_recording_options() to authenticated;

create function public.crm_training_schedule_options()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
 if not public.crm_training_actor_allowed() then raise exception 'Accès refusé' using errcode='42501'; end if;
 select jsonb_build_object(
 'trainers',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.display_name))
   from public.crm_profiles p where p.is_active and p.role='responsable_formation'),'[]'::jsonb),
 'employees',coalesce((select jsonb_agg(jsonb_build_object('id',e->>'id','name',e->>'name'))
   from public.crm_state s cross join lateral jsonb_array_elements(
   case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) e
   where s.state_key='employees' and coalesce(e->>'archivedAt','')=''
   and coalesce(e->>'status','') not in ('Archivé','Inactif','Départ')),'[]'::jsonb),
 'taxonomy',coalesce((select jsonb_agg(jsonb_build_object('key',taxonomy_key,'label',taxonomy_label)
   order by taxonomy_label) from public.crm_quest_taxonomy_links where archived_at is null),'[]'::jsonb)
 ) into result;
 return result;
end $$;
revoke all on function public.crm_training_schedule_options() from public,anon;
grant execute on function public.crm_training_schedule_options() to authenticated;

-- A quality review is written together with its source observation and task.
create function public.crm_training_review(p_session text,p_employee text,p_expected text,
 p_outcome text,p_taxonomy text,p_note text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare actor uuid:=(select auth.uid()); agenda jsonb; item jsonb; result jsonb;
 obs jsonb; history jsonb; task_id uuid; label text; observation_id text;
begin
 if not public.crm_training_actor_allowed() then raise exception 'Accès refusé' using errcode='42501'; end if;
 if p_outcome not in ('acquired','rework') or nullif(btrim(p_note),'') is null then
   raise exception 'Résultat et observation requis'; end if;
 perform pg_advisory_xact_lock(hashtext('crm-training-agenda'));
 select payload into agenda from public.crm_state where state_key='trainingAgenda' for update;
 select x into item from jsonb_array_elements(coalesce(agenda,'[]'::jsonb)) x where x->>'id'=p_session;
 if item is null or item->>'status'<>'completed' or not (coalesce(item->'presentEmployeeIds','[]'::jsonb) ? p_employee)
 then raise exception 'Participant absent ou séance non réalisée'; end if;
 if coalesce(item->'followup','{}'::jsonb) ? p_employee then
   raise exception 'Ce participant a déjà été validé' using errcode='PT409'; end if;
 if p_expected is null or md5(item::text)<>p_expected then
   raise exception 'Séance modifiée par un autre utilisateur' using errcode='PT409'; end if;
 select taxonomy_label into label from public.crm_quest_taxonomy_links
 where taxonomy_key=p_taxonomy and archived_at is null;
 if label is null or (jsonb_array_length(coalesce(item->'taxonomyKeys','[]'::jsonb))>0
    and not ((item->'taxonomyKeys') ? p_taxonomy))
 then raise exception 'Problématique incompatible'; end if;
 select id into task_id from public.crm_manager_tasks
 where source_key='training-session-review:'||p_session||':'||p_employee for update;
 if task_id is null then raise exception 'Tâche de suivi manquante'; end if;
 observation_id:='training-review-'||gen_random_uuid()::text;
 obs:=jsonb_build_object('id',observation_id,'date',(now() at time zone 'Europe/Zurich')::date,
  'observedAt',now(),'employeeId',p_employee,'employee',(select e->>'name' from public.crm_state s
    cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) e
    where s.state_key='employees' and e->>'id'=p_employee),'category',label,'listenType','progression',
  'evaluatorId',actor,'evaluator',(select display_name from public.crm_profiles where id=actor),
  'notes',left(btrim(p_note),4000),'trainingSessionId',p_session,
  'taxonomyKey',p_taxonomy,'qualityOutcome',p_outcome);
 select payload into history from public.crm_state where state_key='qualityHistory' for update;
 if history is not null and jsonb_typeof(history)<>'array' then raise exception 'Historique qualité invalide'; end if;
 insert into public.crm_state(state_key,payload,updated_by) values('qualityHistory',
   jsonb_build_array(obs)||coalesce(history,'[]'::jsonb),actor)
 on conflict(state_key) do update set payload=excluded.payload,updated_by=actor,updated_at=now();
 item:=jsonb_set(item,'{followup}',coalesce(item->'followup','{}'::jsonb)||
   jsonb_build_object(p_employee,jsonb_build_object('outcome',p_outcome,'observationId',observation_id,
   'reviewedAt',now(),'reviewedBy',actor)),true)||jsonb_build_object('updatedAt',now());
 select jsonb_agg(case when x->>'id'=p_session then item else x end order by n)
 into result from jsonb_array_elements(agenda) with ordinality a(x,n);
 perform set_config('crm.training_write','on',true);
 update public.crm_state set payload=result,updated_by=actor,updated_at=now() where state_key='trainingAgenda';
 update public.crm_manager_tasks set status='done',completed_at=now(),completed_by=actor,
   outcome=case when p_outcome='acquired' then 'Acquis' else 'À retravailler' end where id=task_id;
 perform set_config('crm.training_write','off',true);
 return jsonb_build_object('session',item,'etag',md5(item::text));
end $$;
revoke all on function public.crm_training_review(text,text,text,text,text,text) from public,anon;
grant execute on function public.crm_training_review(text,text,text,text,text,text) to authenticated;

-- An older tab must not erase or rewrite an individual training observation.
create function public.crm_training_observation_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
 if tg_op='DELETE' then
   if old.state_key='qualityHistory' and exists(
     select 1 from jsonb_array_elements(case when jsonb_typeof(old.payload)='array' then old.payload else '[]'::jsonb end) o
     where nullif(o->>'trainingSessionId','') is not null
   ) then raise exception 'Écoute de suivi protégée. Rechargez Capsule Call.' using errcode='PT409'; end if;
   return old;
 end if;
 if new.state_key<>'qualityHistory' then return new; end if;
 if jsonb_typeof(new.payload) is distinct from 'array' or exists(
   select 1 from jsonb_array_elements(case when jsonb_typeof(old.payload)='array' then old.payload else '[]'::jsonb end) o
   where nullif(o->>'trainingSessionId','') is not null and not exists(
     select 1 from jsonb_array_elements(case when jsonb_typeof(new.payload)='array' then new.payload else '[]'::jsonb end) n
     where n=o))
 then raise exception 'Écoute de suivi protégée. Rechargez Capsule Call.' using errcode='PT409'; end if;
 return new;
end $$;
create trigger crm_training_observation_guard before update of payload on public.crm_state
 for each row when (new.state_key='qualityHistory') execute function public.crm_training_observation_guard();
create trigger crm_training_observation_delete_guard before delete on public.crm_state
 for each row when (old.state_key='qualityHistory') execute function public.crm_training_observation_guard();

create function public.crm_training_review_task_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
 if tg_op='DELETE' then
   if old.source_key like 'training-session-review:%' then raise exception 'Historique protégé'; end if;
   return old;
 end if;
 if tg_op='INSERT' then
   if new.source_key like 'training-session-review:%' and coalesce(current_setting('crm.training_write',true),'')<>'on'
   then raise exception 'Création de suivi réservée à la séance' using errcode='42501'; end if;
 elsif new.source_key like 'training-session-review:%' and coalesce(old.source_key,'') not like 'training-session-review:%'
   and coalesce(current_setting('crm.training_write',true),'')<>'on' then
   raise exception 'Création de suivi réservée à la séance' using errcode='42501';
 elsif old.source_key like 'training-session-review:%' and new is distinct from old
   and coalesce(current_setting('crm.training_write',true),'')<>'on' then
   raise exception 'Documentez l’écoute dans Formations' using errcode='PT409';
 end if;
 return new;
end $$;
create trigger crm_training_review_task_guard before insert or update or delete on public.crm_manager_tasks
 for each row execute function public.crm_training_review_task_guard();
