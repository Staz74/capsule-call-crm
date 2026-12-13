-- Optional monthly XP progression goals. No target is imposed by default.
create table if not exists public.crm_quest_monthly_xp_targets (
  quest_id uuid not null references public.crm_quests(id) on delete cascade,
  target_month date not null check (extract(day from target_month)=1),
  target_xp integer not null check (target_xp>0),
  set_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  primary key (quest_id,target_month)
);
alter table public.crm_quest_monthly_xp_targets enable row level security;
revoke all on public.crm_quest_monthly_xp_targets from public,anon,authenticated;
grant select on public.crm_quest_monthly_xp_targets to authenticated;
drop policy if exists crm_quest_monthly_xp_targets_read on public.crm_quest_monthly_xp_targets;
create policy crm_quest_monthly_xp_targets_read on public.crm_quest_monthly_xp_targets
  for select to authenticated using (public.crm_quest_can_read(quest_id));

create or replace function public.crm_quest_set_monthly_xp_target(p_quest_id uuid,p_target_month date,p_target_xp integer)
returns void language plpgsql security definer set search_path = '' as $$
declare v_actor uuid;
begin
  select id into v_actor from public.crm_profiles where id=(select auth.uid()) and is_active
    and role=((select auth.jwt())->'app_metadata'->>'role')
    and role in ('admin','directeur_operationnel','imperator')
    and public.crm_role_has_module(role,'quests');
  if v_actor is null or p_target_month is null or extract(day from p_target_month)<>1 or coalesce(p_target_xp,0)<=0 then
    raise exception 'Leadership, a month start, and a positive XP target are required';
  end if;
  if not exists(select 1 from public.crm_quests where id=p_quest_id and quest_type='main' and status='active') then
    raise exception 'An active main quest is required';
  end if;
  insert into public.crm_quest_monthly_xp_targets(quest_id,target_month,target_xp,set_by)
    values(p_quest_id,p_target_month,p_target_xp,v_actor)
    on conflict(quest_id,target_month) do update set target_xp=excluded.target_xp,set_by=excluded.set_by,updated_at=now();
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body,payload)
    values(p_quest_id,v_actor,'updated','Objectif mensuel de progression XP défini.',jsonb_build_object('target_month',p_target_month,'target_xp',p_target_xp));
end $$;
revoke all on function public.crm_quest_set_monthly_xp_target(uuid,date,integer) from public,anon;
grant execute on function public.crm_quest_set_monthly_xp_target(uuid,date,integer) to authenticated;

