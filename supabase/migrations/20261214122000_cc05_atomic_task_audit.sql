-- CC-05: make task mutations and their audit events one database transaction.
-- No historical rows are rewritten; the new request identifiers are nullable.
alter table public.crm_manager_tasks
  add column if not exists client_request_id uuid,
  add column if not exists audit_request_id uuid;

alter table public.crm_manager_task_events
  add column if not exists request_id uuid;

create unique index if not exists crm_manager_tasks_client_request_idx
  on public.crm_manager_tasks (client_request_id)
  where client_request_id is not null;

create unique index if not exists crm_manager_task_events_request_idx
  on public.crm_manager_task_events (request_id)
  where request_id is not null;

create unique index if not exists crm_manager_task_events_checklist_item_idx
  on public.crm_manager_task_events (task_id, (payload->>'appointment_id'))
  where event_type = 'checklist' and payload ? 'appointment_id';

alter table public.crm_manager_task_events
  drop constraint if exists crm_manager_task_events_event_type_check;
alter table public.crm_manager_task_events
  add constraint crm_manager_task_events_event_type_check
  check (event_type = any (array[
    'comment','created','assigned','transferred','status','due_date','priority',
    'completed','reopened','cancelled','checklist','attachment','updated'
  ]));

create or replace function public.crm_manager_task_audit_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor_id uuid;
  event_kind text;
  event_body text;
  changed_fields text[] := array[]::text[];
begin
  -- Phase 8 routines add their own event in the same transaction for
  -- preparation creation, submission, and meeting-driven cancellation.
  if new.related_entity_type = 'meeting_preparation' then
    if tg_op = 'INSERT' then return new; end if;
    if tg_op = 'UPDATE' and (
      (old.status is distinct from new.status and new.status = 'done'
        and new.outcome = 'Préparation transmise dans Rapports & réunions.')
      or (old.status is distinct from new.status and new.status = 'cancelled'
        and new.cancelled_reason = 'Séance annulée; préparation conservée dans l’historique.')
    ) then
      return new;
    end if;
  end if;

  actor_id := coalesce((select auth.uid()), new.creator_id);
  if actor_id is null then
    raise exception 'Task audit actor is required';
  end if;

  if tg_op = 'INSERT' then
    insert into public.crm_manager_task_events(
      task_id, actor_id, event_type, body, payload, request_id
    ) values (
      new.id, actor_id, 'created', 'Tâche créée.',
      jsonb_build_object('version', new.version, 'origin', new.origin),
      new.client_request_id
    );
    return new;
  end if;

  if (to_jsonb(old) - array['updated_at','version','audit_request_id'])
     is not distinct from
     (to_jsonb(new) - array['updated_at','version','audit_request_id']) then
    return new;
  end if;

  if old.status is distinct from new.status then
    event_kind := case new.status
      when 'done' then 'completed'
      when 'cancelled' then 'cancelled'
      when 'todo' then 'reopened'
      else 'status'
    end;
    event_body := case event_kind
      when 'completed' then 'Tâche terminée.'
      when 'cancelled' then 'Tâche annulée.'
      when 'reopened' then 'Tâche rouverte.'
      else 'Statut de la tâche modifié.'
    end;
    changed_fields := array_append(changed_fields, 'status');
  elsif old.assigned_to_profile_id is distinct from new.assigned_to_profile_id
     or old.assigned_to_role is distinct from new.assigned_to_role
     or old.participant_ids is distinct from new.participant_ids then
    event_kind := 'transferred';
    event_body := 'Responsable ou participants modifiés.';
    changed_fields := array_append(changed_fields, 'assignment');
  elsif old.due_at is distinct from new.due_at then
    event_kind := 'due_date';
    event_body := 'Échéance modifiée.';
    changed_fields := array_append(changed_fields, 'due_at');
  elsif old.priority is distinct from new.priority then
    event_kind := 'priority';
    event_body := 'Priorité modifiée.';
    changed_fields := array_append(changed_fields, 'priority');
  elsif old.metadata->'attachments' is distinct from new.metadata->'attachments' then
    event_kind := 'attachment';
    event_body := 'Pièces jointes modifiées.';
    changed_fields := array_append(changed_fields, 'attachments');
  else
    event_kind := 'updated';
    event_body := 'Détails de la tâche modifiés.';
    if old.title is distinct from new.title then changed_fields := array_append(changed_fields, 'title'); end if;
    if old.description is distinct from new.description then changed_fields := array_append(changed_fields, 'description'); end if;
    if old.outcome is distinct from new.outcome then changed_fields := array_append(changed_fields, 'outcome'); end if;
    if old.recurrence_rule is distinct from new.recurrence_rule then changed_fields := array_append(changed_fields, 'recurrence_rule'); end if;
    if old.metadata is distinct from new.metadata then changed_fields := array_append(changed_fields, 'metadata'); end if;
    if old.checklist is distinct from new.checklist then changed_fields := array_append(changed_fields, 'checklist'); end if;
    if old.quest_id is distinct from new.quest_id then changed_fields := array_append(changed_fields, 'quest_id'); end if;
    if old.cancelled_reason is distinct from new.cancelled_reason then changed_fields := array_append(changed_fields, 'cancelled_reason'); end if;
  end if;

  insert into public.crm_manager_task_events(
    task_id, actor_id, event_type, body, payload, request_id
  ) values (
    new.id, actor_id, event_kind, event_body,
    jsonb_build_object(
      'previous_version', old.version,
      'next_version', new.version,
      'fields', to_jsonb(changed_fields)
    ),
    new.audit_request_id
  );
  return new;
end;
$function$;

revoke all on function public.crm_manager_task_audit_mutation() from public, anon, authenticated;
drop trigger if exists crm_manager_task_audit_mutation on public.crm_manager_tasks;
create trigger crm_manager_task_audit_mutation
after insert or update on public.crm_manager_tasks
for each row execute function public.crm_manager_task_audit_mutation();
