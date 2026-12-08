-- I17 selects one already-saved, current configuration proposal for a compile
-- input. It never imports, approves, activates, or grants a new replay right.

create function private.current_selected_compile_material(p_client_id text,p_selection jsonb default null)
returns table(source_import_id uuid,source_hash text,as_of date,source_fingerprint text,snapshot jsonb,eligible_count integer)
language plpgsql volatile security definer set search_path='' as $$
declare base record; selected private.configuration_proposal_revisions%rowtype; latest bigint; proposed jsonb; expected jsonb;
 selected_proposal_id uuid; selected_revision bigint; digest text; selection jsonb; selected_body jsonb;
begin
 -- Parse the public selection before looking for a source head. Otherwise a
 -- malformed value becomes indistinguishable from a missing base input.
 if p_selection is not null and (
    octet_length(convert_to(p_selection::text,'UTF8'))>1024
    or jsonb_typeof(p_selection) is distinct from 'object'
    or (select count(*) from jsonb_object_keys(p_selection))<>4
    or exists(select 1 from jsonb_object_keys(p_selection) key where key not in ('kind','proposalId','revision','digest'))
    or p_selection->>'kind' is distinct from 'configuration'
    or jsonb_typeof(p_selection->'proposalId') is distinct from 'string'
    or jsonb_typeof(p_selection->'revision') is distinct from 'number'
    or jsonb_typeof(p_selection->'digest') is distinct from 'string'
    or p_selection->>'digest' !~ '^[0-9a-f]{64}$'
    or p_selection->>'revision' !~ '^[1-9][0-9]*$') then
  raise exception 'invalid configuration selection' using errcode='22023';
 end if;
 if p_selection is null then
  select * into base from private.current_copy_compile_material(p_client_id);
  if not found then return; end if;
  source_import_id:=base.source_import_id; source_hash:=base.source_hash; as_of:=base.as_of; source_fingerprint:=base.source_fingerprint; snapshot:=base.snapshot; eligible_count:=base.eligible_count;
  return next; return;
 end if;
 select * into base from private.current_copy_compile_material(p_client_id);
 if not found then return; end if;
 begin selected_proposal_id:=(p_selection->>'proposalId')::uuid; selected_revision:=(p_selection->>'revision')::bigint;
 exception when others then raise exception 'invalid configuration selection' using errcode='22023'; end;
 digest:=p_selection->>'digest'; selection:=jsonb_build_object('kind','configuration','proposalId',selected_proposal_id,'revision',selected_revision,'digest',digest);
 select r.* into selected from private.configuration_proposal_revisions r
  where r.client_id=p_client_id and r.proposal_id=selected_proposal_id and r.revision=selected_revision
  for share;
 if not found then raise exception 'configuration selection is missing or foreign' using errcode='40001'; end if;
 select r.revision into latest from private.configuration_proposal_revisions r where r.client_id=p_client_id and r.proposal_id=selected_proposal_id order by r.revision desc limit 1 for share;
 if latest is distinct from selected_revision or selected.base_import_id<>base.source_import_id then
  raise exception 'configuration selection is stale' using errcode='40001';
 end if;
 if selected.digest<>digest or encode(sha256(convert_to(selected.proposed_config::text,'UTF8')),'hex')<>digest then
  raise exception 'configuration selection digest changed' using errcode='40001';
 end if;
 if jsonb_typeof(selected.proposed_config) is distinct from 'object'
    or jsonb_typeof(selected.proposed_config->'configVersion') is distinct from 'string'
    or length(selected.proposed_config->>'configVersion') not between 1 and 128
    or selected.proposed_config->>'configVersion'<>selected.proposed_config_version
    or selected.proposed_config->>'configVersion'<>('proposal-'||selected_proposal_id::text||'-r'||selected_revision::text) then
  raise exception 'configuration selection version is invalid' using errcode='40001';
 end if;
 begin
  proposed:=private.assert_configuration_edits((base.snapshot->'sourceInput'->>'configJson')::jsonb,p_client_id,selected.edits);
 exception when others then raise exception 'configuration selection edits are invalid' using errcode='40001'; end;
 expected:=jsonb_set(proposed,'{configVersion}',to_jsonb(selected.proposed_config_version),false);
 if expected is distinct from selected.proposed_config then raise exception 'configuration selection is not routine meaning changes' using errcode='40001'; end if;
 selected_body:=jsonb_build_object('configJson',selected.proposed_config::text,'digest',digest);
 source_import_id:=base.source_import_id; source_hash:=base.source_hash; as_of:=base.as_of; eligible_count:=base.eligible_count;
 source_fingerprint:=encode(sha256(convert_to(jsonb_build_object('baseSourceFingerprint',base.source_fingerprint,'selection',selection,'selectedConfiguration',selected_body)::text,'UTF8')),'hex');
 snapshot:=base.snapshot || jsonb_build_object('brandConfig',selected.proposed_config,'selection',selection,'selectedConfiguration',selected_body);
 return next;
