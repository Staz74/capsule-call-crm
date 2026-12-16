-- Messaging only. No business signal jobs or alert publication are enabled.
update public.crm_dot_identities
  set scopes = array_remove(scopes, 'alerts.publish')
  where enabled and revoked_at is null
    and scopes @> array['threads.read','threads.reply']::text[];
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
alter table public.crm_dot_wake_outbox enable row level security;
revoke all on public.crm_dot_wake_outbox from public,anon,authenticated;
grant all on public.crm_dot_wake_outbox to service_role;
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

