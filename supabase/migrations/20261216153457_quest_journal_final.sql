-- Journal de quêtes : audiences nominatives, métiers et objectif de validation.
-- Aucun changement de statut, de responsable ou de rattachement des quêtes existantes.
create table if not exists public.crm_quest_audiences (
  profile_id uuid not null references public.crm_profiles(id) on delete cascade,
  scope text not null check (scope in ('operations','recruitment')),
  primary key (profile_id,scope)
);
alter table public.crm_quest_audiences enable row level security;
revoke all on public.crm_quest_audiences from public,anon,authenticated;

-- Résolution une seule fois vers les identifiants des profils actifs.
-- Une ambiguïté ne donne aucun accès. Les administrateurs sont gérés par leur rôle.
insert into public.crm_quest_audiences(profile_id,scope)
select (array_agg(id))[1],scope from (
  select id,role,case when role in ('chef_plateau','responsable_formation') then 'operations' else 'recruitment' end scope
  from public.crm_profiles where is_active and (
    (role='chef_plateau' and lower(btrim(display_name))='anna') or
    (role='responsable_formation' and lower(btrim(display_name))='myriam') or
    (role='rh' and lower(btrim(display_name)) in ('sahra','sarah'))
  )
) matches group by scope,role having count(*)=1
on conflict do nothing;

create or replace function public.crm_quest_scope_visible(p_scope text)
returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.crm_profiles p
    where p.id=(select auth.uid()) and p.is_active
      and p.role=((select auth.jwt())->'app_metadata'->>'role')
      and public.crm_role_has_module(p.role,'quests')
      and p_scope in ('operations','recruitment')
      and (p.role='admin' or exists (
        select 1 from public.crm_quest_audiences a where a.profile_id=p.id and a.scope=p_scope
      ))
  )
$$;
revoke all on function public.crm_quest_scope_visible(text) from public,anon;
grant execute on function public.crm_quest_scope_visible(text) to authenticated;

