-- Evaluate SELECT against the candidate row, including INSERT ... RETURNING.
-- The previous helper re-read the table with a STABLE snapshot.
drop policy if exists crm_manager_tasks_select on public.crm_manager_tasks;
create policy crm_manager_tasks_select on public.crm_manager_tasks
for select to authenticated using (
  public.crm_role_has_module((select auth.jwt()->'app_metadata'->>'role'), 'tasks')
  and (
    (select auth.jwt()->'app_metadata'->>'role') in ('admin','directeur_operationnel','imperator')
    or (
      task_type = 'operations'
      and (select auth.jwt()->'app_metadata'->>'role') in ('chef_plateau','responsable_formation')
      and (
        creator_id = (select auth.uid())
        or assigned_to_profile_id = (select auth.uid())
        or (select auth.uid()) = any(participant_ids)
        or assigned_to_role in ('chef_plateau','responsable_formation')
      )
    )
    or (
      task_type = 'recruitment'
      and (select auth.jwt()->'app_metadata'->>'role') = 'rh'
      and (creator_id = (select auth.uid()) or assigned_to_profile_id = (select auth.uid())
        or (select auth.uid()) = any(participant_ids))
    )
  )
);
