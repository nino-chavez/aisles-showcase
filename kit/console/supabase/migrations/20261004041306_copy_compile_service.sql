-- Immutable compile preparation only. Workflows still own compile jobs; this
-- service does not choose a provider, budget, catalog snapshot or renderer.

-- Eligibility is clock-sensitive. statement_timestamp() can be stale after a
-- lock wait, so the shared receipt helper must consult the wall clock.
create or replace function private.copy_submission_receipt(p_submission private.copy_approval_submissions)
returns table(submission_id uuid,state text,state_version bigint,variant jsonb,approval jsonb,effective_eligible boolean,effective_reason text)
language sql volatile security definer set search_path='' as $$
 select p_submission.submission_id,p_submission.state,p_submission.state_version,
 jsonb_build_object('id',p_submission.variant_id,'clientId',p_submission.client_id,'slot',jsonb_build_object('pageType',p_submission.page_type,'zoneId',p_submission.zone_id,'slotId',p_submission.slot_id),
 'locale',p_submission.locale,'text',p_submission.copy_text,'tags',p_submission.tags,'dependsOn',p_submission.dependencies,
 'status',case when p_submission.state='submitted' then 'draft' else p_submission.state end,
 'drafted',jsonb_build_object('by',p_submission.drafted_by::text,'at',to_char(p_submission.drafted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) || case when p_submission.assisted_by is null then '{}'::jsonb else jsonb_build_object('assistedBy',p_submission.assisted_by) end,
 'approval',a.value),a.value,reason.value is null,reason.value
 from (select case when p_submission.state='approved' then jsonb_build_object('by',p_submission.approval_by::text,'at',to_char(p_submission.approval_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'reviewBy',to_char(p_submission.review_by,'YYYY-MM-DD')) else null end as value) a
 left join private.copy_approval_contexts c on (c.client_id,c.page_type,c.zone_id,c.slot_id,c.locale)=(p_submission.client_id,p_submission.page_type,p_submission.zone_id,p_submission.slot_id,p_submission.locale)
 cross join lateral (select case when p_submission.state<>'approved' then 'not_approved'
 when p_submission.review_by < (clock_timestamp() at time zone 'UTC')::date then 'review_by_expired'
 when c.client_id is null then 'context_missing'
 when c.context_version<>p_submission.approval_context_version then 'context_changed'
 when not exists(select 1 from private.copy_approval_validations v where v.client_id=p_submission.client_id and v.variant_id=p_submission.variant_id and v.context_version=c.context_version and v.content=jsonb_build_object('id',p_submission.variant_id,'clientId',p_submission.client_id,'slot',jsonb_build_object('pageType',p_submission.page_type,'zoneId',p_submission.zone_id,'slotId',p_submission.slot_id),'locale',p_submission.locale,'text',p_submission.copy_text,'tags',p_submission.tags,'dependsOn',p_submission.dependencies)) then 'content_validation_missing'
 else null end as value) reason
$$;

create table private.copy_compile_inputs (
 input_id uuid primary key default gen_random_uuid(),
 client_id text not null references public.clients(id) on delete restrict,
 prepared_by uuid not null references auth.users(id) on delete restrict,
 prepared_session_id uuid not null,
 request_id text not null check(length(btrim(request_id)) between 1 and 128),
 expected_import_id uuid not null,
 source_import_id uuid not null references private.copy_import_requests(import_id) on delete restrict,
 source_hash text not null check(source_hash ~ '^[0-9a-f]{64}$'),
 source_fingerprint text not null check(source_fingerprint ~ '^[0-9a-f]{64}$'),
 digest text not null check(digest ~ '^[0-9a-f]{64}$'),
 as_of date not null,
 snapshot jsonb not null,
 prepared_at timestamptz not null default clock_timestamp(),
 request_payload jsonb not null,
 unique(client_id,prepared_by,request_id)
);
revoke all on table private.copy_compile_inputs from public,anon,authenticated;

create function private.current_copy_compile_material(p_client_id text)
returns table(source_import_id uuid,source_hash text,as_of date,source_fingerprint text,snapshot jsonb,eligible_count integer)
language plpgsql volatile security definer set search_path='' as $$
declare source_row private.copy_import_requests%rowtype; payload jsonb; evidence jsonb; variants jsonb; today date;
begin
 select r.* into source_row from private.copy_import_heads h join private.copy_import_requests r on r.import_id=h.import_id and r.client_id=h.client_id where h.client_id=p_client_id;
 if not found then return; end if;
 payload:=source_row.payload_json::jsonb; today:=(clock_timestamp() at time zone 'UTC')::date;
 select coalesce(jsonb_agg(r.variant order by s.variant_id),'[]'::jsonb),
        coalesce(jsonb_agg(jsonb_build_object('submissionId',s.submission_id,'variantId',s.variant_id,'state',s.state,'stateVersion',s.state_version,'approvalContextVersion',s.approval_context_version,'contextVersion',c.context_version,'contextImportId',c.import_id,'validationImportId',v.import_id,'validationContentHash',v.content_hash,'approval',r.approval) order by s.variant_id),'[]'::jsonb)
 into variants,evidence
 from private.copy_approval_submissions s
 cross join lateral private.copy_submission_receipt(s) r
 join private.copy_approval_contexts c on (c.client_id,c.page_type,c.zone_id,c.slot_id,c.locale)=(s.client_id,s.page_type,s.zone_id,s.slot_id,s.locale)
 join private.copy_approval_validations v on v.client_id=s.client_id and v.variant_id=s.variant_id and v.context_version=c.context_version and v.content=r.variant-'drafted'-'status'-'approval'
 where s.client_id=p_client_id and r.effective_eligible;
 eligible_count:=jsonb_array_length(variants); source_import_id:=source_row.import_id; source_hash:=source_row.payload_hash; as_of:=today;
 source_fingerprint:=encode(sha256(convert_to(jsonb_build_object('sourceImportId',source_row.import_id,'sourceHash',source_row.payload_hash,'asOf',today,'evidence',evidence)::text,'UTF8')),'hex');
 snapshot:=jsonb_build_object(
  'sourceImportId',source_row.import_id,'sourceHash',source_row.payload_hash,'manifest',(payload->>'manifestJson')::jsonb,'brandConfig',(payload->>'configJson')::jsonb,'copyVariants',variants,'asOf',to_char(today,'YYYY-MM-DD'),'evidence',evidence,
  'sourceInput',jsonb_build_object('payloadJson',source_row.payload_json,'manifestJson',payload->>'manifestJson','configJson',payload->>'configJson')
 );
 if today<>(clock_timestamp() at time zone 'UTC')::date then raise exception 'compile preparation UTC date changed' using errcode='40001'; end if;
 return next;
end $$;

create function private.saved_copy_compile_input(p_row private.copy_compile_inputs,p_current boolean,p_reason text)
returns table(input_id uuid,client_id text,request_id text,source_import_id uuid,source_hash text,digest text,prepared_at timestamptz,as_of date,snapshot jsonb,snapshot_json text,current boolean,stale_reason text)
language sql immutable security definer set search_path='' as $$
 select p_row.input_id,p_row.client_id,p_row.request_id,p_row.source_import_id,p_row.source_hash,p_row.digest,p_row.prepared_at,p_row.as_of,p_row.snapshot,p_row.snapshot::text,p_current,p_reason
$$;

create function private.read_copy_compile_input_row(p_row private.copy_compile_inputs)
returns table(input_id uuid,client_id text,request_id text,source_import_id uuid,source_hash text,digest text,prepared_at timestamptz,as_of date,snapshot jsonb,snapshot_json text,current boolean,stale_reason text)
language plpgsql volatile security definer set search_path='' as $$
declare material record; reason text;
begin
 select * into material from private.current_copy_compile_material(p_row.client_id);
 if not found or material.source_import_id is null then reason:='source_missing';
 elsif material.source_import_id<>p_row.source_import_id or material.source_hash<>p_row.source_hash then reason:='source_head_changed';
 elsif material.as_of<>p_row.as_of then reason:='utc_date_changed';
 elsif material.source_fingerprint<>p_row.source_fingerprint then reason:='copy_evidence_changed';
 end if;
 return query select * from private.saved_copy_compile_input(p_row,reason is null,reason);
end $$;

create function private.prepare_copy_compile_input(p_client_id text,p_request_id text,p_expected_import_id uuid)
returns table(input_id uuid,client_id text,request_id text,source_import_id uuid,source_hash text,digest text,prepared_at timestamptz,as_of date,snapshot jsonb,snapshot_json text,current boolean,stale_reason text)
language plpgsql volatile security definer set search_path='' as $$
declare actor record; saved private.copy_compile_inputs%rowtype; material record; final_material record; new_row private.copy_compile_inputs%rowtype; request_value jsonb; snapshot_digest text;
begin
 perform private.lock_merchant_identity();
 select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal'],false);
 if p_request_id is null or p_request_id<>btrim(p_request_id) or length(p_request_id) not between 1 and 128 or p_expected_import_id is null then raise exception 'invalid compile preparation request' using errcode='22023'; end if;
 request_value:=jsonb_build_object('requestId',p_request_id,'expectedImportId',p_expected_import_id);
 select * into saved from private.copy_compile_inputs i where i.client_id=p_client_id and i.prepared_by=actor.user_id and i.request_id=p_request_id;
 if found then
  if saved.request_payload<>request_value then raise exception 'compile preparation replay conflict' using errcode='22023'; end if;
  return query select * from private.read_copy_compile_input_row(saved);
  perform private.copy_approval_actor(p_client_id,array['operator','principal']);
  return;
 end if;
 perform 1 from private.copy_import_heads h where h.client_id=p_client_id and h.import_id=p_expected_import_id for share;
 if not found then raise exception 'compile preparation source head is stale' using errcode='40001'; end if;
 perform 1 from private.copy_import_requests r where r.client_id=p_client_id and r.import_id=p_expected_import_id for share;
 perform 1 from private.copy_approval_submissions s where s.client_id=p_client_id for share;
 perform 1 from private.copy_approval_contexts c where c.client_id=p_client_id for share;
 perform 1 from private.copy_approval_validations v where v.client_id=p_client_id for share;
 select * into material from private.current_copy_compile_material(p_client_id);
 if not found or material.source_import_id<>p_expected_import_id then raise exception 'compile preparation source head is stale' using errcode='40001'; end if;
 if material.eligible_count=0 then raise exception 'eligible approved copy set is empty' using errcode='23514'; end if;
 -- Recheck authority, the head, eligibility and the UTC calendar after every lock wait.
 select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal']);
 select * into final_material from private.current_copy_compile_material(p_client_id);
 if not found or final_material.source_import_id<>p_expected_import_id or final_material.source_fingerprint<>material.source_fingerprint or final_material.eligible_count=0 then raise exception 'compile preparation source changed while waiting' using errcode='40001'; end if;
 perform private.copy_approval_actor(p_client_id,array['operator','principal']);
 if final_material.as_of<>(clock_timestamp() at time zone 'UTC')::date then raise exception 'compile preparation UTC date changed' using errcode='40001'; end if;
 snapshot_digest:=encode(sha256(convert_to(final_material.snapshot::text,'UTF8')),'hex');
 insert into private.copy_compile_inputs(client_id,prepared_by,prepared_session_id,request_id,expected_import_id,source_import_id,source_hash,source_fingerprint,digest,as_of,snapshot,request_payload)
 values(p_client_id,actor.user_id,actor.session_id,p_request_id,p_expected_import_id,final_material.source_import_id,final_material.source_hash,final_material.source_fingerprint,snapshot_digest,final_material.as_of,final_material.snapshot,request_value)
 returning * into new_row;
 return query select * from private.saved_copy_compile_input(new_row,true,null);
end $$;

create function private.read_copy_compile_input(p_client_id text,p_input_id uuid)
returns table(input_id uuid,client_id text,request_id text,source_import_id uuid,source_hash text,digest text,prepared_at timestamptz,as_of date,snapshot jsonb,snapshot_json text,current boolean,stale_reason text)
language plpgsql volatile security definer set search_path='' as $$
declare actor record; saved private.copy_compile_inputs%rowtype;
begin
 perform private.lock_merchant_identity();
 select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal'],false);
 if p_input_id is null then raise exception 'invalid compile input lookup' using errcode='22023'; end if;
 select * into saved from private.copy_compile_inputs i where i.client_id=p_client_id and i.input_id=p_input_id;
 if not found then raise exception 'compile input not found' using errcode='42501'; end if;
 select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal']);
 return query select * from private.read_copy_compile_input_row(saved);
 perform private.copy_approval_actor(p_client_id,array['operator','principal']);
end $$;

revoke all on function private.current_copy_compile_material(text),private.saved_copy_compile_input(private.copy_compile_inputs,boolean,text),private.read_copy_compile_input_row(private.copy_compile_inputs),private.prepare_copy_compile_input(text,text,uuid),private.read_copy_compile_input(text,uuid) from public,anon,authenticated;
grant execute on function private.prepare_copy_compile_input(text,text,uuid),private.read_copy_compile_input(text,uuid) to authenticated;

create function public.prepare_copy_compile_input(p_client_id text,p_request_id text,p_expected_import_id uuid)
returns table(input_id uuid,client_id text,request_id text,source_import_id uuid,source_hash text,digest text,prepared_at timestamptz,as_of date,snapshot jsonb,snapshot_json text,current boolean,stale_reason text)
language sql volatile security invoker set search_path='' as $$ select * from private.prepare_copy_compile_input(p_client_id,p_request_id,p_expected_import_id) $$;
create function public.read_copy_compile_input(p_client_id text,p_input_id uuid)
returns table(input_id uuid,client_id text,request_id text,source_import_id uuid,source_hash text,digest text,prepared_at timestamptz,as_of date,snapshot jsonb,snapshot_json text,current boolean,stale_reason text)
language sql volatile security invoker set search_path='' as $$ select * from private.read_copy_compile_input(p_client_id,p_input_id) $$;
revoke all on function public.prepare_copy_compile_input(text,text,uuid),public.read_copy_compile_input(text,uuid) from public,anon;
grant execute on function public.prepare_copy_compile_input(text,text,uuid),public.read_copy_compile_input(text,uuid) to authenticated;
