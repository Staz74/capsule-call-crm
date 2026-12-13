-- Keep Phase 4's XP rules aligned with the number of affected collaborators.
-- One affected collaborator = 100 XP; a collective issue = 250 XP.
create or replace function public.crm_quest_upsert_listen_observation(
  p_observation_id text,p_taxonomy_key text,p_taxonomy_group text,p_taxonomy_label text,
  p_employee_id text,p_employee_name text,p_observed_at timestamptz,p_parent_quest_id uuid
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor public.crm_profiles%rowtype; v_parent uuid; v_quest uuid; v_count integer; v_first timestamptz; v_due timestamptz;
begin
  select * into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active and role=((select auth.jwt())->'app_metadata'->>'role');
  if v_actor.id is null or v_actor.role not in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation') or not public.crm_role_has_module(v_actor.role,'quests') then raise exception 'Not allowed'; end if;
  if coalesce(trim(p_observation_id),'')='' or coalesce(trim(p_taxonomy_key),'')='' or coalesce(trim(p_employee_name),'')='' then raise exception 'Observation reference and taxonomy required'; end if;
  select parent_quest_id into v_parent from public.crm_quest_taxonomy_links where taxonomy_key=btrim(p_taxonomy_key);
  if v_parent is null then
    if p_parent_quest_id is null then raise exception 'Choose a main quest for this category first'; end if;
    v_parent:=public.crm_quest_set_taxonomy_mapping(p_taxonomy_key,p_taxonomy_group,p_taxonomy_label,p_parent_quest_id);
  elsif p_parent_quest_id is not null and p_parent_quest_id<>v_parent then raise exception 'Category already mapped to another main quest'; end if;
  insert into public.crm_quests(quest_type,scope,parent_quest_id,title,description,objective,success_criteria,category,xp_reward,creator_id,
    owner_profile_ids,participant_profile_ids,affected_employee_ids,status,origin,taxonomy_key,taxonomy_label,automatic_key,first_observation_at,due_at,intervention_due_at)
  values('side','operations',v_parent,left(p_taxonomy_label,200),'Problématique issue de la taxonomie d’écoute existante.',
    'Corriger le point observé, puis vérifier son efficacité lors d’écoutes ultérieures.','Action corrective documentée ; résolution confirmée par les résultats.',
    'individual_correction',100,v_actor.id,array[v_actor.id],
    coalesce((select array_agg(id) from public.crm_profiles where is_active and role in ('chef_plateau','responsable_formation')),array[v_actor.id]),
    array[coalesce(nullif(p_employee_id,''),p_employee_name)],'active','listen',btrim(p_taxonomy_key),btrim(p_taxonomy_label),v_parent::text||'|'||btrim(p_taxonomy_key),p_observed_at,null,null)
  on conflict(scope,taxonomy_key) where quest_type='side' and origin='listen' and status='active'
  do update set affected_employee_ids=case when excluded.affected_employee_ids[1]=any(public.crm_quests.affected_employee_ids) then public.crm_quests.affected_employee_ids else array_append(public.crm_quests.affected_employee_ids,excluded.affected_employee_ids[1]) end;
  select id,array_length(affected_employee_ids,1),first_observation_at into v_quest,v_count,v_first from public.crm_quests
    where quest_type='side' and origin='listen' and status='active' and scope='operations' and taxonomy_key=btrim(p_taxonomy_key);
  v_due:=v_first+case when v_count>=2 then interval '72 hours' else interval '48 hours' end;
  perform set_config('app.quest_automatic','yes',true);
  update public.crm_quests set category=case when v_count>=2 then 'collective_problem' else 'individual_correction' end,
    xp_reward=case when v_count>=2 then 250 else 100 end,
    participant_profile_ids=case when v_count>=2 then (select array_agg(distinct x) from unnest(participant_profile_ids||array(select id from public.crm_profiles where is_active and role in ('chef_plateau','responsable_formation'))) x) else participant_profile_ids end,
    due_at=v_due,intervention_due_at=v_due where id=v_quest;
  insert into public.crm_quest_links(quest_id,link_type,source_id,created_by) values(v_quest,'quality_observation',btrim(p_observation_id),v_actor.id) on conflict do nothing;
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload) values(v_quest,v_actor.id,'observation_added','Nouvelle observation associée à la quête.',jsonb_build_object('observation_id',p_observation_id,'employee_id',p_employee_id,'employee_name',p_employee_name,'observed_at',p_observed_at)) on conflict do nothing;
  return v_quest;
end $$;

revoke all on function public.crm_quest_upsert_listen_observation(text,text,text,text,text,text,timestamptz,uuid) from public,anon;
grant execute on function public.crm_quest_upsert_listen_observation(text,text,text,text,text,text,timestamptz,uuid) to authenticated;

update public.crm_quests q set xp_reward=case when cardinality(q.affected_employee_ids)>=2 then 250 else 100 end
where q.quest_type='side' and q.origin='listen' and q.status='active';
