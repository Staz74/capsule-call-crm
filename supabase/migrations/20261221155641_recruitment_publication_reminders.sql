-- Suivi manuel des publications. Aucun accès aux comptes des sites.
create function public.crm_publication_can_manage() returns boolean
language sql stable security invoker set search_path='' as $$
 select coalesce(public.crm_recruitment_can_manage()
   and ((select auth.jwt())->'app_metadata'->>'role') in ('admin','rh'),false);
$$;
create table public.crm_recruitment_channels (
 id uuid primary key default gen_random_uuid(),
 country text not null check(length(btrim(country)) between 1 and 100),
 name text not null check(length(btrim(name)) between 1 and 140),
 kind text not null check(kind in ('site','facebook')),
 url text not null check(length(url)<=2048 and url ~ '^https://[^/@?#[:space:]]+([/?#][^[:space:]]*)?$'),
 reference_note text not null default '',
 state text not null check(state in ('active','paused','reserve','budget')),
 updated_at timestamptz not null default now(),
 unique(kind,country,name),
 check(kind<>'facebook' or url ~ '^https://(www\.)?facebook\.com/groups/[^/?#[:space:]]+')
);
create table public.crm_recruitment_channel_jobs (
 id uuid primary key default gen_random_uuid(),
 channel_id uuid not null references public.crm_recruitment_channels(id),
 job text not null check(length(btrim(job)) between 1 and 120),
 occupation text check(occupation in ('teleprospection','conseiller')),
 cadence_days integer not null check(cadence_days between 1 and 365),
 enabled boolean not null default true,
 progress text not null default 'todo' check(progress in ('todo','review','done','blocked')),
 last_event_on date, next_due_on date, blocked_reason text not null default '',
 unique(channel_id,job)
);
create unique index crm_recruitment_channel_url_unique on public.crm_recruitment_channels
 (lower(regexp_replace(split_part(url,'?',1), '/+$', '')));
create table public.crm_recruitment_publication_events (
 id uuid primary key default gen_random_uuid(),
 request_id uuid not null unique,
 job_id uuid not null references public.crm_recruitment_channel_jobs(id),
 campaign_id uuid references public.crm_recruitment_campaigns(id) on delete restrict,
 event_type text not null check(event_type in ('review','new','renewed','blocked')),
 event_on date not null, public_url text not null default '',
 reason text not null default '', next_date date,
 recorded_by uuid not null references auth.users(id), created_at timestamptz not null default now()
);
create index on public.crm_recruitment_publication_events(job_id,created_at desc);
alter table public.crm_recruitment_campaigns add column channel_job_id uuid
 references public.crm_recruitment_channel_jobs(id);
create unique index crm_recruitment_one_current_channel_job on public.crm_recruitment_campaigns(channel_job_id)
 where channel_job_id is not null and status='active';
alter table public.crm_recruitment_campaigns add column applications_known boolean;
alter table public.crm_recruitment_campaigns add column facebook_comments_total integer check(facebook_comments_total>=0);
alter table public.crm_recruitment_channels enable row level security;
alter table public.crm_recruitment_channel_jobs enable row level security;
alter table public.crm_recruitment_publication_events enable row level security;
revoke all on public.crm_recruitment_channels,
 public.crm_recruitment_channel_jobs, public.crm_recruitment_publication_events from anon, authenticated;
grant select on public.crm_recruitment_channels,public.crm_recruitment_channel_jobs,
 public.crm_recruitment_publication_events to authenticated;
create policy channel_read on public.crm_recruitment_channels for select to authenticated using(public.crm_publication_can_manage());
create policy job_read on public.crm_recruitment_channel_jobs for select to authenticated using(public.crm_publication_can_manage());
create policy publication_read on public.crm_recruitment_publication_events for select to authenticated using(public.crm_publication_can_manage());

