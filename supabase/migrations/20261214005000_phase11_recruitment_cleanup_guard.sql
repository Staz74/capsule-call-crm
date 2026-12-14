-- Avoid waking the retention Edge Function when no candidate is due.
-- The schedule and the existing 72-hour purge rule remain unchanged.
create or replace function public.crm_recruitment_schedule_cleanup()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_token text;
  v_request bigint;
begin
  if not exists (
    select 1
    from public.crm_recruitment_candidates c
    where c.status = 'refused'
      and c.refused_at <= now() - interval '72 hours'
      and c.legacy_candidate_id is null
      and c.employee_id is null
      and (c.purge_started_at is null or c.purge_started_at < now() - interval '15 minutes')
    order by c.refused_at
    limit 1
  ) then
    return null;
  end if;

  select decrypted_secret into v_url
  from vault.decrypted_secrets
  where name = 'capsule_brokerlink_project_url';
  select decrypted_secret into v_token
  from vault.decrypted_secrets
  where name = 'capsule_recruitment_retention_token';

  if v_url is null or v_token is null then
    raise exception 'Recruitment cleanup secret configuration missing';
  end if;

  select net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/recruitment-retention-cleanup',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-recruitment-cron-token', v_token
    ),
    body := '{}'::jsonb
  ) into v_request;

  return v_request;
end;
$$;

revoke all on function public.crm_recruitment_schedule_cleanup() from public, anon, authenticated;
grant execute on function public.crm_recruitment_schedule_cleanup() to postgres;
