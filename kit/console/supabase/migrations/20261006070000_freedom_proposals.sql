-- I11/I12: immutable approval evidence; never a live configuration pointer.
create table private.freedom_proposals (
 proposal_id uuid primary key default gen_random_uuid(), client_id text not null references public.clients(id) on delete restrict,
 base_import_id uuid not null references private.copy_import_requests(import_id) on delete restrict,
 page_type text not null check(length(page_type) between 1 and 128 and page_type ~ '^[a-z0-9-]+$'), zone_id text not null check(length(zone_id) between 1 and 128 and zone_id ~ '^[a-z0-9-]+$'),
 old_freedom text not null check(old_freedom in ('fixed','narrow','medium','wide')), new_freedom text not null check(new_freedom in ('fixed','narrow','medium','wide')),
 proposed_config jsonb not null check(jsonb_typeof(proposed_config)='object' and proposed_config?'clientId' and proposed_config?'configVersion' and octet_length(convert_to(proposed_config::text,'UTF8'))<=65536 and length(proposed_config->>'configVersion') between 1 and 128),
 proposed_config_raw text not null check(octet_length(convert_to(proposed_config_raw,'UTF8'))<=65536), digest text not null check(digest ~ '^[0-9a-f]{64}$'),
 proposed_by uuid not null references auth.users(id) on delete restrict, proposed_session_id uuid not null, proposed_at timestamptz not null default clock_timestamp(),
 request_id text not null check(length(request_id) between 1 and 128 and request_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'), request_payload jsonb not null check(jsonb_typeof(request_payload)='object' and octet_length(convert_to(request_payload::text,'UTF8'))<=4096),
 check(proposed_config->>'clientId'=client_id), check(proposed_config_raw::jsonb=proposed_config), check(digest=encode(sha256(convert_to(proposed_config_raw,'UTF8')),'hex')), unique(client_id,proposed_by,request_id)
);
create table private.freedom_approvals (
 approval_id uuid primary key default gen_random_uuid(), proposal_id uuid not null unique references private.freedom_proposals(proposal_id) on delete restrict,
 client_id text not null references public.clients(id) on delete restrict, merchant_user_id uuid not null references auth.users(id) on delete restrict,
 merchant_person_id uuid not null references private.merchant_people(person_id) on delete restrict, merchant_verification_id uuid not null references private.merchant_verification_events(verification_id) on delete restrict,
 merchant_session_id uuid not null, request_id text not null check(length(request_id) between 1 and 128 and request_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'), expected_digest text not null check(expected_digest ~ '^[0-9a-f]{64}$'),
 request_payload jsonb not null check(jsonb_typeof(request_payload)='object' and octet_length(convert_to(request_payload::text,'UTF8'))<=4096), approved_at timestamptz not null default clock_timestamp(), unique(client_id,merchant_user_id,request_id)
);
alter table private.freedom_proposals enable row level security; alter table private.freedom_proposals force row level security;
alter table private.freedom_approvals enable row level security; alter table private.freedom_approvals force row level security;
revoke all on table private.freedom_proposals,private.freedom_approvals from public,anon,authenticated;

create function private.reject_freedom_mutation() returns trigger language plpgsql security definer set search_path='' as $$ begin raise exception 'freedom evidence is immutable' using errcode='55000'; end $$;
create trigger freedom_proposals_immutable before update or delete on private.freedom_proposals for each row execute function private.reject_freedom_mutation();
create trigger freedom_proposals_no_truncate before truncate on private.freedom_proposals for each statement execute function private.reject_freedom_mutation();
create trigger freedom_approvals_immutable before update or delete on private.freedom_approvals for each row execute function private.reject_freedom_mutation();
create trigger freedom_approvals_no_truncate before truncate on private.freedom_approvals for each statement execute function private.reject_freedom_mutation();
create function private.freedom_rank(p_value text) returns integer language sql immutable security definer set search_path='' as $$ select case p_value when 'fixed' then 0 when 'narrow' then 1 when 'medium' then 2 when 'wide' then 3 else -1 end $$;
create function private.freedom_actor(p_client_id text,p_roles text[],p_lock boolean default true) returns table(user_id uuid,session_id uuid,role text) language plpgsql security definer set search_path='' as $$ begin return query select * from private.copy_approval_actor(p_client_id,p_roles,p_lock); end $$;

create function private.freedom_receipt(p_row private.freedom_proposals)
returns table(proposal_id uuid,client_id text,page_type text,zone_id text,old_freedom text,new_freedom text,digest text,proposed_at timestamptz,status text,current boolean,stale_reason text,proposed_config jsonb)
language plpgsql stable security definer set search_path='' as $$
declare approved boolean; head_id uuid; snapshot jsonb;
begin
 select exists(select 1 from private.freedom_approvals a where a.proposal_id=p_row.proposal_id) into approved;
 select h.import_id into head_id from private.copy_import_heads h where h.client_id=p_row.client_id;
 snapshot:=jsonb_build_object('proposal_id',p_row.proposal_id,'client_id',p_row.client_id,'page_type',p_row.page_type,'zone_id',p_row.zone_id,'old_freedom',p_row.old_freedom,'new_freedom',p_row.new_freedom,'digest',p_row.digest,'proposed_at',p_row.proposed_at,'status',case when approved then 'approved_not_live' else 'awaiting_merchant_approval' end,'current',coalesce(head_id=p_row.base_import_id,false),'stale_reason',case when head_id is null then 'source_missing' when head_id<>p_row.base_import_id then 'source_head_changed' else null end,'proposed_config',p_row.proposed_config);
 if octet_length(convert_to(p_row.proposed_config::text,'UTF8'))>65536 or octet_length(convert_to(snapshot::text,'UTF8'))>96000 then raise exception 'freedom receipt exceeds snapshot bounds' using errcode='54000'; end if;
 return query select p_row.proposal_id,p_row.client_id,p_row.page_type,p_row.zone_id,p_row.old_freedom,p_row.new_freedom,p_row.digest,p_row.proposed_at,case when approved then 'approved_not_live' else 'awaiting_merchant_approval' end,coalesce(head_id=p_row.base_import_id,false),case when head_id is null then 'source_missing' when head_id<>p_row.base_import_id then 'source_head_changed' else null end,p_row.proposed_config;
end $$;

create function private.propose_freedom(p_client_id text,p_request_id text,p_expected_import_id uuid,p_page_type text,p_zone_id text,p_expected_freedom text,p_proposed_freedom text)
returns table(proposal_id uuid,client_id text,page_type text,zone_id text,old_freedom text,new_freedom text,digest text,proposed_at timestamptz,status text,current boolean,stale_reason text,proposed_config jsonb)
language plpgsql security definer set search_path='' as $$
declare actor record; saved private.freedom_proposals%rowtype; imported private.copy_import_requests%rowtype; config jsonb; manifest jsonb; proposed jsonb; zones jsonb; old_zone jsonb; zone_record jsonb; key text; payload jsonb; current_level text; page_level text; manifest_level text; ceiling integer; raw text; new_id uuid:=gen_random_uuid();
begin
 if p_client_id is null or length(p_client_id) not between 1 and 128 or p_client_id<>btrim(p_client_id) or p_request_id is null or p_request_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or p_expected_import_id is null or p_page_type is null or length(p_page_type)>128 or p_page_type !~ '^[a-z0-9-]+$' or p_zone_id is null or length(p_zone_id)>128 or p_zone_id !~ '^[a-z0-9-]+$' or p_expected_freedom is null or p_proposed_freedom is null or private.freedom_rank(p_expected_freedom)<0 or private.freedom_rank(p_proposed_freedom)<0 then raise exception 'invalid freedom proposal request' using errcode='22023'; end if;
 perform private.lock_merchant_identity(); select * into actor from private.freedom_actor(p_client_id,array['operator','principal'],false);
 payload:=jsonb_build_object('action','propose','expectedImportId',p_expected_import_id,'pageType',p_page_type,'zoneId',p_zone_id,'expectedFreedom',p_expected_freedom,'proposedFreedom',p_proposed_freedom);
 select * into saved from private.freedom_proposals f where f.client_id=p_client_id and f.proposed_by=actor.user_id and f.request_id=p_request_id for share;
 if found then perform private.freedom_actor(p_client_id,array['operator','principal']); if saved.request_payload<>payload then raise exception 'freedom proposal replay conflict' using errcode='22023'; end if; return query select * from private.freedom_receipt(saved); return; end if;
 select r.* into imported from private.copy_import_heads h join private.copy_import_requests r on r.import_id=h.import_id where h.client_id=p_client_id for share;
 if not found or imported.import_id is distinct from p_expected_import_id then raise exception 'freedom proposal imported head is stale' using errcode='40001'; end if;
 config:=((imported.payload_json::jsonb)->>'configJson')::jsonb; manifest:=((imported.payload_json::jsonb)->>'manifestJson')::jsonb; key:=p_page_type||'.'||p_zone_id;
 select z into zone_record from jsonb_array_elements(manifest->'pageTypes') p cross join lateral jsonb_array_elements(p->'zones') z where p->>'id'=p_page_type and z->>'id'=p_zone_id;
 if zone_record is null then raise exception 'freedom proposal zone is not imported' using errcode='22023'; end if;
 page_level:=jsonb_extract_path_text(config,'policy','pageTypes',p_page_type,'freedom'); manifest_level:=zone_record->>'freedom'; current_level:=jsonb_extract_path_text(config,'policy','zones',key,'freedom');
 if current_level is null and private.freedom_rank(page_level)>=0 and private.freedom_rank(manifest_level)>=0 then current_level:=case when private.freedom_rank(page_level)<=private.freedom_rank(manifest_level) then page_level else manifest_level end; end if;
 ceiling:=least(private.freedom_rank(config#>>'{policy,agencyMaximum,freedom}'),private.freedom_rank(config#>>'{policy,client,freedom}'),private.freedom_rank(page_level),private.freedom_rank(manifest_level));
 if current_level is null or p_expected_freedom is distinct from current_level or private.freedom_rank(p_proposed_freedom)<>private.freedom_rank(current_level)+1 or private.freedom_rank(p_proposed_freedom)>ceiling then raise exception 'freedom proposal is not the next permitted level' using errcode='22023'; end if;
 zones:=coalesce(config#>'{policy,zones}','{}'::jsonb); old_zone:=coalesce(zones->key,'{}'::jsonb); zones:=(zones-key)||jsonb_build_object(key,old_zone||jsonb_build_object('freedom',p_proposed_freedom));
 proposed:=jsonb_set(config,array['policy','zones'],zones,true); proposed:=jsonb_set(proposed,array['configVersion'],to_jsonb('freedom-'||new_id::text),true);
 if (proposed-'configVersion'::text-'policy'::text)<>(config-'configVersion'::text-'policy'::text) or ((proposed->'policy')-'zones'::text)<>((config->'policy')-'zones'::text) or ((proposed#>'{policy,zones}')-key)<>(coalesce(config#>'{policy,zones}','{}'::jsonb)-key) or ((proposed#>array['policy','zones',key])-'freedom'::text)<>(old_zone-'freedom'::text) then raise exception 'freedom proposal changed unrelated configuration' using errcode='22023'; end if;
 raw:=proposed::text; if octet_length(convert_to(raw,'UTF8'))>65536 then raise exception 'freedom proposal config exceeds bounds' using errcode='54000'; end if;
 perform private.freedom_actor(p_client_id,array['operator','principal']);
 insert into private.freedom_proposals(proposal_id,client_id,base_import_id,page_type,zone_id,old_freedom,new_freedom,proposed_config,proposed_config_raw,digest,proposed_by,proposed_session_id,request_id,request_payload) values(new_id,p_client_id,imported.import_id,p_page_type,p_zone_id,current_level,p_proposed_freedom,proposed,raw,encode(sha256(convert_to(raw,'UTF8')),'hex'),actor.user_id,actor.session_id,p_request_id,payload) on conflict on constraint freedom_proposals_client_id_proposed_by_request_id_key do nothing returning * into saved;
 if saved.proposal_id is null then select * into saved from private.freedom_proposals f where f.client_id=p_client_id and f.proposed_by=actor.user_id and f.request_id=p_request_id; if saved.request_payload<>payload then raise exception 'freedom proposal replay conflict' using errcode='22023'; end if; end if;
 perform private.freedom_actor(p_client_id,array['operator','principal']); return query select * from private.freedom_receipt(saved);
end $$;

create function private.approve_freedom(p_client_id text,p_request_id text,p_proposal_id uuid,p_expected_digest text)
returns table(proposal_id uuid,client_id text,page_type text,zone_id text,old_freedom text,new_freedom text,digest text,proposed_at timestamptz,status text,current boolean,stale_reason text,proposed_config jsonb)
language plpgsql security definer set search_path='' as $$
declare actor record; proposal private.freedom_proposals%rowtype; approval private.freedom_approvals%rowtype; imported private.copy_import_requests%rowtype; payload jsonb; current_level text; page_level text; manifest_level text; ceiling integer; person_id uuid; verification_id uuid;
begin
 if p_client_id is null or length(p_client_id) not between 1 and 128 or p_client_id<>btrim(p_client_id) or p_request_id is null or p_request_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or p_proposal_id is null or p_expected_digest is null or p_expected_digest !~ '^[0-9a-f]{64}$' then raise exception 'invalid freedom approval request' using errcode='22023'; end if;
 perform private.lock_merchant_identity(); select * into actor from private.freedom_actor(p_client_id,array['merchant'],false);
 select a.person_id,b.verification_id into person_id,verification_id from private.merchant_person_accounts a join private.merchant_membership_verifications b on b.client_id=p_client_id and b.user_id=a.user_id join lateral private.current_verified_merchant_verification(p_client_id,a.person_id) v on v.verification_id=b.verification_id and v.state='verified' where a.user_id=actor.user_id;
 if person_id is null or verification_id is null then raise exception 'current verified merchant authority required' using errcode='42501'; end if;
 payload:=jsonb_build_object('action','approve','proposalId',p_proposal_id,'expectedDigest',p_expected_digest);
 select * into approval from private.freedom_approvals a where a.client_id=p_client_id and a.merchant_user_id=actor.user_id and a.request_id=p_request_id for share;
 if found then perform private.freedom_actor(p_client_id,array['merchant']); if approval.request_payload<>payload or approval.merchant_person_id<>person_id or approval.merchant_verification_id<>verification_id then raise exception 'freedom approval replay conflict' using errcode='22023'; end if; select * into proposal from private.freedom_proposals f where f.proposal_id=approval.proposal_id and f.client_id=p_client_id; return query select * from private.freedom_receipt(proposal); return; end if;
 select * into proposal from private.freedom_proposals f where f.proposal_id=p_proposal_id and f.client_id=p_client_id for share; if not found then raise exception 'freedom proposal not found' using errcode='42501'; end if;
 if proposal.digest is distinct from p_expected_digest then raise exception 'freedom approval digest is stale' using errcode='40001'; end if;
 select r.* into imported from private.copy_import_heads h join private.copy_import_requests r on r.import_id=h.import_id where h.client_id=p_client_id for share; if not found or imported.import_id is distinct from proposal.base_import_id then raise exception 'freedom approval source is stale' using errcode='40001'; end if;
 page_level:=jsonb_extract_path_text(((imported.payload_json::jsonb)->>'configJson')::jsonb,'policy','pageTypes',proposal.page_type,'freedom');
 select z->>'freedom' into manifest_level from jsonb_array_elements(((imported.payload_json::jsonb)->>'manifestJson')::jsonb->'pageTypes') p cross join lateral jsonb_array_elements(p->'zones') z where p->>'id'=proposal.page_type and z->>'id'=proposal.zone_id;
 current_level:=jsonb_extract_path_text(((imported.payload_json::jsonb)->>'configJson')::jsonb,'policy','zones',proposal.page_type||'.'||proposal.zone_id,'freedom'); if current_level is null and private.freedom_rank(page_level)>=0 and private.freedom_rank(manifest_level)>=0 then current_level:=case when private.freedom_rank(page_level)<=private.freedom_rank(manifest_level) then page_level else manifest_level end; end if;
 ceiling:=least(private.freedom_rank((((imported.payload_json::jsonb)->>'configJson')::jsonb)#>>'{policy,agencyMaximum,freedom}'),private.freedom_rank((((imported.payload_json::jsonb)->>'configJson')::jsonb)#>>'{policy,client,freedom}'),private.freedom_rank(page_level),private.freedom_rank(manifest_level));
 if current_level is distinct from proposal.old_freedom or private.freedom_rank(proposal.new_freedom)<>private.freedom_rank(current_level)+1 or private.freedom_rank(proposal.new_freedom)>ceiling then raise exception 'freedom approval state is stale' using errcode='40001'; end if;
 perform private.freedom_actor(p_client_id,array['merchant']);
 insert into private.freedom_approvals(proposal_id,client_id,merchant_user_id,merchant_person_id,merchant_verification_id,merchant_session_id,request_id,expected_digest,request_payload) values(proposal.proposal_id,p_client_id,actor.user_id,person_id,verification_id,actor.session_id,p_request_id,p_expected_digest,payload) on conflict on constraint freedom_approvals_proposal_id_key do nothing returning * into approval;
 if approval.approval_id is null then select * into approval from private.freedom_approvals a where a.proposal_id=proposal.proposal_id; if approval.client_id<>p_client_id or approval.merchant_user_id<>actor.user_id or approval.request_id<>p_request_id or approval.request_payload<>payload or approval.merchant_person_id<>person_id or approval.merchant_verification_id<>verification_id then raise exception 'freedom approval state conflict' using errcode='40001'; end if; end if;
 perform private.freedom_actor(p_client_id,array['merchant']); return query select * from private.freedom_receipt(proposal);
end $$;

create function private.read_freedom_proposal(p_client_id text,p_proposal_id uuid) returns table(proposal_id uuid,client_id text,page_type text,zone_id text,old_freedom text,new_freedom text,digest text,proposed_at timestamptz,status text,current boolean,stale_reason text,proposed_config jsonb) language plpgsql security definer set search_path='' as $$ declare actor record; proposal private.freedom_proposals%rowtype; begin if p_client_id is null or p_proposal_id is null then raise exception 'invalid freedom read request' using errcode='22023'; end if; select * into actor from private.freedom_actor(p_client_id,array['operator','principal','merchant'],false); select * into proposal from private.freedom_proposals f where f.proposal_id=p_proposal_id and f.client_id=p_client_id for share; if not found then raise exception 'freedom proposal not found' using errcode='42501'; end if; perform private.freedom_actor(p_client_id,array['operator','principal','merchant']); return query select * from private.freedom_receipt(proposal); end $$;
create function private.list_freedom_proposals(p_client_id text)
returns table(proposal_id uuid,client_id text,page_type text,zone_id text,old_freedom text,new_freedom text,digest text,proposed_at timestamptz,status text,current boolean,stale_reason text)
language plpgsql security definer set search_path='' as $$
declare actor record; snapshot jsonb;
begin
 if p_client_id is null then raise exception 'invalid freedom list request' using errcode='22023'; end if;
 select * into actor from private.freedom_actor(p_client_id,array['operator','principal','merchant'],false);
 -- Return the same bounded snapshot that was checked. A second query can see
 -- concurrently committed proposals after the size/count check.
 select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into snapshot from (
  select r.proposal_id,r.client_id,r.page_type,r.zone_id,r.old_freedom,r.new_freedom,r.digest,r.proposed_at,r.status,r.current,r.stale_reason
  from private.freedom_proposals f cross join lateral private.freedom_receipt(f) r
  where f.client_id=p_client_id order by f.proposed_at desc,f.proposal_id limit 101
 ) x;
 if jsonb_array_length(snapshot)>100 or octet_length(convert_to(snapshot::text,'UTF8'))>96000 then raise exception 'freedom proposal list exceeds bounds' using errcode='54000'; end if;
 perform private.freedom_actor(p_client_id,array['operator','principal','merchant']);
 return query select * from jsonb_to_recordset(snapshot) as r(proposal_id uuid,client_id text,page_type text,zone_id text,old_freedom text,new_freedom text,digest text,proposed_at timestamptz,status text,current boolean,stale_reason text);
end $$;

revoke all on function private.reject_freedom_mutation(),private.freedom_rank(text),private.freedom_actor(text,text[],boolean),private.freedom_receipt(private.freedom_proposals),private.propose_freedom(text,text,uuid,text,text,text,text),private.approve_freedom(text,text,uuid,text),private.read_freedom_proposal(text,uuid),private.list_freedom_proposals(text) from public,anon,authenticated;
create function public.propose_freedom(p_client_id text,p_request_id text,p_expected_import_id uuid,p_page_type text,p_zone_id text,p_expected_freedom text,p_proposed_freedom text) returns table(proposal_id uuid,client_id text,page_type text,zone_id text,old_freedom text,new_freedom text,digest text,proposed_at timestamptz,status text,current boolean,stale_reason text,proposed_config jsonb) language sql volatile security definer set search_path='' as $$ select * from private.propose_freedom(p_client_id,p_request_id,p_expected_import_id,p_page_type,p_zone_id,p_expected_freedom,p_proposed_freedom) $$;
create function public.approve_freedom(p_client_id text,p_request_id text,p_proposal_id uuid,p_expected_digest text) returns table(proposal_id uuid,client_id text,page_type text,zone_id text,old_freedom text,new_freedom text,digest text,proposed_at timestamptz,status text,current boolean,stale_reason text,proposed_config jsonb) language sql volatile security definer set search_path='' as $$ select * from private.approve_freedom(p_client_id,p_request_id,p_proposal_id,p_expected_digest) $$;
create function public.read_freedom_proposal(p_client_id text,p_proposal_id uuid) returns table(proposal_id uuid,client_id text,page_type text,zone_id text,old_freedom text,new_freedom text,digest text,proposed_at timestamptz,status text,current boolean,stale_reason text,proposed_config jsonb) language sql volatile security definer set search_path='' as $$ select * from private.read_freedom_proposal(p_client_id,p_proposal_id) $$;
create function public.list_freedom_proposals(p_client_id text) returns table(proposal_id uuid,client_id text,page_type text,zone_id text,old_freedom text,new_freedom text,digest text,proposed_at timestamptz,status text,current boolean,stale_reason text) language sql volatile security definer set search_path='' as $$ select * from private.list_freedom_proposals(p_client_id) $$;
revoke all on function public.propose_freedom(text,text,uuid,text,text,text,text),public.approve_freedom(text,text,uuid,text),public.read_freedom_proposal(text,uuid),public.list_freedom_proposals(text) from public,anon;
grant execute on function public.propose_freedom(text,text,uuid,text,text,text,text),public.approve_freedom(text,text,uuid,text),public.read_freedom_proposal(text,uuid),public.list_freedom_proposals(text) to authenticated;