-- Les valeurs initiales sont des repères éditables, pas des limites techniques.
with channels(country,name,kind,url,note,state,job) as (values
 ('Madagascar','Asako','site','https://www.asako.mg/tarifs','Gratuit · 2 annonces/mois · 30 jours · 50 candidatures par annonce','active','Téléprospection'),
 ('Madagascar','Jobiglo','site','https://mg.jobiglo.com/employeurs','Gratuit · publications illimitées annoncées','active','Téléprospection'),
 ('Madagascar','Ikandra','site','https://ikandra.mg/guide-recruteurs','Test gratuit complémentaire · quota à confirmer','active','Téléprospection'),
 ('Madagascar','PortalJob','site','https://www.portaljob-madagascar.com/','Première annonce gratuite à confirmer','paused','Téléprospection'),
 ('Côte d’Ivoire','Emploi.ci','site','https://www.emploi.ci/recrutement','Basic gratuit · 3 annonces/mois · Abidjan · budget à valider','budget','Conseiller'),
 ('Sénégal','JobSenegal','site','https://jobsenegal.com/publier','Gratuit · 5 annonces/mois · réserve','reserve','Téléprospection'),
 ('Madagascar','Centre Appel Madagascar','facebook','https://www.facebook.com/groups/3368288330007119','Publication manuelle dans le groupe','active','Téléprospection')
), inserted as (
 insert into public.crm_recruitment_channels(country,name,kind,url,reference_note,state)
 select country,name,kind,url,note,state from channels returning id,country,name,kind
)
insert into public.crm_recruitment_channel_jobs(channel_id,job,occupation,cadence_days,next_due_on)
select i.id,c.job,case when c.job='Conseiller' then 'conseiller' else 'teleprospection' end,7,(now() at time zone 'Europe/Zurich')::date
from inserted i join channels c using(country,name,kind);

