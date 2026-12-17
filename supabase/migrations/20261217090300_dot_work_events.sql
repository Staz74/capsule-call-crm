-- Structured events from existing workflows. A KPI alone never creates a quest.
create table public.crm_dot_comparison_settings (
  singleton boolean primary key default true check(singleton),
  approved boolean not null default false, min_days integer check(min_days between 1 and 14),
  min_cases integer check(min_cases>0), min_coverage numeric check(min_coverage between 0 and 1),
  check(not approved or (min_days is not null and min_cases is not null and min_coverage is not null))
);
insert into public.crm_dot_comparison_settings(singleton) values(true);
alter table public.crm_dot_comparison_settings enable row level security;
revoke all on public.crm_dot_comparison_settings from public,anon,authenticated;
grant all on public.crm_dot_comparison_settings to service_role;

-- Compare only matched participants and equal numbers of evidenced working days.
-- Missing mappings, dates or thresholds leave the conclusion unverified.
create function public.crm_dot_training_comparison(p_task uuid) returns jsonb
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
    return jsonb_build_object('comparison','trop tôt pour conclure','available',false); end if;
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
      and k.x->>'date' between (actual-14)::text and least(actual+14,(now() at time zone 'Europe/Zurich')::date-1)::text
      and k.x->>'date'<>actual::text
      and (select count(*) from employees e2 where lower(e2.x->>'brokerlinkEmail')=m.email)=1
  ), ranked as (
    select *,work_day<actual as before,row_number() over(partition by id,(work_day<actual)
      order by case when work_day<actual then -extract(epoch from work_day::timestamp) else extract(epoch from work_day::timestamp) end) rn
    from worked
  ), paired as (
    select id,least(count(*) filter(where before),count(*) filter(where not before)) n from ranked group by id
  ), matched as (
    select r.* from ranked r join paired p using(id) where r.rn<=p.n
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
  return result;
exception when invalid_datetime_format or datetime_field_overflow then
  return jsonb_build_object('comparison','trop tôt pour conclure','available',false);
end $$;
revoke all on function public.crm_dot_training_comparison(uuid) from public,anon,authenticated;
grant execute on function public.crm_dot_training_comparison(uuid) to service_role;
create function public.crm_dot_record_work_event(p_key text,p_payload jsonb) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare fp text:=md5(p_payload::text); oldfp text; v bigint;
begin
  select fingerprint into oldfp from public.crm_dot_signal_current where signal_key=p_key;
  if oldfp is not distinct from fp then return; end if;
  insert into public.crm_dot_signal_versions(signal_key,payload) values(p_key,p_payload) returning version into v;
  insert into public.crm_dot_signal_current values(p_key,fp,v)
    on conflict(signal_key) do update set fingerprint=excluded.fingerprint,version=excluded.version;
end $$;
revoke all on function public.crm_dot_record_work_event(text,jsonb) from public,anon,authenticated,service_role;

create function public.crm_dot_refresh_work_events() returns void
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
    where source_key like 'training-effectiveness:%' and metadata ? 'dot_followup' and status in ('todo','in_progress')
  loop
    k:='training-followup:'||r.id; seen:=array_append(seen,k);
    perform public.crm_dot_record_work_event(k,jsonb_build_object('state','review','rule','training_followup',
      'taskId',r.id,'questId',r.quest_id,'dueAt',r.due_at,'status',r.status,'overdue',r.due_at<d,
      'actualDate',r.metadata->'dot_followup'->>'actualDate','indicator',r.metadata->'dot_followup'->>'indicator',
      'participantCount',case when jsonb_typeof(r.metadata->'dot_followup'->'participants')='array'
        then jsonb_array_length(r.metadata->'dot_followup'->'participants') end,
      'comparison',public.crm_dot_training_comparison(r.id),'relatedPath','/#formationAgenda'));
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
revoke all on function public.crm_dot_refresh_work_events() from public,anon,authenticated;
grant execute on function public.crm_dot_refresh_work_events() to service_role;
create function public.crm_dot_hourly() returns void language plpgsql security definer
set search_path=pg_catalog,public as $$
begin
  perform public.crm_dot_refresh_signals();
  perform public.crm_dot_refresh_work_events();
end $$;
revoke all on function public.crm_dot_hourly() from public,anon,authenticated;
grant execute on function public.crm_dot_hourly() to service_role;
select cron.schedule('capsule-dot-signals-hourly','17 * * * *','select public.crm_dot_hourly()');
