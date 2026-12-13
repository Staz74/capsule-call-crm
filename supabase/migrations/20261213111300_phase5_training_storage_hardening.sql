-- Keep training files private, registered to one library item, and reachable only via metadata.
do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conname='crm_training_materials_storage_path_format'
      and conrelid='public.crm_training_materials'::regclass
  ) then
    alter table public.crm_training_materials
      add constraint crm_training_materials_storage_path_format
      check (storage_path ~* ('^'||training_id::text||'/[^/]{1,220}$'));
  end if;
end $$;

drop policy if exists crm_training_files_read on storage.objects;
drop policy if exists crm_training_files_insert on storage.objects;
drop policy if exists crm_training_files_delete on storage.objects;

create policy crm_training_files_read on storage.objects for select to authenticated
  using (
    bucket_id='crm-training-files'
    and public.crm_quality_can_manage()
    and coalesce(array_length(storage.foldername(name),1),0)=1
    and case
      when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then exists (
        select 1 from public.crm_training_materials m
        join public.crm_training_library l on l.id=m.training_id
        where m.storage_path=name and m.training_id=((storage.foldername(name))[1])::uuid
      )
      else false
    end
  );

create policy crm_training_files_insert on storage.objects for insert to authenticated
  with check (
    bucket_id='crm-training-files'
    and public.crm_quality_can_manage()
    and coalesce(array_length(storage.foldername(name),1),0)=1
    and case
      when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then exists (
        select 1 from public.crm_training_library l
        where l.id=((storage.foldername(name))[1])::uuid and l.archived_at is null
      )
      else false
    end
  );

create policy crm_training_files_delete on storage.objects for delete to authenticated
  using (
    bucket_id='crm-training-files'
    and public.crm_quality_can_manage()
    and coalesce(array_length(storage.foldername(name),1),0)=1
    and case
      when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then exists (
        select 1 from public.crm_training_library l
        where l.id=((storage.foldername(name))[1])::uuid
      )
      else false
    end
  );
