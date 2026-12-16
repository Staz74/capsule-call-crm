-- Nullable for historical and non-operational profiles. No inferred backfill.
alter table public.crm_recruitment_campaigns
  add column if not exists occupation text
  check (occupation in ('teleprospection','conseiller'));
alter table public.crm_recruitment_candidates
  add column if not exists occupation text
  check (occupation in ('teleprospection','conseiller'));

-- The linked announcement is authoritative when its occupation is known.
create or replace function public.crm_recruitment_inherit_occupation()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare selected_occupation text;
begin
  if new.campaign_id is not null then
    select c.occupation into selected_occupation
      from public.crm_recruitment_campaigns c where c.id = new.campaign_id;
    if selected_occupation is not null then
      new.occupation := selected_occupation;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.crm_recruitment_inherit_occupation() from public;
drop trigger if exists crm_recruitment_candidate_occupation on public.crm_recruitment_candidates;
create trigger crm_recruitment_candidate_occupation
  before insert or update of campaign_id, occupation on public.crm_recruitment_candidates
  for each row execute function public.crm_recruitment_inherit_occupation();

-- Only explicit legacy appointment-setter titles qualify. Preserve array order,
-- existing occupations and every other field. Ambiguous profiles remain unset.
update public.crm_state s
set payload = (
  select jsonb_agg(
    case when nullif(item.value->>'occupation','') is null
      and lower(btrim(item.value->>'role')) in
        ('appointment setter lpp','appointment setter maladie','appointment setter 3p')
    then jsonb_set(item.value,'{occupation}','"teleprospection"'::jsonb,true)
    else item.value end order by item.ordinality)
  from jsonb_array_elements(s.payload) with ordinality as item(value,ordinality)
)
where s.state_key='employees' and jsonb_typeof(s.payload)='array'
  and exists (
    select 1 from jsonb_array_elements(
      case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end
    ) as item(value)
    where nullif(item.value->>'occupation','') is null
      and lower(btrim(item.value->>'role')) in
        ('appointment setter lpp','appointment setter maladie','appointment setter 3p')
  );

