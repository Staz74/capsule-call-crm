-- Keep existing training, task and quest records. No historical approval is inferred.
alter table public.crm_training_library
  add column validated_at timestamptz,
  add column validated_by uuid references public.crm_profiles(id);

-- Approval can only be written through the validation function.
revoke insert, update on public.crm_training_library from authenticated;
grant insert (title,description,objectives,content,taxonomy_keys,created_by,updated_at,archived_at)
  on public.crm_training_library to authenticated;
grant update (title,description,objectives,content,taxonomy_keys,updated_at,archived_at)
  on public.crm_training_library to authenticated;

create function public.crm_training_invalidate_approval()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (new.title,new.description,new.objectives,new.content,new.taxonomy_keys,new.archived_at)
     is distinct from
     (old.title,old.description,old.objectives,old.content,old.taxonomy_keys,old.archived_at) then
    new.validated_at := null;
    new.validated_by := null;
  end if;
  return new;
end $$;
create trigger crm_training_invalidate_approval
before update on public.crm_training_library for each row
execute function public.crm_training_invalidate_approval();

create function public.crm_training_material_invalidate_approval()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.crm_training_library set validated_at=null, validated_by=null, updated_at=now()
    where id=case when tg_op='DELETE' then old.training_id else new.training_id end;
  return null;
end $$;
create trigger crm_training_material_invalidate_approval
after insert or delete on public.crm_training_materials for each row
execute function public.crm_training_material_invalidate_approval();

