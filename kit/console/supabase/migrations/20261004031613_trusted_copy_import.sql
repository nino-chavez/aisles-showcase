-- Restricted intake of externally reviewed copy. No content classifier or
-- merchant approval authority is granted here. Provisioning/review stays admin-owned.
do $$ begin
 if not exists(select 1 from pg_roles where rolname='aisles_copy_import') then
  create role aisles_copy_import nologin noinherit nobypassrls;
 end if;
end $$;
create table private.copy_import_bindings (
 connection_identity name primary key, role_oid oid not null,
 client_id text not null references public.clients(id) on delete restrict,
 source_reference text not null check(length(btrim(source_reference)) between 1 and 256),
 bound_at timestamptz not null default clock_timestamp()
);
-- A separate trusted reviewer authorizes the exact bundle, source, evidence and
-- prior state. Importers cannot create, change, revoke or read these rows.
-- No production reviewer identity or review policy is provisioned by this migration.
create table private.copy_import_authorizations (
 authorization_id uuid primary key default gen_random_uuid(),
 client_id text not null references public.clients(id) on delete restrict,
 payload_hash text not null check(payload_hash ~ '^[0-9a-f]{64}$'),
 expected_import_id uuid,
 source_reference text not null check(length(btrim(source_reference)) between 1 and 256),
 evidence_reference text not null check(length(btrim(evidence_reference)) between 1 and 256),
 reviewer_reference text not null check(length(btrim(reviewer_reference)) between 1 and 256),
 recorded_at timestamptz not null default clock_timestamp(), revoked_at timestamptz,
 unique nulls not distinct(client_id,payload_hash,expected_import_id)
);
create table private.copy_import_requests (
 import_id uuid primary key default gen_random_uuid(),
 client_id text not null references public.clients(id) on delete restrict,
 request_id text not null check(length(btrim(request_id)) between 1 and 128),
 expected_import_id uuid, payload_hash text not null, payload_json text not null,
 source_manifest_version text not null, source_config_version text not null,
 source_manifest_hash text not null, source_config_hash text not null,
 connection_identity name not null, role_oid oid not null,
 authorization_id uuid not null references private.copy_import_authorizations(authorization_id) on delete restrict,
 receipt jsonb not null, imported_at timestamptz not null default clock_timestamp(),
 unique(client_id,request_id)
);
create table private.copy_import_heads (
 client_id text primary key references public.clients(id) on delete restrict,
 import_id uuid not null references private.copy_import_requests(import_id) on delete restrict
);
create table private.copy_import_variants (
 client_id text not null references public.clients(id) on delete restrict,
 variant_id text not null, content jsonb not null, primary key(client_id,variant_id)
);
alter table private.copy_approval_contexts add column import_id uuid references private.copy_import_requests(import_id) on delete restrict;
alter table private.copy_approval_validations add column import_id uuid references private.copy_import_requests(import_id) on delete restrict;
alter table private.copy_approval_validations add column evidence_reference text;
alter table private.copy_approval_validations add column content_hash text;
revoke all on table private.copy_import_bindings,private.copy_import_authorizations,private.copy_import_requests,private.copy_import_heads,private.copy_import_variants from public,anon,authenticated,aisles_copy_import;

create function private.import_trusted_copy_context(p_request_id text,p_expected_import_id uuid,p_payload_json text)
returns table(import_id uuid,applied boolean,context_count integer,validation_count integer)
language plpgsql security definer set search_path='' as $$
declare
 binding private.copy_import_bindings%rowtype; review_row private.copy_import_authorizations%rowtype;
 saved private.copy_import_requests%rowtype; context_row private.copy_approval_contexts%rowtype;
 payload jsonb; manifest jsonb; config jsonb; assignment jsonb; item jsonb; v_content jsonb;
 contexts jsonb:='[]'; policies jsonb; revisions jsonb; allowed text[];
 digest text; manifest_hash text; config_hash text; new_import uuid:=gen_random_uuid();
 snapshot jsonb; changed boolean:=false; affected integer; target text;
