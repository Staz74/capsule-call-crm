-- Qualify the outer Storage object's name explicitly. Without the qualifier,
-- PostgreSQL resolves `name` to crm_training_materials.name and hides valid files.
drop policy if exists crm_training_files_read on storage.objects;
create policy crm_training_files_read on storage.objects for select to authenticated
  using (
    bucket_id='crm-training-files'
    and public.crm_quality_can_manage()
    and coalesce(array_length(storage.foldername(storage.objects.name),1),0)=1
    and case
      when (storage.foldername(storage.objects.name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then exists (
        select 1 from public.crm_training_materials m
        join public.crm_training_library l on l.id=m.training_id
        where m.storage_path=storage.objects.name
          and m.training_id=((storage.foldername(storage.objects.name))[1])::uuid
      )
      else false
    end
  );
