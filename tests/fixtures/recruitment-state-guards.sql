CREATE OR REPLACE FUNCTION public.crm_role_can_read_state(p_role text, p_state_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      -- HR contracts and Formation use crm_state_secure projections, never this raw JSON row.
      if p_role in ('rh','responsable_formation') then return false; end if;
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
$function$
;
CREATE OR REPLACE FUNCTION public.crm_role_can_write_state(p_role text, p_state_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$
;
create view public.crm_state_secure as  SELECT state_key,
        CASE
            WHEN state_key = 'employees'::text AND ((((( SELECT auth.jwt() AS jwt)) -> 'app_metadata'::text) ->> 'role'::text) = ANY (ARRAY['rh'::text, 'responsable_formation'::text])) THEN COALESCE(( SELECT jsonb_agg(team.employee - ARRAY['email'::text, 'phone'::text, 'discord'::text, 'whatsapp'::text, 'notes'::text, 'brokerlinkEmail'::text, 'brokerlinkId'::text, 'brokerlinkAccountName'::text, 'brokerlinkLinkVerified'::text, 'brokerlinkReferenceProvided'::text]) AS jsonb_agg
               FROM jsonb_array_elements(
                    CASE
                        WHEN jsonb_typeof(s.payload) = 'array'::text THEN s.payload
                        ELSE '[]'::jsonb
                    END) team(employee)), '[]'::jsonb)
            WHEN state_key = 'controlRules'::text AND (((( SELECT auth.jwt() AS jwt)) -> 'app_metadata'::text) ->> 'role'::text) = 'rh'::text AND crm_role_has_module('rh'::text, 'contracts'::text) THEN jsonb_build_object('salary', payload -> 'salary'::text)
            ELSE payload
        END AS payload,
    updated_at
   FROM crm_state s
  WHERE (crm_role_can_read_state(((( SELECT auth.jwt() AS jwt)) -> 'app_metadata'::text) ->> 'role'::text, state_key) OR state_key = 'employees'::text AND ((((( SELECT auth.jwt() AS jwt)) -> 'app_metadata'::text) ->> 'role'::text) = 'responsable_formation'::text AND crm_role_has_module('responsable_formation'::text, 'employees'::text) OR (((( SELECT auth.jwt() AS jwt)) -> 'app_metadata'::text) ->> 'role'::text) = 'rh'::text AND crm_role_has_module('rh'::text, 'contracts'::text)) OR state_key = 'controlRules'::text AND (((( SELECT auth.jwt() AS jwt)) -> 'app_metadata'::text) ->> 'role'::text) = 'rh'::text AND crm_role_has_module('rh'::text, 'contracts'::text)) AND NOT ((((( SELECT auth.jwt() AS jwt)) -> 'app_metadata'::text) ->> 'role'::text) = 'rh'::text AND (state_key = ANY (ARRAY['tasks'::text, 'taskHistory'::text, 'qualityHistory'::text, 'coachingHistory'::text, 'appointmentReviewHistory'::text, 'kpiRows'::text])));;
grant select on public.crm_state_secure to authenticated;

