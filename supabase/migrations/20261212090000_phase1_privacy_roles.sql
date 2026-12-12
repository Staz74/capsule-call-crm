-- Phase 1: narrow shared CRM reads to the authorized module, preserve the existing shared rows.
-- Add Myriam's explicitly defined Formation & Qualité responsibility as an application role.
alter table public.crm_profiles drop constraint if exists crm_profiles_role_check;
alter table public.crm_profiles add constraint crm_profiles_role_check
  check (role = any (array[
    'admin','rh','chef_plateau','directeur_operationnel','imperator',
    'responsable_formation','caller'
  ]::text[]));

create or replace function public.crm_role_has_module(p_role text, p_module text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  saved_permissions jsonb;
  configured_modules jsonb;
  defaults jsonb;
begin
  if p_role is distinct from ((select auth.jwt()) -> 'app_metadata' ->> 'role') then
    return false;
  end if;
  if not exists (
    select 1 from public.crm_profiles self
    where self.id = (select auth.uid()) and self.is_active and self.role = p_role
  ) then
    return false;
  end if;
  if p_role = 'admin' then return true; end if;
  if p_role not in ('rh','chef_plateau','directeur_operationnel','imperator','responsable_formation') then return false; end if;

  select payload into saved_permissions from public.crm_state where state_key = 'appPermissions';
  configured_modules := saved_permissions #> array['moduleAccess',p_role];
  if jsonb_typeof(configured_modules) = 'array' then
    return configured_modules @> jsonb_build_array(p_module);
  end if;

  if p_role = 'rh' then
    defaults := jsonb_build_array('candidates','contracts');
  elsif p_role = 'chef_plateau' then
    defaults := jsonb_build_array('dashboard','employees','profile','onboarding','performance','quality','tasks','reports','synthesis','formationAgenda');
  elsif p_role in ('directeur_operationnel','imperator') then
    defaults := jsonb_build_array('dashboard','candidates','employees','employee-archive','profile','onboarding','performance','quality','tasks','reports','synthesis','formationAgenda');
  else
    defaults := jsonb_build_array('dashboard','employees','profile','onboarding','performance','quality','tasks','formationAgenda');
  end if;
  return defaults @> jsonb_build_array(p_module);
end;
$$;

create or replace function public.crm_my_role_access()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $role_access$
declare
  role_name text;
  saved_permissions jsonb;
  modules jsonb;
  defaults jsonb;
  role_label text;
  delete_roles jsonb;
begin
  role_name := ((select auth.jwt()) -> 'app_metadata' ->> 'role');
  if role_name = 'admin' then return '{}'::jsonb; end if;
  if role_name is null or not exists (
    select 1 from public.crm_profiles self
    where self.id = (select auth.uid()) and self.is_active and self.role = role_name
  ) then return '{}'::jsonb; end if;

  select payload into saved_permissions from public.crm_state where state_key='appPermissions';
  modules := saved_permissions #> array['moduleAccess',role_name];
  if jsonb_typeof(modules) is distinct from 'array' then
    if role_name='rh' then defaults:=jsonb_build_array('candidates','contracts','formationAgenda');
    elsif role_name='chef_plateau' then defaults:=jsonb_build_array('dashboard','employees','profile','onboarding','performance','quality','tasks','reports','synthesis','formationAgenda');
    elsif role_name in ('directeur_operationnel','imperator') then defaults:=jsonb_build_array('dashboard','candidates','employees','employee-archive','profile','onboarding','performance','quality','tasks','reports','synthesis','formationAgenda');
    elsif role_name='responsable_formation' then defaults:=jsonb_build_array('dashboard','employees','profile','onboarding','performance','quality','tasks','formationAgenda');
    else defaults:='[]'::jsonb;
    end if;
    modules:=defaults;
  end if;

  role_label := case
    when role_name='rh' then 'RH'
    when role_name='chef_plateau' then 'Chef de plateau'
    when role_name='directeur_operationnel' then 'Directeur opérationnel'
    when role_name='imperator' then 'Imperator'
    when role_name='responsable_formation' then 'Responsable formation et qualité'
    else ''
  end;
  delete_roles := coalesce(saved_permissions->'deleteEmployeeRoles','["Administrateur"]'::jsonb);
  return jsonb_build_object(
    'moduleAccess', jsonb_build_object(role_name,modules),
    'deleteEmployeeRoles', case when delete_roles ? role_label then jsonb_build_array(role_label) else '[]'::jsonb end
  );
end;
$role_access$;
revoke all on function public.crm_my_role_access() from public, anon;
grant execute on function public.crm_my_role_access() to authenticated;

create or replace function public.crm_role_can_read_state(p_role text, p_state_key text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_role is distinct from ((select auth.jwt()) -> 'app_metadata' ->> 'role') then return false; end if;
  if not exists (
    select 1 from public.crm_profiles self
    where self.id = (select auth.uid()) and self.is_active and self.role = p_role
  ) then return false; end if;
  if p_role = 'admin' then return true; end if;
  if p_state_key in ('appPermissions','salaryAdjustments') then return false; end if;

  case
    when p_state_key = 'employees' then
      -- Formation can consult the team through the redacted view only, never the raw JSON row.
      if p_role = 'responsable_formation' then return false; end if;
      return public.crm_role_has_module(p_role,'employees')
        or public.crm_role_has_module(p_role,'profile')
        or public.crm_role_has_module(p_role,'onboarding')
        or (p_role = 'rh' and public.crm_role_has_module(p_role,'contracts'));
    when p_state_key in ('candidates','archivedCandidates') then
      return public.crm_role_has_module(p_role,'candidates');
    when p_state_key = 'archivedEmployees' then
      return public.crm_role_has_module(p_role,'employee-archive');
    when p_state_key in ('tasks','taskHistory') then
      return public.crm_role_has_module(p_role,'tasks')
        or public.crm_role_has_module(p_role,'quality')
        or public.crm_role_has_module(p_role,'reports')
        or public.crm_role_has_module(p_role,'control')
        or public.crm_role_has_module(p_role,'employees')
        or public.crm_role_has_module(p_role,'onboarding');
    when p_state_key in ('qualityHistory','coachingHistory','appointmentReviewHistory') then
      return public.crm_role_has_module(p_role,'quality') or public.crm_role_has_module(p_role,'tasks');
    when p_state_key = 'onboardingHistory' then
      return public.crm_role_has_module(p_role,'onboarding');
    when p_state_key = 'attendanceHistory' then
      return p_role <> 'responsable_formation'
        and (public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile'));
    when p_state_key = 'reports' then
      return public.crm_role_has_module(p_role,'reports');
    when p_state_key = 'meetings' then
      return public.crm_role_has_module(p_role,'reports') or public.crm_role_has_module(p_role,'synthesis');
    when p_state_key = 'docs' then
      return public.crm_role_has_module(p_role,'documents');
    when p_state_key = 'kpiRows' then
      return public.crm_role_has_module(p_role,'performance') or public.crm_role_has_module(p_role,'kpi');
    when p_state_key = 'controlRules' then
      return public.crm_role_has_module(p_role,'control');
    when p_state_key = 'synthesisActions' then
      return public.crm_role_has_module(p_role,'synthesis');
    when p_state_key = 'trainingThemes' then
      return public.crm_role_has_module(p_role,'synthesis') or public.crm_role_has_module(p_role,'quality');
    when p_state_key = 'trainingAgenda' then
      return public.crm_role_has_module(p_role,'formationAgenda') or public.crm_role_has_module(p_role,'synthesis');
    when p_state_key = 'trainingHistory' then
      return public.crm_role_has_module(p_role,'formationAgenda')
        or public.crm_role_has_module(p_role,'synthesis')
        or public.crm_role_has_module(p_role,'quality');
    when p_state_key in ('trainingObservationArchive','trainingObservationArchiveInitialized') then
      return public.crm_role_has_module(p_role,'formationAgenda')
        or public.crm_role_has_module(p_role,'synthesis')
        or public.crm_role_has_module(p_role,'quality');
    when p_state_key like 'local:cc_onboarding_steps_%' then
      return public.crm_role_has_module(p_role,'onboarding');
    when p_state_key like 'local:cc_attendance_%' then
      return p_role <> 'responsable_formation'
        and (public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile'));
    else return false;
  end case;
end;
$$;

create or replace function public.crm_role_can_write_state(p_role text, p_state_key text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  saved_permissions jsonb;
  label text;
begin
  if p_role is distinct from ((select auth.jwt()) -> 'app_metadata' ->> 'role') then return false; end if;
  if not exists (
    select 1 from public.crm_profiles self
    where self.id = (select auth.uid()) and self.is_active and self.role = p_role
  ) then return false; end if;
  if p_role = 'admin' then return true; end if;
  if p_role not in ('rh','chef_plateau','directeur_operationnel','imperator','responsable_formation') then return false; end if;

  case
    when p_state_key = 'synthesisActions' then return public.crm_role_has_module(p_role,'synthesis');
    when p_state_key = 'employees' then
      return p_role <> 'responsable_formation' and (
        public.crm_role_has_module(p_role,'employees')
        or public.crm_role_has_module(p_role,'profile')
        or public.crm_role_has_module(p_role,'onboarding')
      );
    when p_state_key in ('candidates','archivedCandidates') then return public.crm_role_has_module(p_role,'candidates');
    when p_state_key = 'archivedEmployees' then
      label := case
        when p_role = 'rh' then 'RH'
        when p_role = 'directeur_operationnel' then 'Directeur opérationnel'
        when p_role = 'imperator' then 'Imperator'
        when p_role = 'responsable_formation' then 'Responsable formation et qualité'
        else 'Chef de plateau'
      end;
      select payload into saved_permissions from public.crm_state where state_key = 'appPermissions';
      return p_role <> 'responsable_formation'
        and (public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile') or public.crm_role_has_module(p_role,'employee-archive'))
        and coalesce(saved_permissions->'deleteEmployeeRoles','["Administrateur"]'::jsonb) ? label;
    when p_state_key in ('tasks','taskHistory') then
      return public.crm_role_has_module(p_role,'tasks') or public.crm_role_has_module(p_role,'quality')
        or public.crm_role_has_module(p_role,'reports') or public.crm_role_has_module(p_role,'control')
        or public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'onboarding');
    when p_state_key in ('qualityHistory','coachingHistory') then return public.crm_role_has_module(p_role,'quality');
    when p_state_key = 'appointmentReviewHistory' then return p_role = 'chef_plateau' and (public.crm_role_has_module(p_role,'quality') or public.crm_role_has_module(p_role,'tasks'));
    when p_state_key = 'onboardingHistory' then return p_role <> 'responsable_formation' and public.crm_role_has_module(p_role,'onboarding');
    when p_state_key = 'attendanceHistory' then return p_role <> 'responsable_formation' and (public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile'));
    when p_state_key = 'reports' then return public.crm_role_has_module(p_role,'reports');
    when p_state_key = 'meetings' then return public.crm_role_has_module(p_role,'reports') or public.crm_role_has_module(p_role,'synthesis');
    when p_state_key = 'docs' then return p_role = 'rh' and public.crm_role_has_module(p_role,'documents');
    when p_state_key = 'kpiRows' then return p_role <> 'responsable_formation' and public.crm_role_has_module(p_role,'kpi');
    when p_state_key = 'controlRules' then return public.crm_role_has_module(p_role,'control');
    when p_state_key = 'trainingThemes' then return public.crm_role_has_module(p_role,'synthesis') or public.crm_role_has_module(p_role,'quality');
    when p_state_key = 'trainingAgenda' then
      return p_role in ('rh','chef_plateau','directeur_operationnel','imperator','responsable_formation')
        and (public.crm_role_has_module(p_role,'formationAgenda') or public.crm_role_has_module(p_role,'synthesis'));
    when p_state_key = 'trainingHistory' then
      return p_role in ('chef_plateau','responsable_formation')
        and (public.crm_role_has_module(p_role,'formationAgenda') or public.crm_role_has_module(p_role,'synthesis'));
    when p_state_key in ('trainingObservationArchive','trainingObservationArchiveInitialized') then
      return p_role in ('rh','chef_plateau','responsable_formation')
        and (public.crm_role_has_module(p_role,'formationAgenda') or public.crm_role_has_module(p_role,'synthesis') or public.crm_role_has_module(p_role,'quality'));
    when p_state_key like 'local:cc_onboarding_steps_%' then return p_role <> 'responsable_formation' and public.crm_role_has_module(p_role,'onboarding');
    when p_state_key like 'local:cc_attendance_%' then return p_role <> 'responsable_formation' and (public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile'));
    else return false;
  end case;
end;
$$;

revoke all on function public.crm_role_has_module(text,text) from public, anon;
revoke all on function public.crm_role_can_read_state(text,text) from public, anon;
revoke all on function public.crm_role_can_write_state(text,text) from public, anon;
grant execute on function public.crm_role_has_module(text,text) to authenticated;
grant execute on function public.crm_role_can_read_state(text,text) to authenticated;
grant execute on function public.crm_role_can_write_state(text,text) to authenticated;

drop policy if exists "crm_state_active_users_read" on public.crm_state;
create policy "crm_state_active_users_read" on public.crm_state
  for select to authenticated
  using (public.crm_role_can_read_state(
    ((select auth.jwt()) -> 'app_metadata' ->> 'role'), state_key
  ));

-- Default module grants follow Phase 1 duties; the existing detailed data and histories are untouched.
update public.crm_state
set payload = jsonb_set(
  coalesce(payload,'{}'::jsonb),
  '{moduleAccess}',
  coalesce(payload->'moduleAccess','{}'::jsonb) || jsonb_build_object(
    'rh', jsonb_build_array('candidates','contracts','formationAgenda'),
    'chef_plateau', jsonb_build_array('dashboard','employees','profile','onboarding','performance','quality','tasks','reports','synthesis','formationAgenda'),
    'directeur_operationnel', jsonb_build_array('dashboard','candidates','employees','employee-archive','profile','onboarding','performance','quality','tasks','reports','synthesis','formationAgenda'),
    'imperator', jsonb_build_array('dashboard','candidates','employees','employee-archive','profile','onboarding','performance','quality','tasks','reports','synthesis','formationAgenda'),
    'responsable_formation', jsonb_build_array('dashboard','employees','profile','onboarding','performance','quality','tasks','formationAgenda')
  ),
  true
)
where state_key = 'appPermissions';

-- Use the confirmed identities while keeping the existing account IDs and login names.
update public.crm_profiles
set display_name = 'Sahra', updated_at = now()
where username = 'sarah' and role = 'rh' and display_name = 'Sarah';

update public.crm_profiles
set display_name = 'Ghazi Chaouachi', updated_at = now()
where username = 'ghazi' and role = 'imperator' and display_name = 'Ghazi';

-- Files require an explicit Documents grant; do not imply it from the RH/contract role.

-- The employee row contains private contact and Brokerlink fields in the same JSON array.
-- Myriam receives only a projected view for team/quality work; raw-table SELECT and Realtime
-- remain blocked for her role. Other roles continue to use their existing authorized scope.
create or replace view public.crm_state_secure
with (security_barrier = true, security_invoker = false)
as
select
  s.state_key,
  case
    when s.state_key = 'employees'
      and ((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'responsable_formation'
    then coalesce((
      select jsonb_agg(employee - array[
        'email','phone','discord','whatsapp','notes',
        'brokerlinkEmail','brokerlinkId','brokerlinkAccountName',
        'brokerlinkLinkVerified','brokerlinkReferenceProvided'
      ]::text[])
      from jsonb_array_elements(
        case when jsonb_typeof(s.payload) = 'array' then s.payload else '[]'::jsonb end
      ) as team(employee)
    ), '[]'::jsonb)
    else s.payload
  end as payload,
  s.updated_at
from public.crm_state s
where public.crm_role_can_read_state(
    ((select auth.jwt()) -> 'app_metadata' ->> 'role'), s.state_key
  )
  or (
    s.state_key = 'employees'
    and ((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'responsable_formation'
    and public.crm_role_has_module('responsable_formation','employees')
  );

revoke all on public.crm_state_secure from public, anon;
grant select on public.crm_state_secure to authenticated;

drop policy if exists "crm_documents_read_active_users" on storage.objects;
drop policy if exists "crm_documents_read_admin_rh" on storage.objects;
drop policy if exists "crm_documents_delete_admin_rh" on storage.objects;
drop policy if exists "crm_documents_update_admin_rh" on storage.objects;
drop policy if exists "crm_documents_upload_admin_rh" on storage.objects;

create policy "crm_documents_read_authorized_roles" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'crm-documents'
    and (
      ((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin'
      or public.crm_role_has_module(((select auth.jwt()) -> 'app_metadata' ->> 'role'),'documents')
    )
    and exists (
      select 1 from public.crm_profiles self
      where self.id = (select auth.uid())
        and self.is_active
        and self.role = ((select auth.jwt()) -> 'app_metadata' ->> 'role')
    )
  );

create policy "crm_documents_delete_authorized_roles" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'crm-documents'
    and (
      ((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin'
      or (
        ((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'rh'
        and public.crm_role_has_module('rh','documents')
      )
    )
    and exists (
      select 1 from public.crm_profiles self
      where self.id = (select auth.uid())
        and self.is_active
        and self.role = ((select auth.jwt()) -> 'app_metadata' ->> 'role')
    )
  );

create policy "crm_documents_update_authorized_roles" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'crm-documents'
    and (
      ((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin'
      or (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'rh' and public.crm_role_has_module('rh','documents'))
    )
    and exists (select 1 from public.crm_profiles self where self.id=(select auth.uid()) and self.is_active and self.role=((select auth.jwt()) -> 'app_metadata' ->> 'role'))
  )
  with check (
    bucket_id = 'crm-documents'
    and (
      ((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin'
      or (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'rh' and public.crm_role_has_module('rh','documents'))
    )
    and exists (select 1 from public.crm_profiles self where self.id=(select auth.uid()) and self.is_active and self.role=((select auth.jwt()) -> 'app_metadata' ->> 'role'))
  );

create policy "crm_documents_upload_authorized_roles" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'crm-documents'
    and (
      ((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin'
      or (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'rh' and public.crm_role_has_module('rh','documents'))
    )
    and exists (select 1 from public.crm_profiles self where self.id=(select auth.uid()) and self.is_active and self.role=((select auth.jwt()) -> 'app_metadata' ->> 'role'))
  );
