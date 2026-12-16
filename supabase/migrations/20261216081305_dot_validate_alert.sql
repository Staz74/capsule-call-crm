-- Explicit validation of an already claimed private Dot alert.
alter table public.crm_dot_audit drop constraint crm_dot_audit_action_check;
alter table public.crm_dot_audit add constraint crm_dot_audit_action_check
  check (action in ('thread_published','thread_read','thread_claimed','message_sent','thread_resolved'));

create function public.crm_dot_validate(p_actor uuid, p_thread uuid)
returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_thread public.crm_dot_threads%rowtype;
begin
  if not exists (
    select 1 from public.crm_dot_recipients r join public.crm_profiles p on p.id=r.profile_id
    join public.crm_dot_thread_recipients tr on tr.profile_id=r.profile_id
    where r.profile_id=p_actor and r.enabled and p.is_active and tr.thread_id=p_thread
  ) then
    raise exception 'thread_denied' using errcode = '42501';
  end if;
  select * into v_thread from public.crm_dot_threads where id=p_thread for update;
  if not found or v_thread.kind <> 'alert' or v_thread.claimed_by is distinct from p_actor then
    raise exception 'thread_denied' using errcode = '42501';
  end if;
  if v_thread.status = 'resolved' then return true; end if;
  if v_thread.status <> 'claimed' then
    raise exception 'claim_required' using errcode = '22023';
  end if;
  update public.crm_dot_threads set status='resolved', updated_at=now() where id=p_thread;
  insert into public.crm_dot_audit(actor_auth_user_id,action,thread_id)
    values(p_actor,'thread_resolved',p_thread);
  return true;
end;
$$;
revoke all on function public.crm_dot_validate(uuid,uuid) from public, anon, authenticated;
grant execute on function public.crm_dot_validate(uuid,uuid) to service_role;
