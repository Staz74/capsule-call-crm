-- Server-only projections. A question is checked by the Edge Function before
-- calling this function. No raw candidate, payroll or attendance records leave it.
create function public.crm_dot_question_context(p_actor uuid,p_message uuid,p_topic text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare m record; result jsonb; d date:=(now() at time zone 'Europe/Zurich')::date;
begin
  select m0.thread_id,m0.sender_auth_user_id into m from public.crm_dot_messages m0
    join public.crm_dot_threads t on t.id=m0.thread_id and t.published_by_dot=p_actor
    join public.crm_dot_identities i on i.auth_user_id=p_actor and i.enabled and i.revoked_at is null
      and i.scopes @> array['threads.read']::text[]
    where m0.id=p_message and m0.sender_kind='crm_user';
  if not found or not public.crm_dot_thread_allowed(m.sender_auth_user_id,m.thread_id)
    or not (public.crm_dot_recipient_allowed(m.sender_auth_user_id,p_topic,'read') or
      (p_topic='quest' and exists(select 1 from public.crm_dot_access a where a.profile_id=m.sender_auth_user_id
        and a.enabled and a.topics && array['quality','performance','training','recruitment','general']::text[]))) then
    raise exception 'scope_denied' using errcode='42501'; end if;
  if p_topic='performance' then
    select jsonb_build_object('from',d-7,'to',d-1,'campaign','LPP','honored',count(*) filter(where status_value in
      ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente')),
      'noShows',count(*) filter(where status_value='lapin'),
      'signatures',count(*) filter(where status_value='effectue_signe'),
      'pending',count(*) filter(where status_value='pending' or status_value is null),
      'freshAt',max(synced_at)) into result from public.crm_brokerlink_appointments
      where campaign='LPP' and appointment_date>=d-7 and appointment_date<d;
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

-- Read-only administrative observation never adds a private conversation or a badge.
create function public.crm_dot_observed_alerts(p_profile uuid)
returns table(id uuid,kind text,title text,summary text,status text,created_at timestamptz)
language sql stable security definer set search_path=pg_catalog,public as $$
  select t.id,t.kind,t.title,t.summary,t.status,t.created_at from public.crm_dot_threads t
  where t.kind='alert' and t.operational_topic is not null and
    public.crm_dot_recipient_allowed(p_profile,t.operational_topic,'observe')
    and not public.crm_dot_thread_allowed(p_profile,t.id)
  order by t.created_at desc limit 50;
$$;
revoke all on function public.crm_dot_observed_alerts(uuid) from public,anon,authenticated;
grant execute on function public.crm_dot_observed_alerts(uuid) to service_role;

create function public.crm_dot_pending_scoped(p_actor uuid)
returns table(message_id uuid,thread_id uuid,title text,kind text,body text,created_at timestamptz,
  author text,sender_id uuid,topic text)
language sql stable security definer set search_path=pg_catalog,public as $$
  select p.message_id,p.thread_id,p.title,p.kind,p.body,p.created_at,p.author,
    m.sender_auth_user_id,m.dot_topic
  from public.crm_dot_pending(p_actor) p join public.crm_dot_messages m on m.id=p.message_id
  where public.crm_dot_thread_allowed(m.sender_auth_user_id,p.thread_id);
$$;
revoke all on function public.crm_dot_pending_scoped(uuid) from public,anon,authenticated;
grant execute on function public.crm_dot_pending_scoped(uuid) to service_role;
