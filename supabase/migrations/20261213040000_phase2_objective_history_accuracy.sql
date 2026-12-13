-- Keep Brokerlink outcomes exact; exclude only QC refusals tied by the explicit Brokerlink appointment id.
create table if not exists public.crm_objective_history (
  id uuid primary key default gen_random_uuid(),
  objective_key text not null,
  version integer not null default 1 check (version > 0),
  objective_kind text not null check (objective_kind in ('official','intermediate')),
  area text not null check (area in ('company','teleprospecting','counselor','quality','recruitment')),
  objective_scope text not null check (objective_scope in ('collective','role','individual')),
  subject_employee_id text,
  subject_label text not null,
  metric_key text not null,
  title text not null,
  target_value numeric,
  unit text not null default '',
  target_note text,
  period_start date,
  period_end date,
  note text,
  created_by uuid,
  created_by_name text not null,
  created_at timestamptz not null default now(),
  constraint crm_objective_history_version_unique unique (objective_key, version),
  constraint crm_objective_history_target_nonnegative check (target_value is null or target_value >= 0),
  constraint crm_objective_history_period_valid check (period_start is null or period_end is null or period_end >= period_start),
  constraint crm_objective_history_individual_subject check (objective_scope <> 'individual' or subject_employee_id is not null)
);

create index if not exists crm_objective_history_period_idx
  on public.crm_objective_history (period_start, period_end, area);
create index if not exists crm_objective_history_key_created_idx
  on public.crm_objective_history (objective_key, created_at desc);

alter table public.crm_objective_history enable row level security;
revoke all on public.crm_objective_history from public, anon, authenticated;
grant select, insert on public.crm_objective_history to authenticated;
grant all on public.crm_objective_history to service_role;

drop policy if exists crm_objective_history_read on public.crm_objective_history;
create policy crm_objective_history_read
on public.crm_objective_history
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
        (self.role = 'admin' or (self.role in ('imperator','directeur_operationnel') and public.crm_role_has_module(self.role,'performance')))
        or (
          objective_kind = 'official'
          and self.role in ('chef_plateau','responsable_formation')
          and (
            public.crm_role_has_module(self.role,'performance')
            or public.crm_role_has_module(self.role,'quality')
          )
        )
        or (
          objective_kind = 'intermediate'
          and self.role in ('chef_plateau','responsable_formation')
          and area in ('teleprospection','counselor','quality')
          and (
            public.crm_role_has_module(self.role,'performance')
            or public.crm_role_has_module(self.role,'quality')
          )
        )
        or (
          objective_kind = 'intermediate'
          and area = 'recruitment'
          and self.role = 'rh'
          and public.crm_role_has_module(self.role,'candidates')
        )
      )
  )
);

drop policy if exists crm_objective_history_insert on public.crm_objective_history;
create policy crm_objective_history_insert
on public.crm_objective_history
for insert
to authenticated
with check (
  created_by = (select auth.uid())
  and created_by_name = (select self.display_name from public.crm_profiles self where self.id = (select auth.uid()))
  and exists (
    select 1
    from public.crm_profiles self
    where self.id = (select auth.uid())
      and self.is_active
      and self.role = ((select auth.jwt()) -> 'app_metadata' ->> 'role')
      and (
        (self.role = 'admin' or (self.role = 'imperator' and public.crm_role_has_module(self.role,'performance')))
        or (
          objective_kind = 'intermediate'
          and self.role in ('chef_plateau','responsable_formation')
          and area in ('teleprospection','counselor','quality')
          and (
            public.crm_role_has_module(self.role,'performance')
            or public.crm_role_has_module(self.role,'quality')
          )
        )
      )
  )
);

insert into public.crm_objective_history
  (objective_key,version,objective_kind,area,objective_scope,subject_label,metric_key,title,target_value,unit,target_note,period_start,period_end,created_by_name)
select
  v.objective_key,1,'official',v.area,v.objective_scope,v.subject_label,v.metric_key,v.title,v.target_value,v.unit,v.target_note,v.period_start,v.period_end,'Cahier des charges · Direction'
