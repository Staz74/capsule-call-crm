CREATE OR REPLACE FUNCTION public.crm_recruitment_can_manage()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists(select 1 from public.crm_profiles p
    where p.id=(select auth.uid()) and p.is_active
      and p.role=((select auth.jwt())->'app_metadata'->>'role')
      and p.role in ('admin','rh','imperator')
      and public.crm_role_has_module(p.role,'recruitment'))
$function$
;
CREATE OR REPLACE FUNCTION public.crm_recruitment_can_manage_calendar()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.crm_profiles p
    where p.id = (select auth.uid()) and p.is_active
      and p.role = ((select auth.jwt())->'app_metadata'->>'role')
      and p.role in ('admin','rh')
      and public.crm_role_has_module(p.role, 'recruitment')
  )
$function$
;
CREATE OR REPLACE FUNCTION public.crm_role_has_module(p_role text, p_module text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare saved_permissions jsonb; configured_modules jsonb; defaults jsonb;
begin
  if p_role is distinct from ((select auth.jwt())->'app_metadata'->>'role') then return false; end if;
  if not exists(select 1 from public.crm_profiles self where self.id=(select auth.uid()) and self.is_active and self.role=p_role) then return false; end if;
  if p_role='admin' then return true; end if;
  if p_role not in ('rh','chef_plateau','directeur_operationnel','imperator','responsable_formation') then return false; end if;
  select payload into saved_permissions from public.crm_state where state_key='appPermissions';
  configured_modules:=saved_permissions #> array['moduleAccess',p_role];
  if jsonb_typeof(configured_modules)='array' then return configured_modules @> jsonb_build_array(p_module); end if;
  if p_role='rh' then defaults:=jsonb_build_array('candidates','contracts','formationAgenda','tasks','quests','recruitment');
  elsif p_role='chef_plateau' then defaults:=jsonb_build_array('dashboard','candidates','employees','profile','onboarding','performance','quality','tasks','reports','synthesis','formationAgenda','quests');
  elsif p_role in ('directeur_operationnel','imperator') then defaults:=jsonb_build_array('dashboard','candidates','employees','employee-archive','profile','onboarding','performance','quality','tasks','reports','synthesis','formationAgenda','quests','recruitment');
  else defaults:=jsonb_build_array('dashboard','employees','profile','onboarding','performance','quality','tasks','formationAgenda','quests'); end if;
  return defaults @> jsonb_build_array(p_module);
end $function$
;
