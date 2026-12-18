-- Give formation managers access only to PDFs explicitly linked by a
-- documents-authorized user. Never grant access to the documents bucket.
alter table public.crm_training_library
  add column document_link_verified_by uuid references public.crm_profiles(id),
  add column document_link_verified_at timestamptz;

create function public.crm_training_verify_document_link()
returns trigger language plpgsql security definer set search_path='' as $$
declare path text:=nullif(new.content->>'document_path',''); actor uuid:=(select auth.uid());
begin
  if path is null then
    new.document_link_verified_by:=null; new.document_link_verified_at:=null;
  elsif tg_op='INSERT' or path is distinct from nullif(old.content->>'document_path','')
    or old.document_link_verified_at is null then
    if actor is null or not public.crm_role_has_module(
      (select auth.jwt())->'app_metadata'->>'role','documents')
      or not exists(select 1 from storage.objects o where o.bucket_id='crm-documents'
        and o.name=path and lower(coalesce(o.metadata->>'mimetype',''))='application/pdf')
    then raise exception 'Association du PDF privé non autorisée'; end if;
    new.document_link_verified_by:=actor; new.document_link_verified_at:=now();
  end if;
  return new;
end $$;
revoke all on function public.crm_training_verify_document_link() from public,anon,authenticated;
create trigger crm_training_verify_document_link before insert or update of content
  on public.crm_training_library for each row execute function public.crm_training_verify_document_link();

create function public.crm_training_document_can_read(p_path text)
returns boolean language sql stable security definer set search_path='' as $$
  select public.crm_quality_can_manage()
    and (select auth.jwt())->'app_metadata'->>'role'='responsable_formation'
    and exists(select 1 from public.crm_training_library l
      where l.content->>'document_path'=p_path and l.document_link_verified_at is not null
        and l.document_link_verified_by is not null)
$$;
revoke all on function public.crm_training_document_can_read(text) from public,anon;
grant execute on function public.crm_training_document_can_read(text) to authenticated;
create policy crm_training_linked_pdf_read on storage.objects for select to authenticated
  using(bucket_id='crm-documents' and public.crm_training_document_can_read(name));

create or replace function public.crm_training_validate_library(p_training uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_actor uuid:=(select auth.uid()); v_training public.crm_training_library%rowtype; v_path text;
begin
  if not public.crm_quality_can_manage() or not exists (
    select 1 from public.crm_profiles p where p.id=v_actor and p.is_active
      and p.role=((select auth.jwt())->'app_metadata'->>'role')
      and p.role in ('admin','responsable_formation')
  ) then raise exception 'Validation non autorisée'; end if;
  select * into v_training from public.crm_training_library where id=p_training for update;
  if not found or v_training.archived_at is not null then raise exception 'Formation indisponible'; end if;
  if cardinality(v_training.taxonomy_keys)=0 or exists (
    select 1 from unnest(v_training.taxonomy_keys) k
    left join public.crm_quest_taxonomy_links t on t.taxonomy_key=k
    where t.taxonomy_key is null or t.archived_at is not null
  ) then raise exception 'Associer des problématiques existantes et actives'; end if;
  v_path:=nullif(v_training.content->>'document_path','');
  if v_path is not null and (v_training.document_link_verified_at is null
    or v_training.document_link_verified_by is null
    or not exists(select 1 from storage.objects o where o.bucket_id='crm-documents' and o.name=v_path
      and lower(coalesce(o.metadata->>'mimetype',''))='application/pdf'))
  then raise exception 'Support PDF privé inaccessible ou absent'; end if;
  if not (coalesce(btrim(v_training.content->>'explanations'),'')<>''
    or coalesce(btrim(v_training.content->>'examples'),'')<>''
    or coalesce(btrim(v_training.content->>'exercises'),'')<>''
    or v_path is not null
    or exists(select 1 from public.crm_training_materials where training_id=p_training))
  then raise exception 'Ajouter un contenu pédagogique ou un support'; end if;
  update public.crm_training_library set validated_at=now(),validated_by=v_actor,updated_at=now() where id=p_training;
  perform public.crm_training_reconcile_tasks(p_training);
  return p_training;
end $$;
revoke all on function public.crm_training_validate_library(uuid) from public,anon;
grant execute on function public.crm_training_validate_library(uuid) to authenticated;
