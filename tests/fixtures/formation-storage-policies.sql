-- Isolated Storage tables with the relevant production policy boundaries.
grant usage on schema storage to authenticated,anon;
grant select,insert,delete on storage.objects to authenticated;
grant select on public.crm_profiles to authenticated;
grant select,insert,delete on public.crm_training_materials to authenticated;
alter table storage.objects enable row level security;
alter table public.crm_training_materials enable row level security;
create policy fixture_material_read on public.crm_training_materials for select to authenticated
 using(public.crm_quality_can_manage());
create policy fixture_material_insert on public.crm_training_materials for insert to authenticated
 with check(public.crm_quality_can_manage() and created_by=auth.uid());
create policy fixture_material_delete on public.crm_training_materials for delete to authenticated
 using(public.crm_quality_can_manage());
create policy fixture_document_read on storage.objects for select to authenticated using(
 bucket_id='crm-documents' and (
   (auth.jwt()->'app_metadata'->>'role'='admin' and exists(select 1 from public.crm_profiles p
     where p.id=auth.uid() and p.is_active and p.role='admin'))
   or public.crm_training_document_can_read(storage.objects.name)
 ));
create policy fixture_training_read on storage.objects for select to authenticated using(
 bucket_id='crm-training-files' and public.crm_quality_can_manage()
 and exists(select 1 from public.crm_training_materials m where m.storage_path=storage.objects.name)
);
create policy fixture_document_delete on storage.objects for delete to authenticated using(
 bucket_id='crm-documents' and auth.jwt()->'app_metadata'->>'role'='admin'
 and exists(select 1 from public.crm_profiles p where p.id=auth.uid() and p.is_active and p.role='admin')
);
create policy fixture_training_delete on storage.objects for delete to authenticated using(
 bucket_id='crm-training-files' and public.crm_quality_can_manage()
);