create or replace function public.crm_quest_can_read(p_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.crm_quests q where q.id=p_id and public.crm_quest_scope_visible(q.scope))
$$;
-- Conserver les droits de gestion existants, sous réserve du droit de lecture.
create or replace function public.crm_quest_can_manage(p_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select public.crm_quest_can_read(p_id) and exists (
    select 1 from public.crm_quests q join public.crm_profiles p on p.id=(select auth.uid())
    where q.id=p_id and p.is_active and p.role=((select auth.jwt())->'app_metadata'->>'role')
      and (p.role in ('admin','directeur_operationnel','imperator')
        or (q.quest_type='side' and q.scope='operations' and p.role in ('chef_plateau','responsable_formation')
          and (p.id=q.creator_id or p.id=any(q.owner_profile_ids) or p.id=any(q.participant_profile_ids) or q.origin='listen'))
        or (q.quest_type='side' and q.scope='recruitment' and p.role='rh'
          and (p.id=q.creator_id or p.id=any(q.owner_profile_ids) or p.id=any(q.participant_profile_ids))))
  )
$$;

alter table public.crm_quests add column if not exists occupational_track text
  check (occupational_track in ('teleprospection','conseil'));
alter table public.crm_quests add column if not exists deleted_at timestamptz;
alter table public.crm_quests add column if not exists deleted_by uuid references auth.users(id);
-- Une suppression logique reste lisible aux administrateurs pour l'audit.
create or replace function public.crm_quest_can_read(p_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.crm_quests q where q.id=p_id
    and public.crm_quest_scope_visible(q.scope)
    and (q.deleted_at is null or public.crm_quest_role_ok(array['admin'])))
$$;
-- Seuls les objectifs dont le métier est explicite sont classés.
update public.crm_quests set occupational_track=case stable_key
  when 'phase4:main:presence' then 'teleprospection'
  when 'phase4:main:transformation' then 'conseil'
  when 'phase4:main:transversaux' then 'conseil' end
where quest_type='main' and scope='operations' and occupational_track is null
  and stable_key in ('phase4:main:presence','phase4:main:transformation','phase4:main:transversaux');
update public.crm_quests q set occupational_track=p.occupational_track
from public.crm_quests p where q.parent_quest_id=p.id and q.quest_type='side'
  and q.occupational_track is null and p.occupational_track is not null;

insert into public.crm_quests(stable_key,quest_type,scope,occupational_track,title,description,objective,success_criteria,metric_key,status,origin)
values ('quest:main:appointment-validation-rate','main','operations','teleprospection','Taux de validation des RDV',
  'Suivre les validations et refus des rendez-vous des téléprospecteurs.',
  'Cible à configurer. Taux = validés / (validés + refusés).',
  'Mesurer sur des compteurs de validation fiables ; les occupés sont exclus.',
  'appointment_validation_rate','active','direction')
on conflict (stable_key) do nothing;

-- Le garde protège aussi les RPC SECURITY DEFINER qui écrivent dans les quêtes.
create or replace function public.crm_quest_access_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare parent_track text;
begin
  if (select auth.uid()) is not null then
    if tg_op='UPDATE' and not public.crm_quest_scope_visible(old.scope) then
      raise exception 'Quest outside your scope' using errcode='42501';
    end if;
    if not public.crm_quest_scope_visible(new.scope) then
      raise exception 'Quest outside your scope' using errcode='42501';
    end if;
    if tg_op='UPDATE' and new.occupational_track is distinct from old.occupational_track
      and not public.crm_quest_role_ok(array['admin']) then
      raise exception 'Only administrators can classify quests' using errcode='42501';
    end if;
    if (tg_op='INSERT' and (new.deleted_at is not null or new.deleted_by is not null))
      or (tg_op='UPDATE' and (new.deleted_at is distinct from old.deleted_at or new.deleted_by is distinct from old.deleted_by)
        and (not public.crm_quest_role_ok(array['admin']) or current_setting('app.quest_delete',true) is distinct from 'yes')) then
      raise exception 'Only administrators can delete main quests' using errcode='42501';
    end if;
  elsif coalesce((select auth.role()),'')='anon' then
    raise exception 'Authentication required' using errcode='42501';
  end if;
  if new.quest_type='side' then
    if (tg_op='INSERT' or new.parent_quest_id is distinct from old.parent_quest_id)
      and exists(select 1 from public.crm_quests where id=new.parent_quest_id and deleted_at is not null) then
      raise exception 'Cannot attach a quest to a deleted objective' using errcode='22023';
    end if;
    select occupational_track into parent_track from public.crm_quests where id=new.parent_quest_id;
    new.occupational_track:=parent_track;
  elsif new.scope<>'operations' then new.occupational_track:=null;
  end if;
  return new;
end $$;
revoke all on function public.crm_quest_access_guard() from public,anon,authenticated;
drop trigger if exists crm_quest_access_guard_trigger on public.crm_quests;
create trigger crm_quest_access_guard_trigger before insert or update on public.crm_quests
for each row execute function public.crm_quest_access_guard();

-- Les fonctions de rattachement et de journalisation ne doivent pas écrire hors audience.
create or replace function public.crm_quest_related_access_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
  if tg_table_name='crm_quest_taxonomy_links' then target:=new.parent_quest_id;
  else target:=new.quest_id; end if;
  if (select auth.uid()) is not null and not public.crm_quest_can_read(target) then
    raise exception 'Quest outside your scope' using errcode='42501';
  end if;
  return new;
end $$;
revoke all on function public.crm_quest_related_access_guard() from public,anon,authenticated;
create trigger crm_quest_events_access_guard before insert or update on public.crm_quest_events
for each row execute function public.crm_quest_related_access_guard();
create trigger crm_quest_links_access_guard before insert or update on public.crm_quest_links
for each row execute function public.crm_quest_related_access_guard();
create trigger crm_quest_taxonomy_access_guard before insert or update on public.crm_quest_taxonomy_links
for each row execute function public.crm_quest_related_access_guard();

create or replace function public.crm_quest_set_track(p_id uuid,p_track text)
returns void language plpgsql security definer set search_path='' as $$
begin
  if not public.crm_quest_role_ok(array['admin']) or not public.crm_quest_can_read(p_id) then
    raise exception 'Administrator required' using errcode='42501';
  end if;
  if p_track is not null and p_track not in ('teleprospection','conseil') then
    raise exception 'Invalid occupational track' using errcode='22023';
  end if;
  if not exists(select 1 from public.crm_quests where id=p_id and quest_type='main' and scope='operations') then
    raise exception 'Operational main quest required' using errcode='22023';
  end if;
  update public.crm_quests set occupational_track=p_track where id=p_id;
  update public.crm_quests set occupational_track=p_track where parent_quest_id=p_id and quest_type='side';
end $$;
revoke all on function public.crm_quest_set_track(uuid,text) from public,anon;
grant execute on function public.crm_quest_set_track(uuid,text) to authenticated;

create or replace function public.crm_quest_delete_main(p_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare q public.crm_quests%rowtype; actor uuid;
begin
  actor:=(select auth.uid());
  if actor is null or not public.crm_quest_role_ok(array['admin']) or not public.crm_quest_can_read(p_id) then
    raise exception 'Administrator required' using errcode='42501';
  end if;
  select * into q from public.crm_quests where id=p_id for update;
  if q.id is null or q.quest_type<>'main' then
    raise exception 'Main quest required' using errcode='22023';
  end if;
  if q.deleted_at is not null then return; end if;
  perform set_config('app.quest_delete','yes',true);
  update public.crm_quests set deleted_at=now(),deleted_by=actor where id=p_id;
  insert into public.crm_quest_events(quest_id,actor_id,event_type,body)
    values(p_id,actor,'updated','Quête principale retirée du journal actif par un administrateur. Historique conservé.');
end $$;
revoke all on function public.crm_quest_delete_main(uuid) from public,anon;
grant execute on function public.crm_quest_delete_main(uuid) to authenticated;

-- Création et classement dans la même transaction.
create or replace function public.crm_quest_create_main_with_track(
  p_scope text,p_title text,p_description text,p_objective text,p_criteria text,
  p_objective_keys text[],p_metric_key text,p_track text
) returns uuid language plpgsql security definer set search_path='' as $$
declare new_id uuid;
begin
  if not public.crm_quest_role_ok(array['admin']) then
    raise exception 'Administrator required' using errcode='42501';
  end if;
  if (p_scope='operations' and (p_track is null or p_track not in ('teleprospection','conseil')))
    or (p_scope='recruitment' and p_track is not null) then
    raise exception 'Invalid occupational track' using errcode='22023';
  end if;
  new_id:=public.crm_quest_create_main(p_scope,p_title,p_description,p_objective,p_criteria,p_objective_keys,p_metric_key);
  if p_scope='operations' then perform public.crm_quest_set_track(new_id,p_track); end if;
  return new_id;
end $$;
revoke all on function public.crm_quest_create_main_with_track(text,text,text,text,text,text[],text,text) from public,anon;
grant execute on function public.crm_quest_create_main_with_track(text,text,text,text,text,text[],text,text) to authenticated;
