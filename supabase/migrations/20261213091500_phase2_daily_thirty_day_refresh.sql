-- Keep the existing 10-minute recent sync and add one daily refresh for the last 30 days.
-- Uses the already-provisioned Vault credentials and preserves the existing JSON-based KPI state.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'capsule_brokerlink_cron_token')
     or not exists (select 1 from vault.secrets where name = 'capsule_brokerlink_project_url')
     or not exists (select 1 from vault.secrets where name = 'capsule_brokerlink_publishable_key') then
    raise exception 'Brokerlink cron credentials are not configured in Vault';
  end if;
end
$$;

do $phase2$
declare
  existing_job_id bigint;
begin
  select jobid into existing_job_id
  from cron.job
  where jobname = 'capsule-brokerlink-30day-refresh'
  limit 1;

  if existing_job_id is not null then
    perform cron.unschedule(existing_job_id);
  end if;

  perform cron.schedule(
    'capsule-brokerlink-30day-refresh',
    '15 2 * * *',
    $job$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'capsule_brokerlink_project_url') || '/functions/v1/brokerlink-sync',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'capsule_brokerlink_publishable_key'),
          'x-brokerlink-sync-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'capsule_brokerlink_cron_token')
        ),
        body := jsonb_build_object(
          'from', to_char((now() at time zone 'Europe/Zurich')::date - 29, 'YYYY-MM-DD'),
          'to', to_char((now() at time zone 'Europe/Zurich')::date, 'YYYY-MM-DD')
        )
      );
    $job$
  );
end
$phase2$;
