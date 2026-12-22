-- Confirmation d'arrivée : une seule transaction pour les trois états existants.
-- Contrat partagé par l’interface et la transition, sans élargir les droits.
create or replace function public.crm_candidate_arrival_allowed()
returns boolean language sql stable security definer set search_path='' as $guard$
 select coalesce(public.crm_role_can_write_state((select auth.jwt())->'app_metadata'->>'role','candidates')
   and public.crm_role_can_write_state((select auth.jwt())->'app_metadata'->>'role','employees')
   and public.crm_role_can_write_state((select auth.jwt())->'app_metadata'->>'role','onboardingHistory')
   and public.crm_role_can_read_state((select auth.jwt())->'app_metadata'->>'role','archivedCandidates')
   and exists(select 1 from public.crm_state_secure where state_key='candidates'),false)
$guard$;
revoke all on function public.crm_candidate_arrival_allowed() from public,anon;
grant execute on function public.crm_candidate_arrival_allowed() to authenticated;

create or replace function public.crm_candidate_confirm_arrival(p_id text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  role_name text := (select auth.jwt())->'app_metadata'->>'role';
  candidates jsonb; archived_candidates jsonb; employees jsonb; archived_employees jsonb;
  history jsonb; candidate jsonb; employee jsonb; next_id bigint; employee_id text;
  candidate_name text; selected_role text; today date := (now() at time zone 'Europe/Zurich')::date;
  result jsonb;
begin
  if p_id is null or p_id='' or not public.crm_candidate_arrival_allowed()
  then raise exception 'Transition non autorisée' using errcode='42501'; end if;
  -- Même ordre que les transitions d'archives et de transmission.
  perform 1 from public.crm_state where state_key in
    ('archivedEmployees','employees','archivedCandidates','candidates','onboardingHistory')
    order by state_key for update;
  select payload into archived_employees from public.crm_state where state_key='archivedEmployees';
  select payload into employees from public.crm_state where state_key='employees';
  select payload into archived_candidates from public.crm_state where state_key='archivedCandidates';
  select payload into candidates from public.crm_state where state_key='candidates';
  select payload into history from public.crm_state where state_key='onboardingHistory';
  if jsonb_typeof(archived_employees) is distinct from 'array' or jsonb_typeof(employees) is distinct from 'array'
    or jsonb_typeof(archived_candidates) is distinct from 'array' or jsonb_typeof(candidates) is distinct from 'array'
    or jsonb_typeof(history) is distinct from 'object'
  then raise exception 'État du parcours indisponible' using errcode='PT409'; end if;
  if (select count(*) from jsonb_array_elements(candidates) x where x->>'id'=p_id)<>1 or
    exists(select 1 from jsonb_array_elements(archived_candidates) x where x->>'id'=p_id)
  then raise exception 'Candidat absent ou archivé' using errcode='PT409'; end if;
  select x into candidate from jsonb_array_elements(candidates) x where x->>'id'=p_id;
  if coalesce(candidate->>'occupation','') not in ('teleprospection','conseiller') then
    raise exception 'Métier à vérifier' using errcode='PT409'; end if;
  if exists(select 1 from jsonb_array_elements(archived_employees) x where x->>'sourceCandidateId'=p_id
    or (nullif(candidate->>'convertedEmployeeId','') is not null and x->>'id'=candidate->>'convertedEmployeeId'))
  then raise exception 'Collaborateur archivé : vérification requise' using errcode='PT409'; end if;
  if (select count(*) from jsonb_array_elements(employees) x where x->>'sourceCandidateId'=p_id)>1 then
    raise exception 'Lien collaborateur en conflit' using errcode='PT409'; end if;
  select x into employee from jsonb_array_elements(employees) x where x->>'sourceCandidateId'=p_id;
  if employee is not null then
    employee_id:=employee->>'id';
    if employee_id is null or exists(select 1 from jsonb_array_elements(archived_employees) x where x->>'id'=employee_id)
      or (nullif(employee->>'occupation','') is not null and employee->>'occupation'<>candidate->>'occupation')
    then raise exception 'Lien collaborateur en conflit' using errcode='PT409'; end if;
  end if;
  if candidate->>'status'='Arrivé' and employee is not null and candidate->>'convertedEmployeeId'=employee_id then
    null; -- Rejeu sans nouvelle fiche.
  else
    if coalesce(candidate->>'status','') not in ('En attente','Reporté') or
      (nullif(candidate->>'convertedEmployeeId','') is not null and candidate->>'convertedEmployeeId' is distinct from employee_id)
    then raise exception 'Arrivée à vérifier' using errcode='PT409'; end if;
    candidate_name:=btrim(coalesce(nullif(candidate->>'name',''),concat_ws(' ',candidate->>'firstName',candidate->>'lastName')));
    if candidate_name='' then raise exception 'Nom incomplet' using errcode='PT409'; end if;
    if employee is null then
      select greatest(floor(extract(epoch from clock_timestamp())*1000)::bigint,
        coalesce(max(case when x->>'id' ~ '^[0-9]{1,15}$' then (x->>'id')::bigint end),0)+1)
        into next_id from jsonb_array_elements(employees||archived_employees) x;
      if next_id>=9007199254740991 then raise exception 'Identifiant indisponible' using errcode='PT409'; end if;
      employee_id:=next_id::text;
      selected_role:=case when candidate->>'occupation'='conseiller' then 'Conseiller LPP'
        when candidate->>'role' in ('Appointment setter LPP','Chef de plateau','Appointment setter maladie','Appointment setter 3P')
        then candidate->>'role' else 'Appointment setter LPP' end;
      employee:=jsonb_build_object('id',next_id,'name',candidate_name,'email',coalesce(candidate->>'email',''),
        'phone',coalesce(candidate->>'phone',''),'whatsapp',coalesce(candidate->>'whatsapp',''),
        'discordJoined',coalesce(nullif(candidate->>'discordJoined',''),'Non'),'occupation',candidate->>'occupation',
        'role',selected_role,'status','En onboarding','date',today,'plannedStart',coalesce(candidate->>'plannedDate',''),
        'actualStart',today,'progress',0,'step','Onboarding Brokerlink',
        'manager',coalesce(nullif(candidate->>'manager',''),'À attribuer'),'initials',
        upper(left(split_part(candidate_name,' ',1),1)||left(nullif(split_part(candidate_name,' ',2),''),1)),
        'color','#40383A','notes',coalesce(candidate->>'notes',''),'sourceCandidateId',p_id);
      employees:=jsonb_build_array(employee)||employees;
    end if;
    candidate:=candidate||jsonb_build_object('status','Arrivé','convertedEmployeeId',employee->'id',
      'convertedAt',coalesce(candidate->>'convertedAt',now()::text));
    select jsonb_agg(case when x->>'id'=p_id then candidate else x end order by n)
      into candidates from jsonb_array_elements(candidates) with ordinality a(x,n);
    if not history ? employee_id then
      history:=history||jsonb_build_object(employee_id,jsonb_build_array(jsonb_build_array(today,'Arrivée confirmée',
        'Présence confirmée ; fiche collaborateur créée automatiquement.')));
    end if;
    update public.crm_state set payload=case state_key when 'employees' then employees
      when 'candidates' then candidates else history end,updated_at=now(),updated_by=(select auth.uid())
      where state_key in ('employees','candidates','onboardingHistory');
  end if;
  select jsonb_object_agg(state_key,payload) into result from public.crm_state_secure
    where state_key in ('employees','candidates','onboardingHistory');
  if result is null or not result ?& array['employees','candidates','onboardingHistory'] then
    raise exception 'Réponse de synchronisation indisponible' using errcode='42501'; end if;
  return result;
end $$;
revoke all on function public.crm_candidate_confirm_arrival(text) from public,anon;
grant execute on function public.crm_candidate_confirm_arrival(text) to authenticated;
