-- Store only the LPP appointment facts needed for verified KPIs.
-- Customer identity, phone, client email and free-text comments are intentionally omitted.
create table if not exists public.crm_brokerlink_appointments (
  brokerlink_appointment_id text primary key,
  campaign text not null check (campaign = 'LPP'),
  appointment_type text,
  caller_employee_id text,
  counselor_employee_id text,
  booked_date date,
  appointment_date date not null,
  appointment_time text,
  status_value text,
  status_label text,
  feedback_contact text,
  feedback_argumentation text,
  feedback_argumentation_reason text,
  feedback_result text,
  feedback_non_signature_reason text,
  feedback_submitted_at timestamptz,
  record_hash text not null,
  synced_at timestamptz not null default now(),
  constraint crm_brokerlink_appointments_id_length check (length(brokerlink_appointment_id) between 1 and 120),
  constraint crm_brokerlink_appointments_hash_length check (length(record_hash) = 64)
);

create index if not exists crm_brokerlink_appointments_date_idx
  on public.crm_brokerlink_appointments (appointment_date);
create index if not exists crm_brokerlink_appointments_caller_date_idx
  on public.crm_brokerlink_appointments (caller_employee_id, appointment_date);
create index if not exists crm_brokerlink_appointments_counselor_date_idx
  on public.crm_brokerlink_appointments (counselor_employee_id, appointment_date);

create table if not exists public.crm_brokerlink_appointment_sync (
  scope text primary key check (scope = 'LPP'),
  covered_from date not null,
  covered_to date not null,
  last_success_at timestamptz not null,
  last_attempt_at timestamptz not null default now(),
  last_failure_at timestamptz,
  last_failure_code integer,
  appointment_count integer not null check (appointment_count >= 0),
  mapped_callers integer not null check (mapped_callers >= 0),
  unmapped_callers integer not null check (unmapped_callers >= 0),
  mapped_counselors integer not null check (mapped_counselors >= 0),
  unmapped_counselors integer not null check (unmapped_counselors >= 0)
);

alter table public.crm_brokerlink_appointments enable row level security;
alter table public.crm_brokerlink_appointment_sync enable row level security;

revoke all on public.crm_brokerlink_appointments from public, anon, authenticated;
revoke all on public.crm_brokerlink_appointment_sync from public, anon, authenticated;
grant select on public.crm_brokerlink_appointments to authenticated;
grant select on public.crm_brokerlink_appointment_sync to authenticated;
grant all on public.crm_brokerlink_appointments to service_role;
grant all on public.crm_brokerlink_appointment_sync to service_role;

drop policy if exists crm_brokerlink_appointments_read_authorized on public.crm_brokerlink_appointments;
create policy crm_brokerlink_appointments_read_authorized
on public.crm_brokerlink_appointments
for select
to authenticated
using (
  exists (
    select 1
    from public.crm_profiles self
    where self.id = (select auth.uid())
      and self.is_active
      and self.role = ((select auth.jwt()) -> 'app_metadata' ->> 'role')
      and (
        self.role = 'admin'
        or public.crm_role_has_module(self.role, 'performance')
        or public.crm_role_has_module(self.role, 'quality')
        or public.crm_role_has_module(self.role, 'tasks')
      )
  )
);

drop policy if exists crm_brokerlink_appointment_sync_read_authorized on public.crm_brokerlink_appointment_sync;
create policy crm_brokerlink_appointment_sync_read_authorized
on public.crm_brokerlink_appointment_sync
for select
to authenticated
using (
  exists (
    select 1
    from public.crm_profiles self
    where self.id = (select auth.uid())
      and self.is_active
      and self.role = ((select auth.jwt()) -> 'app_metadata' ->> 'role')
      and (
        self.role = 'admin'
        or public.crm_role_has_module(self.role, 'performance')
        or public.crm_role_has_module(self.role, 'quality')
        or public.crm_role_has_module(self.role, 'tasks')
      )
  )
);


-- Return compact, role-filtered aggregates instead of downloading all appointment rows to the browser.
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
  with period_rows as materialized (
    select a.*
    from public.crm_brokerlink_appointments a
    where p_from is not null and p_to is not null and p_to >= p_from
      and a.appointment_date between p_from and p_to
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
      count(*) filter (where r.status_value in ('effectue_signe','effectue_non_signe','non_argumente','effectue_delai')) as honored,
      count(*) filter (where r.status_value = 'effectue_signe') as signed,
      count(*) filter (where r.status_value = 'lapin') as no_show,
      count(*) filter (where r.status_value = 'deplace') as reports,
      count(*) filter (where r.status_value = 'pending') as pending,
      count(*) filter (where r.status_value = 'annule') as cancelled,
      count(*) filter (where r.status_value is null or r.status_value not in ('effectue_signe','effectue_non_signe','non_argumente','effectue_delai','lapin','deplace','pending','annule')) as unknown_status,
      count(*) filter (where r.status_value = 'non_argumente') as non_argumented,
      count(*) filter (where r.status_value = 'effectue_delai') as reflection,
      jsonb_build_object(
        'nonArgumentation', coalesce((
          select jsonb_object_agg(x.feedback_argumentation_reason, x.reason_count)
          from (
            select r2.feedback_argumentation_reason, count(*) as reason_count
            from period_rows r2
            where r2.caller_employee_id = r.caller_employee_id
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
      count(*) filter (where r.status_value in ('effectue_signe','effectue_non_signe','non_argumente','effectue_delai')) as honored,
      count(*) filter (where r.status_value = 'effectue_signe') as signed,
      count(*) filter (where r.status_value = 'lapin') as no_show,
      count(*) filter (where r.status_value = 'deplace') as reports,
      count(*) filter (where r.status_value = 'pending') as pending,
      count(*) filter (where r.status_value = 'annule') as cancelled,
      count(*) filter (where r.status_value is null or r.status_value not in ('effectue_signe','effectue_non_signe','non_argumente','effectue_delai','lapin','deplace','pending','annule')) as unknown_status,
      count(*) filter (where r.status_value = 'non_argumente') as non_argumented,
      count(*) filter (where r.status_value = 'effectue_delai') as reflection,
      jsonb_build_object('nonArgumentation','{}'::jsonb,'nonSignature','{}'::jsonb) as feedback_summary
    from period_rows r
    where r.counselor_employee_id is not null
    group by r.counselor_employee_id
  )
  select
    'sync', null, s.covered_from, s.covered_to, s.last_success_at,
    s.last_failure_at, s.last_failure_code,
    s.unmapped_callers, s.unmapped_counselors,
    0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,'{}'::jsonb
  from sync_row s
  union all select * from caller_rows
  union all select * from counselor_rows;
$function$;

revoke all on function public.crm_brokerlink_appointment_kpis(date,date) from public, anon;
grant execute on function public.crm_brokerlink_appointment_kpis(date,date) to authenticated;
