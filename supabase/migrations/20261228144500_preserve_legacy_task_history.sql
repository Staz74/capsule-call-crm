-- Preserve pre-existing ambiguous journal entries without allowing their alteration.
CREATE OR REPLACE FUNCTION public.crm_guard_daily_completion_evidence()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare v_old jsonb; v_new jsonb; v_link text; v_tasks jsonb; v_journal jsonb; v_task jsonb; v_before jsonb; v_after jsonb;
begin
  if old.state_key not in ('qualityHistory','coachingHistory','taskHistory') then return new; end if;
  if jsonb_typeof(old.payload) is distinct from 'array' then return new; end if;
  v_link := case old.state_key when 'qualityHistory' then 'qualityTaskId'
    when 'coachingHistory' then 'coachingTaskId' else 'taskId' end;
  -- New daily entries must also be unique, even if neither existed before.
  if old.state_key='taskHistory' and jsonb_typeof(new.payload)='array' then
    if exists (
      with entries as (
        select x->>v_link as link, x->>'id' as id from jsonb_array_elements(new.payload) x
      ), duplicate_links as (
        select link from entries where link is not null group by link having count(*)>1
        union
        select e.link from entries e join
          (select id from entries where id is not null group by id having count(*)>1) d using(id)
      )
      select 1 from duplicate_links d
      where d.link ~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[1-9][0-9]?$'
        and not exists(select 1 from jsonb_array_elements(old.payload) o where o->>v_link=d.link)
    ) then raise exception 'Compte rendu quotidien ambigu' using errcode='PT409'; end if;
  end if;
  for v_old in select value from jsonb_array_elements(old.payload)
    where coalesce(value->>v_link,'') ~ '^auto:(listen|coach):[^:]+:[0-9]{4}-[0-9]{2}-[0-9]{2}:[1-9][0-9]?$'
  loop
    if jsonb_typeof(new.payload) is distinct from 'array' then
      raise exception 'Compte rendu quotidien protégé' using errcode='PT409';
    end if;
    select value into v_new from jsonb_array_elements(new.payload)
      where value->>v_link=v_old->>v_link and value->>'id'=v_old->>'id' limit 1;
    if (select count(*) from jsonb_array_elements(new.payload) x
      where x->>v_link=v_old->>v_link or x->>'id'=v_old->>'id')<>1
      or (old.state_key='taskHistory' and
        (select count(*) from jsonb_array_elements(old.payload) x
          where x->>v_link=v_old->>v_link or x->>'id'=v_old->>'id')>1) then
      -- Legacy journals may already contain several entries for one task.
      -- Permit an unrelated update only when that entire conflicting set is
      -- unchanged. Never remove, rewrite, or add to the ambiguous evidence.
      if old.state_key='taskHistory' then
        select jsonb_agg(x order by x) into v_before from jsonb_array_elements(old.payload) x
          where x->>v_link=v_old->>v_link or x->>'id'=v_old->>'id';
        select jsonb_agg(x order by x) into v_after from jsonb_array_elements(new.payload) x
          where x->>v_link=v_old->>v_link or x->>'id'=v_old->>'id';
        if v_before is not distinct from v_after then continue; end if;
      end if;
      raise exception 'Compte rendu quotidien ambigu' using errcode='PT409';
    end if;
    if v_new is distinct from v_old then
      -- An observation still in progress may be corrected by an authorized
      -- editor. Preserve its identity and lock the task/journal before deciding.
      if old.state_key in ('qualityHistory','coachingHistory') and v_new is not null and
        (v_new - array['notes','positives','corrections','followup','score','category','evaluator','coach','objective','content','result','observedAt'])
          is not distinct from
        (v_old - array['notes','positives','corrections','followup','score','category','evaluator','coach','objective','content','result','observedAt']) then
        begin
          select payload into v_tasks from public.crm_state where state_key='tasks' for share nowait;
          select payload into v_journal from public.crm_state where state_key='taskHistory' for share nowait;
        exception when lock_not_available then raise exception 'Enregistrement simultané, réessaie' using errcode='PT503'; end;
        select t into v_task from jsonb_array_elements(coalesce(v_tasks,'[]')) t where t->>'id'=v_old->>v_link;
        if v_task->>'status'='En cours' and jsonb_typeof(v_journal)='array' and not exists(
          select 1 from jsonb_array_elements(v_journal) h where h->>'taskId'=v_old->>v_link
        ) then continue; end if;
      end if;
      raise exception 'Compte rendu quotidien protégé' using errcode='PT409';
    end if;
  end loop;
  return new;
end $function$
;
