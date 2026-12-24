-- Local test database only. Never install these functions in production.
create function public.test_hold_employee_archive_lock() returns void
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.crm_state where state_key='archivedEmployees' for update;
  perform pg_catalog.pg_advisory_xact_lock(481230);
  perform pg_catalog.pg_sleep(3);
end $$;
create function public.test_employee_archive_lock_held() returns boolean
language sql security definer set search_path='' as $$
  select not pg_catalog.pg_try_advisory_xact_lock(481230)
$$;
revoke all on function public.test_hold_employee_archive_lock(),public.test_employee_archive_lock_held() from public;
grant execute on function public.test_hold_employee_archive_lock(),public.test_employee_archive_lock_held() to authenticated;
