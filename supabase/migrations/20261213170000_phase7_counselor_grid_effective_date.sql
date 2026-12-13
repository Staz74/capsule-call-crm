-- Confirmed by the direction: counselor opening grid effective from 2026-11-10.
insert into public.crm_payroll_rule_versions (rule_key, version, effective_from, effective_to, rules, note)
values (
  'counselor_openings_salary_grid',
  1,
  date '2026-11-10',
  null,
  jsonb_build_object('tiers', jsonb_build_array(
    jsonb_build_object('name','Rouge','min',0,'salary',1000000),
    jsonb_build_object('name','Orange I','min',20,'salary',1250000),
    jsonb_build_object('name','Orange II','min',25,'salary',1500000),
    jsonb_build_object('name','Vert I','min',30,'salary',2000000),
    jsonb_build_object('name','Vert II','min',35,'salary',2500000),
    jsonb_build_object('name','Vert clair I','min',40,'salary',3000000),
    jsonb_build_object('name','Vert clair II','min',45,'salary',3500000),
    jsonb_build_object('name','Gold I','min',50,'salary',4000000),
    jsonb_build_object('name','Gold II','min',55,'salary',4500000),
    jsonb_build_object('name','Master','min',60,'salary',5000000)
  )),
  'Grille conseiller validée par la direction, applicable à partir du 10 novembre 2026'
)
on conflict (rule_key, version) do nothing;
