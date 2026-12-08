-- I13. These are immutable compile inputs only: no pointer, run, approval, or
-- imported configuration is changed here.
create table private.zone_test_definition_revisions (
 proposal_id uuid not null,
 revision bigint not null check (revision > 0),
 client_id text not null references public.clients(id) on delete restrict,
 base_import_id uuid not null references private.copy_import_requests(import_id) on delete restrict,
 base_manifest_version text not null check (length(btrim(base_manifest_version)) between 1 and 256),
 base_config_version text not null check (length(btrim(base_config_version)) between 1 and 256),
 manifest_hash text not null check (manifest_hash ~ '^[0-9a-f]{64}$'),
 config_hash text not null check (config_hash ~ '^[0-9a-f]{64}$'),
 definitions jsonb not null,
 definitions_raw text not null,
 digest text not null check (digest ~ '^[0-9a-f]{64}$'),
 saved_by uuid not null references auth.users(id) on delete restrict,
 saved_session_id uuid not null,
 request_id text not null check (length(btrim(request_id)) between 1 and 128),
 request_payload jsonb not null check(jsonb_typeof(request_payload)='object' and octet_length(request_payload::text)<=67584),
 saved_at timestamptz not null default clock_timestamp(),
 primary key (proposal_id,revision), unique(client_id,proposal_id,revision), unique (client_id,saved_by,request_id),
 check (jsonb_typeof(definitions) = 'array' and jsonb_array_length(definitions) between 1 and 128),
 check (definitions_raw = definitions::text),
 check (octet_length(definitions_raw) between 2 and 65536),
 check (digest = encode(sha256(convert_to(definitions_raw,'UTF8')),'hex'))
);
create table private.zone_test_definition_heads (
 client_id text not null references public.clients(id) on delete restrict,
 proposal_id uuid not null,
 revision bigint not null check (revision > 0),
 primary key(client_id,proposal_id),
 foreign key(client_id,proposal_id,revision) references private.zone_test_definition_revisions(client_id,proposal_id,revision) on delete restrict
);
create index zone_test_definition_revisions_inventory on private.zone_test_definition_revisions(client_id,saved_at desc);
alter table private.zone_test_definition_revisions enable row level security;
alter table private.zone_test_definition_revisions force row level security;
alter table private.zone_test_definition_heads enable row level security;
alter table private.zone_test_definition_heads force row level security;
revoke all on private.zone_test_definition_revisions,private.zone_test_definition_heads from public,anon,authenticated;

create function private.reject_zone_test_definition_mutation() returns trigger language plpgsql security definer set search_path='' as $$ begin raise exception 'zone test definition revisions are immutable' using errcode='55000'; end $$;
create trigger zone_test_definition_no_update_delete before update or delete on private.zone_test_definition_revisions for each row execute function private.reject_zone_test_definition_mutation();
create trigger zone_test_definition_no_truncate before truncate on private.zone_test_definition_revisions for each statement execute function private.reject_zone_test_definition_mutation();

create function private.zone_test_definition_actor(p_client_id text,p_roles text[],p_lock boolean default true)
returns table(user_id uuid,session_id uuid,role text) language plpgsql security definer set search_path='' as $$
begin return query select * from private.copy_approval_actor(p_client_id,p_roles,p_lock); end $$;

-- Re-derives the bounded I13 checks from the current trusted import. It uses
-- only declared manifest candidates and declared policy layers; no permissive
-- SQL-only fallback is introduced.
create function private.assert_zone_test_definitions(p_manifest jsonb,p_config jsonb,p_client_id text,p_definitions jsonb)
returns void language plpgsql security definer set search_path='' as $$
 declare test jsonb; state_pair record; page jsonb; zone jsonb; candidate jsonb; state_id text; candidate_id text; zone_key text;
  page_policy jsonb; zone_policy jsonb; state_policy jsonb; manifest_allowed jsonb; zone_allowed jsonb; state_allowed jsonb; barred jsonb; effective_freedom text;
