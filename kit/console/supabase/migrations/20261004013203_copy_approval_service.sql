-- Durable copy review only. Production configuration and content-validation
-- importers remain required; authenticated callers cannot supply either truth.
create table private.copy_approval_contexts (
 client_id text not null references public.clients(id) on delete restrict,
 page_type text not null check(page_type ~ '^[a-z0-9-]+$'), zone_id text not null check(zone_id ~ '^[a-z0-9-]+$'), slot_id text not null check(slot_id ~ '^[a-z0-9-]+$'), locale text not null,
 policy_revisions jsonb not null check (jsonb_typeof(policy_revisions)='object'),
 allowed_placeholders text[] not null default '{}',
 context_version bigint not null generated always as identity unique,
 source_reference text not null check(length(btrim(source_reference)) between 1 and 256),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(client_id,page_type,zone_id,slot_id,locale)
);
create function private.advance_copy_context() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 new.context_version:=nextval(pg_get_serial_sequence('private.copy_approval_contexts','context_version'));
 new.recorded_at:=clock_timestamp(); return new;
end $$;
create trigger advance_copy_context before update on private.copy_approval_contexts for each row execute function private.advance_copy_context();

create table private.copy_approval_submissions (
 submission_id uuid primary key default gen_random_uuid(),
 client_id text not null references public.clients(id) on delete restrict,
 variant_id text not null, page_type text not null check(page_type ~ '^[a-z0-9-]+$'), zone_id text not null check(zone_id ~ '^[a-z0-9-]+$'), slot_id text not null check(slot_id ~ '^[a-z0-9-]+$'), locale text not null,
 copy_text text not null check(length(copy_text) between 1 and 10000),
 tags jsonb not null, dependencies jsonb not null, assisted_by jsonb,
 drafted_by uuid not null references auth.users(id) on delete restrict,
 -- Session IDs are immutable audit values, not FKs that prevent Auth sign-out cleanup.
 drafted_session_id uuid not null, drafted_at timestamptz not null default clock_timestamp(),
 request_id text not null,
 state text not null default 'submitted' check(state in ('submitted','approved','rejected')),
 state_version bigint not null default 1,
 approval_by uuid references auth.users(id) on delete restrict,
 approval_session_id uuid, approval_at timestamptz, review_by date, approval_context_version bigint,
 check((state='approved' and approval_by is not null and approval_session_id is not null and approval_at is not null and review_by is not null and approval_context_version is not null)
    or (state<>'approved' and approval_by is null and approval_session_id is null and approval_at is null and review_by is null and approval_context_version is null)),
 unique(client_id,drafted_by,request_id), unique(client_id,variant_id)
);
create index copy_approval_submissions_store on private.copy_approval_submissions(client_id,drafted_at desc);
-- A trusted content checker must attest to this immutable submission at the exact
-- context revision. No semantic prose classifier is invented in SQL. Missing proof
-- blocks submission and approval; these rows are only synthetic fixtures until an importer exists.
create table private.copy_approval_validations (
 client_id text not null references public.clients(id) on delete restrict, variant_id text not null,
 content jsonb not null, context_version bigint not null,
 source_reference text not null check(length(btrim(source_reference)) between 1 and 256),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(client_id,variant_id,context_version)
);
create table private.copy_approval_events (
 event_id uuid primary key default gen_random_uuid(),
 submission_id uuid not null references private.copy_approval_submissions(submission_id) on delete restrict,
 client_id text not null references public.clients(id) on delete restrict,
 event_kind text not null check(event_kind in ('submitted','approved','rejected')),
 actor_user_id uuid not null references auth.users(id) on delete restrict,
 actor_session_id uuid not null, request_id text not null,
 state_version bigint not null, request_payload jsonb not null, receipt jsonb not null,
 recorded_at timestamptz not null default clock_timestamp(),
 unique(client_id,actor_user_id,request_id), unique(submission_id,state_version)
);
revoke all on table private.copy_approval_contexts, private.copy_approval_submissions, private.copy_approval_validations, private.copy_approval_events from public, anon, authenticated;

