-- Lecture seule, agrégats sans données personnelles.
select 'orphan_task_quest' as check_name,count(*) as n
from public.crm_manager_tasks t left join public.crm_quests q on q.id=t.quest_id
where t.quest_id is not null and q.id is null
union all
select 'duplicate_task_source_key',count(*) from (
  select source_key from public.crm_manager_tasks where source_key is not null
  group by source_key having count(*)>1
) x
union all
select 'duplicate_appointment_id',count(*) from (
  select brokerlink_appointment_id from public.crm_brokerlink_appointments
  group by brokerlink_appointment_id having count(*)>1
) x;
