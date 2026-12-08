-- Adapter fact declarations are reviewed source metadata. They are not inferred
-- from computed copy and they do not assert that a runtime fact is available.
create function private.trusted_copy_declared_facts(p_payload jsonb)
returns jsonb
language plpgsql immutable set search_path='' as $$
declare facts jsonb;
begin
 if jsonb_typeof(p_payload) is distinct from 'object'
  or exists(select 1 from jsonb_object_keys(p_payload) key where key not in ('sourceClientId','manifestJson','configJson','sourceReference','evidenceReference','assignments','validations','removeContexts','removeVariantIds','declaredFacts')) then
  raise exception 'invalid trusted copy envelope' using errcode='22023';
 end if;
 facts:=coalesce(p_payload->'declaredFacts','[]'::jsonb);
 if jsonb_typeof(facts) is distinct from 'array'
  or exists(select 1 from jsonb_array_elements(facts) fact where jsonb_typeof(fact) is distinct from 'string' or fact#>>'{}' not in ('result-count','search-result-count')) then
  raise exception 'invalid declared facts' using errcode='22023';
 end if;
 if (select count(distinct fact#>>'{}') from jsonb_array_elements(facts) fact)<>jsonb_array_length(facts) then
  raise exception 'duplicate declared facts' using errcode='22023';
 end if;
 return facts;
end $$;

-- Retain the sealed importer and add the declaration check at its protected
-- payload boundary. Existing reviewed imports predate this metadata and read as
-- an explicit empty declaration set.
do $$
declare source text;
begin
 select pg_get_functiondef('private.import_trusted_copy_context(text,uuid,text)'::regprocedure) into source;
 if source is null
  or position('fixed copy context requires a referenced variant' in source)=0
  or position('payload jsonb; manifest jsonb;' in source)=0
  or position('payload:=p_payload_json::jsonb;' in source)=0 then
  raise exception 'trusted copy import declaration baseline is not present' using errcode='55000';
 end if;
 source:=replace(source,
  'payload jsonb; manifest jsonb;',
  'payload jsonb; declared_facts jsonb; manifest jsonb;');
 source:=replace(source,
  'payload:=p_payload_json::jsonb;',
  'payload:=p_payload_json::jsonb; declared_facts:=private.trusted_copy_declared_facts(payload);');
 if position('declared_facts:=private.trusted_copy_declared_facts(payload);' in source)=0 then
  raise exception 'trusted copy declaration replacement failed' using errcode='55000';
 end if;
 execute source;
end $$;

-- This is intentionally a replacement of the materializer, not a second
-- source path: every compile reader keeps its original authorization and
-- stale-source checks while the digest now covers declarations too.
create or replace function private.current_copy_compile_material(p_client_id text)
returns table(source_import_id uuid,source_hash text,as_of date,source_fingerprint text,snapshot jsonb,eligible_count integer)
language plpgsql volatile security definer set search_path='' as $$
declare source_row private.copy_import_requests%rowtype; payload jsonb; declared_facts jsonb; evidence jsonb; variants jsonb; today date;
begin
 select r.* into source_row from private.copy_import_heads h join private.copy_import_requests r on r.import_id=h.import_id and r.client_id=h.client_id where h.client_id=p_client_id;
 if not found then return; end if;
 payload:=source_row.payload_json::jsonb;
 declared_facts:=private.trusted_copy_declared_facts(payload);
 today:=(clock_timestamp() at time zone 'UTC')::date;
 select coalesce(jsonb_agg(r.variant order by s.variant_id),'[]'::jsonb),
        coalesce(jsonb_agg(jsonb_build_object('submissionId',s.submission_id,'variantId',s.variant_id,'state',s.state,'stateVersion',s.state_version,'approvalContextVersion',s.approval_context_version,'contextVersion',c.context_version,'contextImportId',c.import_id,'validationImportId',v.import_id,'validationContentHash',v.content_hash,'approval',r.approval) order by s.variant_id),'[]'::jsonb)
 into variants,evidence
 from private.copy_approval_submissions s
 cross join lateral private.copy_submission_receipt(s) r
 join private.copy_approval_contexts c on (c.client_id,c.page_type,c.zone_id,c.slot_id,c.locale)=(s.client_id,s.page_type,s.zone_id,s.slot_id,s.locale)
 join private.copy_approval_validations v on v.client_id=s.client_id and v.variant_id=s.variant_id and v.context_version=c.context_version and v.content=r.variant-'drafted'-'status'-'approval'
 where s.client_id=p_client_id and r.effective_eligible;
 eligible_count:=jsonb_array_length(variants); source_import_id:=source_row.import_id; source_hash:=source_row.payload_hash; as_of:=today;
 source_fingerprint:=encode(sha256(convert_to(jsonb_build_object('sourceImportId',source_row.import_id,'sourceHash',source_row.payload_hash,'asOf',today,'declaredFacts',declared_facts,'evidence',evidence)::text,'UTF8')),'hex');
 snapshot:=jsonb_build_object(
  'sourceImportId',source_row.import_id,'sourceHash',source_row.payload_hash,'manifest',(payload->>'manifestJson')::jsonb,'brandConfig',(payload->>'configJson')::jsonb,'copyVariants',variants,'asOf',to_char(today,'YYYY-MM-DD'),'declaredFacts',declared_facts,'evidence',evidence,
  'sourceInput',jsonb_build_object('payloadJson',source_row.payload_json,'manifestJson',payload->>'manifestJson','configJson',payload->>'configJson')
 );
 if today<>(clock_timestamp() at time zone 'UTC')::date then raise exception 'compile preparation UTC date changed' using errcode='40001'; end if;
 return next;
end $$;

revoke all on function private.trusted_copy_declared_facts(jsonb) from public,anon,authenticated,aisles_copy_import;