create function private.copy_approval_actor(p_client_id text,p_roles text[],p_lock boolean default true)
returns table(user_id uuid,session_id uuid,role text)
language plpgsql security definer set search_path='' as $$
declare v_session uuid;
begin
 if auth.uid() is null or p_client_id is null or length(p_client_id) not between 1 and 128 or p_client_id<>btrim(p_client_id) then raise exception 'copy authority required' using errcode='42501'; end if;
 begin v_session:=nullif(auth.jwt()->>'session_id','')::uuid; exception when invalid_text_representation then raise exception 'copy authority required' using errcode='42501'; end;
 if p_lock then
  select m.user_id,s.id,m.role into user_id,session_id,role from public.memberships m join auth.sessions s on s.id=v_session and s.user_id=m.user_id
  where m.client_id=p_client_id and m.user_id=auth.uid() and m.role=any(p_roles) and (s.not_after is null or s.not_after>clock_timestamp()) for share of m,s;
 else
  select m.user_id,s.id,m.role into user_id,session_id,role from public.memberships m join auth.sessions s on s.id=v_session and s.user_id=m.user_id
  where m.client_id=p_client_id and m.user_id=auth.uid() and m.role=any(p_roles) and (s.not_after is null or s.not_after>clock_timestamp());
 end if;
 if not found then raise exception 'copy authority required' using errcode='42501'; end if;
 -- Time can pass while FOR SHARE waits even when no row value changes.
 if p_lock and not exists(select 1 from auth.sessions s where s.id=v_session and s.user_id=auth.uid() and (s.not_after is null or s.not_after>clock_timestamp())) then
  raise exception 'copy authority required' using errcode='42501';
 end if;
 if role='merchant' and not private.has_verified_merchant_authority(p_client_id,user_id,session_id) then raise exception 'current verified merchant authority required' using errcode='42501'; end if;
 return next;
end $$;

create function private.copy_text_is_allowed(p_text text,p_allowed text[]) returns boolean
language plpgsql immutable security definer set search_path='' as $$
declare token text;
begin
 if p_text is null or length(p_text) not between 1 and 10000 or p_allowed is null then return false; end if;
 if regexp_replace(p_text,'\{\{[a-z0-9-]+\}\}','','g') ~ '\{\{|\}\}' then return false; end if;
 for token in select (regexp_matches(p_text,'\{\{([a-z0-9-]+)\}\}','g'))[1] loop
  if not token=any(p_allowed) then return false; end if;
 end loop;
 return true;
end $$;

create function private.assert_copy_context(p_client_id text,p_page_type text,p_zone_id text,p_slot_id text,p_locale text,p_dependencies jsonb,p_text text)
returns private.copy_approval_contexts language plpgsql security definer set search_path='' as $$
declare context_row private.copy_approval_contexts%rowtype; policies jsonb;
begin
 select * into context_row from private.copy_approval_contexts c where (c.client_id,c.page_type,c.zone_id,c.slot_id,c.locale)=(p_client_id,p_page_type,p_zone_id,p_slot_id,p_locale) for share;
 if not found then raise exception 'current copy context required' using errcode='23503'; end if;
 select coalesce(jsonb_object_agg(x->>'policy',x->>'revision'),'{}'::jsonb) into policies from jsonb_array_elements(p_dependencies) x;
 if jsonb_array_length(p_dependencies)<>(select count(*) from jsonb_object_keys(context_row.policy_revisions)) or context_row.policy_revisions<>policies then raise exception 'copy policy dependencies are not current' using errcode='22023'; end if;
 if not private.copy_text_is_allowed(p_text,context_row.allowed_placeholders) then raise exception 'copy text or placeholders are invalid' using errcode='22023'; end if;
 return context_row;
end $$;

