-- I17 selects one exact, already-saved zone-test definition revision.  It does
-- not start, sample, publish, or otherwise change the held ADR20/21 work.

create function private.current_zone_test_compile_material(p_client_id text,p_selection jsonb)
returns table(source_import_id uuid,source_hash text,as_of date,source_fingerprint text,snapshot jsonb,eligible_count integer)
language plpgsql volatile security definer set search_path='' as $$
declare
 base record; selected private.zone_test_definition_revisions%rowtype; latest bigint;
 selected_proposal_id uuid; selected_revision bigint; digest text; selection jsonb;
 manifest jsonb; config jsonb; selected_body jsonb;
begin
 -- This is deliberately a closed, bounded transport.  In particular, a
 -- JavaScript-unsafe revision is never silently rounded before it reaches SQL.
 if p_selection is null
    or octet_length(convert_to(p_selection::text,'UTF8'))>1024
    or jsonb_typeof(p_selection) is distinct from 'object'
    or (select count(*) from jsonb_object_keys(p_selection))<>4
    or exists(select 1 from jsonb_object_keys(p_selection) key where key not in ('kind','proposalId','revision','digest'))
    or p_selection->>'kind' is distinct from 'zone_tests'
    or jsonb_typeof(p_selection->'proposalId') is distinct from 'string'
    or jsonb_typeof(p_selection->'revision') is distinct from 'number'
    or jsonb_typeof(p_selection->'digest') is distinct from 'string'
    or p_selection->>'revision' !~ '^[1-9][0-9]{0,15}$'
    or p_selection->>'digest' !~ '^[0-9a-f]{64}$' then
  raise exception 'invalid zone test selection' using errcode='22023';
 end if;
 begin
  selected_proposal_id:=(p_selection->>'proposalId')::uuid;
  selected_revision:=(p_selection->>'revision')::bigint;
 exception when others then
  raise exception 'invalid zone test selection' using errcode='22023';
 end;
 if selected_revision>9007199254740991 then
  raise exception 'invalid zone test selection' using errcode='22023';
 end if;
 digest:=p_selection->>'digest';
 selection:=jsonb_build_object('kind','zone_tests','proposalId',selected_proposal_id,'revision',selected_revision,'digest',digest);

 select * into base from private.current_copy_compile_material(p_client_id);
 if not found then return; end if;
 select r.* into selected from private.zone_test_definition_revisions r
  where r.client_id=p_client_id and r.proposal_id=selected_proposal_id and r.revision=selected_revision
  for share;
 if not found then raise exception 'zone test selection is missing or foreign' using errcode='40001'; end if;
 select h.revision into latest from private.zone_test_definition_heads h
  where h.client_id=p_client_id and h.proposal_id=selected_proposal_id for share;
 if latest is distinct from selected_revision or selected.base_import_id<>base.source_import_id then
  raise exception 'zone test selection is stale' using errcode='40001';
 end if;

 begin
  manifest:=(base.snapshot->'sourceInput'->>'manifestJson')::jsonb;
  config:=(base.snapshot->'sourceInput'->>'configJson')::jsonb;
 exception when others then
  raise exception 'zone test selection source is invalid' using errcode='40001';
 end;
 if manifest is null or config is null
    or selected.base_manifest_version is distinct from manifest->>'manifestVersion'
    or selected.base_config_version is distinct from config->>'configVersion'
    or selected.manifest_hash<>encode(sha256(convert_to(manifest::text,'UTF8')),'hex')
    or selected.config_hash<>encode(sha256(convert_to(config::text,'UTF8')),'hex') then
  raise exception 'zone test selection source changed' using errcode='40001';
 end if;
 if selected.definitions_raw is distinct from selected.definitions::text
    or selected.digest<>digest
    or selected.digest<>encode(sha256(convert_to(selected.definitions_raw,'UTF8')),'hex') then
  raise exception 'zone test selection digest changed' using errcode='40001';
 end if;
 begin
  perform private.assert_zone_test_definitions(manifest,config,p_client_id,selected.definitions);
 exception when others then
  raise exception 'zone test selection definitions are no longer valid' using errcode='40001';
 end;

 selected_body:=jsonb_build_object('definitionsJson',selected.definitions_raw,'digest',digest);
 source_import_id:=base.source_import_id; source_hash:=base.source_hash; as_of:=base.as_of; eligible_count:=base.eligible_count;
 source_fingerprint:=encode(sha256(convert_to(jsonb_build_object('baseSourceFingerprint',base.source_fingerprint,'selection',selection,'selectedZoneTests',selected_body)::text,'UTF8')),'hex');
 snapshot:=base.snapshot || jsonb_build_object('selection',selection,'zoneTests',selected.definitions,'selectedZoneTests',selected_body);
 return next;