end $$;

-- A saved input derives its selection only from its immutable snapshot. Legacy
-- inputs have neither selection field and continue through the base path.
create or replace function private.read_copy_compile_input_row(p_row private.copy_compile_inputs)
returns table(input_id uuid,client_id text,request_id text,source_import_id uuid,source_hash text,digest text,prepared_at timestamptz,as_of date,snapshot jsonb,snapshot_json text,current boolean,stale_reason text)
language plpgsql volatile security definer set search_path='' as $$
declare material record; reason text; selection jsonb;
begin
 if (p_row.snapshot ? 'selection') <> (p_row.snapshot ? 'selectedConfiguration') then
  return query select * from private.saved_copy_compile_input(p_row,false,'configuration_selection_invalid'); return;
 end if;
 selection:=case when p_row.snapshot ? 'selection' then p_row.snapshot->'selection' else null end;
 begin select * into material from private.current_selected_compile_material(p_row.client_id,selection);
 exception when sqlstate '22023' then reason:='configuration_selection_invalid';
           when sqlstate '40001' then reason:='configuration_selection_changed'; end;
 if reason is null then
  if not found or material.source_import_id is null then reason:='source_missing';
  elsif material.source_import_id<>p_row.source_import_id or material.source_hash<>p_row.source_hash then reason:='source_head_changed';
  elsif material.as_of<>p_row.as_of then reason:='utc_date_changed';
  elsif material.source_fingerprint<>p_row.source_fingerprint then reason:='copy_evidence_changed';
  elsif selection is not null and p_row.snapshot is distinct from material.snapshot then reason:='configuration_selection_changed';
  end if;
 end if;
 return query select * from private.saved_copy_compile_input(p_row,reason is null,reason);
end $$;

create function private.prepare_selected_compile_input(p_client_id text,p_request_id text,p_expected_import_id uuid,p_selection jsonb)
returns table(input_id uuid,client_id text,request_id text,source_import_id uuid,source_hash text,digest text,prepared_at timestamptz,as_of date,snapshot jsonb,snapshot_json text,current boolean,stale_reason text)
language plpgsql volatile security definer set search_path='' as $$
declare actor record; saved private.copy_compile_inputs%rowtype; material record; final_material record; new_row private.copy_compile_inputs%rowtype; request_value jsonb; snapshot_digest text;
begin
 perform private.lock_merchant_identity();
 select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal'],false);
 if p_request_id is null or p_request_id<>btrim(p_request_id) or length(p_request_id) not between 1 and 128 or p_expected_import_id is null then raise exception 'invalid compile preparation request' using errcode='22023'; end if;
 -- Validate before looking for replay so a malformed selection cannot reuse a
 -- prior request id as an oracle or silently become the base material.
 perform 1 from private.current_selected_compile_material(p_client_id,p_selection);
 -- The original public RPC stored exactly these two keys. Keep null selection
 -- byte-for-byte compatible so legacy retries still replay after this migration.
 request_value:=case when p_selection is null
  then jsonb_build_object('requestId',p_request_id,'expectedImportId',p_expected_import_id)
  else jsonb_build_object('requestId',p_request_id,'expectedImportId',p_expected_import_id,'selection',p_selection) end;
 select * into saved from private.copy_compile_inputs i where i.client_id=p_client_id and i.prepared_by=actor.user_id and i.request_id=p_request_id;
 if found then
  if saved.request_payload<>request_value then raise exception 'compile preparation replay conflict' using errcode='22023'; end if;
  return query select * from private.read_copy_compile_input_row(saved);
  perform private.copy_approval_actor(p_client_id,array['operator','principal']); return;
 end if;
 perform 1 from private.copy_import_heads h where h.client_id=p_client_id and h.import_id=p_expected_import_id for share;
 if not found then raise exception 'compile preparation source head is stale' using errcode='40001'; end if;
 perform 1 from private.copy_import_requests r where r.client_id=p_client_id and r.import_id=p_expected_import_id for share;
 perform 1 from private.copy_approval_submissions s where s.client_id=p_client_id for share;
 perform 1 from private.copy_approval_contexts c where c.client_id=p_client_id for share;
 perform 1 from private.copy_approval_validations v where v.client_id=p_client_id for share;
 select * into material from private.current_selected_compile_material(p_client_id,p_selection);
 if not found or material.source_import_id<>p_expected_import_id then raise exception 'compile preparation source head is stale' using errcode='40001'; end if;
 if material.eligible_count=0 then raise exception 'eligible approved copy set is empty' using errcode='23514'; end if;
 select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal']);
 select * into final_material from private.current_selected_compile_material(p_client_id,p_selection);
 if not found or final_material.source_import_id<>p_expected_import_id or final_material.source_fingerprint<>material.source_fingerprint or final_material.eligible_count=0 then raise exception 'compile preparation source changed while waiting' using errcode='40001'; end if;
 perform private.copy_approval_actor(p_client_id,array['operator','principal']);
 if final_material.as_of<>(clock_timestamp() at time zone 'UTC')::date then raise exception 'compile preparation UTC date changed' using errcode='40001'; end if;
 snapshot_digest:=encode(sha256(convert_to(final_material.snapshot::text,'UTF8')),'hex');
 insert into private.copy_compile_inputs(client_id,prepared_by,prepared_session_id,request_id,expected_import_id,source_import_id,source_hash,source_fingerprint,digest,as_of,snapshot,request_payload)
 values(p_client_id,actor.user_id,actor.session_id,p_request_id,p_expected_import_id,final_material.source_import_id,final_material.source_hash,final_material.source_fingerprint,snapshot_digest,final_material.as_of,final_material.snapshot,request_value)
 returning * into new_row;
 -- INSERT may have waited on a unique/relation lock. Re-read both mutable
 -- authority and material after it wakes, before the success receipt escapes.
 perform private.copy_approval_actor(p_client_id,array['operator','principal']);
 select * into final_material from private.current_selected_compile_material(p_client_id,p_selection);
 if not found or final_material.source_import_id<>new_row.source_import_id
    or final_material.source_fingerprint<>new_row.source_fingerprint
    or final_material.snapshot is distinct from new_row.snapshot
    or final_material.as_of<>(clock_timestamp() at time zone 'UTC')::date then
  raise exception 'compile preparation source changed while waiting' using errcode='40001';
 end if;
 perform private.copy_approval_actor(p_client_id,array['operator','principal']);
 return query select * from private.saved_copy_compile_input(new_row,true,null);