create function private.copy_submission_receipt(p_submission private.copy_approval_submissions)
returns table(submission_id uuid,state text,state_version bigint,variant jsonb,approval jsonb,effective_eligible boolean,effective_reason text)
language sql stable security definer set search_path='' as $$
 select p_submission.submission_id,p_submission.state,p_submission.state_version,
 jsonb_build_object('id',p_submission.variant_id,'clientId',p_submission.client_id,'slot',jsonb_build_object('pageType',p_submission.page_type,'zoneId',p_submission.zone_id,'slotId',p_submission.slot_id),
 'locale',p_submission.locale,'text',p_submission.copy_text,'tags',p_submission.tags,'dependsOn',p_submission.dependencies,
 'status',case when p_submission.state='submitted' then 'draft' else p_submission.state end,
 'drafted',jsonb_build_object('by',p_submission.drafted_by::text,'at',to_char(p_submission.drafted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) || case when p_submission.assisted_by is null then '{}'::jsonb else jsonb_build_object('assistedBy',p_submission.assisted_by) end,
 'approval',a.value),a.value,reason.value is null,reason.value
 from (select case when p_submission.state='approved' then jsonb_build_object('by',p_submission.approval_by::text,'at',to_char(p_submission.approval_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'reviewBy',to_char(p_submission.review_by,'YYYY-MM-DD')) else null end as value) a
 left join private.copy_approval_contexts c on (c.client_id,c.page_type,c.zone_id,c.slot_id,c.locale)=(p_submission.client_id,p_submission.page_type,p_submission.zone_id,p_submission.slot_id,p_submission.locale)
 cross join lateral (select case when p_submission.state<>'approved' then 'not_approved'
 when p_submission.review_by < (statement_timestamp() at time zone 'UTC')::date then 'review_by_expired'
 when c.client_id is null then 'context_missing'
 when c.context_version<>p_submission.approval_context_version then 'context_changed'
 when not exists(select 1 from private.copy_approval_validations v where v.client_id=p_submission.client_id and v.variant_id=p_submission.variant_id and v.context_version=c.context_version and v.content=jsonb_build_object('id',p_submission.variant_id,'clientId',p_submission.client_id,'slot',jsonb_build_object('pageType',p_submission.page_type,'zoneId',p_submission.zone_id,'slotId',p_submission.slot_id),'locale',p_submission.locale,'text',p_submission.copy_text,'tags',p_submission.tags,'dependsOn',p_submission.dependencies)) then 'content_validation_missing'
 else null end as value) reason
$$;
create function private.saved_copy_receipt(p_receipt jsonb)
returns table(submission_id uuid,state text,state_version bigint,variant jsonb,approval jsonb,effective_eligible boolean,effective_reason text)
language sql immutable security definer set search_path='' as $$
 select (p_receipt->>'submission_id')::uuid,p_receipt->>'state',(p_receipt->>'state_version')::bigint,p_receipt->'variant',nullif(p_receipt->'approval','null'::jsonb),(p_receipt->>'effective_eligible')::boolean,p_receipt->>'effective_reason'
$$;

create function private.submit_copy_for_approval(p_client_id text,p_request_id text,p_expected_version bigint,p_variant jsonb)
returns table(submission_id uuid,state text,state_version bigint,variant jsonb,approval jsonb,effective_eligible boolean,effective_reason text)
language plpgsql security definer set search_path='' as $$
declare actor record; v_row private.copy_approval_submissions%rowtype; v_slot jsonb; dependencies jsonb; payload jsonb; event_row private.copy_approval_events%rowtype; snapshot jsonb; context_row private.copy_approval_contexts%rowtype;
begin
 -- Same order as merchant grant/withdrawal. Also serializes duplicate request keys.
 perform private.lock_merchant_identity();
 select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal'],false);
 if p_request_id is null or length(p_request_id) not between 1 and 128 or p_request_id<>btrim(p_request_id) or p_expected_version is distinct from 0::bigint then raise exception 'invalid copy submission request' using errcode='22023'; end if;
 if jsonb_typeof(p_variant) is distinct from 'object' or octet_length(p_variant::text)>16384 then raise exception 'invalid copy variant' using errcode='22023'; end if;
 v_slot:=p_variant->'slot'; dependencies:=p_variant->'dependsOn';
 if coalesce(p_variant->>'clientId','')<>p_client_id or coalesce(p_variant->>'status','')<>'draft' or (p_variant->'approval') is distinct from 'null'::jsonb
 or jsonb_typeof(v_slot) is distinct from 'object' or jsonb_typeof(dependencies) is distinct from 'array' or jsonb_typeof(p_variant->'tags') is distinct from 'array'
 or jsonb_typeof(p_variant->'drafted'->'by') is distinct from 'string' or jsonb_typeof(p_variant->'drafted'->'at') is distinct from 'string'
 or jsonb_typeof(p_variant->'drafted') is distinct from 'object' or jsonb_typeof(p_variant->'text') is distinct from 'string'
 or exists(select 1 from jsonb_object_keys(p_variant) k where k not in ('id','clientId','slot','locale','text','tags','dependsOn','status','drafted','approval'))
 then raise exception 'invalid copy variant' using errcode='22023'; end if;
 if exists(select 1 from jsonb_array_elements(p_variant->'tags') x where jsonb_typeof(x)<>'string')
 or exists(select 1 from jsonb_array_elements(dependencies) x where jsonb_typeof(x) is distinct from 'object' or jsonb_typeof(x->'policy') is distinct from 'string' or jsonb_typeof(x->'revision') is distinct from 'string' or length(x->>'policy')=0 or length(x->>'revision')=0)
 or exists(select 1 from jsonb_each(jsonb_build_object('id',p_variant->'id','page',v_slot->'pageType','zone',v_slot->'zoneId','slot',v_slot->'slotId','locale',p_variant->'locale')) x where jsonb_typeof(x.value) is distinct from 'string' or length(x.value#>>'{}') not between 1 and 128)
 or (p_variant->'drafted' ? 'assistedBy' and (jsonb_typeof(p_variant->'drafted'->'assistedBy') is distinct from 'object' or jsonb_typeof(p_variant->'drafted'->'assistedBy'->'model') is distinct from 'string'))
 then raise exception 'invalid copy variant' using errcode='22023'; end if;
 -- Caller draft actor/time are ignored; assistance is reported provenance only.
 payload:=jsonb_build_object('action','submit','expectedVersion',0,'variant',p_variant-'drafted','assistedBy',p_variant->'drafted'->'assistedBy');
 select * into event_row from private.copy_approval_events e where e.client_id=p_client_id and e.actor_user_id=actor.user_id and e.request_id=p_request_id;
 if found then
  perform private.copy_approval_actor(p_client_id,array['operator','principal']);
  if event_row.request_payload<>payload then raise exception 'copy submission replay conflict' using errcode='22023'; end if;
  return query select * from private.saved_copy_receipt(event_row.receipt); return;
 end if;
 select * into context_row from private.assert_copy_context(p_client_id,v_slot->>'pageType',v_slot->>'zoneId',v_slot->>'slotId',p_variant->>'locale',dependencies,p_variant->>'text');
 perform 1 from private.copy_approval_validations v where v.client_id=p_client_id and v.variant_id=p_variant->>'id' and v.context_version=context_row.context_version and v.content=p_variant-'drafted'-'status'-'approval' for share;
 if not found then raise exception 'trusted content validation required' using errcode='23503'; end if;
 select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal']);
 insert into private.copy_approval_submissions(client_id,variant_id,page_type,zone_id,slot_id,locale,copy_text,tags,dependencies,assisted_by,drafted_by,drafted_session_id,request_id)
 values(p_client_id,p_variant->>'id',v_slot->>'pageType',v_slot->>'zoneId',v_slot->>'slotId',p_variant->>'locale',p_variant->>'text',p_variant->'tags',dependencies,p_variant->'drafted'->'assistedBy',actor.user_id,actor.session_id,p_request_id) returning * into v_row;
 select to_jsonb(r) into snapshot from private.copy_submission_receipt(v_row) r;
 insert into private.copy_approval_events(submission_id,client_id,event_kind,actor_user_id,actor_session_id,request_id,state_version,request_payload,receipt)
 values(v_row.submission_id,p_client_id,'submitted',actor.user_id,actor.session_id,p_request_id,v_row.state_version,payload,snapshot);
 return query select * from private.saved_copy_receipt(snapshot);
end $$;

create function private.decide_copy_approval(p_client_id text,p_submission_id uuid,p_request_id text,p_expected_version bigint,p_action text,p_review_by text)
returns table(submission_id uuid,state text,state_version bigint,variant jsonb,approval jsonb,effective_eligible boolean,effective_reason text)
language plpgsql security definer set search_path='' as $$
declare actor record; v_row private.copy_approval_submissions%rowtype; context_row private.copy_approval_contexts%rowtype; review_date date; event_row private.copy_approval_events%rowtype; payload jsonb; snapshot jsonb; eligible boolean;
begin
 perform private.lock_merchant_identity();
 select * into actor from private.copy_approval_actor(p_client_id,array['merchant'],false);
 if p_submission_id is null or p_request_id is null or length(p_request_id) not between 1 and 128 or p_request_id<>btrim(p_request_id) or p_action is null or p_action not in ('approve','reject') or p_expected_version is null or p_expected_version<1 then raise exception 'invalid copy decision request' using errcode='22023'; end if;
 payload:=jsonb_build_object('action',p_action,'submissionId',p_submission_id,'expectedVersion',p_expected_version,'reviewBy',p_review_by);
 select * into event_row from private.copy_approval_events e where e.client_id=p_client_id and e.actor_user_id=actor.user_id and e.request_id=p_request_id;
 if found then
  perform private.copy_approval_actor(p_client_id,array['merchant']);
  if event_row.request_payload<>payload then raise exception 'copy decision replay conflict' using errcode='22023'; end if;
  return query select * from private.saved_copy_receipt(event_row.receipt); return;
 end if;
 select * into v_row from private.copy_approval_submissions s where s.submission_id=p_submission_id and s.client_id=p_client_id for update;
 if not found then raise exception 'copy submission not found' using errcode='42501'; end if;
 select r.effective_eligible into eligible from private.copy_submission_receipt(v_row) r;
 if v_row.state_version<>p_expected_version or (p_action='reject' and v_row.state<>'submitted') or (p_action='approve' and (v_row.state='rejected' or (v_row.state='approved' and eligible))) then raise exception 'copy decision expected state is stale' using errcode='40001'; end if;
 if p_action='approve' then
  select * into context_row from private.assert_copy_context(p_client_id,v_row.page_type,v_row.zone_id,v_row.slot_id,v_row.locale,v_row.dependencies,v_row.copy_text);
  perform 1 from private.copy_approval_validations v where v.client_id=p_client_id and v.variant_id=v_row.variant_id and v.context_version=context_row.context_version and v.content=(select r.variant-'drafted'-'status'-'approval' from private.copy_submission_receipt(v_row) r) for share;
  if not found then raise exception 'trusted content validation required' using errcode='23503'; end if;
 end if;
 -- Check authority and the calendar after every potentially blocking content lock.
 select * into actor from private.copy_approval_actor(p_client_id,array['merchant']);
 if p_action='approve' then
  if p_review_by is null or p_review_by !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'review-by must be a UTC date' using errcode='22023'; end if;
  begin review_date:=p_review_by::date; exception when datetime_field_overflow or invalid_datetime_format then raise exception 'review-by must be a UTC date' using errcode='22023'; end;
  if review_date < (clock_timestamp() at time zone 'UTC')::date then raise exception 'review-by is already expired' using errcode='22023'; end if;
  update private.copy_approval_submissions s set state='approved',state_version=s.state_version+1,approval_by=actor.user_id,approval_session_id=actor.session_id,approval_at=clock_timestamp(),review_by=review_date,approval_context_version=context_row.context_version where s.submission_id=v_row.submission_id returning s.* into v_row;
 else
  if p_review_by is not null then raise exception 'rejection has no review-by date' using errcode='22023'; end if;
  update private.copy_approval_submissions s set state='rejected',state_version=s.state_version+1 where s.submission_id=v_row.submission_id returning s.* into v_row;
 end if;
 select to_jsonb(r) into snapshot from private.copy_submission_receipt(v_row) r;
 insert into private.copy_approval_events(submission_id,client_id,event_kind,actor_user_id,actor_session_id,request_id,state_version,request_payload,receipt)
 values(v_row.submission_id,p_client_id,v_row.state,actor.user_id,actor.session_id,p_request_id,v_row.state_version,payload,snapshot);
 return query select * from private.saved_copy_receipt(snapshot);
end $$;

create function private.read_effective_copy_approvals(p_client_id text)
returns table(submission_id uuid,state text,state_version bigint,variant jsonb,approval jsonb,effective_eligible boolean,effective_reason text)
language plpgsql stable security definer set search_path='' as $$
begin
 perform private.copy_approval_actor(p_client_id,array['operator','principal','merchant'],false);
 return query select r.* from private.copy_approval_submissions s cross join lateral private.copy_submission_receipt(s) r where s.client_id=p_client_id order by s.drafted_at desc;
end $$;

-- Only these private entrypoints are executable by authenticated callers. Every
-- one checks authority itself, including when reached directly outside PostgREST.
revoke all on function private.advance_copy_context(), private.copy_approval_actor(text,text[],boolean), private.copy_text_is_allowed(text,text[]), private.assert_copy_context(text,text,text,text,text,jsonb,text), private.copy_submission_receipt(private.copy_approval_submissions), private.saved_copy_receipt(jsonb), private.submit_copy_for_approval(text,text,bigint,jsonb), private.decide_copy_approval(text,uuid,text,bigint,text,text), private.read_effective_copy_approvals(text) from public,anon,authenticated;
grant execute on function private.submit_copy_for_approval(text,text,bigint,jsonb), private.decide_copy_approval(text,uuid,text,bigint,text,text), private.read_effective_copy_approvals(text) to authenticated;
create function public.submit_copy_for_approval(p_client_id text,p_request_id text,p_expected_version bigint,p_variant jsonb)
returns table(submission_id uuid,state text,state_version bigint,variant jsonb,approval jsonb,effective_eligible boolean,effective_reason text)
language sql volatile security invoker set search_path='' as $$ select * from private.submit_copy_for_approval(p_client_id,p_request_id,p_expected_version,p_variant) $$;
create function public.decide_copy_approval(p_client_id text,p_submission_id uuid,p_request_id text,p_expected_version bigint,p_action text,p_review_by text default null)
returns table(submission_id uuid,state text,state_version bigint,variant jsonb,approval jsonb,effective_eligible boolean,effective_reason text)
language sql volatile security invoker set search_path='' as $$ select * from private.decide_copy_approval(p_client_id,p_submission_id,p_request_id,p_expected_version,p_action,p_review_by) $$;
create function public.read_effective_copy_approvals(p_client_id text)
returns table(submission_id uuid,state text,state_version bigint,variant jsonb,approval jsonb,effective_eligible boolean,effective_reason text)
language sql stable security invoker set search_path='' as $$ select * from private.read_effective_copy_approvals(p_client_id) $$;
revoke all on function public.submit_copy_for_approval(text,text,bigint,jsonb), public.decide_copy_approval(text,uuid,text,bigint,text,text), public.read_effective_copy_approvals(text) from public,anon;
grant execute on function public.submit_copy_for_approval(text,text,bigint,jsonb), public.decide_copy_approval(text,uuid,text,bigint,text,text), public.read_effective_copy_approvals(text) to authenticated;
