-- Read-only, server-only projection for the Dot dashboard. No raw CRM state is returned.
create function public.crm_dot_dashboard_inputs(p_from date, p_to date)
returns jsonb language plpgsql stable security invoker
set search_path = pg_catalog, public
as $$
declare result jsonb;
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 61 then
    raise exception 'Invalid date range' using errcode = '22023';
  end if;
  with state as (
    select state_key, payload, updated_at from public.crm_state
    where state_key in ('employees','archivedEmployees','appointmentReviewHistory','kpiRows')
  ), elements as (
    select s.state_key, x.value as v from state s
    cross join lateral jsonb_array_elements(case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) x
  ), people as (
    select state_key, jsonb_build_object(
      'id',v->'id','name',left(coalesce(v->>'name',''),120),'role',v->'role','occupation',v->'occupation',
      'date',v->'date','archivedAt',v->'archivedAt',
      'brokerlinkEmail',case when nullif(btrim(coalesce(v->>'brokerlinkEmail',v->>'brokerlink_email','')),'') is not null
        then md5(lower(btrim(coalesce(nullif(v->>'brokerlinkEmail',''),v->>'brokerlink_email')))) end
    ) as item from elements where state_key in ('employees','archivedEmployees')
  ), reviews as (
    select jsonb_build_object('employeeId',coalesce(v->'employeeId',v->'collaboratorId'),
      'date',coalesce(v->'date',v->'appointmentDate'),'status',v->'status',
      'brokerlinkAppointmentId',v->'brokerlinkAppointmentId') as item
    from elements where state_key='appointmentReviewHistory'
      and left(coalesce(v->>'date',v->>'appointmentDate',''),10) between p_from::text and p_to::text
  ), daily as (
    select jsonb_build_object('source',v->'source','date',v->'date',
      'email',case when nullif(btrim(coalesce(nullif(v->>'brokerlink_email',''),v->>'email','')),'') is not null
        then md5(lower(btrim(coalesce(nullif(v->>'brokerlink_email',''),v->>'email')))) end,
      'rdv_pris',v->'rdv_pris','ouvertures_lpp',v->'ouvertures_lpp',
      'signatures_lca',v->'signatures_lca','appels_passes',v->'appels_passes',
      'appels_repondus',v->'appels_repondus') as item
    from elements where state_key='kpiRows' and v->>'source'='brokerlink-api'
      and left(coalesce(v->>'date',''),10) between p_from::text and p_to::text
  )
  select jsonb_build_object(
    'employees',coalesce((select jsonb_agg(item) from people where state_key='employees'),'[]'::jsonb),
    'archived',coalesce((select jsonb_agg(item) from people where state_key='archivedEmployees'),'[]'::jsonb),
    'reviews',coalesce((select jsonb_agg(item) from reviews),'[]'::jsonb),
    'daily',coalesce((select jsonb_agg(item) from daily),'[]'::jsonb),
    'dailyUpdatedAt',(select updated_at from state where state_key='kpiRows')
  ) into result;
  return result;
end $$;
revoke all on function public.crm_dot_dashboard_inputs(date,date) from public, anon, authenticated;
grant execute on function public.crm_dot_dashboard_inputs(date,date) to service_role;
