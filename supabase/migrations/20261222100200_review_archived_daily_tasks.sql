-- Service-only review. Explicit task IDs and p_apply are required to cancel.
-- Never changes manual, started or completed tasks.
create or replace function public.crm_review_archived_daily_tasks(
  p_task_ids text[] default array[]::text[], p_apply boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  tasks jsonb; archived jsonb; history jsonb := '[]'::jsonb; candidates jsonb := '[]'::jsonb;
  t jsonb; result jsonb := '[]'::jsonb; changed integer := 0;
  eligible boolean; today date := (now() at time zone 'Europe/Zurich')::date;
begin
  select payload into tasks from public.crm_state where state_key='tasks' for update;
  select payload into archived from public.crm_state where state_key='archivedEmployees' for share;
  perform 1 from public.crm_state where state_key in ('qualityHistory','coachingHistory','taskHistory')
    order by state_key for share;
  if p_apply and (select count(*) from public.crm_state
    where state_key in ('qualityHistory','coachingHistory','taskHistory')
      and jsonb_typeof(payload)='array')<>3 then
    raise exception 'Historiques incomplets ou invalides : application suspendue' using errcode='PT409';
  end if;
  select coalesce(jsonb_agg(x.value),'[]'::jsonb) into history
  from public.crm_state s cross join lateral jsonb_array_elements(
    case when jsonb_typeof(s.payload)='array' then s.payload else '[]'::jsonb end) x
  where s.state_key in ('qualityHistory','coachingHistory','taskHistory');
  if jsonb_typeof(tasks) is distinct from 'array' or jsonb_typeof(archived) is distinct from 'array' then
    raise exception 'Listes indisponibles';
  end if;
  for t in select value from jsonb_array_elements(tasks) loop
    eligible := coalesce(t->>'id','') ~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9]+$'
      and lower(translate(normalize(btrim(coalesce(t->>'status','')), NFC), U&'\00C0\00E0', 'Aa')) = 'a faire'
      and coalesce(t->>'completedAt','') = '' and coalesce(t->>'completedOn','') = ''
      and coalesce(t->>'due','') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and left(t->>'due',10) <= today::text
      and exists(select 1 from jsonb_array_elements(archived) a where a->>'id'=t->>'employeeId')
      and split_part(t->>'id',':',3)=t->>'employeeId'
      and not exists(select 1 from jsonb_array_elements(history) h where
        h->>'taskId'=t->>'id' or h->>'id'=t->>'id'
        or (h->>'employeeId'=t->>'employeeId' and left(h->>'date',10)=left(t->>'due',10))
        or (nullif(t->>'employee','') is not null and h->>'employee'=t->>'employee'
            and left(h->>'date',10)=left(t->>'due',10)));
    if coalesce(eligible,false) then
      candidates := candidates || jsonb_build_array(jsonb_build_object('id',t->>'id','employeeId',t->'employeeId','due',t->>'due'));
      if p_apply and t->>'id'=any(coalesce(p_task_ids,array[]::text[])) then
        t := t || jsonb_build_object('status','Annulée','cancelled_reason','archive_review_confirmed',
          'updatedAt',now(),'cancelledAt',now());
        changed := changed+1;
      end if;
    end if;
    result := result || jsonb_build_array(t);
  end loop;
  if changed>0 then
    update public.crm_state set payload=result,updated_at=now(),updated_by=null where state_key='tasks';
  end if;
  return jsonb_build_object('candidates',candidates,'changed',changed);
end $$;
revoke all on function public.crm_review_archived_daily_tasks(text[],boolean) from public,anon,authenticated;
grant execute on function public.crm_review_archived_daily_tasks(text[],boolean) to service_role;
