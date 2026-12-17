-- Dot operational access. No payroll, raw CRM or customer grants are added.
alter table public.crm_dot_identities drop constraint crm_dot_identity_scopes_allowlist;
alter table public.crm_dot_identities add constraint crm_dot_identity_scopes_allowlist check
  (scopes <@ array['metrics.lpp.read','metrics.read','threads.publish','threads.read','threads.reply',
    'alerts.publish','signals.read','followups.read']::text[]);

create table public.crm_dot_access (
  profile_id uuid primary key references public.crm_profiles(id) on delete cascade,
  role_at_grant text not null,
  topics text[] not null default '{}',
  notify_topics text[] not null default '{}',
  observe_topics text[] not null default '{}',
  enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  check (topics <@ array['general','quality','performance','attendance','training','recruitment']::text[]),
  check (notify_topics <@ topics),
  check (observe_topics <@ array['quality','performance','attendance','training','recruitment']::text[])
);
alter table public.crm_dot_access enable row level security;
revoke all on public.crm_dot_access from public,anon,authenticated;
grant all on public.crm_dot_access to service_role;

-- Reuse the verified quest audiences. The existing Wael recipient and the
-- uniquely identified recruitment administrator are bound to their IDs.
insert into public.crm_dot_access(profile_id,role_at_grant,topics,notify_topics,enabled)
select p.id,p.role,
  case when p.role='chef_plateau' then array['quality','performance','attendance']
       when p.role='responsable_formation' then array['quality','performance','training']
       when p.role='rh' then array['recruitment'] else '{}'::text[] end,
  case when p.role='chef_plateau' then array['quality','performance','attendance']
       when p.role='responsable_formation' then array['quality','performance','training']
       when p.role='rh' then array['recruitment'] else '{}'::text[] end,true
from public.crm_profiles p join public.crm_quest_audiences a on a.profile_id=p.id
where p.is_active and ((p.role in ('chef_plateau','responsable_formation') and a.scope='operations')
  or (p.role='rh' and a.scope='recruitment'));

insert into public.crm_dot_access(profile_id,role_at_grant,topics,observe_topics,enabled)
select p.id,p.role,array['general'],
  array['quality','performance','attendance','training','recruitment'],true
from public.crm_profiles p join public.crm_dot_recipients r on r.profile_id=p.id and r.enabled
where p.is_active and p.role='admin';

-- Ghazi is the existing recruitment administrator. Fail closed on ambiguity.
insert into public.crm_dot_access(profile_id,role_at_grant,topics,notify_topics,observe_topics,enabled)
select p.id,p.role,array['recruitment'],
  array['recruitment'],array['quality','performance','attendance','training','recruitment'],true
from public.crm_profiles p where p.is_active and p.role='imperator'
  and p.id=(select min(x.id::text)::uuid from public.crm_profiles x
    where x.is_active and x.role='imperator' and lower(btrim(x.display_name))='ghazi chaouachi'
    having count(*)=1)
on conflict(profile_id) do nothing;

-- Recipient activation follows deployment of the scoped Edge Function.

create function public.crm_dot_recipient_allowed(p_profile uuid,p_topic text,p_mode text)
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
  select exists(select 1 from public.crm_dot_access a join public.crm_profiles p on p.id=a.profile_id
    join public.crm_dot_recipients r on r.profile_id=p.id and r.enabled
    where a.profile_id=p_profile and a.enabled and p.is_active and p.role=a.role_at_grant
      and case p_mode when 'notify' then p_topic=any(a.notify_topics)
        when 'observe' then p_topic=any(a.observe_topics)
        when 'read' then p_topic=any(a.topics) else false end);
$$;
revoke all on function public.crm_dot_recipient_allowed(uuid,text,text) from public,anon,authenticated;
grant execute on function public.crm_dot_recipient_allowed(uuid,text,text) to service_role;

alter table public.crm_dot_threads add column operational_topic text
  check (operational_topic in ('general','quality','performance','attendance','training','recruitment'));
create function public.crm_dot_thread_allowed(p_profile uuid,p_thread uuid) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select exists(select 1 from public.crm_dot_thread_recipients tr join public.crm_dot_threads t on t.id=tr.thread_id
    where tr.profile_id=p_profile and tr.thread_id=p_thread
    and public.crm_dot_recipient_allowed(p_profile,coalesce(t.operational_topic,'general'),'read'));
$$;
revoke all on function public.crm_dot_thread_allowed(uuid,uuid) from public,anon,authenticated;
grant execute on function public.crm_dot_thread_allowed(uuid,uuid) to service_role;

create function public.crm_dot_send_scoped(p_actor uuid,p_key text,p_recipient uuid,p_topic text,p_title text,p_message text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb; tid uuid; existing_topic text;
begin
  if not public.crm_dot_recipient_allowed(p_recipient,p_topic,'read') or
    (p_topic<>'general' and not public.crm_dot_recipient_allowed(p_recipient,p_topic,'notify')) then
    raise exception 'recipient_denied' using errcode='42501'; end if;
  result:=public.crm_dot_send_private(p_actor,p_key,'message',p_recipient,p_title,p_message);
  tid:=(result->>'threadId')::uuid;
  if (result->>'created')::boolean then
    update public.crm_dot_threads set operational_topic=p_topic where id=tid;
  else
    select operational_topic into existing_topic from public.crm_dot_threads where id=tid;
    if coalesce(existing_topic,'general')<>p_topic then raise exception 'topic_conflict' using errcode='23505'; end if;
  end if;
  return result;
end $$;
revoke all on function public.crm_dot_send_scoped(uuid,text,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.crm_dot_send_scoped(uuid,text,uuid,text,text,text) to service_role;
