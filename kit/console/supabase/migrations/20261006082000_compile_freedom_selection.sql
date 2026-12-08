-- I17: compile from one immutable, merchant-approved freedom proposal.  The
-- proposal is evidence, not a live configuration pointer: every use replays
-- the original import and proves that the recorded independent verification is
-- still the current one.

alter function private.current_selected_compile_material(text,jsonb)
  rename to current_configuration_compile_material;

create function private.current_freedom_compile_material(p_client_id text,p_selection jsonb)
returns table(source_import_id uuid,source_hash text,as_of date,source_fingerprint text,snapshot jsonb,eligible_count integer)
language plpgsql volatile security definer set search_path='' as $$
declare
 base record; proposal private.freedom_proposals%rowtype; approval private.freedom_approvals%rowtype;
 selected_proposal_id uuid; selected_revision bigint; digest text; selection jsonb; selected_body jsonb;
 source_config jsonb; manifest jsonb; zone_record jsonb; page_level text; manifest_level text; current_level text; ceiling integer;
 zones jsonb; old_zone jsonb; expected jsonb; zone_key text;
begin
 -- Validate before reading the source.  A hostile shape must never become a
 -- missing-input response and this closed object has no forward-compatible keys.
 if p_selection is null
    or octet_length(convert_to(p_selection::text,'UTF8'))>1024
    or jsonb_typeof(p_selection) is distinct from 'object'
    or (select count(*) from jsonb_object_keys(p_selection))<>4
    or exists(select 1 from jsonb_object_keys(p_selection) key where key not in ('kind','proposalId','revision','digest'))
    or (p_selection->>'kind') is distinct from 'freedom'
    or jsonb_typeof(p_selection->'proposalId') is distinct from 'string'
    or jsonb_typeof(p_selection->'revision') is distinct from 'number'
    or jsonb_typeof(p_selection->'digest') is distinct from 'string'
    or (p_selection->>'revision') is distinct from '1'
    or (p_selection->>'digest') !~ '^[0-9a-f]{64}$' then
  raise exception 'invalid freedom selection' using errcode='22023';
 end if;
 begin selected_proposal_id:=(p_selection->>'proposalId')::uuid; selected_revision:=(p_selection->>'revision')::bigint;
 exception when others then raise exception 'invalid freedom selection' using errcode='22023'; end;
 digest:=p_selection->>'digest';
 selection:=jsonb_build_object('kind','freedom','proposalId',selected_proposal_id,'revision',selected_revision,'digest',digest);
 select * into base from private.current_copy_compile_material(p_client_id);
 if not found then return; end if;
 select * into proposal from private.freedom_proposals f
  where f.client_id=p_client_id and f.proposal_id=selected_proposal_id for share;
 if not found then raise exception 'freedom selection is missing or foreign' using errcode='40001'; end if;
 if proposal.base_import_id<>base.source_import_id then raise exception 'freedom selection source is stale' using errcode='40001'; end if;
 if proposal.digest<>digest
    or encode(sha256(convert_to(proposal.proposed_config_raw,'UTF8')),'hex')<>digest
    or proposal.proposed_config_raw::jsonb is distinct from proposal.proposed_config then
  raise exception 'freedom selection digest changed' using errcode='40001';
 end if;
 select * into approval from private.freedom_approvals a
  where a.proposal_id=proposal.proposal_id and a.client_id=p_client_id and a.expected_digest=proposal.digest for share;
 if not found
    or not exists (select 1 from private.merchant_person_accounts account where account.user_id=approval.merchant_user_id and account.person_id=approval.merchant_person_id)
    or not private.has_current_merchant_verification(p_client_id,approval.merchant_person_id)
    or not exists (select 1 from private.current_verified_merchant_verification(p_client_id,approval.merchant_person_id) verification where verification.verification_id=approval.merchant_verification_id and verification.state='verified') then
  raise exception 'freedom selection merchant approval is not currently verified' using errcode='40001';
 end if;
 -- A durable approval outlives its login session, not its store grant.
 -- Lock both grant rows until this material check finishes so a concurrent
 -- removal cannot pass between the check and the guarded write.
 perform 1 from public.memberships membership
  join private.merchant_membership_verifications binding
   on binding.client_id=membership.client_id and binding.user_id=membership.user_id
  where membership.client_id=p_client_id and membership.user_id=approval.merchant_user_id
   and membership.role='merchant' and binding.verification_id=approval.merchant_verification_id
  for share of membership,binding;
 if not found then
  raise exception 'freedom selection merchant membership is no longer valid' using errcode='40001';
 end if;
 source_config:=((base.snapshot->'sourceInput'->>'configJson')::jsonb);
 manifest:=((base.snapshot->'sourceInput'->>'manifestJson')::jsonb);
 zone_key:=proposal.page_type||'.'||proposal.zone_id;
 select zone into zone_record from jsonb_array_elements(manifest->'pageTypes') page cross join lateral jsonb_array_elements(page->'zones') zone
  where page->>'id'=proposal.page_type and zone->>'id'=proposal.zone_id;
 page_level:=jsonb_extract_path_text(source_config,'policy','pageTypes',proposal.page_type,'freedom');
 manifest_level:=zone_record->>'freedom';
 current_level:=jsonb_extract_path_text(source_config,'policy','zones',zone_key,'freedom');
 if current_level is null and private.freedom_rank(page_level)>=0 and private.freedom_rank(manifest_level)>=0 then
  current_level:=case when private.freedom_rank(page_level)<=private.freedom_rank(manifest_level) then page_level else manifest_level end;
 end if;
 ceiling:=least(private.freedom_rank(source_config#>>'{policy,agencyMaximum,freedom}'),private.freedom_rank(source_config#>>'{policy,client,freedom}'),private.freedom_rank(page_level),private.freedom_rank(manifest_level));
 if zone_record is null or current_level is distinct from proposal.old_freedom
    or private.freedom_rank(proposal.new_freedom)<>private.freedom_rank(current_level)+1
    or private.freedom_rank(proposal.new_freedom)>ceiling then
  raise exception 'freedom selection is not the original permitted step' using errcode='40001';
 end if;
 zones:=coalesce(source_config#>'{policy,zones}','{}'::jsonb); old_zone:=coalesce(zones->zone_key,'{}'::jsonb);
 zones:=(zones-zone_key)||jsonb_build_object(zone_key,old_zone||jsonb_build_object('freedom',proposal.new_freedom));
 expected:=jsonb_set(source_config,array['policy','zones'],zones,true);
 expected:=jsonb_set(expected,array['configVersion'],to_jsonb('freedom-'||proposal.proposal_id::text),true);
 if proposal.proposed_config is distinct from expected
    or proposal.proposed_config->>'configVersion' is distinct from 'freedom-'||proposal.proposal_id::text then
  raise exception 'freedom selection changed unrelated configuration' using errcode='40001';
 end if;
 selected_body:=jsonb_build_object('configJson',proposal.proposed_config_raw,'digest',digest);
 source_import_id:=base.source_import_id; source_hash:=base.source_hash; as_of:=base.as_of; eligible_count:=base.eligible_count;
 source_fingerprint:=encode(sha256(convert_to(jsonb_build_object('baseSourceFingerprint',base.source_fingerprint,'selection',selection,'selectedConfiguration',selected_body)::text,'UTF8')),'hex');
 snapshot:=base.snapshot || jsonb_build_object('brandConfig',proposal.proposed_config,'selection',selection,'selectedConfiguration',selected_body);
 return next;
end $$;

create function private.current_selected_compile_material(p_client_id text,p_selection jsonb default null)
returns table(source_import_id uuid,source_hash text,as_of date,source_fingerprint text,snapshot jsonb,eligible_count integer)
language plpgsql volatile security definer set search_path='' as $$
begin
 if p_selection is null then
  return query select * from private.current_configuration_compile_material(p_client_id,p_selection);
  return;
 elsif jsonb_typeof(p_selection)='object' and jsonb_extract_path_text(p_selection,'kind')='configuration' then
  return query select * from private.current_configuration_compile_material(p_client_id,p_selection);
  return;
 elsif jsonb_typeof(p_selection)='object' and jsonb_extract_path_text(p_selection,'kind')='freedom' then
  return query select * from private.current_freedom_compile_material(p_client_id,p_selection);
  return;
 end if;
 raise exception 'invalid compile selection' using errcode='22023';
end $$;

-- PostgreSQL keeps a dependency on the renamed function's OID inside already
-- compiled PL/pgSQL bodies. Recreate the three consumers from their canonical
-- definitions so their next call resolves the dispatcher, not configuration
-- material directly.
do $$
declare target regprocedure; source text;
begin
 foreach target in array array[
   'private.read_copy_compile_input_row(private.copy_compile_inputs)'::regprocedure,
   'private.prepare_selected_compile_input(text,text,uuid,jsonb)'::regprocedure,
   'private.assert_compile_job_material(private.compile_jobs)'::regprocedure
 ] loop
  select pg_get_functiondef(target) into source;
  if source is null or (position('private.current_configuration_compile_material' in source)=0 and position('private.current_selected_compile_material' in source)=0) then
   raise exception 'compile selection consumer baseline is not present' using errcode='55000';
  end if;
  source:=replace(source,'private.current_configuration_compile_material','private.current_selected_compile_material');
  execute source;
 end loop;
end $$;

revoke all on function private.current_configuration_compile_material(text,jsonb),private.current_freedom_compile_material(text,jsonb),private.current_selected_compile_material(text,jsonb) from public,anon,authenticated;