-- Read-only source-filtered KPI projection. Unknown sources are never internal.
create or replace function public.crm_brokerlink_internal_counselor_kpis(p_from date, p_to date)
returns table (
  row_type text,
  employee_id text,
  covered_from date,
  covered_to date,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  last_failure_code integer,
  unmapped_callers integer,
  unmapped_counselors integer,
  honored bigint,
  signed bigint,
  no_show bigint,
  reports bigint,
  pending bigint,
  cancelled bigint,
  unknown_status bigint,
  non_argumented bigint,
  reflection bigint,
  feedback_summary jsonb
)
language sql
stable
security invoker
set search_path = ''
as $function$
  with quality_refusals as materialized (
    select distinct nullif(btrim(review.value ->> 'brokerlinkAppointmentId'),'') as appointment_id
    from public.crm_state state
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(state.payload) = 'array' then state.payload else '[]'::jsonb end
    ) as review(value)
    where state.state_key = 'appointmentReviewHistory'
      and lower(coalesce(review.value ->> 'status','')) in ('invalid','refused','rejected')
      and nullif(btrim(review.value ->> 'brokerlinkAppointmentId'),'') is not null
  ),
  period_rows as materialized (
    select a.*, (q.appointment_id is not null) as quality_refused
    from public.crm_brokerlink_appointments a
    left join quality_refusals q on q.appointment_id = a.brokerlink_appointment_id
    where a.campaign = 'LPP' and a.feedback_details ->> 'source' = 'interne' and p_from is not null and p_to is not null and p_to >= p_from
      and a.appointment_date between p_from and p_to
  ),
  period_unmapped as (
    select
      (count(*) filter (where not r.quality_refused and r.caller_employee_id is null))::integer as unmapped_callers,
      (count(*) filter (where not r.quality_refused and r.counselor_employee_id is null))::integer as unmapped_counselors
    from period_rows r
  ),
  sync_row as (
    select s.* from public.crm_brokerlink_appointment_sync s where s.scope = 'LPP'
  ),
  caller_rows as (
    select
      'caller'::text as row_type,
      r.caller_employee_id as employee_id,
      null::date as covered_from,
      null::date as covered_to,
      null::timestamptz as last_success_at,
      null::timestamptz as last_failure_at,
      null::integer as last_failure_code,
      null::integer as unmapped_callers,
      null::integer as unmapped_counselors,
      count(*) filter (where not r.quality_refused and r.status_value in ('effectue_signe','effectue_non_signe','non_argumente','effectue_delai')) as honored,
      count(*) filter (where not r.quality_refused and r.status_value = 'effectue_signe') as signed,
      count(*) filter (where not r.quality_refused and r.status_value = 'lapin') as no_show,
      count(*) filter (where not r.quality_refused and r.status_value = 'deplace') as reports,
      count(*) filter (where not r.quality_refused and r.status_value = 'pending') as pending,
      count(*) filter (where not r.quality_refused and r.status_value = 'annule') as cancelled,
      count(*) filter (where not r.quality_refused and (r.status_value is null or r.status_value not in ('effectue_signe','effectue_non_signe','non_argumente','effectue_delai','lapin','deplace','pending','annule'))) as unknown_status,
      count(*) filter (where not r.quality_refused and r.status_value = 'non_argumente') as non_argumented,
      count(*) filter (where not r.quality_refused and r.status_value = 'effectue_delai') as reflection,
      jsonb_build_object(
        'qualityRefusalsExcluded', count(*) filter (where r.quality_refused),
        'nonArgumentation', coalesce((
          select jsonb_object_agg(x.feedback_argumentation_reason, x.reason_count)
          from (
            select r2.feedback_argumentation_reason, count(*) as reason_count
            from period_rows r2
            where r2.caller_employee_id = r.caller_employee_id
              and not r2.quality_refused
              and r2.feedback_argumentation_reason is not null
            group by r2.feedback_argumentation_reason
          ) x
        ), '{}'::jsonb),
        'nonSignature', coalesce((
          select jsonb_object_agg(y.feedback_non_signature_reason, y.reason_count)
          from (
            select r3.feedback_non_signature_reason, count(*) as reason_count
            from period_rows r3
            where r3.caller_employee_id = r.caller_employee_id
              and not r3.quality_refused
              and r3.feedback_non_signature_reason is not null
            group by r3.feedback_non_signature_reason
          ) y
        ), '{}'::jsonb)
      ) as feedback_summary
    from period_rows r
    where r.caller_employee_id is not null
    group by r.caller_employee_id
  ),
  counselor_rows as (
    select
      'counselor'::text as row_type,
      r.counselor_employee_id as employee_id,
      null::date as covered_from,
      null::date as covered_to,
      null::timestamptz as last_success_at,
      null::timestamptz as last_failure_at,
      null::integer as last_failure_code,
      null::integer as unmapped_callers,
      null::integer as unmapped_counselors,
      count(*) filter (where not r.quality_refused and r.status_value in ('effectue_signe','effectue_non_signe','non_argumente','effectue_delai')) as honored,
      count(*) filter (where not r.quality_refused and r.status_value = 'effectue_signe') as signed,
      count(*) filter (where not r.quality_refused and r.status_value = 'lapin') as no_show,
      count(*) filter (where not r.quality_refused and r.status_value = 'deplace') as reports,
      count(*) filter (where not r.quality_refused and r.status_value = 'pending') as pending,
      count(*) filter (where not r.quality_refused and r.status_value = 'annule') as cancelled,
      count(*) filter (where not r.quality_refused and (r.status_value is null or r.status_value not in ('effectue_signe','effectue_non_signe','non_argumente','effectue_delai','lapin','deplace','pending','annule'))) as unknown_status,
      count(*) filter (where not r.quality_refused and r.status_value = 'non_argumente') as non_argumented,
      count(*) filter (where not r.quality_refused and r.status_value = 'effectue_delai') as reflection,
      jsonb_build_object(
        'qualityRefusalsExcluded', count(*) filter (where r.quality_refused),
        'incompleteFeedback', count(*) filter (where not r.quality_refused
          and r.status_value in ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente')
          and (r.feedback_contact is null or (r.feedback_contact='oui' and r.feedback_argumentation is null))),
        'eligibleArgumented', count(*) filter (where not r.quality_refused and r.status_value in ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente')
          and r.feedback_contact='oui' and r.feedback_argumentation='oui'
          and coalesce(r.feedback_non_signature_reason,'') <> 'impossible'
          and coalesce(r.feedback_details->>'motif','') <> 'hors_cible'
          and coalesce(r.feedback_details->>'impossible_precision','') <> 'ai'),
        'eligibleSigned', count(*) filter (where not r.quality_refused and r.status_value='effectue_signe'
          and r.feedback_contact='oui' and r.feedback_argumentation='oui'
          and coalesce(r.feedback_non_signature_reason,'') <> 'impossible'
          and coalesce(r.feedback_details->>'motif','') <> 'hors_cible'
          and coalesce(r.feedback_details->>'impossible_precision','') <> 'ai'),
        'nonArgumentation','{}'::jsonb,'nonSignature','{}'::jsonb
      ) as feedback_summary
    from period_rows r
    where r.counselor_employee_id is not null
    group by r.counselor_employee_id
  )
  select
    'sync', null, s.covered_from, s.covered_to, s.last_success_at,
    s.last_failure_at, s.last_failure_code,
    u.unmapped_callers, u.unmapped_counselors,
    0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,
    jsonb_build_object('internalTreated', (select count(*) from period_rows r
      where not r.quality_refused and r.status_value in ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente','lapin')),
      'unknownSource', (select count(*) from public.crm_brokerlink_appointments a
      where a.campaign='LPP' and a.appointment_date between p_from and p_to
      and a.status_value in ('effectue_signe','effectue_non_signe','effectue_delai','non_argumente','lapin')
      and coalesce(a.feedback_details->>'source','') not in ('interne','partenaire')))
  from sync_row s cross join period_unmapped u
  union all select * from caller_rows
  union all select * from counselor_rows;
$function$;

revoke all on function public.crm_brokerlink_internal_counselor_kpis(date,date) from public, anon;
grant execute on function public.crm_brokerlink_internal_counselor_kpis(date,date) to authenticated;