create function public.crm_publication_save_channel(p_id uuid,p_data jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare cid uuid; j jsonb; jid uuid; seen uuid[] := '{}';
begin
 if not public.crm_publication_can_manage() then raise exception 'not_allowed'; end if;
 if jsonb_typeof(p_data->'jobs') is distinct from 'array' or jsonb_array_length(p_data->'jobs')=0 then raise exception 'jobs_required'; end if;
 if p_id is null then
  insert into public.crm_recruitment_channels(country,name,kind,url,reference_note,state)
  values(btrim(p_data->>'country'),btrim(p_data->>'name'),p_data->>'kind',p_data->>'url',coalesce(p_data->>'reference_note',''),p_data->>'state') returning id into cid;
 else
  update public.crm_recruitment_channels set country=btrim(p_data->>'country'),name=btrim(p_data->>'name'),
   kind=p_data->>'kind',url=p_data->>'url',reference_note=coalesce(p_data->>'reference_note',''),state=p_data->>'state',updated_at=now()
  where id=p_id returning id into cid;
  if cid is null then raise exception 'channel_not_found'; end if;
 end if;
 for j in select value from jsonb_array_elements(p_data->'jobs') loop
  jid := nullif(j->>'id','')::uuid;
  if jid is null then
   insert into public.crm_recruitment_channel_jobs(channel_id,job,occupation,cadence_days,enabled,next_due_on)
   values(cid,btrim(j->>'job'),nullif(j->>'occupation',''),(j->>'cadence_days')::integer,coalesce((j->>'enabled')::boolean,true),(now() at time zone 'Europe/Zurich')::date) returning id into jid;
  else
   update public.crm_recruitment_channel_jobs set job=btrim(j->>'job'),occupation=nullif(j->>'occupation',''),cadence_days=(j->>'cadence_days')::integer,
    enabled=coalesce((j->>'enabled')::boolean,true),
    next_due_on=case
      when progress='review' then next_due_on
      when progress in ('done','blocked') and last_event_on is not null and cadence_days is distinct from (j->>'cadence_days')::integer then last_event_on+(j->>'cadence_days')::integer
      when next_due_on is null and coalesce((j->>'enabled')::boolean,true) then (now() at time zone 'Europe/Zurich')::date
      else next_due_on end
   where id=jid and channel_id=cid;
   if not found then raise exception 'job_not_found'; end if;
  end if;
  seen := array_append(seen,jid);
 end loop;
 update public.crm_recruitment_channel_jobs set enabled=false where channel_id=cid and not(id=any(seen));
 return cid;
end $$;

create function public.crm_publication_record(p_job uuid,p_data jsonb,p_request uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare j public.crm_recruitment_channel_jobs; c public.crm_recruitment_channels;
 e public.crm_recruitment_publication_events; typ text; d date; campaign uuid; existing uuid; nxt date;
begin
 if not public.crm_publication_can_manage() then raise exception 'not_allowed'; end if;
 if p_request is null then raise exception 'request_required'; end if;
 select * into j from public.crm_recruitment_channel_jobs where id=p_job for update;
 if not found then raise exception 'job_not_found'; end if;
 select * into e from public.crm_recruitment_publication_events where request_id=p_request;
 if found then
  if e.job_id<>p_job or e.event_type is distinct from p_data->>'type'
    or e.event_on::text is distinct from p_data->>'date' then raise exception 'request_conflict'; end if;
  return e.id;
 end if;
 select * into c from public.crm_recruitment_channels where id=j.channel_id;
 typ:=p_data->>'type'; d:=(p_data->>'date')::date;
 if d is null or d>(now() at time zone 'Europe/Zurich')::date or typ not in ('review','new','renewed','blocked') then raise exception 'invalid_event'; end if;
 if coalesce(p_data->>'url','')<>'' and (p_data->>'url') !~ '^https://[^/@?#[:space:]]+([/?#][^[:space:]]*)?$' then raise exception 'invalid_url'; end if;
 if typ='blocked' then
  if coalesce(btrim(p_data->>'reason'),'')='' then raise exception 'reason_required'; end if;
  nxt:=nullif(p_data->>'next_date','')::date;
 elsif typ='review' then nxt:=coalesce(nullif(p_data->>'next_date','')::date,d+j.cadence_days);
  if nxt<=d then raise exception 'followup_date_required'; end if;
 else
  campaign:=nullif(p_data->>'campaign_id','')::uuid;
  if campaign is not null then
   select id into existing from public.crm_recruitment_campaigns
   where id=campaign and (channel_job_id=p_job or channel_job_id is null) for update;
   if existing is null then raise exception 'campaign_not_available'; end if;
   if not exists(select 1 from public.crm_recruitment_campaigns where id=campaign and status='active') then raise exception 'campaign_not_active'; end if;
   update public.crm_recruitment_campaigns set channel_job_id=p_job,
    ad_url=coalesce(nullif(p_data->>'url',''),ad_url) where id=campaign;
  elsif typ='renewed' then raise exception 'campaign_required';
  else
   -- Remplace uniquement l’annonce courante dans le CRM.
   update public.crm_recruitment_campaigns set status='ended'
   where channel_job_id=p_job and status='active';
   insert into public.crm_recruitment_campaigns(title,job_title,occupation,platform,published_on,ad_url,ad_text,cost,currency,status,created_by,channel_job_id,applications_known)
   values(left(coalesce(nullif(p_data->>'title',''),j.job||' · '||c.name),180),j.job,coalesce(nullif(p_data->>'occupation',''),j.occupation),
    c.name,d,coalesce(p_data->>'url',''),coalesce(p_data->>'ad_text',''),nullif(p_data->>'cost','')::numeric,
    coalesce(nullif(p_data->>'currency',''),'CHF'),'active',(select auth.uid()),p_job,coalesce((p_data->>'zero_known')::boolean,false))
   returning id into campaign;
  end if;
  nxt:=d+j.cadence_days;
 end if;
 insert into public.crm_recruitment_publication_events(request_id,job_id,campaign_id,event_type,event_on,public_url,reason,next_date,recorded_by)
 values(p_request,p_job,campaign,typ,d,coalesce(p_data->>'url',''),coalesce(p_data->>'reason',''),nxt,(select auth.uid())) returning * into e;
 update public.crm_recruitment_channel_jobs set progress=case typ when 'review' then 'review' when 'blocked' then 'blocked' else 'done' end,
  last_event_on=d,next_due_on=nxt,blocked_reason=case when typ='blocked' then coalesce(p_data->>'reason','') else '' end
 where id=p_job;
 return e.id;
end $$;

create function public.crm_publication_link(p_campaign uuid,p_job uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not public.crm_publication_can_manage() then raise exception 'not_allowed'; end if;
 if not exists(select 1 from public.crm_recruitment_channel_jobs where id=p_job) then raise exception 'job_not_found'; end if;
 update public.crm_recruitment_campaigns set channel_job_id=p_job
 where id=p_campaign and (channel_job_id is null or channel_job_id=p_job);
 if not found then raise exception 'campaign_not_available'; end if;
end $$;
create function public.crm_publication_counter_known() returns trigger
language plpgsql set search_path='' as $$
begin
 if new.applications_counter_version is distinct from old.applications_counter_version then new.applications_known:=true; end if;
 return new;
end $$;
create trigger crm_publication_counter_known before update on public.crm_recruitment_campaigns
for each row execute function public.crm_publication_counter_known();
create function public.crm_publication_comments(p_campaign uuid,p_total integer)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not public.crm_publication_can_manage() or p_total is null or p_total<0 then raise exception 'not_allowed_or_invalid'; end if;
 update public.crm_recruitment_campaigns a set facebook_comments_total=p_total
 from public.crm_recruitment_channel_jobs j join public.crm_recruitment_channels c on c.id=j.channel_id
 where a.id=p_campaign and a.channel_job_id=j.id and c.kind='facebook';
 if not found then raise exception 'facebook_campaign_required'; end if;
end $$;
revoke all on function public.crm_publication_can_manage(),public.crm_publication_save_channel(uuid,jsonb),
 public.crm_publication_record(uuid,jsonb,uuid),public.crm_publication_link(uuid,uuid),
 public.crm_publication_comments(uuid,integer),public.crm_publication_counter_known() from public,anon;
grant execute on function public.crm_publication_can_manage(),public.crm_publication_save_channel(uuid,jsonb),
 public.crm_publication_record(uuid,jsonb,uuid),public.crm_publication_link(uuid,uuid),
 public.crm_publication_comments(uuid,integer) to authenticated;
do $$ begin
 if exists(select 1 from pg_publication where pubname='supabase_realtime') then
  alter publication supabase_realtime add table public.crm_recruitment_channels,
   public.crm_recruitment_channel_jobs,public.crm_recruitment_publication_events;
 end if;
end $$;

-- Modifications limitées aux responsables du calendrier.
create function public.crm_recruitment_edit_campaign(p_id uuid,p_data jsonb)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not public.crm_recruitment_can_manage_calendar() then raise exception 'not_allowed'; end if;
 if coalesce(p_data->>'occupation','') not in ('teleprospection','conseiller') then raise exception 'invalid_occupation'; end if;
 update public.crm_recruitment_campaigns set
  title=p_data->>'title',job_title=p_data->>'job_title',occupation=p_data->>'occupation',
  platform=p_data->>'platform',published_on=nullif(p_data->>'published_on','')::date,
  published_timezone=p_data->>'published_timezone',ad_url=coalesce(p_data->>'ad_url',''),
  ad_text=coalesce(p_data->>'ad_text',''),cost=nullif(p_data->>'cost','')::numeric,currency=p_data->>'currency'
 where id=p_id;
 if not found then raise exception 'campaign_not_found'; end if;
end $$;

create function public.crm_recruitment_save_interview(p_id uuid,p_candidate uuid,p_data jsonb)
returns public.crm_recruitment_interviews language plpgsql security definer set search_path='' as $$
declare c public.crm_recruitment_candidates; i public.crm_recruitment_interviews;
begin
 if not public.crm_recruitment_can_manage_calendar() then raise exception 'not_allowed'; end if;
 select * into c from public.crm_recruitment_candidates where id=p_candidate for update;
 if not found or c.status not in ('preselected','interview_scheduled','interview_done','awaiting_decision') then raise exception 'candidate_not_available'; end if;
 if p_id is not null then
  select * into i from public.crm_recruitment_interviews where id=p_id and candidate_id=p_candidate for update;
  if not found or i.status not in ('scheduled','postponed') then raise exception 'interview_not_available'; end if;
  update public.crm_recruitment_interviews set starts_at=(p_data->>'starts_at')::timestamptz,
   duration_minutes=(p_data->>'duration_minutes')::integer,meet_url=coalesce(p_data->>'meet_url',''),
   participants=coalesce(p_data->>'participants',''),notes=coalesce(p_data->>'notes',''),
   time_zone=coalesce(p_data->>'time_zone','UTC'),candidate_time_zone=coalesce(p_data->>'candidate_time_zone',''),
   status='scheduled',updated_at=now() where id=p_id returning * into i;
 else
  insert into public.crm_recruitment_interviews(candidate_id,starts_at,duration_minutes,meet_url,participants,notes,time_zone,candidate_time_zone,created_by)
  values(p_candidate,(p_data->>'starts_at')::timestamptz,(p_data->>'duration_minutes')::integer,coalesce(p_data->>'meet_url',''),
   coalesce(p_data->>'participants',''),coalesce(p_data->>'notes',''),coalesce(p_data->>'time_zone','UTC'),
   coalesce(p_data->>'candidate_time_zone',''),(select auth.uid())) returning * into i;
 end if;
 update public.crm_recruitment_candidates set status='interview_scheduled',updated_at=now() where id=p_candidate;
 return i;
end $$;

create function public.crm_recruitment_interview_status(p_id uuid,p_status text)
returns void language plpgsql security definer set search_path='' as $$
declare cid uuid; i public.crm_recruitment_interviews; next_status text;
begin
 if not public.crm_recruitment_can_manage_calendar() then raise exception 'not_allowed'; end if;
 if p_status not in ('completed','no_show','cancelled','postponed') then raise exception 'invalid_status'; end if;
 select candidate_id into cid from public.crm_recruitment_interviews where id=p_id;
 if cid is null then raise exception 'interview_not_found'; end if;
 perform 1 from public.crm_recruitment_candidates where id=cid for update;
 select * into i from public.crm_recruitment_interviews where id=p_id for update;
 if i.status=p_status then return; end if;
 if i.status not in ('scheduled','postponed') then raise exception 'interview_not_available'; end if;
 update public.crm_recruitment_interviews set status=p_status,updated_at=now() where id=p_id;
 next_status:=case when p_status='completed' then 'interview_done' else 'preselected' end;
 update public.crm_recruitment_candidates set status=next_status,updated_at=now()
 where id=cid and status='interview_scheduled'
 and not exists(select 1 from public.crm_recruitment_interviews where candidate_id=cid and status='scheduled');
end $$;
revoke all on function public.crm_recruitment_edit_campaign(uuid,jsonb),
 public.crm_recruitment_save_interview(uuid,uuid,jsonb),public.crm_recruitment_interview_status(uuid,text) from public,anon;
grant execute on function public.crm_recruitment_edit_campaign(uuid,jsonb),
 public.crm_recruitment_save_interview(uuid,uuid,jsonb),public.crm_recruitment_interview_status(uuid,text) to authenticated;

-- Transfert atomique vers le parcours existant. Les droits candidats restent requis.
create function public.crm_recruitment_handoff(p_id uuid)
returns bigint language plpgsql security definer set search_path='' as $$
declare c public.crm_recruitment_candidates; active_rows jsonb; archived_rows jsonb;
 existing jsonb; linked jsonb; row_data jsonb; legacy_id bigint; role_name text; campaign_occupation text;
begin
 role_name:=((select auth.jwt())->'app_metadata'->>'role');
 if not public.crm_recruitment_can_manage()
   or not coalesce(public.crm_role_can_write_state(role_name,'candidates'),false)
   or not coalesce(public.crm_role_can_read_state(role_name,'archivedCandidates'),false)
 then raise exception 'not_allowed'; end if;
 select * into c from public.crm_recruitment_candidates where id=p_id for update;
 if not found or c.status<>'retained' then raise exception 'candidate_not_retained'; end if;
 -- Une divergence de métier doit être arbitrée avant toute écriture.
 if coalesce(c.occupation,'') not in ('teleprospection','conseiller') then
  raise sqlstate 'PT409' using message='candidate_occupation_review';
 end if;
 if c.campaign_id is not null then
  select occupation into campaign_occupation from public.crm_recruitment_campaigns where id=c.campaign_id for share;
  if not found or campaign_occupation is distinct from c.occupation then
   raise sqlstate 'PT409' using message='campaign_occupation_conflict';
  end if;
 end if;
 -- Les deux lignes sont verrouillées avant la vérification des identifiants.
 perform 1 from public.crm_state where state_key in ('archivedCandidates','candidates')
   order by state_key for update;
 select payload into active_rows from public.crm_state where state_key='candidates';
 select payload into archived_rows from public.crm_state where state_key='archivedCandidates';
 if jsonb_typeof(active_rows) is distinct from 'array' or jsonb_typeof(archived_rows) is distinct from 'array'
 then raise exception 'candidate_state_unavailable'; end if;
 if exists(select 1 from jsonb_array_elements(archived_rows) x
   where x->>'sourceCandidateId'=p_id::text or (c.legacy_candidate_id is not null and x->>'id'=c.legacy_candidate_id::text))
 then raise exception 'candidate_archived'; end if;
 if (select count(*) from jsonb_array_elements(active_rows) x where x->>'sourceCandidateId'=p_id::text)>1
 then raise exception 'candidate_link_conflict'; end if;
 select x into existing from jsonb_array_elements(active_rows) x where x->>'sourceCandidateId'=p_id::text;
 if c.legacy_candidate_id is not null then
  select x into linked from jsonb_array_elements(active_rows) x where x->>'id'=c.legacy_candidate_id::text;
  if linked is null or (nullif(linked->>'sourceCandidateId','') is not null and linked->>'sourceCandidateId'<>p_id::text)
    or (existing is not null and existing->>'id'<>c.legacy_candidate_id::text)
  then raise exception 'candidate_link_conflict'; end if;
  existing:=linked;
 end if;
 if existing is not null then
  if coalesce(existing->>'id','') !~ '^[0-9]{1,15}$' then raise exception 'invalid_legacy_id'; end if;
  legacy_id:=(existing->>'id')::bigint;
  if (select count(*) from jsonb_array_elements(active_rows) x where x->>'id'=legacy_id::text)<>1
    or exists(select 1 from jsonb_array_elements(archived_rows) x where x->>'id'=legacy_id::text)
  then raise exception 'candidate_link_conflict'; end if;
  if nullif(existing->>'occupation','') is not null and existing->>'occupation'<>c.occupation then
   raise sqlstate 'PT409' using message='candidate_occupation_conflict';
  end if;
  row_data:=existing||jsonb_build_object('sourceCandidateId',p_id);
  if coalesce(existing->>'occupation','')='' and c.occupation is not null then
   row_data:=row_data||jsonb_build_object('occupation',c.occupation);
  end if;
  if row_data is distinct from existing then
   select jsonb_agg(case when x->>'id'=legacy_id::text then row_data else x end order by n)
    into active_rows from jsonb_array_elements(active_rows) with ordinality a(x,n);
  end if;
 else
  select greatest(floor(extract(epoch from clock_timestamp())*1000)::bigint,
    coalesce(max(case when x->>'id' ~ '^[0-9]{1,15}$' then (x->>'id')::bigint end),0)+1)
   into legacy_id from jsonb_array_elements(active_rows||archived_rows) x;
  if legacy_id>=9007199254740991 then raise exception 'invalid_legacy_id'; end if;
  row_data:=jsonb_build_object('id',legacy_id,'sourceCandidateId',p_id,
   'name',btrim(concat_ws(' ',nullif(c.last_name,''),nullif(c.first_name,''))),
   'lastName',c.last_name,'firstName',c.first_name,'email',c.email,'phone',c.phone,
   'whatsapp','','plannedDate',(now() at time zone 'Europe/Zurich')::date,
   'discordJoined','Non renseigné','manager','À attribuer','status','En attente',
   'initials',upper(left(coalesce(nullif(c.last_name,''),' '),1)||left(coalesce(nullif(c.first_name,''),' '),1)),
   'color','#40383A','notes',c.notes,'occupation',c.occupation,'role',c.job_title,'createdAt',now());
  active_rows:=jsonb_build_array(row_data)||active_rows;
 end if;
 update public.crm_state set payload=active_rows,updated_at=now(),updated_by=(select auth.uid())
 where state_key='candidates';
 update public.crm_recruitment_candidates set legacy_candidate_id=legacy_id,updated_at=now() where id=p_id;
 return legacy_id;
end $$;
revoke all on function public.crm_recruitment_handoff(uuid) from public,anon;
grant execute on function public.crm_recruitment_handoff(uuid) to authenticated;
