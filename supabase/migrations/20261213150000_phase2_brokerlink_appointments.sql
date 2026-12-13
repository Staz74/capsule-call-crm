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
