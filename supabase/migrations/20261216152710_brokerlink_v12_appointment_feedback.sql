-- Brokerlink v1.2 structured feedback. Existing rows retain unknown coverage.
-- Do not infer a product from an unrecognized campaign.
alter table public.crm_brokerlink_appointments
  drop constraint if exists crm_brokerlink_appointments_campaign_check,
  alter column campaign drop not null,
  add column if not exists counselor_name text,
  add column if not exists booked_at timestamptz,
  add column if not exists feedback_received boolean,
  add column if not exists feedback_details jsonb;

alter table public.crm_brokerlink_appointments
  add constraint crm_brokerlink_appointments_feedback_object
  check (feedback_details is null or jsonb_typeof(feedback_details) = 'object');

alter table public.crm_brokerlink_appointment_sync
  add column if not exists v12_from date,
  add column if not exists v12_to date,
  add column if not exists v12_last_success_at timestamptz,
  add column if not exists v12_last_failure_at timestamptz;

-- Preserve legacy LPP access for task roles. New campaigns require quality or
-- performance access in addition to the existing read policy.
create policy crm_brokerlink_appointments_other_campaigns
on public.crm_brokerlink_appointments as restrictive for select to authenticated
using (campaign = 'LPP' or exists (
  select 1 from public.crm_profiles p
  where p.id=(select auth.uid()) and p.is_active
    and p.role=((select auth.jwt()) -> 'app_metadata' ->> 'role')
    and (p.role='admin' or public.crm_role_has_module(p.role,'performance')
      or public.crm_role_has_module(p.role,'quality'))
));

-- Match the existing KPI exclusion of quality refusals without exposing reviews.
create or replace function public.crm_brokerlink_appointment_quality_exclusions(p_from date,p_to date,p_date_type text)
returns jsonb language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(distinct a.brokerlink_appointment_id),'[]'::jsonb)
  from public.crm_brokerlink_appointments a
  join (
    select distinct nullif(btrim(r.value->>'brokerlinkAppointmentId'),'') as id
    from public.crm_state s cross join lateral jsonb_array_elements(
      case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) r(value)
    where s.state_key='appointmentReviewHistory'
      and lower(coalesce(r.value->>'status','')) in ('invalid','refused','rejected')
  ) q on q.id=a.brokerlink_appointment_id
  where p_from is not null and p_to>=p_from and p_to-p_from<=91
    and ((p_date_type='rdv' and a.appointment_date between p_from and p_to)
      or (p_date_type='prise' and a.booked_date between p_from and p_to));
$$;
revoke all on function public.crm_brokerlink_appointment_quality_exclusions(date,date,text) from public,anon;
grant execute on function public.crm_brokerlink_appointment_quality_exclusions(date,date,text) to authenticated;
-- Existing LPP KPI RPC is replaced below with an explicit LPP filter.

create or replace function public.crm_brokerlink_appointment_kpis(p_from date, p_to date)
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
    where a.campaign = 'LPP' and p_from is not null and p_to is not null and p_to >= p_from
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
      jsonb_build_object('qualityRefusalsExcluded', count(*) filter (where r.quality_refused),'nonArgumentation','{}'::jsonb,'nonSignature','{}'::jsonb) as feedback_summary
    from period_rows r
    where r.counselor_employee_id is not null
    group by r.counselor_employee_id
  )
  select
    'sync', null, s.covered_from, s.covered_to, s.last_success_at,
    s.last_failure_at, s.last_failure_code,
    u.unmapped_callers, u.unmapped_counselors,
    0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,'{}'::jsonb
  from sync_row s cross join period_unmapped u
  union all select * from caller_rows
  union all select * from counselor_rows;
$function$;

revoke all on function public.crm_brokerlink_appointment_kpis(date,date) from public, anon;
grant execute on function public.crm_brokerlink_appointment_kpis(date,date) to authenticated;

-- Track only a contiguous interval. Disjoint backfills must not turn the gap
-- between two successful imports into a supposedly covered period.
create or replace function public.crm_brokerlink_appointment_v12_mark(p_from date, p_to date)
returns void language plpgsql security definer set search_path = '' as $function$
begin
  if p_from is null or p_to is null or p_to < p_from or p_to-p_from > 91 then
    raise exception 'Invalid appointment interval';
  end if;
  update public.crm_brokerlink_appointment_sync set
    v12_from = case
      when v12_from is null then p_from
      when p_from <= v12_to + 1 and p_to >= v12_from - 1 then least(v12_from,p_from)
      when p_to > v12_to then p_from else v12_from end,
    v12_to = case
      when v12_to is null then p_to
      when p_from <= v12_to + 1 and p_to >= v12_from - 1 then greatest(v12_to,p_to)
      when p_to > v12_to then p_to else v12_to end,
    v12_last_success_at = now(), v12_last_failure_at = null
  where scope = 'LPP';
  if not found then raise exception 'Appointment sync metadata missing'; end if;
end;
$function$;
revoke all on function public.crm_brokerlink_appointment_v12_mark(date,date) from public,anon,authenticated;
grant execute on function public.crm_brokerlink_appointment_v12_mark(date,date) to service_role;

-- Revisit one historical booking window per day through the existing sync.
-- The regular jobs continue to refresh the last 30 days. Older changes cannot
-- be discovered immediately because Brokerlink exposes no updated_at filter.
do $schedule$
declare previous_job bigint;
begin
  if not exists (select 1 from vault.secrets where name='capsule_brokerlink_cron_token')
    or not exists (select 1 from vault.secrets where name='capsule_brokerlink_project_url')
    or not exists (select 1 from vault.secrets where name='capsule_brokerlink_publishable_key') then
    raise exception 'Brokerlink cron credentials are not configured';
  end if;
  select jobid into previous_job from cron.job where jobname='capsule-brokerlink-appointments-history' limit 1;
  if previous_job is not null then perform cron.unschedule(previous_job); end if;
  perform cron.schedule('capsule-brokerlink-appointments-history','15 3 * * *', $job$
    with bounds as (
      select (now() at time zone 'Europe/Zurich')::date - 30 as last_day
    ), windows as (
      select last_day, greatest(1, ((last_day - date '2026-03-02') / 92) + 1) as n from bounds
    ), chosen as (
      select last_day, date '2026-03-02' + (((last_day - date '2026-03-02') % n + n) % n)*92 as first_day from windows
    )
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name='capsule_brokerlink_project_url') || '/functions/v1/brokerlink-sync',
      headers := jsonb_build_object('Content-Type','application/json',
        'apikey',(select decrypted_secret from vault.decrypted_secrets where name='capsule_brokerlink_publishable_key'),
        'x-brokerlink-sync-secret',(select decrypted_secret from vault.decrypted_secrets where name='capsule_brokerlink_cron_token')),
      body := jsonb_build_object('scope','appointments','from',first_day,'to',least(first_day+91,last_day))
    ) from chosen where last_day >= date '2026-03-02';
  $job$);
end;
$schedule$;
