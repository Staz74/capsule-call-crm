-- Additive and deliberately inactive until rules, recipients and wake credentials are approved.
alter table public.crm_dot_identities drop constraint crm_dot_identity_scopes_allowlist;
alter table public.crm_dot_identities add constraint crm_dot_identity_scopes_allowlist check
  (scopes <@ array['metrics.lpp.read','metrics.read','threads.publish','threads.read',
    'threads.reply','alerts.publish','signals.read','followups.read']::text[]);

create table public.crm_dot_signal_rules (
  code text primary key check (code in ('presence','off_target')),
  enabled boolean not null default false,
  min_cases integer not null default 20 check (min_cases > 0),
  min_coverage numeric not null default 0.8 check (min_coverage between 0 and 1),
  target numeric not null default 40 check (target between 0 and 100),
  min_change numeric not null default 5 check (min_change between 0 and 100),
  updated_at timestamptz not null default now()
);
-- Proposals only. No rule is enabled by this migration.
insert into public.crm_dot_signal_rules(code,target) values ('presence',40),('off_target',0);

create table public.crm_dot_signal_versions (
  version bigint generated always as identity primary key,
  signal_key text not null,
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create index crm_dot_signal_versions_key_idx on public.crm_dot_signal_versions(signal_key,version desc);
create table public.crm_dot_signal_current (
  signal_key text primary key,
  fingerprint text not null,
  version bigint not null references public.crm_dot_signal_versions(version)
);
alter table public.crm_dot_messages add column dot_topic text
  check (dot_topic in ('statistics','appointments','employee','alert','listening','quest'));
alter table public.crm_dot_messages add column in_reply_to uuid references public.crm_dot_messages(id);
create unique index crm_dot_one_answer_per_message on public.crm_dot_messages(in_reply_to)
  where in_reply_to is not null;
create function public.crm_dot_ack_after_reply(p_actor uuid,p_message uuid) returns boolean
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if not exists(select 1 from public.crm_dot_messages m
    join public.crm_dot_threads t on t.id=m.thread_id and t.published_by_dot=p_actor
    join public.crm_dot_thread_recipients tr on tr.thread_id=t.id and tr.profile_id=m.sender_auth_user_id
    join public.crm_dot_recipients r on r.profile_id=tr.profile_id and r.enabled
    join public.crm_profiles p on p.id=tr.profile_id and p.is_active
    join public.crm_dot_identities d on d.auth_user_id=p_actor and d.enabled and d.revoked_at is null
      and d.scopes @> array['threads.read']::text[]
    where m.id=p_message and m.sender_kind='crm_user') then return false; end if;
  if exists(select 1 from public.crm_dot_messages where id=p_message and dot_topic is not null)
    and not exists(select 1 from public.crm_dot_messages where in_reply_to=p_message
      and sender_kind='dot' and sender_auth_user_id=p_actor) then
    raise exception 'reply_required' using errcode='22023';
  end if;
  return public.crm_dot_ack(p_actor,p_message);
end $$;
revoke all on function public.crm_dot_ack_after_reply(uuid,uuid) from public,anon,authenticated;
grant execute on function public.crm_dot_ack_after_reply(uuid,uuid) to service_role;
create table public.crm_dot_wake_outbox (
  message_id uuid primary key references public.crm_dot_messages(id),
  nonce uuid not null default gen_random_uuid() unique,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  delivered_at timestamptz
);
alter table public.crm_dot_signal_rules enable row level security;
alter table public.crm_dot_signal_versions enable row level security;
alter table public.crm_dot_signal_current enable row level security;
alter table public.crm_dot_wake_outbox enable row level security;
revoke all on public.crm_dot_signal_rules,public.crm_dot_signal_versions,
  public.crm_dot_signal_current,public.crm_dot_wake_outbox from public,anon,authenticated;
grant all on public.crm_dot_signal_rules,public.crm_dot_signal_versions,
  public.crm_dot_signal_current,public.crm_dot_wake_outbox to service_role;

-- Complete Zurich calendar days only. Brokerlink is a single source; no unsupported
-- internal/partner attribution or individual data is inferred from these rows.
create function public.crm_dot_refresh_signals() returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  d date := (now() at time zone 'Europe/Zurich')::date;
  r record; a record; b record; p jsonb; fp text; k text; v bigint; oldfp text; baseline numeric;
  n numeric; den integer; cov numeric; prev numeric; active boolean; sufficient boolean;
begin
  perform pg_advisory_xact_lock(hashtext('crm_dot_refresh_signals'));
  for r in select * from public.crm_dot_signal_rules loop
    k := 'brokerlink:LPP:' || r.code;
    if not r.enabled then
      delete from public.crm_dot_signal_current where signal_key=k;
      continue;
    end if;
    with classified as (
      select appointment_date,status_value,
        status_value in ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente') as honored,
        status_value='lapin' as no_show,
        (status_value='effectue_signe' or
          (status_value in ('effectue_non_signe','effectue_delai') and
           feedback_non_signature_reason in ('impossible','refus','delai','prix','deja_couvert','pas_interesse','hors_cible'))) as known,
        (status_value in ('effectue_non_signe','effectue_delai') and
          feedback_non_signature_reason in ('impossible','hors_cible')) as off_target,
        synced_at
      from public.crm_brokerlink_appointments
      where campaign='LPP' and appointment_date >= d-14 and appointment_date < d
    )
    select count(*) filter(where honored or no_show)::int as eligible,
      count(*) filter(where honored)::int as honored,
      count(*) filter(where honored and known)::int as known,
      count(*) filter(where honored and known and off_target)::int as off_target,
      count(*) filter(where status_value not in ('deplace','annule') or status_value is null)::int as concerned,
      max(synced_at) as fresh_at
      into a from classified where appointment_date >= d-7;
    with classified as (
      select status_value,feedback_non_signature_reason,synced_at
      from public.crm_brokerlink_appointments where campaign='LPP'
      and appointment_date >= d-14 and appointment_date < d-7
    )
    select count(*) filter(where status_value in ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente','lapin'))::int as eligible,
      count(*) filter(where status_value in ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente'))::int as honored,
      count(*) filter(where status_value='effectue_signe' or
        (status_value in ('effectue_non_signe','effectue_delai') and feedback_non_signature_reason in
          ('impossible','refus','delai','prix','deja_couvert','pas_interesse','hors_cible')))::int as known,
      count(*) filter(where status_value in ('effectue_non_signe','effectue_delai') and feedback_non_signature_reason in ('impossible','hors_cible'))::int as off_target,
      count(*) filter(where status_value not in ('deplace','annule') or status_value is null)::int as concerned
      into b from classified;
    baseline:=null;
    select (sv.payload->>'previous')::numeric into baseline from public.crm_dot_signal_current sc
      join public.crm_dot_signal_versions sv on sv.version=sc.version where sc.signal_key=k;
    if r.code='presence' then
      den:=a.eligible; n:=100.0*a.honored/nullif(den,0); cov:=1.0*den/nullif(a.concerned,0);
      prev:=100.0*b.honored/nullif(b.eligible,0);
      sufficient:=den>=r.min_cases and b.eligible>=r.min_cases and cov>=r.min_coverage
        and 1.0*b.eligible/nullif(b.concerned,0)>=r.min_coverage;
      active:=sufficient and n<r.target and (prev<r.target or prev-n>=r.min_change or baseline is not null);
    else
      den:=a.known; n:=100.0*a.off_target/nullif(den,0); cov:=1.0*a.known/nullif(a.honored,0);
      prev:=100.0*b.off_target/nullif(b.known,0);
      sufficient:=den>=r.min_cases and b.known>=r.min_cases and cov>=r.min_coverage
        and 1.0*b.known/nullif(b.honored,0)>=r.min_coverage;
      active:=sufficient and n-coalesce(baseline,prev)>=r.min_change;
      prev:=coalesce(baseline,prev);
    end if;
    if not coalesce(active,false) then
      -- A recovery is a change too; retain the last version as history.
      if exists(select 1 from public.crm_dot_signal_current where signal_key=k) then
        insert into public.crm_dot_signal_versions(signal_key,payload)
          values(k,jsonb_build_object('state',case when coalesce(sufficient,false) then 'recovered' else 'insufficient' end,
            'rule',r.code,'source','brokerlink','campaign','LPP'))
          returning version into v;
        delete from public.crm_dot_signal_current where signal_key=k;
      end if;
      continue;
    end if;
    p:=jsonb_build_object('state','review','rule',r.code,'source','brokerlink','campaign','LPP',
      'periodStart',d-7,'periodEnd',d-1,'previousStart',d-14,'previousEnd',d-8,
      'numerator',case when r.code='presence' then a.honored else a.off_target end,
      'denominator',den,'eligible',a.eligible,'honored',a.honored,'classified',a.known,
      'coverage',cov,'value',round(n,1),'previous',round(prev,1),
      'target',case when r.code='presence' then r.target else null end,
      'reasonDetailAvailable',false,
      'freshAt',a.fresh_at,'relatedPath','/#performance');
    -- Ignore moving window dates and freshness for deduplication.
    fp:=md5((p - array['periodStart','periodEnd','previousStart','previousEnd','freshAt'])::text);
    select fingerprint into oldfp from public.crm_dot_signal_current where signal_key=k;
    if oldfp is distinct from fp then
      insert into public.crm_dot_signal_versions(signal_key,payload) values(k,p) returning version into v;
      insert into public.crm_dot_signal_current(signal_key,fingerprint,version) values(k,fp,v)
        on conflict(signal_key) do update set fingerprint=excluded.fingerprint,version=excluded.version;
    end if;
  end loop;
end $$;
revoke all on function public.crm_dot_refresh_signals() from public,anon,authenticated;
grant execute on function public.crm_dot_refresh_signals() to service_role;

create function public.crm_dot_read_signals(p_actor uuid,p_after bigint default 0,p_limit int default 50)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if not exists(select 1 from public.crm_dot_identities where auth_user_id=p_actor
    and enabled and revoked_at is null and scopes @> array['signals.read']::text[]) then
    raise exception 'scope_denied' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.version),'[]'::jsonb) into result
  from (select version,signal_key,payload from public.crm_dot_signal_versions
    where version>greatest(coalesce(p_after,0),0) order by version limit least(greatest(coalesce(p_limit,50),1),100)) x;
  return result;
end $$;
revoke all on function public.crm_dot_read_signals(uuid,bigint,int) from public,anon,authenticated;
grant execute on function public.crm_dot_read_signals(uuid,bigint,int) to service_role;

create table public.crm_dot_signal_threads (
  signal_key text primary key,
  thread_id uuid not null references public.crm_dot_threads(id),
  last_version bigint not null references public.crm_dot_signal_versions(version)
);
alter table public.crm_dot_signal_threads enable row level security;
revoke all on public.crm_dot_signal_threads from public,anon,authenticated;
grant all on public.crm_dot_signal_threads to service_role;
-- Dot chooses whether to publish. A new version updates the same private thread.
create function public.crm_dot_publish_signal(p_actor uuid,p_version bigint,p_recipient uuid,p_summary text,p_action text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare s record; link record; result jsonb; tid uuid; title text; action_text text; m jsonb;
begin
  if not exists(select 1 from public.crm_dot_identities where auth_user_id=p_actor and enabled
    and revoked_at is null and scopes @> array['signals.read','alerts.publish']::text[]) then
    raise exception 'scope_denied' using errcode='42501'; end if;
  if not exists(select 1 from public.crm_dot_recipients r join public.crm_profiles p on p.id=r.profile_id
    where r.profile_id=p_recipient and r.enabled and p.is_active) then
    raise exception 'recipient_denied' using errcode='42501'; end if;
  select v.* into s from public.crm_dot_signal_versions v join public.crm_dot_signal_current c
    on c.version=v.version where v.version=p_version;
  if not found or s.payload->>'state'<>'review' or p_summary is null
    or length(trim(p_summary)) not between 1 and 1800 or p_action is null or p_action not in ('listen','monitor','transfer') then
    raise exception 'invalid_signal' using errcode='22023'; end if;
  -- No reliable detailed motive is currently exposed by this source.
  if p_action='transfer' and coalesce((s.payload->>'reasonDetailAvailable')::boolean,false)=false then
    raise exception 'insufficient_reason' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtext(s.signal_key));
  title:=case when s.payload->>'rule'='presence' then 'Présence LPP à examiner' else 'Hors cible LPP à examiner' end;
  action_text:=case p_action when 'listen' then 'Proposer des écoutes ciblées à Anna.'
    when 'transfer' then 'Proposer le transfert à Myriam.' else 'Continuer le suivi sans conclure.' end;
  m:=jsonb_build_object('current',s.payload->'value','previous',s.payload->'previous',
    'target',s.payload->'target','denominator',s.payload->'denominator',
    'coverage',s.payload->'coverage','freshAt',s.payload->'freshAt','unit','%');
  select * into link from public.crm_dot_signal_threads where signal_key=s.signal_key;
  if not found then
    result:=public.crm_dot_publish_alert(p_actor,'signal:'||md5(s.signal_key),'signal-'||(s.payload->>'rule'),
      title,trim(p_summary),(s.payload->>'periodStart')::date,(s.payload->>'periodEnd')::date,
      m,action_text,'/#performance',array[p_recipient]);
    tid:=(result->>'threadId')::uuid;
    insert into public.crm_dot_signal_threads values(s.signal_key,tid,p_version);
    return result;
  end if;
  tid:=link.thread_id;
  if not exists(select 1 from public.crm_dot_threads where id=tid and published_by_dot=p_actor and status<>'resolved')
    or not exists(select 1 from public.crm_dot_thread_recipients where thread_id=tid and profile_id=p_recipient) then
    raise exception 'thread_denied' using errcode='42501'; end if;
  if p_version<=link.last_version then return jsonb_build_object('created',false,'threadId',tid); end if;
  update public.crm_dot_threads set summary=trim(p_summary),metrics=m,suggested_action=action_text,
    period_start=(s.payload->>'periodStart')::date,period_end=(s.payload->>'periodEnd')::date,updated_at=now()
    where id=tid;
  insert into public.crm_dot_messages(thread_id,sender_kind,sender_auth_user_id,idempotency_key,body)
    values(tid,'dot',p_actor,'signal-update:'||p_version||':'||p_actor,trim(p_summary));
  update public.crm_dot_signal_threads set last_version=p_version where signal_key=s.signal_key;
  return jsonb_build_object('created',false,'updated',true,'threadId',tid);
end $$;
revoke all on function public.crm_dot_publish_signal(uuid,bigint,uuid,text,text) from public,anon,authenticated;
grant execute on function public.crm_dot_publish_signal(uuid,bigint,uuid,text,text) to service_role;

-- Follow-ups reuse the existing task. Return only structured, explicitly recorded
-- fields; never expose task descriptions, notes or the raw CRM state.
create function public.crm_dot_read_followups(p_actor uuid,p_after timestamptz default null,p_id uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if not exists(select 1 from public.crm_dot_identities where auth_user_id=p_actor
    and enabled and revoked_at is null and scopes @> array['followups.read']::text[]) then
    raise exception 'scope_denied' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at,x.id),'[]'::jsonb) into result
  from (select id,quest_id,due_at,status,updated_at,changed_at,
    metadata->'dot_followup'->>'actualDate' as actual_date,
    metadata->'dot_followup'->>'indicator' as indicator,
    jsonb_array_length(coalesce(metadata->'dot_followup'->'participants','[]'::jsonb)) as participant_count,
    case when status in ('todo','in_progress') and due_at < (now() at time zone 'Europe/Zurich')::date
      then true else false end as overdue
    ,'trop tôt pour conclure'::text as comparison
    from (select t.*,greatest(t.updated_at,case when t.status in ('todo','in_progress')
      and t.due_at < (now() at time zone 'Europe/Zurich')::date
      then (t.due_at+1)::timestamp at time zone 'Europe/Zurich' else t.updated_at end) as changed_at
      from public.crm_manager_tasks t where t.source_key like 'training-effectiveness:%'
      and t.metadata ? 'dot_followup' and exists(select 1 from public.crm_dot_recipients r
        where r.enabled and r.profile_id=t.assigned_to_profile_id)) tasks
    where p_after is null or (changed_at,id)>(p_after,coalesce(p_id,'00000000-0000-0000-0000-000000000000'::uuid))
    order by changed_at,id limit 100) x;
  return result;
