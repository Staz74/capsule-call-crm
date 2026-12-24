-- Narrow document eligibility and training-review guards.
-- Existing roles and grants are preserved; no permission is added.

create or replace function public.crm_training_document_is_eligible(p_path text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select nullif(p_path,'') is not null
    and exists(
      select 1
      from public.crm_state s
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end
      ) d
      where s.state_key='docs'
        and d->>'path'=p_path
        and d->>'category'='formation'
    )
    and exists(
      select 1 from storage.objects o
      where o.bucket_id='crm-documents'
        and o.name=p_path
        and lower(coalesce(o.metadata->>'mimetype',''))='application/pdf'
    )
$function$;

revoke all on function public.crm_training_document_is_eligible(text) from public;
revoke all on function public.crm_training_document_is_eligible(text) from anon;
revoke all on function public.crm_training_document_is_eligible(text) from authenticated;

create or replace function public.crm_training_document_can_read(p_path text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select public.crm_training_actor_allowed()
    and public.crm_training_document_is_eligible(p_path)
    and (exists(
      select 1 from public.crm_training_library l
      where l.content->>'document_path'=p_path
        and l.document_link_verified_at is not null
        and l.document_link_verified_by is not null
    ) or exists(
      select 1 from public.crm_state s
      cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) r
      where s.state_key='trainingSessionResources'
        and r->'librarySnapshot'->'content'->>'document_path'=p_path
        and nullif(r->'librarySnapshot'->>'document_link_verified_at','') is not null
        and nullif(r->'librarySnapshot'->>'document_link_verified_by','') is not null
    ))
$function$;
revoke all on function public.crm_training_document_can_read(text) from public,anon;
grant execute on function public.crm_training_document_can_read(text) to authenticated;

create or replace function public.crm_training_verify_document_link()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare path text:=nullif(new.content->>'document_path',''); actor uuid:=(select auth.uid());
begin
  if path is null then
    new.document_link_verified_by:=null;
    new.document_link_verified_at:=null;
  elsif tg_op='INSERT' or path is distinct from nullif(old.content->>'document_path','')
    or old.document_link_verified_at is null then
    if actor is null or not public.crm_training_actor_allowed()
      or not public.crm_role_has_module((select auth.jwt())->'app_metadata'->>'role','documents')
      or not public.crm_training_document_is_eligible(path)
    then raise exception 'Association du PDF privé non autorisée'; end if;
    new.document_link_verified_by:=actor;
    new.document_link_verified_at:=now();
  else
    new.document_link_verified_by:=old.document_link_verified_by;
    new.document_link_verified_at:=old.document_link_verified_at;
  end if;
  return new;
end
$function$;
revoke all on function public.crm_training_verify_document_link() from public,anon,authenticated;
drop trigger if exists crm_training_verify_document_link on public.crm_training_library;
create trigger crm_training_verify_document_link before insert or update of content,document_link_verified_by,document_link_verified_at
 on public.crm_training_library for each row execute function public.crm_training_verify_document_link();

