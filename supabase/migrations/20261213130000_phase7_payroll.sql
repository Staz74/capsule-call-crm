-- Phase 7: private payroll ledger, effective-dated terms and immutable period snapshots.
create table if not exists public.crm_payroll_contract_terms (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid references public.crm_profiles(id),
  employee_id text,
  person_name text not null,
  category text not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  monthly_amount numeric(14,2) not null check (monthly_amount >= 0),
  effective_from date not null,
  effective_to date,
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_by uuid references public.crm_profiles(id),
  created_at timestamptz not null default now(),
  check (effective_to is null or effective_to >= effective_from),
  check (profile_id is not null or nullif(employee_id,'') is not null)
);
create index if not exists crm_payroll_contract_terms_person_period_idx
  on public.crm_payroll_contract_terms (profile_id, employee_id, effective_from, effective_to);

create table if not exists public.crm_payroll_adjustments (
  id uuid primary key default gen_random_uuid(),
  employee_id text not null,
  person_name text not null,
  pay_month date not null check (extract(day from pay_month) = 1),
  amount numeric(14,2) not null check (amount <> 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  reason text not null check (length(btrim(reason)) between 3 and 1000),
  source_period date,
  source_event_id text,
  idempotency_key text not null unique,
  created_by uuid not null references public.crm_profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists crm_payroll_adjustments_person_month_idx
  on public.crm_payroll_adjustments (employee_id, pay_month);

create table if not exists public.crm_payroll_manual_events (
  id uuid primary key default gen_random_uuid(),
  employee_id text not null,
  person_name text not null,
  event_type text not null check (event_type in ('transversal_appointment','counselor_opening')),
  event_date date not null,
  activity text not null default '',
  event_status text not null check (event_status in ('honored','pending','cancelled','confirmed')),
  source_reference text not null check (length(btrim(source_reference)) between 1 and 160),
  justification text not null check (length(btrim(justification)) between 3 and 1000),
  created_by uuid not null references public.crm_profiles(id),
  created_at timestamptz not null default now(),
  unique (event_type, source_reference)
);
create index if not exists crm_payroll_manual_events_person_date_idx
  on public.crm_payroll_manual_events (employee_id, event_date);

create table if not exists public.crm_payroll_periods (
  pay_month date primary key check (extract(day from pay_month) = 1),
  period_status text not null default 'open' check (period_status in ('open','verified','closed')),
  snapshot jsonb not null default '{}'::jsonb check (jsonb_typeof(snapshot) = 'object'),
  source_fingerprint text not null default '',
  verified_at timestamptz,
  verified_by uuid references public.crm_profiles(id),
  closed_at timestamptz,
  closed_by uuid references public.crm_profiles(id),
  revision integer not null default 0 check (revision >= 0),
  updated_at timestamptz not null default now(),
  check ((period_status <> 'closed') or (closed_at is not null and closed_by is not null))
);

create table if not exists public.crm_payroll_rule_versions (
  id uuid primary key default gen_random_uuid(),
  rule_key text not null,
  version integer not null check (version > 0),
  effective_from date not null,
  effective_to date,
  rules jsonb not null check (jsonb_typeof(rules) = 'object'),
  note text not null default '',
  created_by uuid references public.crm_profiles(id),
  created_at timestamptz not null default now(),
  unique (rule_key, version),
  check (effective_to is null or effective_to >= effective_from)
);

-- The currently deployed RLS helper is reused as the audit guard; corrections stay append-only.
create or replace function public.crm_reject_immutable_change()
returns trigger language plpgsql set search_path = '' as $fn$
begin
  raise exception 'Payroll audit entries are immutable; append a correction instead.';
end;
$fn$;

do $mig$
begin
  if not exists (select 1 from pg_trigger where tgname = 'crm_payroll_adjustments_immutable') then
    create trigger crm_payroll_adjustments_immutable
      before update or delete on public.crm_payroll_adjustments
      for each row execute function public.crm_reject_immutable_change();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'crm_payroll_contract_terms_immutable') then
    create trigger crm_payroll_contract_terms_immutable
      before update or delete on public.crm_payroll_contract_terms
      for each row execute function public.crm_reject_immutable_change();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'crm_payroll_manual_events_immutable') then
    create trigger crm_payroll_manual_events_immutable
      before update or delete on public.crm_payroll_manual_events
      for each row execute function public.crm_reject_immutable_change();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'crm_payroll_rule_versions_immutable') then
    create trigger crm_payroll_rule_versions_immutable
      before update or delete on public.crm_payroll_rule_versions
      for each row execute function public.crm_reject_immutable_change();
  end if;
