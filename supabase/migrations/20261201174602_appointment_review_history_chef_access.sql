create or replace function public.crm_role_can_write_state(p_role text, p_state_key text)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare saved_permissions jsonb; label text;
begin
  if p_role='admin' then return true; end if;
  if p_role not in ('rh','chef_plateau','directeur_operationnel','imperator') then return false; end if;
  case
    when p_state_key='synthesisActions' then return public.crm_role_has_module(p_role,'synthesis');
    when p_state_key='employees' then return public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile') or public.crm_role_has_module(p_role,'onboarding') or public.crm_role_has_module(p_role,'candidates');
    when p_state_key in ('candidates','archivedCandidates') then return public.crm_role_has_module(p_role,'candidates');
    when p_state_key='archivedEmployees' then
      label:=case when p_role='rh' then 'RH' when p_role='directeur_operationnel' then 'Directeur opérationnel' when p_role='imperator' then 'Imperator' else 'Chef de plateau' end;
      select payload into saved_permissions from public.crm_state where state_key='appPermissions';
      return (public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile') or public.crm_role_has_module(p_role,'employee-archive')) and coalesce(saved_permissions->'deleteEmployeeRoles','["Administrateur"]'::jsonb) ? label;
    when p_state_key in ('tasks','taskHistory') then return public.crm_role_has_module(p_role,'tasks') or public.crm_role_has_module(p_role,'quality') or public.crm_role_has_module(p_role,'reports') or public.crm_role_has_module(p_role,'control') or public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'onboarding');
    when p_state_key='appointmentReviewHistory' then
      return p_role='chef_plateau' and
        (public.crm_role_has_module(p_role,'quality') or public.crm_role_has_module(p_role,'tasks'));
    when p_state_key in ('qualityHistory','coachingHistory') then return public.crm_role_has_module(p_role,'quality');
    when p_state_key='onboardingHistory' then return public.crm_role_has_module(p_role,'onboarding');
    when p_state_key='attendanceHistory' then return public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile');
    when p_state_key='reports' then return public.crm_role_has_module(p_role,'reports');
    when p_state_key='meetings' then return public.crm_role_has_module(p_role,'reports') or public.crm_role_has_module(p_role,'synthesis');
    when p_state_key='docs' then return public.crm_role_has_module(p_role,'documents');
    when p_state_key='kpiRows' then return public.crm_role_has_module(p_role,'kpi');
    when p_state_key='controlRules' then return public.crm_role_has_module(p_role,'control');
    when p_state_key='trainingThemes' then return public.crm_role_has_module(p_role,'synthesis');
    when p_state_key='trainingAgenda' then
      return p_role in ('rh','chef_plateau') and
        (public.crm_role_has_module(p_role,'formationAgenda') or public.crm_role_has_module(p_role,'synthesis'));
    when p_state_key='trainingHistory' then
      return p_role='chef_plateau' and
        (public.crm_role_has_module(p_role,'formationAgenda') or public.crm_role_has_module(p_role,'synthesis'));
    when p_state_key in ('trainingObservationArchive','trainingObservationArchiveInitialized') then
      return p_role in ('rh','chef_plateau') and
        (public.crm_role_has_module(p_role,'formationAgenda') or public.crm_role_has_module(p_role,'synthesis'));
    when p_state_key like 'local:cc_onboarding_steps_%' then return public.crm_role_has_module(p_role,'onboarding');
    when p_state_key like 'local:cc_attendance_%' then return public.crm_role_has_module(p_role,'employees') or public.crm_role_has_module(p_role,'profile');
    else return false;
  end case;
end;
$function$;
