create table public.crm_dot_signal_rules (
  code text primary key check (code in ('presence','off_target')),
  enabled boolean not null default false,
  min_cases integer check (min_cases>0),
  min_coverage numeric check (min_coverage between 0 and 1),
  min_change numeric check (min_change>0 and min_change<=100),
  target numeric check (target between 0 and 100),
  check (not enabled or (min_cases is not null and min_coverage is not null and min_change is not null and target is not null))
);
-- The 40% target is approved. Volume, coverage and change thresholds still need validation.
insert into public.crm_dot_signal_rules(code,target) values ('presence',40),('off_target',null);
create table public.crm_dot_signal_versions (
  version bigint generated always as identity primary key,
  signal_key text not null, payload jsonb not null, created_at timestamptz not null default now()
);
create table public.crm_dot_signal_current (
  signal_key text primary key, fingerprint text not null,
  version bigint not null references public.crm_dot_signal_versions(version)
);
create table public.crm_dot_signal_threads (
  signal_key text primary key, thread_id uuid not null references public.crm_dot_threads(id),
  last_version bigint not null references public.crm_dot_signal_versions(version)
);
alter table public.crm_dot_signal_rules enable row level security;
alter table public.crm_dot_signal_versions enable row level security;
alter table public.crm_dot_signal_current enable row level security;
alter table public.crm_dot_signal_threads enable row level security;
revoke all on public.crm_dot_signal_rules,public.crm_dot_signal_versions,public.crm_dot_signal_current,
  public.crm_dot_signal_threads from public,anon,authenticated;
grant all on public.crm_dot_signal_rules,public.crm_dot_signal_versions,public.crm_dot_signal_current,
  public.crm_dot_signal_threads to service_role;
grant usage,select on sequence public.crm_dot_signal_versions_version_seq to service_role;

-- Compare complete days. Unknown motifs are excluded, never classified as in-target.
create function public.crm_dot_refresh_signals() returns void language plpgsql security definer
set search_path=pg_catalog,public as $$
declare d date:=(now() at time zone 'Europe/Zurich')::date; r record; g record;
  k text; payload jsonb; fp text; oldfp text; v bigint; n numeric; prev numeric; cov numeric; pcov numeric; active boolean;
