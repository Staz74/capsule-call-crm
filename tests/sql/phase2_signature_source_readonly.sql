-- Lecture seule : agrégats sans identité ni donnée de signature individuelle.
with rows as (
  select x from public.crm_state s
  cross join lateral jsonb_array_elements(s.payload) x
  where state_key='kpiRows'
)
select coalesce(x->>'source','unknown') as source, count(*) as rows,
  count(*) filter (where x->>'signatures_confirmees' is distinct from x->>'ouvertures_lpp') as differing
from rows group by 1 order by 1;
