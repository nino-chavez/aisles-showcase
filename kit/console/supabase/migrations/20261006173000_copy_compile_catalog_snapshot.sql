-- R3b: a frozen catalog is reviewed as part of the existing trusted source.
-- It is deliberately not a catalog service or a mutable side table.
create or replace function private.trusted_copy_declared_facts(p_payload jsonb)
returns jsonb
language plpgsql immutable set search_path='' as $$
declare facts jsonb;
begin
 if jsonb_typeof(p_payload) is distinct from 'object'
  or exists(select 1 from jsonb_object_keys(p_payload) key where key not in ('sourceClientId','manifestJson','configJson','sourceReference','evidenceReference','assignments','validations','removeContexts','removeVariantIds','declaredFacts','catalogSnapshot')) then
  raise exception 'invalid trusted copy envelope' using errcode='22023';
 end if;
 facts:=coalesce(p_payload->'declaredFacts','[]'::jsonb);
 if jsonb_typeof(facts) is distinct from 'array'
  or exists(select 1 from jsonb_array_elements(facts) fact where jsonb_typeof(fact) is distinct from 'string' or fact#>>'{}' not in ('result-count','search-result-count'))
  then
  raise exception 'invalid declared facts' using errcode='22023';
 end if;
 if (select count(distinct fact#>>'{}') from jsonb_array_elements(facts) fact)<>jsonb_array_length(facts) then
  raise exception 'duplicate declared facts' using errcode='22023';
 end if;
 return facts;
end $$;

create function private.trusted_copy_catalog_snapshot(p_client_id text,p_payload jsonb)
returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare snapshot jsonb; product jsonb; categories jsonb; attributes jsonb; snapshot_id text;
begin
 if jsonb_typeof(p_payload) is distinct from 'object'
  or exists(select 1 from jsonb_object_keys(p_payload) key where key not in ('sourceClientId','manifestJson','configJson','sourceReference','evidenceReference','assignments','validations','removeContexts','removeVariantIds','declaredFacts','catalogSnapshot')) then
  raise exception 'invalid trusted copy envelope' using errcode='22023';
 end if;
 if not (p_payload ? 'catalogSnapshot') then return null; end if;
 snapshot:=p_payload->'catalogSnapshot';
 if octet_length(convert_to(snapshot::text,'UTF8'))>1048576
  or jsonb_typeof(snapshot) is distinct from 'object'
  or (select count(*) from jsonb_object_keys(snapshot))<>2
  or exists(select 1 from jsonb_object_keys(snapshot) key where key not in ('snapshotId','products'))
  or jsonb_typeof(snapshot->'snapshotId') is distinct from 'string'
  or jsonb_typeof(snapshot->'products') is distinct from 'array'
  or jsonb_array_length(snapshot->'products') not between 1 and 5000 then
  raise exception 'invalid catalog snapshot' using errcode='22023';
 end if;
 snapshot_id:=snapshot->>'snapshotId';
 if snapshot_id<>btrim(snapshot_id) or length(snapshot_id) not between 1 and 256 then raise exception 'invalid catalog snapshot id' using errcode='22023'; end if;
 for product in select value from jsonb_array_elements(snapshot->'products') loop
  if jsonb_typeof(product) is distinct from 'object'
   or (select count(*) from jsonb_object_keys(product))<>5
   or exists(select 1 from jsonb_object_keys(product) key where key not in ('id','categories','inStock','priceBand','attributes'))
   or jsonb_typeof(product->'id') is distinct from 'string'
   or jsonb_typeof(product->'categories') is distinct from 'array'
   or jsonb_typeof(product->'inStock') is distinct from 'boolean'
   or jsonb_typeof(product->'priceBand') is distinct from 'string'
   or product->>'priceBand' not in ('budget','mid','premium','luxury')
   or jsonb_typeof(product->'attributes') is distinct from 'object' then
   raise exception 'invalid catalog product' using errcode='22023';
  end if;
  if product->>'id'<>btrim(product->>'id') or length(product->>'id') not between 1 and 512 then raise exception 'invalid catalog product id' using errcode='22023'; end if;
  categories:=product->'categories'; attributes:=product->'attributes';
  if jsonb_array_length(categories)>64
   or exists(select 1 from jsonb_array_elements(categories) value where jsonb_typeof(value) is distinct from 'string' or value#>>'{}'<>btrim(value#>>'{}') or length(value#>>'{}') not between 1 and 256)
   or (select count(distinct value#>>'{}') from jsonb_array_elements(categories) value)<>jsonb_array_length(categories)
   or (select count(*) from jsonb_object_keys(attributes))>64
   or exists(select 1 from jsonb_each(attributes) entry where length(entry.key) not between 1 and 128 or entry.key<>btrim(entry.key) or jsonb_typeof(entry.value) is distinct from 'string' or entry.value#>>'{}'<>btrim(entry.value#>>'{}') or length(entry.value#>>'{}') not between 1 and 256) then
   raise exception 'invalid catalog product facts' using errcode='22023';
  end if;
 end loop;
 if (select count(distinct value->>'id') from jsonb_array_elements(snapshot->'products') value)<>jsonb_array_length(snapshot->'products') then raise exception 'duplicate catalog product id' using errcode='22023'; end if;
 -- A snapshot identity cannot be reused for different facts in this store.
 if exists(select 1 from private.copy_import_requests r
   where r.client_id=p_client_id and (r.payload_json::jsonb ? 'catalogSnapshot')
    and r.payload_json::jsonb->'catalogSnapshot'->>'snapshotId'=snapshot_id
    and r.payload_json::jsonb->'catalogSnapshot' is distinct from snapshot) then
  raise exception 'catalog snapshot id is immutable' using errcode='40001';
 end if;
 return snapshot;
end $$;

-- Retain the existing binding, reviewed-payload authorization, lock, and head
-- comparison. Only insert catalog validation into that already-protected path.
do $$
declare source text;
begin
 select pg_get_functiondef('private.import_trusted_copy_context(text,uuid,text)'::regprocedure) into source;
 if source is null or position('declared_facts jsonb;' in source)=0 or position('declared_facts:=private.trusted_copy_declared_facts(payload);' in source)=0 or position('target:=binding.client_id;' in source)=0 then
  raise exception 'trusted copy import catalog baseline is not present' using errcode='55000';
 end if;
 source:=replace(source,'declared_facts jsonb;','declared_facts jsonb; catalog_snapshot jsonb;');
 source:=replace(source,'declared_facts:=private.trusted_copy_declared_facts(payload);','declared_facts:=private.trusted_copy_declared_facts(payload); catalog_snapshot:=private.trusted_copy_catalog_snapshot(target,payload);');
 if position('catalog_snapshot:=private.trusted_copy_catalog_snapshot(target,payload);' in source)=0 then raise exception 'trusted copy catalog replacement failed' using errcode='55000'; end if;
 execute source;
end $$;

-- This remains the one materializer used by all configuration, freedom, and
-- zone-test selections. Legacy sources stay readable without a catalog field.
create or replace function private.current_copy_compile_material(p_client_id text)
returns table(source_import_id uuid,source_hash text,as_of date,source_fingerprint text,snapshot jsonb,eligible_count integer)
language plpgsql volatile security definer set search_path='' as $$
declare source_row private.copy_import_requests%rowtype; payload jsonb; declared_facts jsonb; catalog_snapshot jsonb; evidence jsonb; variants jsonb; today date;
begin
 select r.* into source_row from private.copy_import_heads h join private.copy_import_requests r on r.import_id=h.import_id and r.client_id=h.client_id where h.client_id=p_client_id;
 if not found then return; end if;
 payload:=source_row.payload_json::jsonb; declared_facts:=private.trusted_copy_declared_facts(payload); catalog_snapshot:=private.trusted_copy_catalog_snapshot(p_client_id,payload); today:=(clock_timestamp() at time zone 'UTC')::date;
 select coalesce(jsonb_agg(r.variant order by s.variant_id),'[]'::jsonb),
        coalesce(jsonb_agg(jsonb_build_object('submissionId',s.submission_id,'variantId',s.variant_id,'state',s.state,'stateVersion',s.state_version,'approvalContextVersion',s.approval_context_version,'contextVersion',c.context_version,'contextImportId',c.import_id,'validationImportId',v.import_id,'validationContentHash',v.content_hash,'approval',r.approval) order by s.variant_id),'[]'::jsonb)
 into variants,evidence from private.copy_approval_submissions s cross join lateral private.copy_submission_receipt(s) r
 join private.copy_approval_contexts c on (c.client_id,c.page_type,c.zone_id,c.slot_id,c.locale)=(s.client_id,s.page_type,s.zone_id,s.slot_id,s.locale)
 join private.copy_approval_validations v on v.client_id=s.client_id and v.variant_id=s.variant_id and v.context_version=c.context_version and v.content=r.variant-'drafted'-'status'-'approval'
 where s.client_id=p_client_id and r.effective_eligible;
 eligible_count:=jsonb_array_length(variants); source_import_id:=source_row.import_id; source_hash:=source_row.payload_hash; as_of:=today;
 source_fingerprint:=encode(sha256(convert_to(jsonb_build_object('sourceImportId',source_row.import_id,'sourceHash',source_row.payload_hash,'asOf',today,'declaredFacts',declared_facts,'catalogSnapshot',catalog_snapshot,'evidence',evidence)::text,'UTF8')),'hex');
 snapshot:=jsonb_build_object('sourceImportId',source_row.import_id,'sourceHash',source_row.payload_hash,'manifest',(payload->>'manifestJson')::jsonb,'brandConfig',(payload->>'configJson')::jsonb,'copyVariants',variants,'asOf',to_char(today,'YYYY-MM-DD'),'declaredFacts',declared_facts,'evidence',evidence,
  'sourceInput',jsonb_build_object('payloadJson',source_row.payload_json,'manifestJson',payload->>'manifestJson','configJson',payload->>'configJson') || case when catalog_snapshot is null then '{}'::jsonb else jsonb_build_object('catalogSnapshot',catalog_snapshot) end)
  || case when catalog_snapshot is null then '{}'::jsonb else jsonb_build_object('catalogSnapshot',catalog_snapshot) end;
 if today<>(clock_timestamp() at time zone 'UTC')::date then raise exception 'compile preparation UTC date changed' using errcode='40001'; end if;
 return next;
end $$;

-- Refuse a catalog/profile identity mismatch during job admission and every
-- claim/load/reservation recheck, before any provider attempt can be recorded.
do $$
declare source text;
begin
 select pg_get_functiondef('private.assert_compile_job_material(private.compile_jobs)'::regprocedure) into source;
 if source is null or position('private.current_selected_compile_material' in source)=0 or position('select * into profile from private.compile_profile_snapshot(p_job.client_id);' in source)=0 then
  raise exception 'compile job catalog baseline is not present' using errcode='55000';
 end if;
 source:=replace(source,'select * into profile from private.compile_profile_snapshot(p_job.client_id);','select * into profile from private.compile_profile_snapshot(p_job.client_id); if input_row.snapshot ? ''catalogSnapshot'' and profile.snapshot->>''catalogSnapshotId'' is distinct from input_row.snapshot->''catalogSnapshot''->>''snapshotId'' then raise exception ''compile profile catalog snapshot does not match source'' using errcode=''40001''; end if;');
 if position('compile profile catalog snapshot does not match source' in source)=0 then raise exception 'compile job catalog replacement failed' using errcode='55000'; end if;
 execute source;
end $$;

do $$
declare target regprocedure; source text;
begin
 foreach target in array array['private.read_copy_compile_input_row(private.copy_compile_inputs)'::regprocedure,'private.prepare_selected_compile_input(text,text,uuid,jsonb)'::regprocedure,'private.assert_compile_job_material(private.compile_jobs)'::regprocedure] loop
  select pg_get_functiondef(target) into source;
  if source is null or position('private.current_selected_compile_material' in source)=0 then raise exception 'selected compile consumer no longer uses dispatcher' using errcode='55000'; end if;
 end loop;
end $$;

revoke all on function private.trusted_copy_catalog_snapshot(text,jsonb) from public,anon,authenticated,aisles_copy_import;
