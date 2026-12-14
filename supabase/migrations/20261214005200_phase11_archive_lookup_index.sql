-- Match the archive lookup performed by crm_sync_brokerlink_rows.
-- It filters by linked email and the retained date window; 16,688 of 16,738
-- rows were discarded by the prior sequential scan in the measured plan.
create index if not exists brokerlink_kpi_archive_email_date_idx
  on private.brokerlink_kpi_archive (brokerlink_email, stat_date);

analyze private.brokerlink_kpi_archive;
