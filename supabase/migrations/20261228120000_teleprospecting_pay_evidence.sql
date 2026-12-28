-- Evidence only. Existing payroll entries, periods and permissions are unchanged.
alter table public.crm_payroll_manual_events
  drop constraint crm_payroll_manual_events_event_type_check;
alter table public.crm_payroll_manual_events
  add constraint crm_payroll_manual_events_event_type_check
  check (event_type in ('transversal_appointment','counselor_opening','teleprospecting_signature',
    'teleprospecting_signature_reversal','teleprospecting_source_reconciliation',
    'teleprospecting_daily_malus_validation','teleprospecting_late_validation','teleprospecting_december_status',
    'teleprospecting_departure_review','teleprospecting_departure_settled'));

-- The approved million-ariary fixed is acquired once and cannot regress.
create unique index crm_payroll_teleprospecting_approval_once
  on public.crm_payroll_contract_terms (employee_id)
  where category = 'teleprospecting_fixed_approval';
-- December has one explicitly approved exceptional fixed amount.
create unique index crm_payroll_teleprospecting_december_exception_once
  on public.crm_payroll_contract_terms ((true))
  where category = 'teleprospecting_fixed_approval' and effective_from < date '2027-01-01';
alter table public.crm_payroll_contract_terms
  add constraint crm_payroll_teleprospecting_approval_evidence
  check (category <> 'teleprospecting_fixed_approval' or (
    employee_id is not null and created_by is not null and currency = 'MGA'
    and monthly_amount = 1000000 and effective_to is null
    and effective_from >= date '2026-12-01'
    and coalesce(details->>'directionValidated', 'false') = 'true'
    and nullif(btrim(details->>'reference'), '') is not null
    and nullif(details->>'approvedOn', '') is not null
    and nullif(details->>'reviewedThrough', '') is not null
  ));