end $mig$;

create or replace function public.crm_guard_payroll_period()
returns trigger language plpgsql set search_path = '' as $fn$
begin
  if TG_OP = 'DELETE' then
    if OLD.period_status = 'closed' then
      raise exception 'Closed payroll periods cannot be deleted.';
    end if;
    return OLD;
  end if;
  if OLD.period_status = 'closed' then
    raise exception 'Closed payroll periods are immutable; append a correction to a later period.';
  end if;
  if NEW.period_status = 'closed' then
    if OLD.period_status <> 'verified'
      or NEW.snapshot is distinct from OLD.snapshot
      or NEW.source_fingerprint is distinct from OLD.source_fingerprint then
      raise exception 'A payroll period can only close from an unchanged verified snapshot.';
    end if;
  end if;
  return NEW;
end;
$fn$;

do $mig$
begin
  if not exists (select 1 from pg_trigger where tgname = 'crm_payroll_periods_guard') then
    create trigger crm_payroll_periods_guard
      before update or delete on public.crm_payroll_periods
      for each row execute function public.crm_guard_payroll_period();
  end if;
end $mig$;

alter table public.crm_payroll_contract_terms enable row level security;
alter table public.crm_payroll_adjustments enable row level security;
alter table public.crm_payroll_manual_events enable row level security;
alter table public.crm_payroll_periods enable row level security;
alter table public.crm_payroll_rule_versions enable row level security;
revoke all on public.crm_payroll_contract_terms, public.crm_payroll_adjustments,
  public.crm_payroll_manual_events, public.crm_payroll_periods,
  public.crm_payroll_rule_versions from public, anon, authenticated;
grant all on public.crm_payroll_contract_terms, public.crm_payroll_adjustments,
  public.crm_payroll_manual_events, public.crm_payroll_periods,
  public.crm_payroll_rule_versions to service_role;

-- Myriam's confirmed fixed remuneration, retained in its own currency and period.
insert into public.crm_payroll_contract_terms
  (profile_id, person_name, category, currency, monthly_amount, effective_from, effective_to, details)
select p.id, p.display_name, 'Encadrement', 'TND', 1200, date '2026-11-01', date '2026-11-30',
       jsonb_build_object('source','phase7-confirmation','note','Montant avant promotion')
from public.crm_profiles p
where p.username = 'myriam'
  and not exists (select 1 from public.crm_payroll_contract_terms t where t.profile_id=p.id and t.effective_from=date '2026-11-01');

insert into public.crm_payroll_contract_terms
  (profile_id, person_name, category, currency, monthly_amount, effective_from, effective_to, details)
select p.id, p.display_name, 'Encadrement', 'TND', 1400, date '2026-12-01', null,
       jsonb_build_object('source','phase7-confirmation','note','Promotion, date d’effet confirmée')
from public.crm_profiles p
where p.username = 'myriam'
  and not exists (select 1 from public.crm_payroll_contract_terms t where t.profile_id=p.id and t.effective_from=date '2026-12-01');


-- The quality refusal amount changes only from the next complete payroll month.
insert into public.crm_payroll_rule_versions (rule_key, version, effective_from, effective_to, rules, note)
values
  ('quality_rejected_appointment', 1, date '2026-11-10', date '2026-12-31', jsonb_build_object('amount',30000,'currency','MGA'), 'Ancien barème conservé jusqu’à la fin de décembre 2026'),
  ('quality_rejected_appointment', 2, date '2027-01-01', null, jsonb_build_object('amount',20000,'currency','MGA'), 'Nouveau barème validé à compter de la période complète de janvier 2027')
on conflict (rule_key, version) do nothing;

revoke execute on function public.crm_reject_immutable_change() from public, anon, authenticated;
revoke execute on function public.crm_guard_payroll_period() from public, anon, authenticated;
grant execute on function public.crm_reject_immutable_change() to service_role;
grant execute on function public.crm_guard_payroll_period() to service_role;