end $$;

-- Keep the dispatcher OID stable: prepared functions already refer to this
-- signature.  It remains the one source for every selected-material consumer.
create or replace function private.current_selected_compile_material(p_client_id text,p_selection jsonb default null)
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
 elsif jsonb_typeof(p_selection)='object' and jsonb_extract_path_text(p_selection,'kind')='zone_tests' then
  return query select * from private.current_zone_test_compile_material(p_client_id,p_selection);
  return;
 end if;
 raise exception 'invalid compile selection' using errcode='22023';
end $$;

-- Base snapshots have none of the selected metadata.  Configuration and
-- freedom selections have exactly selectedConfiguration; zone-test selections
-- have exactly selectedZoneTests plus zoneTests.  Anything else is stale.
create or replace function private.read_copy_compile_input_row(p_row private.copy_compile_inputs)
returns table(input_id uuid,client_id text,request_id text,source_import_id uuid,source_hash text,digest text,prepared_at timestamptz,as_of date,snapshot jsonb,snapshot_json text,current boolean,stale_reason text)
language plpgsql volatile security definer set search_path='' as $$
declare material record; reason text; selection jsonb; kind text;
 has_selection boolean; has_configuration boolean; has_zone_tests boolean; has_selected_zone_tests boolean;
begin
 has_selection:=p_row.snapshot ? 'selection';
 has_configuration:=p_row.snapshot ? 'selectedConfiguration';
 has_zone_tests:=p_row.snapshot ? 'zoneTests';
 has_selected_zone_tests:=p_row.snapshot ? 'selectedZoneTests';
 if not has_selection then
  if has_configuration or has_zone_tests or has_selected_zone_tests then
   return query select * from private.saved_copy_compile_input(p_row,false,'compile_selection_invalid'); return;
  end if;
  selection:=null;
 else
  selection:=p_row.snapshot->'selection';
  kind:=case when jsonb_typeof(selection)='object' then selection->>'kind' else null end;
  if (kind in ('configuration','freedom') and (not has_configuration or has_zone_tests or has_selected_zone_tests))
     or (kind='zone_tests' and (has_configuration or not has_zone_tests or not has_selected_zone_tests))
     or kind is null or kind not in ('configuration','freedom','zone_tests') then
   return query select * from private.saved_copy_compile_input(p_row,false,case when kind='configuration' then 'configuration_selection_invalid' else 'compile_selection_invalid' end); return;
  end if;
 end if;
 begin select * into material from private.current_selected_compile_material(p_row.client_id,selection);
 exception when sqlstate '22023' then reason:=case when kind='configuration' then 'configuration_selection_invalid' else 'compile_selection_invalid' end;
           when sqlstate '40001' then reason:=case when kind='configuration' then 'configuration_selection_changed' else 'compile_selection_changed' end; end;
 if reason is null then
  if not found or material.source_import_id is null then reason:='source_missing';
  elsif material.source_import_id<>p_row.source_import_id or material.source_hash<>p_row.source_hash then reason:='source_head_changed';
  elsif material.as_of<>p_row.as_of then reason:='utc_date_changed';
  elsif material.source_fingerprint<>p_row.source_fingerprint then reason:='copy_evidence_changed';
  elsif selection is not null and p_row.snapshot is distinct from material.snapshot then reason:=case when kind='configuration' then 'configuration_selection_changed' else 'compile_selection_changed' end;
  end if;
 end if;
 return query select * from private.saved_copy_compile_input(p_row,reason is null,reason);
end $$;

do $$
declare target regprocedure; source text;
begin
 foreach target in array array[
   'private.read_copy_compile_input_row(private.copy_compile_inputs)'::regprocedure,
   'private.prepare_selected_compile_input(text,text,uuid,jsonb)'::regprocedure,
   'private.assert_compile_job_material(private.compile_jobs)'::regprocedure
 ] loop
  select pg_get_functiondef(target) into source;
  if source is null or position('private.current_selected_compile_material' in source)=0 then
   raise exception 'compile material consumer no longer uses dispatcher' using errcode='55000';
  end if;
 end loop;
end $$;

revoke all on function private.current_zone_test_compile_material(text,jsonb),private.current_selected_compile_material(text,jsonb),private.read_copy_compile_input_row(private.copy_compile_inputs) from public,anon,authenticated;
