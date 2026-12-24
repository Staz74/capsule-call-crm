-- Isolated PostgreSQL fixture. Never run against a hosted database.
do $$ begin
 if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
 if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
 if not exists(select 1 from pg_roles where rolname='authenticator') then create role authenticator login noinherit; end if;
end $$;
grant authenticated,anon to authenticator;
create schema auth;
create schema storage;
create function auth.uid() returns uuid language sql stable as $$
 select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
$$;
create function auth.jwt() returns jsonb language sql stable as $$
 select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb)
$$;
grant usage on schema auth,public to authenticated,anon;
create table public.crm_profiles(id uuid primary key,display_name text,role text,is_active boolean);
create function public.crm_role_has_module(r text,m text) returns boolean language sql immutable as $$
 select r='admin' or (r in ('chef_plateau','responsable_formation') and m in ('quality','formationAgenda'))
$$;
create table public.crm_state(state_key text primary key,payload jsonb not null,updated_at timestamptz default now(),updated_by uuid);
create table public.crm_training_library(id uuid primary key default gen_random_uuid(),title text,description text default '',
 objectives text[] default '{}',content jsonb default '{}',taxonomy_keys text[] default '{}',created_by uuid,
 created_at timestamptz default now(),updated_at timestamptz default now(),archived_at timestamptz,
 validated_at timestamptz,validated_by uuid,document_link_verified_at timestamptz,document_link_verified_by uuid);
create table public.crm_training_materials(id uuid primary key default gen_random_uuid(),training_id uuid,
 name text,storage_path text unique,mime_type text,size_bytes bigint,created_by uuid,created_at timestamptz default now());
create table public.crm_quest_taxonomy_links(id uuid primary key default gen_random_uuid(),taxonomy_key text unique,
 taxonomy_label text,archived_at timestamptz);
create table storage.objects(bucket_id text,name text,metadata jsonb);
create table public.crm_manager_tasks(id uuid primary key default gen_random_uuid(),task_type text,title text,
 description text,creator_id uuid,assigned_to_role text,due_at date,status text check(status in ('todo','in_progress','done','cancelled')),
 origin text check(origin in ('manual','collaborative','direction','listen','meeting')),related_entity_type text,
 related_entity_id text,source_key text unique,metadata jsonb,completed_at timestamptz,completed_by uuid,outcome text);
grant select,insert,update,delete on public.crm_state,public.crm_manager_tasks to authenticated;
grant select,insert,update on public.crm_training_library to authenticated;
grant select on public.crm_training_materials to authenticated;
create function public.crm_training_verify_document_link() returns trigger language plpgsql as $$
begin return new; end $$;
create trigger crm_training_verify_document_link before insert or update of content
 on public.crm_training_library for each row execute function public.crm_training_verify_document_link();
create function public.crm_quality_can_manage() returns boolean language sql stable as $$
 select exists(select 1 from public.crm_profiles p where p.id=auth.uid() and p.is_active
 and p.role=auth.jwt()->'app_metadata'->>'role' and p.role in ('admin','chef_plateau','responsable_formation')
 and public.crm_role_has_module(p.role,'quality'))
$$;
create function public.crm_manager_task_can_read(p_id uuid) returns boolean language sql stable security definer as $$
 select exists(select 1 from public.crm_manager_tasks t join public.crm_profiles p on p.id=auth.uid()
 where t.id=p_id and p.is_active and p.role=auth.jwt()->'app_metadata'->>'role'
 and (p.role='admin' or (p.role in ('chef_plateau','responsable_formation')
 and t.assigned_to_role in ('chef_plateau','responsable_formation'))))
$$;
insert into public.crm_profiles values
 ('00000000-0000-0000-0000-000000000001','Formation','responsable_formation',true),
 ('00000000-0000-0000-0000-000000000002','Qualité','chef_plateau',true),
 ('00000000-0000-0000-0000-000000000003','RH','rh',true),
 ('00000000-0000-0000-0000-000000000004','Inactif','chef_plateau',false),
 ('00000000-0000-0000-0000-000000000005','Admin','admin',true);
insert into public.crm_quest_taxonomy_links(taxonomy_key,taxonomy_label) values ('quality:objection','Objection');
insert into public.crm_state(state_key,payload) values
 ('employees','[{"id":"1","name":"A","status":"Autonome"},{"id":"2","name":"B","status":"Débutant"},{"id":"3","name":"C","status":"Autonome"},{"id":"4","name":"D","archivedAt":"2026-01-01"}]'),
 ('qualityHistory','[]');