create function public.crm_training_validate_library(p_training uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (select auth.uid()); v_training public.crm_training_library%rowtype;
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
  if not (
    coalesce(btrim(v_training.content->>'explanations'),'')<>'' or
    coalesce(btrim(v_training.content->>'examples'),'')<>'' or
    coalesce(btrim(v_training.content->>'exercises'),'')<>'' or
    exists(select 1 from public.crm_training_materials where training_id=p_training)
  ) then raise exception 'Ajouter un contenu pédagogique ou un support'; end if;
  update public.crm_training_library set validated_at=now(),validated_by=v_actor,updated_at=now()
    where id=p_training;
  perform public.crm_training_reconcile_tasks(p_training);
  return p_training;
end $$;
revoke all on function public.crm_training_validate_library(uuid) from public,anon;
grant execute on function public.crm_training_validate_library(uuid) to authenticated;

-- A single reusable training is selected automatically. Multiple choices require a human.
create function public.crm_training_candidates(p_key text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare v_ids jsonb; v_drafts jsonb;
begin
  if not public.crm_quality_can_manage() then raise exception 'Accès refusé'; end if;
  select coalesce(jsonb_agg(id order by title,id) filter(where validated_at is not null),'[]'::jsonb),
         coalesce(jsonb_agg(id order by title,id) filter(where validated_at is null),'[]'::jsonb)
    into v_ids,v_drafts
    from public.crm_training_library where archived_at is null and p_key=any(taxonomy_keys);
  return jsonb_build_object('available',v_ids,'preparing',v_drafts,
    'selected',case when jsonb_array_length(v_ids)=1 then v_ids->0 else 'null'::jsonb end);
end $$;
revoke all on function public.crm_training_candidates(text) from public,anon;
grant execute on function public.crm_training_candidates(text) to authenticated;

-- Reuse a newly approved training for open preparation tasks. Preserve the old
-- task and its events, including work already recorded. Never mark delivery done.
create function public.crm_training_reconcile_tasks(p_training uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_key text; v_choices jsonb; v_ids jsonb; v_task record;
begin
  if not public.crm_quality_can_manage() or not exists (
    select 1 from public.crm_profiles p where p.id=(select auth.uid()) and p.is_active
      and p.role=((select auth.jwt())->'app_metadata'->>'role')
      and p.role in ('admin','responsable_formation')
  ) then raise exception 'Validation non autorisée'; end if;
  for v_key in select unnest(taxonomy_keys) from public.crm_training_library
    where id=p_training and validated_at is not null and archived_at is null
  loop
    perform pg_advisory_xact_lock(hashtext('training:'||v_key));
    v_choices:=public.crm_training_candidates(v_key);
    v_ids:=v_choices->'available';
    for v_task in select id,source_key,metadata,status from public.crm_manager_tasks
      where source_key like 'quality-training:%' and metadata->>'taxonomy_key'=v_key
        and status in ('todo','in_progress') for update
    loop
      if v_task.metadata->>'phase'='create' then
        update public.crm_manager_tasks set status='cancelled',
          cancelled_reason='Formation existante validée et réutilisable',
          metadata=metadata||jsonb_build_object('reused_training_ids',v_ids),
          updated_at=now() where id=v_task.id;
      elsif v_task.metadata->>'phase'='deliver' then
        update public.crm_manager_tasks set metadata=metadata||jsonb_build_object(
          'library_ids',v_ids,'selected_library_id',v_choices->'selected',
          'training_choice_required',jsonb_array_length(v_ids)>1),
          updated_at=now() where id=v_task.id;
      end if;
    end loop;
  end loop;
end $$;
revoke all on function public.crm_training_reconcile_tasks(uuid) from public,anon,authenticated;

-- The existing quest taxonomy becomes the shared catalogue. Its legacy key is
-- immutable so historical listens, quests and training snapshots keep working.
alter table public.crm_quest_taxonomy_links
  add column id uuid not null default gen_random_uuid(),
  add column archived_at timestamptz,
  alter column parent_quest_id drop not null,
  alter column created_by drop not null;
create unique index crm_quest_taxonomy_stable_id on public.crm_quest_taxonomy_links(id);
drop policy if exists crm_quest_taxonomy_links_read on public.crm_quest_taxonomy_links;
create policy crm_quest_taxonomy_links_read on public.crm_quest_taxonomy_links
  for select to authenticated using (
    public.crm_quality_can_manage() or
    (parent_quest_id is not null and public.crm_quest_can_read(parent_quest_id))
  );
create function public.crm_quality_taxonomy_immutable()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.id is distinct from old.id or new.taxonomy_key is distinct from old.taxonomy_key then
    raise exception 'Identifiant de problématique immuable';
  end if;
  return new;
end $$;
create trigger crm_quality_taxonomy_immutable before update on public.crm_quest_taxonomy_links
  for each row execute function public.crm_quality_taxonomy_immutable();

-- Populate relational associations from existing keys without changing history.
create table public.crm_training_taxonomy_links (
  training_id uuid not null references public.crm_training_library(id),
  taxonomy_id uuid not null references public.crm_quest_taxonomy_links(id),
  primary key(training_id,taxonomy_id)
);
alter table public.crm_training_taxonomy_links enable row level security;
revoke all on public.crm_training_taxonomy_links from public,anon,authenticated;
grant select on public.crm_training_taxonomy_links to authenticated;
create policy crm_training_taxonomy_read on public.crm_training_taxonomy_links
  for select to authenticated using (public.crm_quality_can_manage());
create policy crm_training_taxonomy_dot_denied on public.crm_training_taxonomy_links
  as restrictive for all to authenticated using (
    coalesce((select auth.jwt())->'app_metadata'->>'role','')<>'dot'
  ) with check (coalesce((select auth.jwt())->'app_metadata'->>'role','')<>'dot');
create function public.crm_training_sync_taxonomy()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op='UPDATE' and new.taxonomy_keys is not distinct from old.taxonomy_keys then return new; end if;
  if exists(select 1 from unnest(new.taxonomy_keys) k
    left join public.crm_quest_taxonomy_links t on t.taxonomy_key=k
    where t.id is null or (t.archived_at is not null and not exists (
      select 1 from public.crm_training_taxonomy_links l where l.training_id=new.id and l.taxonomy_id=t.id
    ))) then raise exception 'Problématique inconnue ou archivée'; end if;
  delete from public.crm_training_taxonomy_links where training_id=new.id;
  insert into public.crm_training_taxonomy_links(training_id,taxonomy_id)
    select new.id,t.id from public.crm_quest_taxonomy_links t where t.taxonomy_key=any(new.taxonomy_keys)
    on conflict do nothing;
  return new;
end $$;
create trigger crm_training_sync_taxonomy after insert or update of taxonomy_keys on public.crm_training_library
  for each row execute function public.crm_training_sync_taxonomy();

-- Mapping a category to its main quest must also work for catalogue rows
-- that do not yet have a parent quest.
create or replace function public.crm_quest_set_taxonomy_mapping(p_taxonomy_key text,p_taxonomy_group text,p_taxonomy_label text,p_parent_quest_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor public.crm_profiles%rowtype; v_scope text; v_parent uuid;
begin
  select * into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active
    and role=((select auth.jwt())->'app_metadata'->>'role');
  if v_actor.id is null or v_actor.role not in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation')
    or not public.crm_role_has_module(v_actor.role,'quests') then raise exception 'Not allowed to map this taxonomy'; end if;
  if coalesce(btrim(p_taxonomy_key),'')='' or coalesce(btrim(p_taxonomy_label),'')='' then raise exception 'Taxonomy is required'; end if;
  select id,scope into v_parent,v_scope from public.crm_quests where id=p_parent_quest_id and quest_type='main';
  if v_parent is null or v_scope<>'operations' then raise exception 'Select an operational main quest'; end if;
  if v_actor.role not in ('admin','directeur_operationnel','imperator') and not public.crm_quest_can_read(v_parent)
    then raise exception 'Quest outside your scope'; end if;
  insert into public.crm_quest_taxonomy_links(taxonomy_key,taxonomy_group,taxonomy_label,parent_quest_id,created_by)
    values(btrim(p_taxonomy_key),btrim(p_taxonomy_group),btrim(p_taxonomy_label),p_parent_quest_id,v_actor.id)
    on conflict(taxonomy_key) do update set
      parent_quest_id=coalesce(crm_quest_taxonomy_links.parent_quest_id,excluded.parent_quest_id),updated_at=now();
  select parent_quest_id into v_parent from public.crm_quest_taxonomy_links where taxonomy_key=btrim(p_taxonomy_key);
  return v_parent;
end $$;

-- Seed the existing listening categories; existing mappings and IDs are preserved.
insert into public.crm_quest_taxonomy_links(taxonomy_key,taxonomy_group,taxonomy_label)
values
('quality:Début d’appel:Accroche — capter l’attention dans les premières secondes','Début d’appel','Accroche — capter l’attention dans les premières secondes'),
('quality:Début d’appel:Brise-glace — créer un échange naturel et chaleureux','Début d’appel','Brise-glace — créer un échange naturel et chaleureux'),
('quality:Début d’appel:Introduction — expliquer clairement le motif de l’appel','Début d’appel','Introduction — expliquer clairement le motif de l’appel'),
('quality:Début d’appel:Gestion de l’appel — perdre le fil après une digression','Début d’appel','Gestion de l’appel — perdre le fil après une digression'),
('quality:Début d’appel:Gestion de l’appel — silences prolongés non repris','Début d’appel','Gestion de l’appel — silences prolongés non repris'),
('quality:Trame LPP et proposition:Trame — respecter l’ordre des étapes de l’appel','Trame LPP et proposition','Trame — respecter l’ordre des étapes de l’appel'),
('quality:Trame LPP et proposition:Trame — omettre ou déformer une étape importante','Trame LPP et proposition','Trame — omettre ou déformer une étape importante'),
('quality:Trame LPP et proposition:LPP — présenter les avoirs potentiellement oubliés sans l’affirmer comme un fait','Trame LPP et proposition','LPP — présenter les avoirs potentiellement oubliés sans l’affirmer comme un fait'),
('quality:Trame LPP et proposition:Recherche gratuite — expliquer clairement son objectif et son cadre','Trame LPP et proposition','Recherche gratuite — expliquer clairement son objectif et son cadre'),
('quality:Trame LPP et proposition:Transition — amener naturellement la prise de rendez-vous','Trame LPP et proposition','Transition — amener naturellement la prise de rendez-vous'),
('quality:Trame LPP et proposition:Compréhension du produit — expliquer incorrectement le but de la recherche LPP','Trame LPP et proposition','Compréhension du produit — expliquer incorrectement le but de la recherche LPP'),
('quality:Voix et communication:Voix — intonation monotone ou peu engageante','Voix et communication','Voix — intonation monotone ou peu engageante'),
('quality:Voix et communication:Voix — sourire vocal ou chaleur insuffisants','Voix et communication','Voix — sourire vocal ou chaleur insuffisants'),
('quality:Voix et communication:Voix — débit trop rapide ou précipité','Voix et communication','Voix — débit trop rapide ou précipité'),
('quality:Voix et communication:Voix — débit trop lent ou manque d’énergie','Voix et communication','Voix — débit trop lent ou manque d’énergie'),
('quality:Voix et communication:Voix — articulation ou diction peu claire','Voix et communication','Voix — articulation ou diction peu claire'),
('quality:Voix et communication:Posture — stress, hésitations ou bégaiements','Voix et communication','Posture — stress, hésitations ou bégaiements'),
('quality:Voix et communication:Vocabulaire — jargon ou termes trop complexes','Voix et communication','Vocabulaire — jargon ou termes trop complexes'),
('quality:Écoute et relation client:Écoute — couper la parole ou interrompre le client','Écoute et relation client','Écoute — couper la parole ou interrompre le client'),
('quality:Écoute et relation client:Écoute — ne pas reformuler ou vérifier la compréhension','Écoute et relation client','Écoute — ne pas reformuler ou vérifier la compréhension'),
('quality:Écoute et relation client:Posture — ton peu professionnel ou manque de respect','Écoute et relation client','Posture — ton peu professionnel ou manque de respect'),
('quality:Traitement des objections:Objection — « pas intéressé » : ne pas clarifier le refus','Traitement des objections','Objection — « pas intéressé » : ne pas clarifier le refus'),
('quality:Traitement des objections:Objection — « j’ai déjà un conseiller ou une solution »','Traitement des objections','Objection — « j’ai déjà un conseiller ou une solution »'),
('quality:Traitement des objections:Objection — « je n’ai pas le temps »','Traitement des objections','Objection — « je n’ai pas le temps »'),
('quality:Traitement des objections:Objection — doutes sur la gratuité ou la légitimité de la démarche','Traitement des objections','Objection — doutes sur la gratuité ou la légitimité de la démarche'),
('quality:Traitement des objections:Objection — insister malgré un refus clair','Traitement des objections','Objection — insister malgré un refus clair'),
('quality:Questions et limites du rôle:Question simple — réponse imprécise sur la démarche','Questions et limites du rôle','Question simple — réponse imprécise sur la démarche'),
('quality:Questions et limites du rôle:Question technique LPP — donner un conseil hors du rôle du caller','Questions et limites du rôle','Question technique LPP — donner un conseil hors du rôle du caller'),
('quality:Questions et limites du rôle:Question technique LPP — ne pas orienter vers le conseiller','Questions et limites du rôle','Question technique LPP — ne pas orienter vers le conseiller'),
('quality:Prise de rendez-vous:Qualification — ne pas vérifier l’accord ou les informations nécessaires','Prise de rendez-vous','Qualification — ne pas vérifier l’accord ou les informations nécessaires'),
('quality:Prise de rendez-vous:Rendez-vous — ne pas proposer de créneau concret','Prise de rendez-vous','Rendez-vous — ne pas proposer de créneau concret'),
('quality:Prise de rendez-vous:Rendez-vous — ne pas obtenir un accord explicite','Prise de rendez-vous','Rendez-vous — ne pas obtenir un accord explicite'),
('quality:Prise de rendez-vous:Rendez-vous — récapitulatif incomplet des modalités','Prise de rendez-vous','Rendez-vous — récapitulatif incomplet des modalités'),
('quality:Prise de rendez-vous:Conclusion — ne pas résumer le rendez-vous et la prochaine étape','Prise de rendez-vous','Conclusion — ne pas résumer le rendez-vous et la prochaine étape'),
('quality:Prise de rendez-vous:Clôture — fin abrupte ou sans remerciement','Prise de rendez-vous','Clôture — fin abrupte ou sans remerciement'),
('quality:Saisie dans Brokerlink:Brokerlink — mauvais type de rendez-vous sélectionné','Saisie dans Brokerlink','Brokerlink — mauvais type de rendez-vous sélectionné'),
('quality:Saisie dans Brokerlink:Brokerlink — rendez-vous non enregistré','Saisie dans Brokerlink','Brokerlink — rendez-vous non enregistré'),
('quality:Saisie dans Brokerlink:Rendez-vous non valable (fictif ou non conforme)','Saisie dans Brokerlink','Rendez-vous non valable (fictif ou non conforme)'),
('quality:Saisie dans Brokerlink:Brokerlink — erreur ou oubli lors de la saisie','Saisie dans Brokerlink','Brokerlink — erreur ou oubli lors de la saisie'),
('quality:Respect du cadre:Cadre commercial — promesse ou garantie non autorisée','Respect du cadre','Cadre commercial — promesse ou garantie non autorisée'),
('quality:Respect du cadre:Rôle du caller — donner un avis technique au lieu d’orienter le client','Respect du cadre','Rôle du caller — donner un avis technique au lieu d’orienter le client')
on conflict(taxonomy_key) do nothing;

insert into public.crm_training_taxonomy_links(training_id,taxonomy_id)
select l.id,t.id from public.crm_training_library l
join public.crm_quest_taxonomy_links t on t.taxonomy_key=any(l.taxonomy_keys)
on conflict do nothing;

alter table public.crm_quality_problem_cases add column taxonomy_id uuid
  references public.crm_quest_taxonomy_links(id);
update public.crm_quality_problem_cases c set taxonomy_id=t.id
  from public.crm_quest_taxonomy_links t where t.taxonomy_key=c.taxonomy_key;
create function public.crm_quality_case_taxonomy_id()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  select id into new.taxonomy_id from public.crm_quest_taxonomy_links where taxonomy_key=new.taxonomy_key;
  if new.taxonomy_id is null then raise exception 'Problématique inconnue'; end if;
  return new;
end $$;
create trigger crm_quality_case_taxonomy_id before insert or update of taxonomy_key
  on public.crm_quality_problem_cases for each row execute function public.crm_quality_case_taxonomy_id();

-- A control is documented per actual attendee. Statistical sufficiency remains
-- independent of the behavioral assessment and never resolves the quality case.
create function public.crm_training_guard_control()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_result text; v_observation text; v_employee text; v_date date;
begin
  if coalesce(new.source_key,'') not like 'training-effectiveness:%:%' or new.status<>'done'
    or old.status='done' then return new; end if;
  v_result:=new.metadata->'control'->>'behavior';
  v_observation:=new.metadata->'control'->>'observation_id';
  v_employee:=new.metadata->'dot_followup'->'participants'->>0;
  v_date:=(new.metadata->'dot_followup'->>'actualDate')::date;
  if v_result is null or v_result not in ('improved','partial','persistent','inconclusive')
    or coalesce(v_employee,'')='' or v_date is null then
    raise exception 'Documenter le contrôle individuel avant de terminer';
  end if;
  if v_result<>'inconclusive' and not exists (
    select 1 from public.crm_quest_events e
    where e.quest_id=new.quest_id and e.event_type='observation_added'
      and e.payload->>'observation_id'=v_observation
      and e.payload->>'employee_id'=v_employee
      and (e.payload->>'observed_at')::timestamptz::date>v_date
  ) then raise exception 'Associer une écoute ultérieure de ce participant'; end if;
  if coalesce(btrim(new.outcome),'')='' then raise exception 'Ajouter le compte rendu du contrôle'; end if;
  new.metadata:=jsonb_set(new.metadata,'{control}',(new.metadata->'control')||
    jsonb_build_object('recorded_by',(select auth.uid()),'recorded_at',now()));
  return new;
end $$;
create trigger crm_training_guard_control before update on public.crm_manager_tasks
  for each row execute function public.crm_training_guard_control();

-- Preserve separate behavioral and statistical results in the existing Dot feed.
create or replace function public.crm_dot_refresh_work_events() returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare r record; k text; seen text[]:='{}'; d date:=(now() at time zone 'Europe/Zurich')::date;
begin
  perform pg_advisory_xact_lock(hashtext('crm_dot_refresh_signals'));
  for r in select id,employee_name,taxonomy_label,quest_id,last_observed_at
    from public.crm_quality_problem_cases where status='active'
  loop
    k:='quality-case:'||r.id; seen:=array_append(seen,k);
    perform public.crm_dot_record_work_event(k,jsonb_build_object('state','review','rule','quality_case',
      'employee',r.employee_name,'topic',r.taxonomy_label,'questId',r.quest_id,
      'observedAt',r.last_observed_at,'relatedPath','/#quality','evidence','confirmed_quality_case'));
  end loop;
  for r in select id,quest_id,due_at,status,metadata from public.crm_manager_tasks
    where source_key like 'training-effectiveness:%' and metadata ? 'dot_followup'
      and status in ('todo','in_progress','done')
  loop
    k:='training-followup:'||r.id; seen:=array_append(seen,k);
    perform public.crm_dot_record_work_event(k,jsonb_build_object('state','review','rule','training_followup',
      'taskId',r.id,'questId',r.quest_id,'dueAt',r.due_at,'status',r.status,
      'overdue',r.status<>'done' and r.due_at<d,
      'actualDate',r.metadata->'dot_followup'->>'actualDate','indicator',r.metadata->'dot_followup'->>'indicator',
      'participantCount',case when jsonb_typeof(r.metadata->'dot_followup'->'participants')='array'
        then jsonb_array_length(r.metadata->'dot_followup'->'participants') end,
      'comparison',public.crm_dot_training_comparison(r.id),
      'behaviorReview',case when r.status='done' then coalesce(r.metadata->'control'->>'behavior','Contrôle historique non détaillé') end,
      'relatedPath','/#formationAgenda'));
  end loop;
  for r in select id,quest_id,due_at,status from public.crm_manager_tasks
    where task_type='recruitment' and status in ('todo','in_progress') and due_at<d
  loop
    k:='recruitment-task:'||r.id; seen:=array_append(seen,k);
    perform public.crm_dot_record_work_event(k,jsonb_build_object('state','review','rule','recruitment_task',
      'taskId',r.id,'questId',r.quest_id,'dueAt',r.due_at,'status',r.status,'overdue',true,'relatedPath','/#tasks'));
  end loop;
  for r in select signal_key from public.crm_dot_signal_current where
    (signal_key like 'quality-case:%' or signal_key like 'training-followup:%' or signal_key like 'recruitment-task:%')
    and not (signal_key=any(seen))
  loop
    insert into public.crm_dot_signal_versions(signal_key,payload) values(r.signal_key,jsonb_build_object('state','closed'));
    delete from public.crm_dot_signal_current where signal_key=r.signal_key;
  end loop;
end $$;
