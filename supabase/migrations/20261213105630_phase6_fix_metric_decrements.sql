create or replace function public.crm_recruitment_bump_metric(p_candidate public.crm_recruitment_candidates,p_metric text,p_delta integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_metric is null or p_delta=0 then return; end if;
  if p_delta>0 then
    insert into public.crm_recruitment_daily_metrics(cohort_date,campaign_id,source_platform,job_title,metric_key,value)
    values((p_candidate.created_at at time zone 'Europe/Zurich')::date,coalesce(p_candidate.campaign_id::text,''),p_candidate.source_platform,p_candidate.job_title,p_metric,p_delta)
    on conflict(cohort_date,campaign_id,source_platform,job_title,metric_key)
    do update set value=public.crm_recruitment_daily_metrics.value+excluded.value,updated_at=now();
  else
    update public.crm_recruitment_daily_metrics set value=greatest(0,value+p_delta),updated_at=now()
    where cohort_date=(p_candidate.created_at at time zone 'Europe/Zurich')::date
      and campaign_id=coalesce(p_candidate.campaign_id::text,'') and source_platform=p_candidate.source_platform
      and job_title=p_candidate.job_title and metric_key=p_metric;
  end if;
end $$;