begin
  perform pg_advisory_xact_lock(hashtext('crm_dot_refresh_signals'));
  for r in select * from public.crm_dot_signal_rules loop
    if not r.enabled then continue; end if;
    for g in
      with excluded as materialized (
        select distinct x->>'brokerlinkAppointmentId' id from public.crm_state s
        cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) x
        where s.state_key='appointmentReviewHistory' and lower(coalesce(x->>'status','')) in ('invalid','refused','rejected')
      ), classified as (
        select a.appointment_date,a.synced_at,a.status_value,
          a.status_value in ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente') honored,
          a.status_value='lapin' no_show,
          case when a.feedback_details->>'source' in ('interne','partenaire') then a.feedback_details->>'source' else 'unknown' end src,
          case when a.feedback_details->>'raison_non_signe'='impossible' then 'hors_cible'
            else a.feedback_details->>'motif' end motif
        from public.crm_brokerlink_appointments a left join excluded e on e.id=a.brokerlink_appointment_id
        where a.campaign='LPP' and a.appointment_date>=d-14 and a.appointment_date<d and e.id is null
          and coalesce(a.status_value,'') not in ('deplace','annule')
      ), cohorts as (
        select *,case when r.code='presence' then 'all' else src end segment from classified
        where r.code='presence' or honored
      )
      select segment,
        count(*) filter(where appointment_date>=d-7) current_total,
        count(*) filter(where appointment_date<d-7) prior_total,
        count(*) filter(where appointment_date>=d-7 and (honored or no_show)) current_resolved,
        count(*) filter(where appointment_date<d-7 and (honored or no_show)) prior_resolved,
        count(*) filter(where appointment_date>=d-7 and honored) current_honored,
        count(*) filter(where appointment_date<d-7 and honored) prior_honored,
        count(*) filter(where appointment_date>=d-7 and honored and motif in ('hors_cible','prix','deja_couvert','pas_interesse','refuse_ecouter','pas_le_temps','reflexion','autre')) current_known,
        count(*) filter(where appointment_date<d-7 and honored and motif in ('hors_cible','prix','deja_couvert','pas_interesse','refuse_ecouter','pas_le_temps','reflexion','autre')) prior_known,
        count(*) filter(where appointment_date>=d-7 and honored and motif='hors_cible') current_off,
        count(*) filter(where appointment_date<d-7 and honored and motif='hors_cible') prior_off,
        max(synced_at) fresh_at,
        (select coalesce(jsonb_object_agg(z.motif,z.n),'{}'::jsonb) from
          (select c.motif,count(*) n from cohorts c where c.segment=cohorts.segment
           and c.appointment_date>=d-7 and c.honored and c.motif in
            ('hors_cible','prix','deja_couvert','pas_interesse','refuse_ecouter','pas_le_temps','reflexion','autre')
           group by c.motif) z) motifs
      from cohorts group by segment
    loop
      if r.code='off_target' and g.segment='unknown' then continue; end if;
      k:='brokerlink:LPP:'||r.code||':'||g.segment;
      if r.code='presence' then
        n:=100.0*g.current_honored/nullif(g.current_resolved,0); prev:=100.0*g.prior_honored/nullif(g.prior_resolved,0);
        cov:=1.0*g.current_resolved/nullif(g.current_total,0); pcov:=1.0*g.prior_resolved/nullif(g.prior_total,0);
      else
        n:=100.0*g.current_off/nullif(g.current_known,0); prev:=100.0*g.prior_off/nullif(g.prior_known,0);
        cov:=1.0*g.current_known/nullif(g.current_total,0); pcov:=1.0*g.prior_known/nullif(g.prior_total,0);
      end if;
      active:=coalesce(cov>=r.min_coverage and pcov>=r.min_coverage and
        (case when r.code='presence' then g.current_resolved>=r.min_cases and g.prior_resolved>=r.min_cases
          and n<r.target and (prev<r.target or prev-n>=r.min_change)
        else g.current_known>=r.min_cases and g.prior_known>=r.min_cases
          and n>=r.target and n-prev>=r.min_change end),false);
      if not active then
        if exists(select 1 from public.crm_dot_signal_current where signal_key=k) then
          insert into public.crm_dot_signal_versions(signal_key,payload) values(k,jsonb_build_object('state','insufficient_or_recovered','rule',r.code));
          delete from public.crm_dot_signal_current where signal_key=k;
        end if;
        continue;
      end if;
      payload:=jsonb_build_object('state','review','rule',r.code,'campaign','LPP','source',g.segment,
        'periodStart',d-7,'periodEnd',d-1,'previousStart',d-14,'previousEnd',d-8,
        'value',round(n,1),'previous',round(prev,1),'target',r.target,'coverage',round(cov,3),
        'numerator',case when r.code='presence' then g.current_honored else g.current_off end,
        'denominator',case when r.code='presence' then g.current_resolved else g.current_known end,
        'previousDenominator',case when r.code='presence' then g.prior_resolved else g.prior_known end,
        'previousCoverage',round(pcov,3),'freshAt',g.fresh_at,'relatedPath','/#performance',
        'motifs',case when r.code='off_target' then g.motifs else null end);
      fp:=md5((payload-array['periodStart','periodEnd','previousStart','previousEnd','freshAt'])::text);
      select fingerprint into oldfp from public.crm_dot_signal_current where signal_key=k;
      if oldfp is distinct from fp then
        insert into public.crm_dot_signal_versions(signal_key,payload) values(k,payload) returning version into v;
        insert into public.crm_dot_signal_current values(k,fp,v) on conflict(signal_key)
          do update set fingerprint=excluded.fingerprint,version=excluded.version;
      end if;
    end loop;
  end loop;