begin
 -- Shared order with merchant and copy mutations. Read authority only after waiting.
 perform private.lock_merchant_identity();
 select b.* into binding from private.copy_import_bindings b join pg_roles r on r.rolname=b.connection_identity and r.oid=b.role_oid
 where b.connection_identity=session_user and r.rolcanlogin and not r.rolsuper and not r.rolbypassrls and not r.rolcreaterole
 and pg_has_role(session_user,'aisles_copy_import','USAGE') for share of b;
 if not found then raise exception 'trusted copy import identity is not bound' using errcode='42501'; end if;
 target:=binding.client_id;
 if p_request_id is null or p_request_id<>btrim(p_request_id) or length(p_request_id) not between 1 and 128
 or p_payload_json is null or octet_length(p_payload_json)>1048576 then raise exception 'invalid trusted copy import' using errcode='22023'; end if;
 payload:=p_payload_json::jsonb;
 digest:=encode(sha256(convert_to(p_payload_json,'UTF8')),'hex');
 if jsonb_typeof(payload) is distinct from 'object' or payload->>'sourceClientId' is distinct from target
 or payload->>'sourceReference' is distinct from binding.source_reference then raise exception 'trusted copy import source is not bound' using errcode='42501'; end if;
 -- Exact replay uses the original immutable receipt, but still requires current binding.
 select * into saved from private.copy_import_requests r where r.client_id=target and r.request_id=p_request_id;
 if found then
  if saved.payload_json<>p_payload_json or saved.expected_import_id is distinct from p_expected_import_id then raise exception 'trusted copy import replay conflict' using errcode='22023'; end if;
  return query select saved.import_id,(saved.receipt->>'applied')::boolean,(saved.receipt->>'context_count')::integer,(saved.receipt->>'validation_count')::integer; return;
 end if;
 if p_expected_import_id is distinct from (select h.import_id from private.copy_import_heads h where h.client_id=target) then
  raise exception 'trusted copy import expected state is stale' using errcode='40001'; end if;
 select a.* into review_row from private.copy_import_authorizations a where a.client_id=target and a.payload_hash=digest
 and a.expected_import_id is not distinct from p_expected_import_id and a.source_reference=binding.source_reference
 and a.evidence_reference=payload->>'evidenceReference' and a.revoked_at is null for share;
 if not found then raise exception 'separate reviewed digest authorization required' using errcode='42501'; end if;
 if jsonb_typeof(payload->'manifestJson') is distinct from 'string' or jsonb_typeof(payload->'configJson') is distinct from 'string'
 or jsonb_typeof(payload->'assignments') is distinct from 'array' or jsonb_typeof(payload->'validations') is distinct from 'array'
 or jsonb_typeof(payload->'removeContexts') is distinct from 'array' or jsonb_typeof(payload->'removeVariantIds') is distinct from 'array'
 then raise exception 'invalid trusted copy envelope' using errcode='22023'; end if;
 manifest:=(payload->>'manifestJson')::jsonb; config:=(payload->>'configJson')::jsonb;
 manifest_hash:=encode(sha256(convert_to(payload->>'manifestJson','UTF8')),'hex'); config_hash:=encode(sha256(convert_to(payload->>'configJson','UTF8')),'hex');
 if manifest->>'clientId' is distinct from target or config->>'clientId' is distinct from target
 or jsonb_typeof(manifest->'manifestVersion') is distinct from 'string' or length(manifest->>'manifestVersion')=0
 or jsonb_typeof(config->'configVersion') is distinct from 'string' or length(config->>'configVersion')=0
 or jsonb_typeof(manifest->'pageTypes') is distinct from 'array' or jsonb_typeof(config->'policies') is distinct from 'array'
 then raise exception 'invalid copy source' using errcode='22023'; end if;
 if exists(select 1 from private.copy_import_requests r where r.client_id=target and
 ((r.source_manifest_version=manifest->>'manifestVersion' and r.source_manifest_hash<>manifest_hash)
 or (r.source_config_version=config->>'configVersion' and r.source_config_hash<>config_hash))) then
  raise exception 'trusted copy import reuses a source version' using errcode='22023'; end if;
 if exists(select 1 from jsonb_array_elements(config->'policies') p where jsonb_typeof(p->'id') is distinct from 'string' or length(p->>'id')=0 or jsonb_typeof(p->'revision') is distinct from 'string' or length(p->>'revision')=0)
 or (select count(distinct p->>'id') from jsonb_array_elements(config->'policies') p)<>jsonb_array_length(config->'policies') then raise exception 'invalid config policies' using errcode='22023'; end if;
 select coalesce(jsonb_object_agg(p->>'id',p->>'revision'),'{}') into policies from jsonb_array_elements(config->'policies') p;
 for assignment in select * from jsonb_array_elements(payload->'assignments') loop
  if jsonb_typeof(assignment) is distinct from 'object' or exists(select 1 from unnest(array['pageType','zoneId','slotId','locale']) k where jsonb_typeof(assignment->k) is distinct from 'string' or length(assignment->>k) not between 1 and 128)
  or coalesce(assignment->>'pageType','') !~ '^[a-z0-9-]+$' or coalesce(assignment->>'zoneId','') !~ '^[a-z0-9-]+$' or coalesce(assignment->>'slotId','') !~ '^[a-z0-9-]+$'
  or coalesce(assignment->>'locale','') !~ '^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$'
  or jsonb_typeof(assignment->'policyIds') is distinct from 'array' or jsonb_typeof(assignment->'allowedPlaceholders') is distinct from 'array'
  then raise exception 'invalid copy assignment' using errcode='22023'; end if;
  if jsonb_array_length(assignment->'policyIds')=0 or exists(select 1 from jsonb_array_elements(assignment->'policyIds') p where jsonb_typeof(p) is distinct from 'string' or not policies ? (p#>>'{}'))
  or (select count(distinct p) from jsonb_array_elements(assignment->'policyIds') p)<>jsonb_array_length(assignment->'policyIds') then raise exception 'invalid assignment policies' using errcode='22023'; end if;
  if exists(select 1 from jsonb_array_elements(assignment->'allowedPlaceholders') p where jsonb_typeof(p) is distinct from 'string' or (p#>>'{}') not in ('brand-name','category-name','product-name')) then raise exception 'invalid placeholder vocabulary' using errcode='22023'; end if;
  if (select count(*) from jsonb_array_elements(manifest->'pageTypes') p cross join lateral jsonb_array_elements(p->'zones') z cross join lateral jsonb_array_elements(z->'copySlots') s
   where (p->>'id',z->>'id',s->>'id')=(assignment->>'pageType',assignment->>'zoneId',assignment->>'slotId'))<>1 then raise exception 'copy slot does not exist uniquely in manifest' using errcode='22023'; end if;
  select jsonb_object_agg(p,policies->p) into revisions from jsonb_array_elements_text(assignment->'policyIds') p;
  contexts:=contexts || jsonb_build_array((assignment-'policyIds') || jsonb_build_object('policyRevisions',revisions));
 end loop;
 if (select count(distinct (c->>'pageType',c->>'zoneId',c->>'slotId',c->>'locale')) from jsonb_array_elements(contexts) c)<>jsonb_array_length(contexts) then raise exception 'duplicate copy context' using errcode='22023'; end if;
 -- Every removed existing item must be explicitly named in the reviewed digest.
 -- Missing new locales remain unavailable; this does not invent a locale inventory.
 if exists(select 1 from private.copy_approval_contexts c where c.client_id=target and not exists(select 1 from jsonb_array_elements(contexts) x where (c.page_type,c.zone_id,c.slot_id,c.locale)=(x->>'pageType',x->>'zoneId',x->>'slotId',x->>'locale'))
 and not (payload->'removeContexts') @> jsonb_build_array(jsonb_build_object('pageType',c.page_type,'zoneId',c.zone_id,'slotId',c.slot_id,'locale',c.locale)))
 or exists(select 1 from private.copy_approval_validations v where v.client_id=target and not exists(select 1 from jsonb_array_elements(payload->'validations') x where x->>'variantId'=v.variant_id) and not (payload->'removeVariantIds') ? v.variant_id)
 then raise exception 'explicit reviewed removals required' using errcode='22023'; end if;
 if exists(select 1 from jsonb_array_elements(payload->'removeContexts') r join jsonb_array_elements(contexts) c on (r->>'pageType',r->>'zoneId',r->>'slotId',r->>'locale')=(c->>'pageType',c->>'zoneId',c->>'slotId',c->>'locale'))
 or exists(select 1 from jsonb_array_elements(payload->'validations') v where (payload->'removeVariantIds') ? (v->>'variantId')) then raise exception 'contradictory copy removal' using errcode='22023'; end if;
 -- Request is inserted first so row provenance has a durable FK; any later error rolls it back.
 insert into private.copy_import_requests(import_id,client_id,request_id,expected_import_id,payload_hash,payload_json,source_manifest_version,source_config_version,source_manifest_hash,source_config_hash,connection_identity,role_oid,authorization_id,receipt)
 values(new_import,target,p_request_id,p_expected_import_id,digest,p_payload_json,manifest->>'manifestVersion',config->>'configVersion',manifest_hash,config_hash,binding.connection_identity,binding.role_oid,review_row.authorization_id,'{}');
 delete from private.copy_approval_contexts c where c.client_id=target and not exists(select 1 from jsonb_array_elements(contexts) x where (c.page_type,c.zone_id,c.slot_id,c.locale)=(x->>'pageType',x->>'zoneId',x->>'slotId',x->>'locale'));
 get diagnostics affected=row_count; changed:=affected>0;
 for item in select * from jsonb_array_elements(contexts) loop
  select array_agg(distinct t order by t) into allowed from jsonb_array_elements_text(item->'allowedPlaceholders') t;
  allowed:=coalesce(allowed,'{}');
  insert into private.copy_approval_contexts as c(client_id,page_type,zone_id,slot_id,locale,policy_revisions,allowed_placeholders,source_reference,import_id)
  values(target,item->>'pageType',item->>'zoneId',item->>'slotId',item->>'locale',item->'policyRevisions',allowed,binding.source_reference,new_import)
  on conflict(client_id,page_type,zone_id,slot_id,locale) do update set policy_revisions=excluded.policy_revisions,allowed_placeholders=excluded.allowed_placeholders,source_reference=excluded.source_reference,import_id=excluded.import_id
  where (c.policy_revisions,c.allowed_placeholders,c.source_reference) is distinct from (excluded.policy_revisions,excluded.allowed_placeholders,excluded.source_reference);
  get diagnostics affected=row_count; changed:=changed or affected>0;
 end loop;
 if (select count(distinct v->>'variantId') from jsonb_array_elements(payload->'validations') v)<>jsonb_array_length(payload->'validations') then raise exception 'duplicate variant ID' using errcode='22023'; end if;
 delete from private.copy_approval_validations v where v.client_id=target and (not exists(select 1 from private.copy_approval_contexts c where c.client_id=target and c.context_version=v.context_version) or not exists(select 1 from jsonb_array_elements(payload->'validations') x where x->>'variantId'=v.variant_id));
 get diagnostics affected=row_count; changed:=changed or affected>0;
 for item in select * from jsonb_array_elements(payload->'validations') loop
  if jsonb_typeof(item->'variantId') is distinct from 'string' or length(item->>'variantId') not between 1 and 128 or jsonb_typeof(item->'contentJson') is distinct from 'string' then raise exception 'invalid copy validation' using errcode='22023'; end if;
  v_content:=(item->>'contentJson')::jsonb;
  if jsonb_typeof(v_content) is distinct from 'object' or v_content->>'id' is distinct from item->>'variantId' or v_content->>'clientId' is distinct from target
  or jsonb_typeof(v_content->'slot') is distinct from 'object' or jsonb_typeof(v_content->'locale') is distinct from 'string'
  or jsonb_typeof(v_content->'text') is distinct from 'string' or jsonb_typeof(v_content->'tags') is distinct from 'array' or jsonb_typeof(v_content->'dependsOn') is distinct from 'array'
  or exists(select 1 from jsonb_object_keys(v_content) k where k not in ('id','clientId','slot','locale','text','tags','dependsOn')) then raise exception 'invalid exact copy content' using errcode='22023'; end if;
  if exists(select 1 from jsonb_array_elements(v_content->'tags') t where jsonb_typeof(t) is distinct from 'string')
  or exists(select 1 from jsonb_array_elements(v_content->'dependsOn') d where jsonb_typeof(d->'policy') is distinct from 'string' or jsonb_typeof(d->'revision') is distinct from 'string')
  or (select count(distinct d->>'policy') from jsonb_array_elements(v_content->'dependsOn') d)<>jsonb_array_length(v_content->'dependsOn') then raise exception 'invalid copy dependencies' using errcode='22023'; end if;
  select * into context_row from private.assert_copy_context(target,v_content->'slot'->>'pageType',v_content->'slot'->>'zoneId',v_content->'slot'->>'slotId',v_content->>'locale',v_content->'dependsOn',v_content->>'text');
  if exists(select 1 from private.copy_import_variants v where v.client_id=target and v.variant_id=item->>'variantId' and v.content<>v_content)
  or exists(select 1 from private.copy_approval_validations v where v.client_id=target and v.variant_id=item->>'variantId' and v.content<>v_content)
  or exists(select 1 from private.copy_approval_submissions s where s.client_id=target and s.variant_id=item->>'variantId' and v_content<>(select r.variant-'drafted'-'status'-'approval' from private.copy_submission_receipt(s) r)) then raise exception 'immutable variant ID reused' using errcode='22023'; end if;
  insert into private.copy_import_variants(client_id,variant_id,content) values(target,item->>'variantId',v_content) on conflict do nothing;
  insert into private.copy_approval_validations(client_id,variant_id,content,context_version,source_reference,import_id,evidence_reference,content_hash)
  values(target,item->>'variantId',v_content,context_row.context_version,binding.source_reference,new_import,review_row.evidence_reference,encode(sha256(convert_to(item->>'contentJson','UTF8')),'hex')) on conflict do nothing;
  get diagnostics affected=row_count; changed:=changed or affected>0;
 end loop;
 snapshot:=jsonb_build_object('applied',changed,'context_count',jsonb_array_length(contexts),'validation_count',jsonb_array_length(payload->'validations'));
 update private.copy_import_requests r set receipt=snapshot where r.import_id=new_import;
 insert into private.copy_import_heads(client_id,import_id) values(target,new_import) on conflict(client_id) do update set import_id=excluded.import_id;
 return query select new_import,changed,jsonb_array_length(contexts),jsonb_array_length(payload->'validations');
end $$;
revoke all on function private.import_trusted_copy_context(text,uuid,text) from public,anon,authenticated;
grant usage on schema private to aisles_copy_import;
grant execute on function private.import_trusted_copy_context(text,uuid,text) to aisles_copy_import;
