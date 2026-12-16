-- Private messages and explicit acknowledgement for the dedicated Dot identity.
alter table public.crm_dot_identities drop constraint crm_dot_identity_scopes_allowlist;
alter table public.crm_dot_identities add constraint crm_dot_identity_scopes_allowlist
  check (scopes <@ array['metrics.lpp.read','metrics.read','threads.publish','threads.read','threads.reply','alerts.publish']::text[]);

alter table public.crm_dot_threads add column kind text not null default 'alert'
  check (kind in ('alert','message'));
alter table public.crm_dot_messages add column dot_read_at timestamptz;
create index crm_dot_pending_messages_idx on public.crm_dot_messages(thread_id, created_at)
  where sender_kind = 'crm_user' and dot_read_at is null;

create function public.crm_dot_send_private(
  p_actor uuid, p_key text, p_kind text, p_recipient uuid, p_title text, p_message text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_thread uuid;
  v_key text;
  v_existing record;
  v_created boolean := false;
begin
  if p_kind not in ('message','alert') or p_kind is null
     or p_key is null or p_key !~ '^[A-Za-z0-9._:-]{8,180}$'
     or p_title is null or length(trim(p_title)) not between 1 and 180
     or p_message is null or length(trim(p_message)) not between 1 and 1800 then
    raise exception 'invalid_message' using errcode = '22023';
  end if;
  if not exists (select 1 from public.crm_dot_identities where auth_user_id=p_actor
      and enabled and revoked_at is null
      and scopes @> array[case when p_kind='alert' then 'alerts.publish' else 'threads.publish' end]::text[]) then
    raise exception 'scope_denied' using errcode = '42501';
  end if;
  if not exists (select 1 from public.crm_dot_recipients r join public.crm_profiles p on p.id=r.profile_id
      where r.profile_id=p_recipient and r.enabled and p.is_active) then
    raise exception 'recipient_denied' using errcode = '42501';
  end if;
  v_key := 'dot:' || md5(p_actor::text || ':' || p_key);
  insert into public.crm_dot_threads(dedupe_key,source_code,title,summary,suggested_action,published_by_dot,kind)
  values(v_key,'dot-private',trim(p_title),trim(p_message),'Répondre dans ce fil.',p_actor,p_kind)
  on conflict(dedupe_key) do nothing returning id into v_thread;
  if v_thread is null then
    select t.id,t.kind,t.title,t.summary,t.published_by_dot into v_existing
      from public.crm_dot_threads t where t.dedupe_key=v_key;
    if v_existing.published_by_dot is distinct from p_actor or v_existing.kind is distinct from p_kind
       or v_existing.title is distinct from trim(p_title) or v_existing.summary is distinct from trim(p_message)
       or not exists (select 1 from public.crm_dot_thread_recipients
          where thread_id=v_existing.id and profile_id=p_recipient)
       or (select count(*) from public.crm_dot_thread_recipients where thread_id=v_existing.id) <> 1 then
      raise exception 'idempotency_conflict' using errcode = '23505';
    end if;
    v_thread := v_existing.id;
  else
    v_created := true;
    insert into public.crm_dot_thread_recipients(thread_id,profile_id) values(v_thread,p_recipient);
    insert into public.crm_dot_messages(thread_id,sender_kind,sender_auth_user_id,idempotency_key,body)
      values(v_thread,'dot',p_actor,'dot-initial:' || v_thread::text,trim(p_message));
    insert into public.crm_dot_audit(actor_auth_user_id,action,thread_id) values(p_actor,'thread_published',v_thread);
  end if;
  return jsonb_build_object('created',v_created,'threadId',v_thread);
end;
$$;

create function public.crm_dot_pending(p_actor uuid)
returns table(message_id uuid, thread_id uuid, title text, kind text, body text, created_at timestamptz, author text)
language sql stable security definer set search_path = pg_catalog, public as $$
  select m.id,t.id,t.title,t.kind,m.body,m.created_at,p.display_name
  from public.crm_dot_messages m
  join public.crm_dot_threads t on t.id=m.thread_id and t.published_by_dot=p_actor
  join public.crm_dot_thread_recipients tr on tr.thread_id=t.id and tr.profile_id=m.sender_auth_user_id
  join public.crm_dot_recipients r on r.profile_id=tr.profile_id and r.enabled
  join public.crm_profiles p on p.id=tr.profile_id and p.is_active
  join public.crm_dot_identities d on d.auth_user_id=p_actor and d.enabled and d.revoked_at is null
    and d.scopes @> array['threads.read']::text[]
  where m.sender_kind='crm_user' and m.dot_read_at is null
  order by m.created_at,m.id limit 100;
$$;

create function public.crm_dot_ack(p_actor uuid, p_message uuid)
returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  update public.crm_dot_messages m set dot_read_at=coalesce(m.dot_read_at,now())
  from public.crm_dot_threads t, public.crm_dot_thread_recipients tr,
       public.crm_dot_recipients r, public.crm_profiles p, public.crm_dot_identities d
  where m.id=p_message and m.sender_kind='crm_user' and t.id=m.thread_id and t.published_by_dot=p_actor
    and tr.thread_id=t.id and tr.profile_id=m.sender_auth_user_id and r.profile_id=tr.profile_id and r.enabled
    and p.id=tr.profile_id and p.is_active and d.auth_user_id=p_actor and d.enabled
    and d.revoked_at is null and d.scopes @> array['threads.read']::text[];
  return found;
end;
$$;

revoke all on function public.crm_dot_send_private(uuid,text,text,uuid,text,text),
  public.crm_dot_pending(uuid), public.crm_dot_ack(uuid,uuid) from public, anon, authenticated;
grant execute on function public.crm_dot_send_private(uuid,text,text,uuid,text,text),
  public.crm_dot_pending(uuid), public.crm_dot_ack(uuid,uuid) to service_role;