end $$;
revoke all on function public.crm_dot_refresh_signals() from public,anon,authenticated;
grant execute on function public.crm_dot_refresh_signals() to service_role;

create function public.crm_dot_read_signals(p_actor uuid,p_after bigint default 0)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if not exists(select 1 from public.crm_dot_identities where auth_user_id=p_actor and enabled and revoked_at is null
    and scopes @> array['signals.read']::text[]) then raise exception 'scope_denied' using errcode='42501'; end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by version),'[]'::jsonb) into result from
    (select version,signal_key,payload from public.crm_dot_signal_versions where version>greatest(coalesce(p_after,0),0)
      order by version limit 50) x;
  return result;
end $$;
revoke all on function public.crm_dot_read_signals(uuid,bigint) from public,anon,authenticated;
grant execute on function public.crm_dot_read_signals(uuid,bigint) to service_role;

create function public.crm_dot_publish_signal(p_actor uuid,p_version bigint,p_recipient uuid,p_summary text,p_action text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare s record; link record; topic text; tid uuid; title text; act text; m jsonb; result jsonb;
begin
  if not exists(select 1 from public.crm_dot_identities where auth_user_id=p_actor and enabled and revoked_at is null
    and scopes @> array['signals.read','alerts.publish']::text[]) then raise exception 'scope_denied' using errcode='42501'; end if;
  select v.* into s from public.crm_dot_signal_versions v join public.crm_dot_signal_current c on c.version=v.version
    where v.version=p_version and v.payload->>'state'='review';
  if not found or p_summary is null or length(trim(p_summary)) not between 1 and 1800 or p_action is null
    or p_action not in ('listen','monitor','transfer') then raise exception 'invalid_signal' using errcode='22023'; end if;
  topic:=case s.payload->>'rule' when 'presence' then 'performance' when 'off_target' then 'quality'
    when 'quality_case' then case when p_action='transfer' then 'training' else 'quality' end
    when 'training_followup' then case when p_action='listen' then 'quality' else 'training' end
    when 'recruitment_task' then 'recruitment' else null end;
  if topic is null then raise exception 'invalid_signal' using errcode='22023'; end if;
  if not public.crm_dot_recipient_allowed(p_recipient,topic,'notify') then raise exception 'recipient_denied' using errcode='42501'; end if;
  if p_action='transfer' and (s.payload->>'rule'<>'quality_case' or not exists
    (select 1 from public.crm_dot_access where profile_id=p_recipient and role_at_grant='responsable_formation'))
    then raise exception 'insufficient_reason' using errcode='22023'; end if;
  if p_action='listen' and not exists(select 1 from public.crm_dot_access
    where profile_id=p_recipient and role_at_grant='chef_plateau') then raise exception 'recipient_denied' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtext(s.signal_key));
  title:=case s.payload->>'rule' when 'presence' then 'Présence LPP à examiner'
    when 'off_target' then 'Hors cible LPP à examiner' when 'quality_case' then 'Problématique qualité confirmée'
    when 'training_followup' then 'Contrôle après formation' else 'Suivi recrutement échu' end;
  act:=case p_action when 'listen' then 'Organiser des écoutes ciblées.'
    when 'transfer' then 'Examiner la formation liée à la problématique confirmée.' else 'Continuer le suivi.' end;
  m:=jsonb_build_object('current',s.payload->'value','previous',s.payload->'previous','target',s.payload->'target',
    'numerator',s.payload->'numerator','denominator',s.payload->'denominator',
    'previousDenominator',s.payload->'previousDenominator','coverage',s.payload->'coverage',
    'previousCoverage',s.payload->'previousCoverage','freshAt',s.payload->'freshAt',
    'source',s.payload->'source','employee',s.payload->'employee','topic',s.payload->'topic',
    'questId',s.payload->'questId','taskId',s.payload->'taskId',
    'comparison',s.payload->'comparison','motifs',s.payload->'motifs','unit','%');
  select * into link from public.crm_dot_signal_threads where signal_key=s.signal_key;
  if not found then
    result:=public.crm_dot_publish_alert(p_actor,'signal:'||md5(s.signal_key),'signal-'||(s.payload->>'rule'),
      title,trim(p_summary),(s.payload->>'periodStart')::date,(s.payload->>'periodEnd')::date,m,act,
      coalesce(s.payload->>'relatedPath','/#performance'),array[p_recipient]);
    tid:=(result->>'threadId')::uuid;
    update public.crm_dot_threads set operational_topic=topic where id=tid;
    insert into public.crm_dot_signal_threads values(s.signal_key,tid,p_version);
    return result;
  end if;
  tid:=link.thread_id;
  if not exists(select 1 from public.crm_dot_threads where id=tid and published_by_dot=p_actor and status<>'resolved')
    or not public.crm_dot_thread_allowed(p_recipient,tid) then raise exception 'thread_denied' using errcode='42501'; end if;
  if p_version<=link.last_version then return jsonb_build_object('created',false,'threadId',tid); end if;
  update public.crm_dot_threads set summary=trim(p_summary),metrics=m,suggested_action=act,
    period_start=(s.payload->>'periodStart')::date,period_end=(s.payload->>'periodEnd')::date,updated_at=now() where id=tid;
  insert into public.crm_dot_messages(thread_id,sender_kind,sender_auth_user_id,idempotency_key,body)
    values(tid,'dot',p_actor,'signal-update:'||p_version||':'||p_actor,trim(p_summary));
  update public.crm_dot_signal_threads set last_version=p_version where signal_key=s.signal_key;
  return jsonb_build_object('created',false,'updated',true,'threadId',tid);