begin
 if jsonb_typeof(p_manifest) is distinct from 'object' or jsonb_typeof(p_config) is distinct from 'object'
    or p_manifest->>'clientId' is distinct from p_client_id or p_config->>'clientId' is distinct from p_client_id
    or jsonb_typeof(p_definitions) is distinct from 'array' or jsonb_array_length(p_definitions) not between 1 and 128 then
  raise exception 'invalid zone test definition source or definitions' using errcode='22023'; end if;
 if exists(select 1 from jsonb_array_elements(p_definitions) x where jsonb_typeof(x) is distinct from 'object' or (select count(*) from jsonb_object_keys(x))<>4 or exists(select 1 from jsonb_object_keys(x) k where k not in ('testId','pageType','zoneId','treatmentByState')))
    or exists(select 1 from jsonb_array_elements(p_definitions) x where jsonb_typeof(x->'testId') is distinct from 'string' or length(x->>'testId') not between 1 and 128 or x->>'testId' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$' or jsonb_typeof(x->'pageType') is distinct from 'string' or length(x->>'pageType') not between 1 and 128 or x->>'pageType' !~ '^[a-z0-9-]+$' or jsonb_typeof(x->'zoneId') is distinct from 'string' or length(x->>'zoneId') not between 1 and 128 or x->>'zoneId' !~ '^[a-z0-9-]+$' or jsonb_typeof(x->'treatmentByState') is distinct from 'object' or (select count(*) from jsonb_object_keys(x->'treatmentByState')) not between 1 and 128)
    or (select count(distinct x->>'testId') from jsonb_array_elements(p_definitions) x) <> jsonb_array_length(p_definitions) then
  raise exception 'invalid zone test definition' using errcode='22023'; end if;
 for test in select * from jsonb_array_elements(p_definitions) loop
  select p into page from jsonb_array_elements(p_manifest->'pageTypes') p where p->>'id'=test->>'pageType';
  if not found then raise exception 'zone test page is not current' using errcode='22023'; end if;
  select z into zone from jsonb_array_elements(page->'zones') z where z->>'id'=test->>'zoneId';
  if not found then raise exception 'zone test zone is not current' using errcode='22023'; end if;
  zone_key := (test->>'pageType')||'.'||(test->>'zoneId');
  select value into page_policy from jsonb_each(p_config->'policy'->'pageTypes') where key=test->>'pageType';
  if not found or jsonb_typeof(page_policy) is distinct from 'object' then raise exception 'zone test policy is incomplete' using errcode='22023'; end if;
  if jsonb_typeof(page_policy->'freedom') is distinct from 'string' or page_policy->>'freedom' not in ('fixed','narrow','medium','wide')
     or jsonb_typeof(zone->'freedom') is distinct from 'string' or zone->>'freedom' not in ('fixed','narrow','medium','wide') then raise exception 'zone test policy is incomplete' using errcode='22023'; end if;
  select value into zone_policy from jsonb_each(coalesce(p_config->'policy'->'zones','{}'::jsonb)) where key=zone_key;
  if zone_policy is not null and (jsonb_typeof(zone_policy) is distinct from 'object' or (zone_policy ? 'freedom' and (jsonb_typeof(zone_policy->'freedom') is distinct from 'string' or zone_policy->>'freedom' not in ('fixed','narrow','medium','wide')))) then raise exception 'zone test policy is incomplete' using errcode='22023'; end if;
  if private.freedom_rank(page_policy->>'freedom')>private.freedom_rank(page->>'freedom')
     or private.freedom_rank(page_policy->>'freedom')>private.freedom_rank(p_config->'policy'->'client'->>'freedom')
     or private.freedom_rank(p_config->'policy'->'client'->>'freedom')>private.freedom_rank(p_config->'policy'->'agencyMaximum'->>'freedom')
     or private.freedom_rank(zone_policy->>'freedom')>least(private.freedom_rank(page_policy->>'freedom'),private.freedom_rank(zone->>'freedom')) then
   raise exception 'zone test freedom widens current ceiling' using errcode='22023'; end if;
  effective_freedom:=coalesce(zone_policy->>'freedom',case when private.freedom_rank(page_policy->>'freedom')<=private.freedom_rank(zone->>'freedom') then page_policy->>'freedom' else zone->>'freedom' end);
  if page_policy->>'freedom'='fixed' or effective_freedom='fixed' then raise exception 'zone test zone is fixed by policy' using errcode='22023'; end if;
  for state_pair in select key,value from jsonb_each(test->'treatmentByState') loop
   state_id:=state_pair.key; candidate_id:=state_pair.value #>> '{}';
   if length(state_id) not between 1 and 128 or state_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$' or length(candidate_id) not between 1 and 128 or candidate_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$' or jsonb_typeof(state_pair.value) is distinct from 'string' or not exists(select 1 from jsonb_array_elements(p_config->'intentStates') s where s->>'id'=state_id) then raise exception 'zone test state is not current' using errcode='22023'; end if;
   select c.value into candidate from jsonb_each(p_manifest->'candidates') c(key,value) where c.key=candidate_id;
   if not found or not exists(select 1 from jsonb_array_elements_text(coalesce(zone->'candidates','[]'::jsonb)) offered where offered=candidate_id) then raise exception 'zone test candidate is not offered in zone' using errcode='22023'; end if;
   select value into state_policy from jsonb_each(coalesce(p_config->'policy'->'byState'->zone_key,'{}'::jsonb)) where key=state_id;
   if state_policy is not null and jsonb_typeof(state_policy) is distinct from 'object' then raise exception 'zone test state policy is incomplete' using errcode='22023'; end if;
   -- Core intersects every declared ceiling. An absent narrower layer retains
   -- the prior ceiling; it never creates a new grant.
   manifest_allowed:=zone->'candidates'; zone_allowed:=coalesce(zone_policy->'allowed',manifest_allowed); state_allowed:=coalesce(state_policy->'allowed',zone_allowed);
   if jsonb_typeof(manifest_allowed) is distinct from 'array' or jsonb_typeof(zone_allowed) is distinct from 'array' or jsonb_typeof(state_allowed) is distinct from 'array'
      or not exists(select 1 from jsonb_array_elements_text(manifest_allowed) a where a=candidate_id)
      or not exists(select 1 from jsonb_array_elements_text(zone_allowed) a where a=candidate_id)
      or not exists(select 1 from jsonb_array_elements_text(state_allowed) a where a=candidate_id) then raise exception 'zone test candidate is not allowed by policy' using errcode='22023'; end if;
   barred:=coalesce(p_config->'barredTags'->state_id,'[]'::jsonb);
   if jsonb_typeof(barred) is distinct from 'array' or exists(select 1 from jsonb_array_elements_text(coalesce(candidate->'tags','[]'::jsonb)) tag join jsonb_array_elements_text(barred) banned on banned=tag) then raise exception 'zone test candidate is barred by policy' using errcode='22023'; end if;
  end loop;
 end loop;
end $$;

create function private.zone_test_definition_detail(p_row private.zone_test_definition_revisions) returns jsonb language plpgsql security definer set search_path='' as $$
 declare head uuid; head_revision bigint; reason text; begin
 select import_id into head from private.copy_import_heads where client_id=p_row.client_id;
 select revision into head_revision from private.zone_test_definition_heads where client_id=p_row.client_id and proposal_id=p_row.proposal_id;
 if head_revision is distinct from p_row.revision then reason:='proposal_revision_superseded'; elsif head is null then reason:='source_missing'; elsif head<>p_row.base_import_id then reason:='source_head_changed'; end if;
 return jsonb_build_object('proposal_id',p_row.proposal_id,'revision',p_row.revision,'client_id',p_row.client_id,'base_import_id',p_row.base_import_id,'base_manifest_version',p_row.base_manifest_version,'base_config_version',p_row.base_config_version,'manifest_hash',p_row.manifest_hash,'config_hash',p_row.config_hash,'digest',p_row.digest,'saved_at',p_row.saved_at,'status','saved_not_compiled','current',reason is null,'stale_reason',reason,'definitions',p_row.definitions);
end $$;

create function private.save_zone_test_definition_proposal(p_client_id text,p_request_id text,p_proposal_id uuid,p_expected_revision bigint,p_expected_import_id uuid,p_definitions jsonb)
returns table(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_manifest_version text,base_config_version text,manifest_hash text,config_hash text,digest text,saved_at timestamptz,status text,current boolean,stale_reason text,definitions jsonb)
language plpgsql security definer set search_path='' as $$
#variable_conflict use_column
declare actor record; prior private.zone_test_definition_revisions%rowtype; latest private.zone_test_definition_revisions%rowtype; saved private.zone_test_definition_revisions%rowtype; source_row private.copy_import_requests%rowtype; manifest jsonb; config jsonb; proposal uuid; next_revision bigint; payload jsonb; detail jsonb;
begin
 perform private.lock_merchant_identity(); select * into actor from private.zone_test_definition_actor(p_client_id,array['operator','principal'],false);
 if p_request_id is null or p_request_id<>btrim(p_request_id) or length(p_request_id) not between 1 and 128 or p_request_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$' or p_expected_revision is null or p_expected_revision<0 or p_expected_import_id is null or jsonb_typeof(p_definitions) is distinct from 'array' or octet_length(p_definitions::text)>65536 or ((p_proposal_id is null)<>(p_expected_revision=0)) then raise exception 'invalid zone test definition request' using errcode='22023'; end if;
 payload:=jsonb_build_object('proposalId',p_proposal_id,'expectedRevision',p_expected_revision,'expectedImportId',p_expected_import_id,'definitions',p_definitions);
 select r.* into prior from private.zone_test_definition_revisions r where r.client_id=p_client_id and r.saved_by=actor.user_id and r.request_id=p_request_id for share;
 if found then if prior.request_payload<>payload then raise exception 'zone test definition replay conflict' using errcode='22023'; end if; detail:=private.zone_test_definition_detail(prior); perform private.zone_test_definition_actor(p_client_id,array['operator','principal'],true); return query select * from jsonb_to_record(detail) as x(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_manifest_version text,base_config_version text,manifest_hash text,config_hash text,digest text,saved_at timestamptz,status text,current boolean,stale_reason text,definitions jsonb); return; end if;
 if p_proposal_id is null then proposal:=gen_random_uuid(); next_revision:=1; else select r.* into latest from private.zone_test_definition_heads h join private.zone_test_definition_revisions r on r.proposal_id=h.proposal_id and r.revision=h.revision where h.client_id=p_client_id and h.proposal_id=p_proposal_id for update of h,r; if not found or latest.revision<>p_expected_revision then raise exception 'zone test definition expected revision is stale' using errcode='40001'; end if; proposal:=p_proposal_id; next_revision:=p_expected_revision+1; end if;
 select r.* into source_row from private.copy_import_heads h join private.copy_import_requests r on r.import_id=h.import_id and r.client_id=h.client_id where h.client_id=p_client_id and h.import_id=p_expected_import_id for share of h,r;
 if not found then raise exception 'zone test definition imported head is stale' using errcode='40001'; end if;
 begin manifest:=(source_row.payload_json::jsonb->>'manifestJson')::jsonb; config:=(source_row.payload_json::jsonb->>'configJson')::jsonb; exception when others then raise exception 'invalid zone test definition import' using errcode='22023'; end;
 perform private.assert_zone_test_definitions(manifest,config,p_client_id,p_definitions);
 select * into actor from private.zone_test_definition_actor(p_client_id,array['operator','principal'],true);
 if not exists(select 1 from private.copy_import_heads h where h.client_id=p_client_id and h.import_id=p_expected_import_id) then raise exception 'zone test definition imported head is stale' using errcode='40001'; end if;
 insert into private.zone_test_definition_revisions(proposal_id,revision,client_id,base_import_id,base_manifest_version,base_config_version,manifest_hash,config_hash,definitions,definitions_raw,digest,saved_by,saved_session_id,request_id,request_payload) values(proposal,next_revision,p_client_id,p_expected_import_id,manifest->>'manifestVersion',config->>'configVersion',encode(sha256(convert_to(manifest::text,'UTF8')),'hex'),encode(sha256(convert_to(config::text,'UTF8')),'hex'),p_definitions,p_definitions::text,encode(sha256(convert_to(p_definitions::text,'UTF8')),'hex'),actor.user_id,actor.session_id,p_request_id,payload) returning * into saved;
 insert into private.zone_test_definition_heads(client_id,proposal_id,revision) values(p_client_id,proposal,next_revision) on conflict(client_id,proposal_id) do update set revision=excluded.revision;
 detail:=private.zone_test_definition_detail(saved); if octet_length(detail::text)>131072 then raise exception 'zone test definition detail exceeds response bound' using errcode='54000'; end if;
 perform private.zone_test_definition_actor(p_client_id,array['operator','principal'],true); return query select * from jsonb_to_record(detail) as x(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_manifest_version text,base_config_version text,manifest_hash text,config_hash text,digest text,saved_at timestamptz,status text,current boolean,stale_reason text,definitions jsonb);
end $$;

create function private.read_zone_test_definition_proposal(p_client_id text,p_proposal_id uuid) returns table(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_manifest_version text,base_config_version text,manifest_hash text,config_hash text,digest text,saved_at timestamptz,status text,current boolean,stale_reason text,definitions jsonb) language plpgsql security definer set search_path='' as $$ #variable_conflict use_column declare actor record; saved private.zone_test_definition_revisions%rowtype; detail jsonb; begin perform private.lock_merchant_identity(); select * into actor from private.zone_test_definition_actor(p_client_id,array['operator','principal','merchant'],false); if p_proposal_id is null then raise exception 'invalid zone test definition lookup' using errcode='22023'; end if; select r.* into saved from private.zone_test_definition_heads h join private.zone_test_definition_revisions r on r.proposal_id=h.proposal_id and r.revision=h.revision where h.client_id=p_client_id and h.proposal_id=p_proposal_id for share of h,r; if not found then raise exception 'zone test definition not found' using errcode='42501'; end if; detail:=private.zone_test_definition_detail(saved); perform private.zone_test_definition_actor(p_client_id,array['operator','principal','merchant'],true); return query select * from jsonb_to_record(detail) as x(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_manifest_version text,base_config_version text,manifest_hash text,config_hash text,digest text,saved_at timestamptz,status text,current boolean,stale_reason text,definitions jsonb); end $$;

create function private.list_zone_test_definition_proposals(p_client_id text) returns table(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_manifest_version text,base_config_version text,manifest_hash text,config_hash text,digest text,saved_at timestamptz,status text,current boolean,stale_reason text) language plpgsql security definer set search_path='' as $$ declare actor record; inventory jsonb; begin perform private.lock_merchant_identity(); select * into actor from private.zone_test_definition_actor(p_client_id,array['operator','principal','merchant'],false); select coalesce(jsonb_agg(x.summary order by x.saved_at desc),'[]'::jsonb) into inventory from (select jsonb_build_object('proposal_id',r.proposal_id,'revision',r.revision,'client_id',r.client_id,'base_import_id',r.base_import_id,'base_manifest_version',r.base_manifest_version,'base_config_version',r.base_config_version,'manifest_hash',r.manifest_hash,'config_hash',r.config_hash,'digest',r.digest,'saved_at',r.saved_at,'status','saved_not_compiled','current',coalesce(h.import_id=r.base_import_id,false),'stale_reason',case when h.import_id is null then 'source_missing' when h.import_id<>r.base_import_id then 'source_head_changed' else null end) summary,r.saved_at from private.zone_test_definition_heads latest join private.zone_test_definition_revisions r on r.proposal_id=latest.proposal_id and r.revision=latest.revision left join private.copy_import_heads h on h.client_id=r.client_id where latest.client_id=p_client_id order by r.saved_at desc limit 101) x; if jsonb_array_length(inventory)>100 then raise exception 'zone test definition inventory exceeds bounds' using errcode='54000'; end if; if octet_length(inventory::text)>131072 then raise exception 'zone test definition inventory exceeds response bound' using errcode='54000'; end if; perform private.zone_test_definition_actor(p_client_id,array['operator','principal','merchant'],true); return query select * from jsonb_to_recordset(inventory) as x(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_manifest_version text,base_config_version text,manifest_hash text,config_hash text,digest text,saved_at timestamptz,status text,current boolean,stale_reason text); end $$;

revoke all on function private.reject_zone_test_definition_mutation(),private.zone_test_definition_actor(text,text[],boolean),private.assert_zone_test_definitions(jsonb,jsonb,text,jsonb),private.zone_test_definition_detail(private.zone_test_definition_revisions),private.save_zone_test_definition_proposal(text,text,uuid,bigint,uuid,jsonb),private.read_zone_test_definition_proposal(text,uuid),private.list_zone_test_definition_proposals(text) from public,anon,authenticated;
create function public.save_zone_test_definition_proposal(p_client_id text,p_request_id text,p_proposal_id uuid,p_expected_revision bigint,p_expected_import_id uuid,p_definitions jsonb) returns table(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_manifest_version text,base_config_version text,manifest_hash text,config_hash text,digest text,saved_at timestamptz,status text,current boolean,stale_reason text,definitions jsonb) language sql volatile security definer set search_path='' as $$ select * from private.save_zone_test_definition_proposal(p_client_id,p_request_id,p_proposal_id,p_expected_revision,p_expected_import_id,p_definitions) $$;
create function public.read_zone_test_definition_proposal(p_client_id text,p_proposal_id uuid) returns table(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_manifest_version text,base_config_version text,manifest_hash text,config_hash text,digest text,saved_at timestamptz,status text,current boolean,stale_reason text,definitions jsonb) language sql volatile security definer set search_path='' as $$ select * from private.read_zone_test_definition_proposal(p_client_id,p_proposal_id) $$;
create function public.list_zone_test_definition_proposals(p_client_id text) returns table(proposal_id uuid,revision bigint,client_id text,base_import_id uuid,base_manifest_version text,base_config_version text,manifest_hash text,config_hash text,digest text,saved_at timestamptz,status text,current boolean,stale_reason text) language sql volatile security definer set search_path='' as $$ select * from private.list_zone_test_definition_proposals(p_client_id) $$;
revoke all on function public.save_zone_test_definition_proposal(text,text,uuid,bigint,uuid,jsonb),public.read_zone_test_definition_proposal(text,uuid),public.list_zone_test_definition_proposals(text) from public,anon;
grant execute on function public.save_zone_test_definition_proposal(text,text,uuid,bigint,uuid,jsonb),public.read_zone_test_definition_proposal(text,uuid),public.list_zone_test_definition_proposals(text) to authenticated;

-- The immutable row itself retains the closed transport shape, even for a
-- privileged maintenance write. Public RPCs additionally enforce current policy.
create function private.zone_test_definition_shape_valid(p_value jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare item jsonb; pair record;
begin
 if jsonb_typeof(p_value) is distinct from 'array' or jsonb_array_length(p_value) not between 1 and 128 or octet_length(p_value::text)>65536 then return false; end if;
 if (select count(distinct x->>'testId') from jsonb_array_elements(p_value) x)<>jsonb_array_length(p_value) then return false; end if;
 for item in select * from jsonb_array_elements(p_value) loop
  if jsonb_typeof(item) is distinct from 'object' or (select count(*) from jsonb_object_keys(item))<>4 or exists(select 1 from jsonb_object_keys(item) k where k not in ('testId','pageType','zoneId','treatmentByState')) then return false; end if;
  if jsonb_typeof(item->'testId') is distinct from 'string' or item->>'testId' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or jsonb_typeof(item->'pageType') is distinct from 'string' or item->>'pageType' !~ '^[a-z0-9-]{1,128}$' or jsonb_typeof(item->'zoneId') is distinct from 'string' or item->>'zoneId' !~ '^[a-z0-9-]{1,128}$' or jsonb_typeof(item->'treatmentByState') is distinct from 'object' or (select count(*) from jsonb_object_keys(item->'treatmentByState')) not between 1 and 128 then return false; end if;
  for pair in select key,value from jsonb_each(item->'treatmentByState') loop
   if pair.key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or jsonb_typeof(pair.value) is distinct from 'string' or pair.value #>> '{}' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' then return false; end if;
  end loop;
 end loop;
 return true;
exception when others then return false;
end $$;
revoke all on function private.zone_test_definition_shape_valid(jsonb) from public,anon,authenticated;
alter table private.zone_test_definition_revisions add constraint zone_test_definition_closed_shape check(private.zone_test_definition_shape_valid(definitions));