end $$;
revoke all on function public.crm_dot_read_followups(uuid,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.crm_dot_read_followups(uuid,timestamptz,uuid) to service_role;

create function public.crm_dot_enqueue_wake() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.sender_kind='crm_user' and new.dot_topic is not null and exists
    (select 1 from public.crm_dot_threads where id=new.thread_id and published_by_dot is not null and status<>'resolved')
  then insert into public.crm_dot_wake_outbox(message_id) values(new.id) on conflict do nothing; end if;
  return new;
end $$;
revoke all on function public.crm_dot_enqueue_wake() from public,anon,authenticated;
create trigger crm_dot_message_wake after insert on public.crm_dot_messages
  for each row execute function public.crm_dot_enqueue_wake();

create function public.crm_dot_claim_wakes() returns table(message_id uuid,nonce uuid)
language sql security definer set search_path=pg_catalog,public as $$
  update public.crm_dot_wake_outbox q set lease_until=now()+interval '2 minutes',attempts=q.attempts+1
  where q.message_id in (select o.message_id from public.crm_dot_wake_outbox o
    where o.delivered_at is null and o.next_attempt_at<=now()
      and (o.lease_until is null or o.lease_until<now())
    order by o.next_attempt_at limit 10 for update skip locked)
  returning q.message_id,q.nonce
$$;
create function public.crm_dot_finish_wake(p_message uuid,p_ok boolean) returns void
language sql security definer set search_path=pg_catalog,public as $$
  update public.crm_dot_wake_outbox set delivered_at=case when p_ok then now() else null end,
    lease_until=null,next_attempt_at=now()+interval '15 minutes' where message_id=p_message
$$;
revoke all on function public.crm_dot_claim_wakes(),public.crm_dot_finish_wake(uuid,boolean) from public,anon,authenticated;
grant execute on function public.crm_dot_claim_wakes(),public.crm_dot_finish_wake(uuid,boolean) to service_role;

-- Existing pg_cron infrastructure. No AI is called by this job.
select cron.schedule('capsule-dot-signals-hourly','17 * * * *',
  'select public.crm_dot_refresh_signals()');

-- Retry only a nonempty outbox. Vault entries are provisioned separately after
-- approval; absent entries result in no network request. The anon JWT passes
-- the Edge gateway, while the separate secret authorizes only the retry route.
create function public.crm_dot_dispatch_wake_retry() returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare url text; jwt text; secret text;
begin
  if not exists(select 1 from public.crm_dot_wake_outbox where delivered_at is null and next_attempt_at<=now()) then return; end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where name=$1' into url using 'dot_wake_url';
  execute 'select decrypted_secret from vault.decrypted_secrets where name=$1' into jwt using 'dot_wake_anon_jwt';
  execute 'select decrypted_secret from vault.decrypted_secrets where name=$1' into secret using 'dot_wake_retry_secret';
  if url is null or url !~ '^https://[a-z0-9]+[.]supabase[.]co/functions/v1/dot-api$'
    or jwt is null or length(coalesce(secret,''))<32 then return; end if;
  execute 'select net.http_post(url := $1, headers := $2, body := $3)' using url,
    jsonb_build_object('Authorization','Bearer '||jwt,'Content-Type','application/json','x-dot-wake-secret',secret),
    '{"action":"wake-retry"}'::jsonb;
end $$;
revoke all on function public.crm_dot_dispatch_wake_retry() from public,anon,authenticated;
grant execute on function public.crm_dot_dispatch_wake_retry() to service_role;
select cron.schedule('capsule-dot-wake-retry','*/15 * * * *',
  'select public.crm_dot_dispatch_wake_retry()');
