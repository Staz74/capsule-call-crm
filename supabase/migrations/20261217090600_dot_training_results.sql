-- Preserve the completed control as a result event, including insufficient data.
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
      'behaviorReview',case when r.status='done' then 'Contrôle terminé, constat de l’écoute à vérifier' end,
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
revoke all on function public.crm_dot_refresh_work_events() from public,anon,authenticated;
grant execute on function public.crm_dot_refresh_work_events() to service_role;

-- Disabling a rule immediately invalidates its outstanding signals.
create function public.crm_dot_disable_rule() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare r record;
begin
  if old.enabled and not new.enabled then
    perform pg_advisory_xact_lock(hashtext('crm_dot_refresh_signals'));
    for r in select signal_key from public.crm_dot_signal_current
      where signal_key like 'brokerlink:LPP:'||new.code||':%'
    loop
      insert into public.crm_dot_signal_versions(signal_key,payload)
        values(r.signal_key,jsonb_build_object('state','closed','rule',new.code));
      delete from public.crm_dot_signal_current where signal_key=r.signal_key;
    end loop;
  end if;
  return new;
end $$;
revoke all on function public.crm_dot_disable_rule() from public,anon,authenticated;
create trigger crm_dot_rule_disabled after update of enabled on public.crm_dot_signal_rules
  for each row execute function public.crm_dot_disable_rule();
