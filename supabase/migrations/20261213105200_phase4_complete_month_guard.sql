create or replace function public.crm_quest_complete(p_quest_id uuid,p_actions text,p_result text,p_evidence text,p_period_start date default null,p_period_end date default null)
returns table(quest_id uuid,awarded_xp integer,penalty_applied boolean,parent_xp_total integer)
language plpgsql security definer set search_path = '' as $$
declare q public.crm_quests%rowtype; v_actor uuid; v_initial integer; v_award integer; v_penalty boolean; v_total integer;
begin
  select id into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active and role=((select auth.jwt())->'app_metadata'->>'role');
  select * into q from public.crm_quests where id=p_quest_id for update;
  if v_actor is null or q.id is null or not public.crm_quest_can_read(p_quest_id) or q.status<>'active' then raise exception 'Active accessible quest required'; end if;
  if q.quest_type='main' and not public.crm_quest_role_ok(array['admin','directeur_operationnel','imperator']) then raise exception 'Leadership required to close a main quest'; end if;
  if q.quest_type='side' and not public.crm_quest_can_manage(p_quest_id) then raise exception 'Quest participant required'; end if;
  if length(btrim(coalesce(p_actions,'')))=0 or length(btrim(coalesce(p_result,'')))=0 or length(btrim(coalesce(p_evidence,'')))=0 then raise exception 'Actions, result, and evidence required'; end if;
  if q.quest_type='main' and (p_period_start is null or p_period_end is null
    or date_trunc('month',p_period_start)::date<>p_period_start
    or p_period_end<>(p_period_start+interval '1 month - 1 day')::date
    or p_period_end >= (now() at time zone 'Europe/Zurich')::date) then
    raise exception 'A main quest requires a complete past calendar month';
  end if;
  v_initial:=q.xp_reward; v_penalty:=q.due_at is not null and now()>q.due_at and (q.first_action_at is null or q.first_action_at>q.due_at);
  v_award:=case when v_penalty then floor(v_initial/2.0)::integer else v_initial end;
  perform set_config('app.quest_validation','yes',true);
  update public.crm_quests set status='completed',result=btrim(p_result),actions_summary=btrim(p_actions),success_evidence=btrim(p_evidence),completed_by=v_actor,completed_at=now() where id=q.id;
  if q.quest_type='main' then
    update public.crm_quests set completion_period_start=p_period_start,completion_period_end=p_period_end where id=q.id;
    insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload) values(q.id,v_actor,'completed','Quête principale validée pour un mois complet.',jsonb_build_object('period_start',p_period_start,'period_end',p_period_end));
    return query select q.id,0,false,q.xp_total;
    return;
  end if;
  perform set_config('app.quest_award','yes',true);
  insert into public.crm_quest_xp_ledger(quest_id,parent_quest_id,initial_xp,awarded_xp,penalty_applied,reason,awarded_by)
    values(q.id,q.parent_quest_id,v_initial,v_award,v_penalty,case when v_penalty then 'Intervention après échéance ; récompense réduite de 50 %.' else '' end,v_actor);
  update public.crm_quests set xp_total=xp_total+v_award where id=q.parent_quest_id returning xp_total into v_total;
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload) values(q.id,v_actor,'completed','Quête validée avec résultat documenté.',jsonb_build_object('awarded_xp',v_award,'penalty_applied',v_penalty));
  return query select q.id,v_award,v_penalty,coalesce(v_total,0);
end $$;

