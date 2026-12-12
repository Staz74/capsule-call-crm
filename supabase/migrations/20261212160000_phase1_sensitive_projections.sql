-- Keep employee PII and non-contract control rules out of the RH's client-visible payload.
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
$$;

create or replace view public.crm_state_secure
with (security_barrier = true, security_invoker = false)
as
select
  s.state_key,
  case
    when s.state_key = 'employees'
      and ((select auth.jwt()) -> 'app_metadata' ->> 'role') in ('rh','responsable_formation')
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
    when s.state_key = 'controlRules'
      and ((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'rh'
      and public.crm_role_has_module('rh','contracts')
    then jsonb_build_object('salary', s.payload->'salary')
    else s.payload
  end as payload,
  s.updated_at
from public.crm_state s
where public.crm_role_can_read_state(
    ((select auth.jwt()) -> 'app_metadata' ->> 'role'), s.state_key
  )
  or (
    s.state_key = 'employees'
    and (
      (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'responsable_formation'
        and public.crm_role_has_module('responsable_formation','employees'))
      or (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'rh'
        and public.crm_role_has_module('rh','contracts'))
    )
  )
  or (
    s.state_key = 'controlRules'
    and ((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'rh'
    and public.crm_role_has_module('rh','contracts')
  );