create or replace function public.crm_training_review(
  p_session text,p_employee text,p_expected text,p_outcome text,p_taxonomy text,p_note text
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
 actor uuid:=(select auth.uid());
 agenda jsonb; item jsonb; result jsonb; active_people jsonb; archived_people jsonb;
 obs jsonb; history jsonb; task_id uuid; task_status text; label text; observation_id text;
begin
 if not public.crm_training_actor_allowed() then
   raise exception 'Accès refusé' using errcode='42501';
 end if;
 if p_outcome not in ('acquired','rework') or nullif(btrim(p_note),'') is null then
   raise exception 'Résultat et observation requis';
 end if;
 perform pg_advisory_xact_lock(hashtext('crm-training-agenda'));
 select payload into agenda from public.crm_state where state_key='trainingAgenda' for update;
 select x into item from jsonb_array_elements(coalesce(agenda,'[]'::jsonb)) x where x->>'id'=p_session;
 if item is null or item->>'status'<>'completed' or not (coalesce(item->'presentEmployeeIds','[]'::jsonb) ? p_employee)
 then raise exception 'Participant absent ou séance non réalisée'; end if;
 select payload into active_people from public.crm_state where state_key='employees' for update;
 select payload into archived_people from public.crm_state where state_key='archivedEmployees' for update;
 if not exists(
   select 1 from jsonb_array_elements(case when jsonb_typeof(active_people)='array' then active_people else '[]'::jsonb end) e
   where e->>'id'=p_employee and coalesce(e->>'archivedAt','')=''
     and coalesce(e->>'status','') not in ('Archivé','Inactif','Départ')
 ) or exists(
   select 1 from jsonb_array_elements(case when jsonb_typeof(archived_people)='array' then archived_people else '[]'::jsonb end) e
   where e->>'id'=p_employee
 ) then raise exception 'Participant désormais inactif' using errcode='PT409'; end if;
 if coalesce(item->'followup','{}'::jsonb) ? p_employee then
   raise exception 'Ce participant a déjà été validé' using errcode='PT409';
 end if;
 if p_expected is null or md5(item::text)<>p_expected then
   raise exception 'Séance modifiée par un autre utilisateur' using errcode='PT409';
 end if;
 select taxonomy_label into label from public.crm_quest_taxonomy_links
 where taxonomy_key=p_taxonomy and archived_at is null;
 if label is null or (jsonb_array_length(coalesce(item->'taxonomyKeys','[]'::jsonb))>0
    and not ((item->'taxonomyKeys') ? p_taxonomy))
 then raise exception 'Problématique incompatible'; end if;
 select id,status into task_id,task_status from public.crm_manager_tasks
 where source_key='training-session-review:'||p_session||':'||p_employee for update;
 if task_id is null then raise exception 'Tâche de suivi manquante'; end if;
 if task_status not in ('todo','in_progress') then
   raise exception 'La tâche de suivi est déjà terminée ou annulée' using errcode='PT409';
 end if;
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
end
$function$;
-- A blank historical time is unknown. Keep the same-day conservative fallback.
create or replace function public.crm_training_overlap(a jsonb,b jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare a_start timestamp; b_start timestamp; a_duration integer; b_duration integer;
begin
 if coalesce(a->>'status','planned') in ('cancelled','not_done')
 or coalesce(b->>'status','planned') in ('cancelled','not_done') then return false; end if;
 a_start:=((a->>'date')||' '||nullif(btrim(a->>'time'),''))::timestamp;
 b_start:=((b->>'date')||' '||nullif(btrim(b->>'time'),''))::timestamp;
 if a_start is null or b_start is null then return a->>'date'=b->>'date'; end if;
 a_duration:=coalesce((a->>'duration')::integer,60);
 b_duration:=coalesce((b->>'duration')::integer,60);
 return a_start < b_start + make_interval(mins=>b_duration)
    and b_start < a_start + make_interval(mins=>a_duration);
 exception when invalid_datetime_format or invalid_text_representation or datetime_field_overflow then
 return a->>'date'=b->>'date';
end $$;
revoke all on function public.crm_training_overlap(jsonb,jsonb) from public,anon,authenticated;

-- Keep private resources used by a session snapshot, even if the live support changes.
create or replace function public.crm_training_resource_referenced(p_path text,p_kind text)
returns boolean language sql stable security definer set search_path='' as $$
 select case when not exists(
   select 1 from public.crm_profiles p
   where p.id=(select auth.uid()) and p.is_active
     and p.role=((select auth.jwt())->'app_metadata'->>'role')
     and (public.crm_role_has_module(p.role,'quality') or public.crm_role_has_module(p.role,'documents'))
 ) then true else
 (p_kind='document' and exists(select 1 from public.crm_training_library l
   where l.content->>'document_path'=p_path and l.document_link_verified_at is not null))
 or (p_kind='material_link' and exists(select 1 from public.crm_training_materials m where m.storage_path=p_path))
 or exists(
   select 1 from public.crm_state s
   cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) r
   where s.state_key='trainingSessionResources' and (
     (p_kind='document' and (r->'librarySnapshot'->'content'->>'document_path'=p_path
                           or r->'librarySnapshot'->>'document_path'=p_path))
     or (p_kind='material' and exists(
       select 1 from jsonb_array_elements(case when jsonb_typeof(r->'librarySnapshot'->'materials')='array'
         then r->'librarySnapshot'->'materials' else '[]'::jsonb end) m where m->>'storage_path'=p_path
     ))
   )
 ) end
$$;
revoke all on function public.crm_training_resource_referenced(text,text) from public,anon;
grant execute on function public.crm_training_resource_referenced(text,text) to authenticated;

create policy crm_training_material_snapshot_delete_guard on public.crm_training_materials
 as restrictive for delete to authenticated
 using (not public.crm_training_resource_referenced(storage_path,'material'));
create policy crm_training_storage_snapshot_delete_guard on storage.objects
 as restrictive for delete to authenticated using (
   case when bucket_id='crm-training-files' then
     not public.crm_training_resource_referenced(storage.objects.name,'material')
     and not public.crm_training_resource_referenced(storage.objects.name,'material_link')
   when bucket_id='crm-documents' then
     not public.crm_training_resource_referenced(storage.objects.name,'document')
   else true end
 );

-- A material can only be registered after the private object actually exists.
create or replace function public.crm_training_material_verify_object()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from storage.objects o
   where o.bucket_id='crm-training-files' and o.name=new.storage_path
     and lower(coalesce(o.metadata->>'mimetype',''))=lower(new.mime_type)
     and coalesce(o.metadata->>'size','') ~ '^[0-9]+$'
     and (o.metadata->>'size')::numeric=new.size_bytes)
 then raise exception 'Fichier privé absent ou métadonnées incompatibles'; end if;
 return new;
end $$;
revoke all on function public.crm_training_material_verify_object() from public,anon,authenticated;
create trigger crm_training_material_verify_object before insert on public.crm_training_materials
 for each row execute function public.crm_training_material_verify_object();

-- Recheck eligibility when approving a support after a document was reclassified.
create or replace function public.crm_training_approve_content(p_training uuid)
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
      and public.crm_training_document_is_eligible(lib.content->>'document_path')))
 then raise exception 'Ajouter un contenu pédagogique'; end if;
 update public.crm_training_library set validated_at=now(),validated_by=(select auth.uid()),updated_at=now()
 where id=p_training;
 return p_training;
end $$;