end $$;
revoke all on function public.crm_dot_publish_signal(uuid,bigint,uuid,text,text) from public,anon,authenticated;
grant execute on function public.crm_dot_publish_signal(uuid,bigint,uuid,text,text) to service_role;

create function public.crm_dot_read_followups(p_actor uuid,p_after timestamptz default null,p_id uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if not exists(select 1 from public.crm_dot_identities where auth_user_id=p_actor and enabled and revoked_at is null
    and scopes @> array['followups.read']::text[]) then raise exception 'scope_denied' using errcode='42501'; end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by changed_at,id),'[]'::jsonb) into result from (
   select * from (
    select t.id,t.quest_id,t.due_at,t.status,t.updated_at,
      greatest(t.updated_at,case when t.status in ('todo','in_progress') and t.due_at < (now() at time zone 'Europe/Zurich')::date
        then (t.due_at+1)::timestamp at time zone 'Europe/Zurich' else t.updated_at end) changed_at,
      t.metadata->'dot_followup'->>'actualDate' actual_date,
      t.metadata->'dot_followup'->>'indicator' indicator,
      case when jsonb_typeof(t.metadata->'dot_followup'->'participants')='array'
        then jsonb_array_length(t.metadata->'dot_followup'->'participants') end participant_count,
      (t.status in ('todo','in_progress') and t.due_at < (now() at time zone 'Europe/Zurich')::date) overdue,
      public.crm_dot_training_comparison(t.id)->>'comparison' comparison
    from public.crm_manager_tasks t where t.source_key like 'training-effectiveness:%' and t.metadata ? 'dot_followup'
      and (public.crm_dot_recipient_allowed(t.assigned_to_profile_id,'training','read')
        or public.crm_dot_recipient_allowed(t.assigned_to_profile_id,'quality','read'))
   ) candidates where p_after is null or (changed_at,id)>(p_after,coalesce(p_id,'00000000-0000-0000-0000-000000000000'::uuid))
   order by changed_at,id limit 100
  ) x;
  return result;
end $$;
revoke all on function public.crm_dot_read_followups(uuid,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.crm_dot_read_followups(uuid,timestamptz,uuid) to service_role;
select cron.schedule('capsule-dot-signals-hourly','17 * * * *','select public.crm_dot_refresh_signals()');
