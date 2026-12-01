-- Keep the ten-minute sync from being marked failed while Brokerlink responds.
-- Validate the scheduled secret only through the server-side service role.
REVOKE EXECUTE ON FUNCTION public.validate_brokerlink_sync_cron_secret(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_brokerlink_sync_cron_secret(text) TO service_role;

DO $migration$
DECLARE
  v_job_id bigint;
BEGIN
  SELECT jobid INTO v_job_id
  FROM cron.job
  WHERE jobname = 'capsule-brokerlink-daily-sync'
  LIMIT 1;

  IF v_job_id IS NULL THEN
    RAISE EXCEPTION 'Expected scheduled job capsule-brokerlink-daily-sync was not found.';
  END IF;

  PERFORM cron.alter_job(
    job_id := v_job_id,
    command := $cron$
      SELECT net.http_post(
        url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'capsule_brokerlink_project_url') || '/functions/v1/brokerlink-sync',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'capsule_brokerlink_publishable_key'),
          'x-brokerlink-sync-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'capsule_brokerlink_cron_token')
        ),
        body := jsonb_build_object(
          'from', to_char((now() AT TIME ZONE 'Europe/Zurich')::date - 8, 'YYYY-MM-DD'),
          'to', to_char((now() AT TIME ZONE 'Europe/Zurich')::date, 'YYYY-MM-DD')
        ),
        timeout_milliseconds := 60000
      );
    $cron$
  );
END
$migration$;
