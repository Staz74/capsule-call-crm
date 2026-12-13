-- Phase 5: shared quality case tracking and reusable training materials.
-- Existing listens, agenda sessions, tasks, and quest rows remain their sources of truth.

create or replace function public.crm_quality_can_manage()
returns boolean
language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.crm_profiles p
    where p.id=(select auth.uid()) and p.is_active
      and p.role=((select auth.jwt())->'app_metadata'->>'role')
      and p.role in ('admin','directeur_operationnel','imperator','chef_plateau','responsable_formation')
      and public.crm_role_has_module(p.role,'quality')
  )
$$;
revoke all on function public.crm_quality_can_manage() from public,anon;
grant execute on function public.crm_quality_can_manage() to authenticated;

create table if not exists public.crm_quality_problem_cases (
  id uuid primary key default gen_random_uuid(),
  taxonomy_key text not null,
  taxonomy_group text not null,
  taxonomy_label text not null,
  employee_id text not null,
  employee_name text not null,
  quest_id uuid not null references public.crm_quests(id),
  first_observation_id text not null,
  last_observation_id text not null,
  status text not null default 'active' check(status in ('active','resolved')),
  opened_at timestamptz not null,
  last_observed_at timestamptz not null,
  resolved_at timestamptz,
  resolved_by uuid references public.crm_profiles(id),
  resolution_observation_id text,
  resolution_note text not null default '',
  updated_at timestamptz not null default now()
);
create unique index if not exists crm_quality_problem_cases_one_active
  on public.crm_quality_problem_cases(taxonomy_key,employee_id) where status='active';
create index if not exists crm_quality_problem_cases_quest_idx on public.crm_quality_problem_cases(quest_id,status);
alter table public.crm_quality_problem_cases enable row level security;
revoke all on public.crm_quality_problem_cases from public,anon,authenticated;
grant select on public.crm_quality_problem_cases to authenticated;
drop policy if exists crm_quality_problem_cases_read on public.crm_quality_problem_cases;
create policy crm_quality_problem_cases_read on public.crm_quality_problem_cases
  for select to authenticated using (public.crm_quality_can_manage());

create table if not exists public.crm_training_library (
  id uuid primary key default gen_random_uuid(),
  title text not null check(length(btrim(title)) between 2 and 160),
  description text not null default '',
  objectives text[] not null default '{}'::text[],
  content jsonb not null default '{}'::jsonb,
  taxonomy_keys text[] not null default '{}'::text[],
  created_by uuid not null references public.crm_profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);
create index if not exists crm_training_library_active_idx on public.crm_training_library(updated_at desc) where archived_at is null;
alter table public.crm_training_library enable row level security;
revoke all on public.crm_training_library from public,anon,authenticated;
grant select,insert,update on public.crm_training_library to authenticated;
drop policy if exists crm_training_library_read on public.crm_training_library;
drop policy if exists crm_training_library_insert on public.crm_training_library;
drop policy if exists crm_training_library_update on public.crm_training_library;
create policy crm_training_library_read on public.crm_training_library
  for select to authenticated using (public.crm_quality_can_manage());
create policy crm_training_library_insert on public.crm_training_library
  for insert to authenticated with check (
    public.crm_quality_can_manage() and created_by=(select auth.uid())
  );
create policy crm_training_library_update on public.crm_training_library
  for update to authenticated using (public.crm_quality_can_manage())
  with check (public.crm_quality_can_manage());

create table if not exists public.crm_training_materials (
  id uuid primary key default gen_random_uuid(),
  training_id uuid not null references public.crm_training_library(id),
  name text not null,
  storage_path text not null unique,
  mime_type text not null,
  size_bytes bigint not null check(size_bytes>0 and size_bytes<=52428800),
  created_by uuid not null references public.crm_profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists crm_training_materials_training_idx on public.crm_training_materials(training_id,created_at);
alter table public.crm_training_materials enable row level security;
revoke all on public.crm_training_materials from public,anon,authenticated;
grant select,insert,delete on public.crm_training_materials to authenticated;
drop policy if exists crm_training_materials_read on public.crm_training_materials;
drop policy if exists crm_training_materials_insert on public.crm_training_materials;
drop policy if exists crm_training_materials_delete on public.crm_training_materials;
create policy crm_training_materials_read on public.crm_training_materials
  for select to authenticated using (public.crm_quality_can_manage());
create policy crm_training_materials_insert on public.crm_training_materials
  for insert to authenticated with check (
    public.crm_quality_can_manage() and created_by=(select auth.uid())
      and exists(select 1 from public.crm_training_library l where l.id=training_id and l.archived_at is null)
  );
create policy crm_training_materials_delete on public.crm_training_materials
  for delete to authenticated using (public.crm_quality_can_manage());

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('crm-training-files','crm-training-files',false,52428800,array[
  'application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint','application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'audio/mpeg','audio/mp4','audio/wav','audio/x-wav','audio/ogg','audio/webm',
  'video/mp4','video/webm','image/jpeg','image/png'
])
on conflict(id) do update set name=excluded.name,public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;

drop policy if exists crm_training_files_read on storage.objects;
drop policy if exists crm_training_files_insert on storage.objects;
drop policy if exists crm_training_files_delete on storage.objects;
create policy crm_training_files_read on storage.objects for select to authenticated
  using (bucket_id='crm-training-files' and public.crm_quality_can_manage()
    and exists(select 1 from public.crm_training_library l where l.id=(((storage.foldername(name))[1]))::uuid));
create policy crm_training_files_insert on storage.objects for insert to authenticated
  with check (bucket_id='crm-training-files' and public.crm_quality_can_manage()
    and exists(select 1 from public.crm_training_library l where l.id=(((storage.foldername(name))[1]))::uuid and l.archived_at is null));
create policy crm_training_files_delete on storage.objects for delete to authenticated
  using (bucket_id='crm-training-files' and public.crm_quality_can_manage()
    and exists(select 1 from public.crm_training_library l where l.id=(((storage.foldername(name))[1]))::uuid));