end $$;

-- Keep the original public contract exactly. The selected RPC is deliberately
-- separate so old callers cannot supply a future selection kind by accident.
create or replace function private.prepare_copy_compile_input(p_client_id text,p_request_id text,p_expected_import_id uuid)
returns table(input_id uuid,client_id text,request_id text,source_import_id uuid,source_hash text,digest text,prepared_at timestamptz,as_of date,snapshot jsonb,snapshot_json text,current boolean,stale_reason text)
language sql volatile security definer set search_path='' as $$ select * from private.prepare_selected_compile_input(p_client_id,p_request_id,p_expected_import_id,null) $$;

create function public.prepare_selected_compile_input(p_client_id text,p_request_id text,p_expected_import_id uuid,p_selection jsonb)
returns table(input_id uuid,client_id text,request_id text,source_import_id uuid,source_hash text,digest text,prepared_at timestamptz,as_of date,snapshot jsonb,snapshot_json text,current boolean,stale_reason text)
language plpgsql volatile security invoker set search_path='' as $$
begin
 if p_selection is null then raise exception 'configuration selection is required' using errcode='22023'; end if;
 return query select * from private.prepare_selected_compile_input(p_client_id,p_request_id,p_expected_import_id,p_selection);
end $$;

-- All worker paths already call this one assertion. Keep the stored-snapshot
-- equality intact and change only the current material source it compares to.
do $$
declare source text;
begin
 select pg_get_functiondef('private.assert_compile_job_material(private.compile_jobs)'::regprocedure) into source;
 if source is null or position('private.current_copy_compile_material(p_job.client_id)' in source)=0 then raise exception 'compile job material baseline is not present' using errcode='55000'; end if;
 source:=replace(source,'select * into material from private.current_copy_compile_material(p_job.client_id);','select * into material from private.current_selected_compile_material(p_job.client_id,input_row.snapshot->''selection'');');
 if position('private.current_selected_compile_material(p_job.client_id,input_row.snapshot->''selection'')' in source)=0 then raise exception 'compile job material selection replacement failed' using errcode='55000'; end if;
 execute source;
end $$;

revoke all on function private.current_selected_compile_material(text,jsonb),private.prepare_selected_compile_input(text,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function private.prepare_selected_compile_input(text,text,uuid,jsonb) to authenticated;
revoke all on function public.prepare_selected_compile_input(text,text,uuid,jsonb) from public,anon;
grant execute on function public.prepare_selected_compile_input(text,text,uuid,jsonb) to authenticated;
