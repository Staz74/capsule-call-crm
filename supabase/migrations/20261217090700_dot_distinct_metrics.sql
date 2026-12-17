-- Server-only projections. A question is checked by the Edge Function before
-- calling this function. No raw candidate, payroll or attendance records leave it.
create or replace function public.crm_dot_question_context(p_actor uuid,p_message uuid,p_topic text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare m record; result jsonb; d date:=(now() at time zone 'Europe/Zurich')::date;
begin
  select m0.thread_id,m0.sender_auth_user_id into m from public.crm_dot_messages m0
    join public.crm_dot_threads t on t.id=m0.thread_id and t.published_by_dot=p_actor
    join public.crm_dot_identities i on i.auth_user_id=p_actor and i.enabled and i.revoked_at is null
      and i.scopes @> array['threads.read']::text[]
    where m0.id=p_message and m0.sender_kind='crm_user';
  if not found or not public.crm_dot_thread_allowed(m.sender_auth_user_id,m.thread_id)
    or not (public.crm_dot_recipient_allowed(m.sender_auth_user_id,case when p_topic in ('validation','transformation') then 'performance' when p_topic='off_target' then 'quality' else p_topic end,'read') or
      (p_topic='quest' and exists(select 1 from public.crm_dot_access a where a.profile_id=m.sender_auth_user_id
        and a.enabled and a.topics && array['quality','performance','training','recruitment','general']::text[]))) then
    raise exception 'scope_denied' using errcode='42501'; end if;
  if p_topic='performance' then
    with excluded as (
      select distinct x->>'brokerlinkAppointmentId' id from public.crm_state s cross join lateral jsonb_array_elements(
        case when jsonb_typeof(s.payload)='array' then s.payload else '[]' end) x
      where s.state_key='appointmentReviewHistory' and lower(coalesce(x->>'status','')) in ('invalid','refused','rejected')
    ), facts as (
      select a.status_value,a.synced_at from public.crm_brokerlink_appointments a
      left join excluded x on x.id=a.brokerlink_appointment_id
      where a.campaign='LPP' and a.appointment_date>=d-7 and a.appointment_date<d and x.id is null
        and coalesce(a.status_value,'') not in ('annule','deplace')
    )
    select jsonb_build_object('from',d-7,'to',d-1,'campaign','LPP','available',
      count(*) filter(where status_value in ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente','lapin'))>0,
      'honored',count(*) filter(where status_value in
      ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente')),
      'noShows',count(*) filter(where status_value='lapin'),
      'signatures',count(*) filter(where status_value='effectue_signe'),
      'denominator',nullif(count(*) filter(where status_value in
        ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente','lapin')),0),
      'presence',round(100.0*count(*) filter(where status_value in
        ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente'))/
        nullif(count(*) filter(where status_value in
        ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente','lapin')),0),1),
      'pending',count(*) filter(where status_value='pending' or status_value is null),
      'freshAt',max(synced_at)) into result from facts;
  elsif p_topic='validation' then
    result:=jsonb_build_object('available',false,'value',null,'numerator',null,'denominator',null,
      'reason','Compteurs internes validés et refusés non disponibles. Les RDV pris ne les remplacent pas.');
  elsif p_topic='transformation' then
    with employees as (
      select x->>'id' id from public.crm_state s cross join lateral jsonb_array_elements(
        case when jsonb_typeof(s.payload)='array' then s.payload else '[]' end) x
      where s.state_key='employees' and x->>'occupation'='conseiller'
      group by x->>'id' having count(*)=1
    ), excluded as (
      select distinct x->>'brokerlinkAppointmentId' id from public.crm_state s cross join lateral jsonb_array_elements(
        case when jsonb_typeof(s.payload)='array' then s.payload else '[]' end) x
      where s.state_key='appointmentReviewHistory' and lower(coalesce(x->>'status','')) in ('invalid','refused','rejected')
    ), facts as (
      select a.status_value,a.feedback_details,a.synced_at from public.crm_brokerlink_appointments a
      join employees e on e.id=a.counselor_employee_id left join excluded x on x.id=a.brokerlink_appointment_id
      where a.campaign='LPP' and a.appointment_date>=d-7 and a.appointment_date<d
        and a.feedback_details->>'source'='interne' and x.id is null
    ), eligible as (
      select * from facts where feedback_details->>'contact'='oui' and feedback_details->>'argumentation'='oui'
        and coalesce(feedback_details->>'motif','')<>'hors_cible'
        and coalesce(feedback_details->>'raison_non_signe','')<>'impossible'
        and coalesce(feedback_details->>'impossible_precision','')<>'ai'
        and ((status_value='effectue_signe' and feedback_details->>'resultat'='signe')
          or (status_value='effectue_non_signe' and feedback_details->>'resultat'='non_signe'))
    )
    select jsonb_build_object('from',d-7,'to',d-1,'source','interne','available',count(*)>0,
      'numerator',case when count(*)>0 then count(*) filter(where status_value='effectue_signe') end,
      'denominator',nullif(count(*),0),
      'value',round(100.0*count(*) filter(where status_value='effectue_signe')/nullif(count(*),0),1),
      'freshAt',max(synced_at)) into result from eligible;
  elsif p_topic='off_target' then
    with excluded as (
      select distinct x->>'brokerlinkAppointmentId' id from public.crm_state s cross join lateral jsonb_array_elements(
        case when jsonb_typeof(s.payload)='array' then s.payload else '[]' end) x
      where s.state_key='appointmentReviewHistory' and lower(coalesce(x->>'status','')) in ('invalid','refused','rejected')
    ), facts as (
      select case when a.feedback_details->>'source' in ('interne','partenaire') then a.feedback_details->>'source' else 'unknown' end source,
        case when a.feedback_details->>'raison_non_signe'='impossible' then 'hors_cible' else a.feedback_details->>'motif' end motif,
        a.synced_at
      from public.crm_brokerlink_appointments a left join excluded x on x.id=a.brokerlink_appointment_id
      where a.campaign='LPP' and a.appointment_date>=d-7 and a.appointment_date<d and x.id is null
        and a.status_value in ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente')
    ), grouped as (
      select source,count(*) total,count(*) filter(where motif in
        ('hors_cible','prix','deja_couvert','pas_interesse','refuse_ecouter','pas_le_temps','reflexion','autre')) known,
        count(*) filter(where motif='hors_cible') off_target,max(synced_at) fresh_at
      from facts group by source
    )
    select jsonb_build_object('from',d-7,'to',d-1,'bySource',coalesce(jsonb_agg(jsonb_build_object(
      'source',source,'total',total,'denominator',nullif(known,0),
      'numerator',case when known>0 then off_target end,'available',known>0,
      'value',round(100.0*off_target/nullif(known,0),1),'coverage',round(1.0*known/nullif(total,0),3),
      'freshAt',fresh_at)),'[]'::jsonb)) into result from grouped;
  elsif p_topic='quality' then
    select coalesce(jsonb_agg(to_jsonb(x)),'[]') into result from (
      select employee_name,taxonomy_label,last_observed_at,quest_id from public.crm_quality_problem_cases
      where status='active' order by last_observed_at desc limit 30) x;
  elsif p_topic='training' then
    select coalesce(jsonb_agg(to_jsonb(x)),'[]') into result from (
      select due_at,status,quest_id,metadata->'dot_followup'->>'actualDate' actual_date,
        metadata->'dot_followup'->>'indicator' indicator
      from public.crm_manager_tasks where source_key like 'training-effectiveness:%'
        and metadata ? 'dot_followup' order by updated_at desc limit 30) x;
  elsif p_topic='recruitment' then
    select coalesce(jsonb_agg(to_jsonb(x)),'[]') into result from (
      select status,count(*) as count from public.crm_recruitment_candidates group by status) x;
  elsif p_topic='quest' then
    select coalesce(jsonb_agg(to_jsonb(x)),'[]') into result from (
      select q.scope,q.status,count(*) as count from public.crm_quests q
      where q.deleted_at is null and
        ((q.scope='operations' and (public.crm_dot_recipient_allowed(m.sender_auth_user_id,'quality','read')
          or public.crm_dot_recipient_allowed(m.sender_auth_user_id,'training','read')))
        or (q.scope='recruitment' and public.crm_dot_recipient_allowed(m.sender_auth_user_id,'recruitment','read')))
      group by q.scope,q.status) x;
  elsif p_topic='attendance' then
    result:=jsonb_build_object('available',false,'reason','Planning et retards confirmés à vérifier.');
  else raise exception 'scope_denied' using errcode='42501'; end if;
  return result;
end $$;
revoke all on function public.crm_dot_question_context(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.crm_dot_question_context(uuid,uuid,text) to service_role;

-- The existing administrator can ask about the aggregate LPP metric.
update public.crm_dot_access set topics=array_append(topics,'performance'),updated_at=now()
where role_at_grant='admin' and not ('performance'=any(topics));