from (values
  ('official:company:2026-12:openings','company','collective','Closing interne','openings','Ouvertures internes',20::numeric,'ouvertures','',date '2026-12-01',date '2026-12-31'),
  ('official:company:2026-12:presence','company','collective','Closing interne','presence_rate','Taux de présence',40::numeric,'%','',date '2026-12-01',date '2026-12-31'),
  ('official:company:2026-12:transformation','company','collective','Closing interne','transformation_rate','Taux de transformation',null::numeric,'%','Mesure de référence',date '2026-12-01',date '2026-12-31'),
  ('official:company:2027-01:openings','company','collective','Closing interne','openings','Ouvertures internes',75::numeric,'ouvertures','',date '2027-01-01',date '2027-01-31'),
  ('official:company:2027-01:presence','company','collective','Closing interne','presence_rate','Taux de présence',45::numeric,'%','',date '2027-01-01',date '2027-01-31'),
  ('official:company:2027-01:transformation','company','collective','Closing interne','transformation_rate','Taux de transformation',35::numeric,'%','',date '2027-01-01',date '2027-01-31'),
  ('official:company:2027-02:openings','company','collective','Closing interne','openings','Ouvertures internes',100::numeric,'ouvertures','',date '2027-02-01',date '2027-02-28'),
  ('official:company:2027-02:presence','company','collective','Closing interne','presence_rate','Taux de présence',50::numeric,'%','',date '2027-02-01',date '2027-02-28'),
  ('official:company:2027-02:transformation','company','collective','Closing interne','transformation_rate','Taux de transformation',35::numeric,'%','',date '2027-02-01',date '2027-02-28'),
  ('official:company:2027-03:openings','company','collective','Closing interne','openings','Ouvertures internes',120::numeric,'ouvertures','',date '2027-03-01',date '2027-03-31'),
  ('official:company:2027-03:presence','company','collective','Closing interne','presence_rate','Taux de présence',50::numeric,'%','',date '2027-03-01',date '2027-03-31'),
  ('official:company:2027-03:transformation','company','collective','Closing interne','transformation_rate','Taux de transformation',40::numeric,'%','',date '2027-03-01',date '2027-03-31'),
  ('official:company:2027-04+:openings','company','collective','Closing interne','openings','Ouvertures internes',120::numeric,'ouvertures minimum','',date '2027-04-01',null::date),
  ('official:company:2027-04+:presence','company','collective','Closing interne','presence_rate','Taux de présence',50::numeric,'%','',date '2027-04-01',null::date),
  ('official:company:2027-04+:transformation','company','collective','Closing interne','transformation_rate','Taux de transformation',40::numeric,'%','',date '2027-04-01',null::date),
  ('official:teleprospecting:daily:rdv','teleprospecting','role','Téléprospecteurs autonomes','rdv_daily','Objectif quotidien',3::numeric,'RDV / jour travaillé','',date '2026-12-01',null::date),
  ('official:teleprospecting:monthly:openings','teleprospecting','role','Téléprospecteurs autonomes','openings_monthly','Objectif mensuel à terme',15::numeric,'ouvertures LPP / mois','',date '2026-12-01',null::date),
  ('official:teleprospecting:structure:master','teleprospecting','collective','Équipe téléprospection','master_team','Taille d’équipe au rang MASTER',10::numeric,'téléprospecteurs','',null::date,null::date),
  ('official:counselor:daily:openings','counselor','role','Conseillers','openings_daily','Objectif quotidien',2::numeric,'ouvertures / jour travaillé','',date '2026-12-01',null::date),
  ('official:counselor:monthly:openings','counselor','role','Conseillers','openings_monthly','Objectif mensuel',40::numeric,'ouvertures / mois','',date '2026-12-01',null::date),
  ('official:counselor:monthly:transversal','counselor','role','Conseillers','transversal_honored','Rendez-vous transversaux honorés',10::numeric,'RDV / mois, tous produits','',date '2026-12-01',null::date),
  ('official:counselor:structure:target','counselor','collective','Équipe conseil','counselor_team','Conseillers capables d’atteindre leurs objectifs',3::numeric,'conseillers','',null::date,null::date)
) as v(objective_key,area,objective_scope,subject_label,metric_key,title,target_value,unit,target_note,period_start,period_end)
where not exists (
  select 1 from public.crm_objective_history existing where existing.objective_key = v.objective_key
);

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
    where p_from is not null and p_to is not null and p_to >= p_from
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
