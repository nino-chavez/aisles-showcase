-- ADR-0021 R2: a Console-only, immutable review ledger. The Core service still
-- verifies source and render bytes before it asks this boundary to save facts.

do $$ begin
 if not exists(select 1 from pg_roles where rolname='aisles_publisher') then
  create role aisles_publisher nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
 end if;
 if exists(select 1 from pg_roles where rolname='aisles_publisher' and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls)) then
  raise exception 'aisles_publisher must be a restricted NOLOGIN group';
 end if;
end $$;

alter table private.render_validation_results add column raw_source_sha256 text check(raw_source_sha256 is null or raw_source_sha256 ~ '^[0-9a-f]{64}$');
alter table private.render_validation_results add column evidence_version text check(evidence_version is null or evidence_version='exact-render-v2');

create table private.publication_reviews (
 review_id uuid primary key default gen_random_uuid(),
 client_id text not null references public.clients(id) on delete restrict,
 render_request_id uuid not null references private.render_validation_jobs(job_id) on delete restrict,
 compile_job_id uuid not null references private.compile_jobs(job_id) on delete restrict,
 table_version text not null,
 content_hash text not null check(content_hash ~ '^[0-9a-f]{64}$'),
 source_digest text not null check(source_digest ~ '^[0-9a-f]{64}$'),
 artifact_key text not null,
 raw_source_sha256 text not null check(raw_source_sha256 ~ '^[0-9a-f]{64}$'),
 evidence_digest text not null check(evidence_digest ~ '^[0-9a-f]{64}$'),
 reviewer_user_id uuid not null references auth.users(id) on delete restrict,
 reviewer_session_id uuid not null,
 request_id text not null check(length(request_id) between 1 and 128 and request_id=btrim(request_id)),
 request_payload jsonb not null,
 attestation jsonb not null check(attestation='{"scope":"entire-exact-render-bundle","accepted":true}'::jsonb),
 reviewed_at timestamptz not null default clock_timestamp(),
 unique(client_id,reviewer_user_id,request_id)
);
create index publication_reviews_render on private.publication_reviews(client_id,render_request_id,reviewed_at desc);
alter table private.publication_reviews enable row level security;
alter table private.publication_reviews force row level security;

create function private.reject_publication_review_mutation() returns trigger language plpgsql security definer set search_path='' as $$
begin raise exception 'publication reviews are immutable' using errcode='42501'; end $$;
create trigger publication_reviews_immutable before update or delete on private.publication_reviews for each row execute function private.reject_publication_review_mutation();
create trigger publication_reviews_no_truncate before truncate on private.publication_reviews for each statement execute function private.reject_publication_review_mutation();

create function private.publication_connection(p_client_id text) returns void language plpgsql volatile security definer set search_path='' as $$
declare r pg_roles%rowtype;
begin
 if p_client_id is null or p_client_id<>btrim(p_client_id) or length(p_client_id) not between 1 and 128
    or current_setting('aisles.client_id',true) is distinct from p_client_id then
  raise exception 'publisher client binding required' using errcode='42501';
 end if;
 select * into r from pg_roles where rolname=session_user;
 if not found or not r.rolcanlogin or r.rolsuper or r.rolbypassrls or r.rolcreaterole or r.rolcreatedb or r.rolreplication
    or not pg_has_role(session_user,'aisles_publisher','USAGE') then
  raise exception 'publisher service identity is required' using errcode='42501';
 end if;
end $$;

create function private.publication_actor(p_client_id text,p_user_id uuid,p_session_id uuid)
returns table(user_id uuid,session_id uuid,role text) language plpgsql volatile security definer set search_path='' as $$
begin
 perform private.publication_connection(p_client_id); perform private.lock_merchant_identity();
 if p_user_id is null or p_session_id is null then raise exception 'publication actor required' using errcode='42501'; end if;
 select m.user_id,s.id,m.role into user_id,session_id,role from public.memberships m
 join auth.sessions s on s.id=p_session_id and s.user_id=m.user_id
 where m.client_id=p_client_id and m.user_id=p_user_id and m.role in ('operator','principal')
 and (s.not_after is null or s.not_after>clock_timestamp()) for share of m,s;
 if not found or not exists(select 1 from auth.sessions s where s.id=p_session_id and s.user_id=p_user_id and (s.not_after is null or s.not_after>clock_timestamp())) then
  raise exception 'publication actor required' using errcode='42501';
 end if;
 return next;
end $$;

create function private.publication_object(p_value jsonb,p_keys text[],p_label text) returns void language plpgsql immutable security definer set search_path='' as $$
begin
 if jsonb_typeof(p_value) is distinct from 'object' or exists(select 1 from jsonb_object_keys(p_value) k where not k=any(p_keys))
    or exists(select 1 from unnest(p_keys) k where not p_value ? k) then raise exception 'invalid publication %',p_label using errcode='22023'; end if;
end $$;

create function private.publication_review_json(p private.publication_reviews) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('reviewId',p.review_id,'requestId',p.request_id,
  'render',jsonb_build_object('source',jsonb_build_object('clientId',p.client_id,'compileJobId',p.compile_job_id,'tableVersion',p.table_version,'contentHash',p.content_hash,'sourceDigest',p.source_digest,'artifactKey',p.artifact_key,'rawSourceSha256',p.raw_source_sha256),'renderRequestId',p.render_request_id,'evidenceDigest',p.evidence_digest),
  'reviewerUserId',p.reviewer_user_id,'reviewerSessionId',p.reviewer_session_id,'reviewedAt',to_char(p.reviewed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'attestation',p.attestation)
$$;

create function private.publication_job_json(p_job private.render_validation_jobs) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_strip_nulls(jsonb_build_object('job_id',p_job.job_id,'compile_job_id',p_job.compile_job_id,'client_id',p_job.client_id,'request_id',p_job.request_id,'table_version',p_job.table_version,'source_digest',p_job.source_digest,'content_hash',p_job.content_hash,'artifact_key',p_job.artifact_key,'raw_source_sha256',r.raw_source_sha256,'status',p_job.status,'requested_at',to_char(p_job.requested_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'result',case when r.job_id is null then null else jsonb_build_object('serviceOutcome',r.service_outcome,'validationStatus',r.validation_status,'resultDigest',r.result_digest,'resultReference',r.result_reference,'rendererVersion',r.renderer_version,'capabilityReference',r.capability_reference,'completedAt',to_char(r.completed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'evidenceClass','service-attested') end))
 from private.render_validation_results r where r.job_id=p_job.job_id
 union all select jsonb_build_object('job_id',p_job.job_id,'compile_job_id',p_job.compile_job_id,'client_id',p_job.client_id,'request_id',p_job.request_id,'table_version',p_job.table_version,'source_digest',p_job.source_digest,'content_hash',p_job.content_hash,'artifact_key',p_job.artifact_key,'status',p_job.status,'requested_at',to_char(p_job.requested_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'result',null::jsonb)
 where not exists(select 1 from private.render_validation_results r where r.job_id=p_job.job_id)
$$;

create function private.check_publication_actor(p_client_id text,p_user_id uuid,p_session_id uuid) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a record; begin select * into a from private.publication_actor(p_client_id,p_user_id,p_session_id); return jsonb_build_object('clientId',p_client_id,'userId',a.user_id,'sessionId',a.session_id,'role',a.role); end $$;

create function private.read_publication_render(p_client_id text,p_job_id uuid,p_user_id uuid,p_session_id uuid) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare a record; j private.render_validation_jobs%rowtype;
begin
 select * into a from private.publication_actor(p_client_id,p_user_id,p_session_id);
 select * into j from private.render_validation_jobs where job_id=p_job_id and client_id=p_client_id for share;
 if not found then raise exception 'publication render not found' using errcode='42501'; end if;
 perform private.publication_actor(p_client_id,p_user_id,p_session_id);
 return (select private.publication_job_json(j));
end $$;

create function private.record_publication_review(p_client_id text,p_user_id uuid,p_session_id uuid,p_request jsonb) returns jsonb language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
declare a record; j private.render_validation_jobs%rowtype; r private.render_validation_results%rowtype; existing private.publication_reviews%rowtype; payload jsonb;
 v_request text; v_render uuid; v_compile uuid; v_table text; v_content text; v_source text; v_artifact text; v_raw text; v_evidence text;
begin
 select * into a from private.publication_actor(p_client_id,p_user_id,p_session_id);
 perform private.publication_object(p_request,array['requestId','render','attestation'],'review request');
 perform private.publication_object(p_request->'render',array['source','renderRequestId','evidenceDigest'],'review render');
 perform private.publication_object(p_request->'render'->'source',array['clientId','compileJobId','tableVersion','contentHash','sourceDigest','artifactKey','rawSourceSha256'],'review source');
 perform private.publication_object(p_request->'attestation',array['scope','accepted'],'review attestation');
 if jsonb_typeof(p_request->'requestId') is distinct from 'string' or jsonb_typeof(p_request->'render'->'renderRequestId') is distinct from 'string' or jsonb_typeof(p_request->'render'->'evidenceDigest') is distinct from 'string'
 or (p_request->'attestation') is distinct from '{"scope":"entire-exact-render-bundle","accepted":true}'::jsonb then raise exception 'invalid publication review request' using errcode='22023'; end if;
 v_request:=p_request->>'requestId'; v_evidence:=p_request->'render'->>'evidenceDigest';
 begin v_render:=(p_request->'render'->>'renderRequestId')::uuid; v_compile:=(p_request->'render'->'source'->>'compileJobId')::uuid; exception when others then raise exception 'invalid publication review identity' using errcode='22023'; end;
 v_table:=p_request->'render'->'source'->>'tableVersion';v_content:=p_request->'render'->'source'->>'contentHash';v_source:=p_request->'render'->'source'->>'sourceDigest';v_artifact:=p_request->'render'->'source'->>'artifactKey';v_raw:=p_request->'render'->'source'->>'rawSourceSha256';
 if v_request<>btrim(v_request) or length(v_request) not between 1 and 128 or v_table is null or length(v_table) not between 1 and 128 or v_content !~ '^[0-9a-f]{64}$' or v_source !~ '^[0-9a-f]{64}$' or v_raw !~ '^[0-9a-f]{64}$' or v_evidence !~ '^[0-9a-f]{64}$' or v_artifact is distinct from 'clients/'||p_client_id||'/drafts/'||v_table||'.json' or p_request->'render'->'source'->>'clientId' is distinct from p_client_id then raise exception 'invalid publication review identity' using errcode='22023'; end if;
 payload:=p_request;
 select * into existing from private.publication_reviews x where x.client_id=p_client_id and x.reviewer_user_id=a.user_id and x.request_id=v_request for share;
 if found then perform private.publication_actor(p_client_id,p_user_id,p_session_id); if existing.request_payload is distinct from payload then raise exception 'publication review replay conflict' using errcode='22023'; end if; return private.publication_review_json(existing); end if;
 select * into j from private.render_validation_jobs where job_id=v_render and client_id=p_client_id for share;
 select * into r from private.render_validation_results where job_id=v_render for share;
 if not found or j.status<>'passed' or r.service_outcome<>'succeeded' or r.validation_status<>'passed' or r.evidence_version<>'exact-render-v2'
 or (j.compile_job_id,j.table_version,j.content_hash,j.source_digest,j.artifact_key,r.raw_source_sha256,r.result_digest) is distinct from (v_compile,v_table,v_content,v_source,v_artifact,v_raw,v_evidence) then raise exception 'exact passed render required' using errcode='40001'; end if;
 perform private.publication_actor(p_client_id,p_user_id,p_session_id);
 insert into private.publication_reviews(client_id,render_request_id,compile_job_id,table_version,content_hash,source_digest,artifact_key,raw_source_sha256,evidence_digest,reviewer_user_id,reviewer_session_id,request_id,request_payload,attestation)
 values(p_client_id,v_render,v_compile,v_table,v_content,v_source,v_artifact,v_raw,v_evidence,a.user_id,a.session_id,v_request,payload,p_request->'attestation') returning * into existing;
 perform private.publication_actor(p_client_id,p_user_id,p_session_id); return private.publication_review_json(existing);
end $$;

create function private.read_publication_review(p_client_id text,p_review_id uuid,p_user_id uuid,p_session_id uuid) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare reviewed private.publication_reviews%rowtype; j private.render_validation_jobs%rowtype;
begin
 perform private.publication_actor(p_client_id,p_user_id,p_session_id);
 select * into reviewed from private.publication_reviews where review_id=p_review_id and client_id=p_client_id for share;
 if not found then raise exception 'publication review not found' using errcode='42501'; end if;
 select * into j from private.render_validation_jobs where job_id=reviewed.render_request_id and client_id=p_client_id for share;
 if not found then raise exception 'publication render not found' using errcode='40001'; end if;
 perform private.publication_actor(p_client_id,p_user_id,p_session_id);
 return jsonb_build_object('review',private.publication_review_json(reviewed),'job',private.publication_job_json(j));
end $$;

-- Legacy seven-argument completion records legacy evidence only. It retains its
-- signature and immutable return shape but may never select a v2 preview.
create or replace function private.complete_rendered_validation_job(p_job_id uuid,p_claim_id uuid,p_completion_request_id text,p_service_outcome text,p_validation_status text,p_result_digest text,p_result_reference text)
returns table(job_id uuid,status text,result_digest text,result_reference text,completed_at timestamptz)
language plpgsql volatile security definer set search_path='' as $$
declare observed private.render_validation_jobs%rowtype; job private.render_validation_jobs%rowtype; claim private.render_validation_claims%rowtype; binding private.render_service_bindings%rowtype; saved private.render_validation_results%rowtype; expected_prefix text;
begin
 perform private.lock_merchant_identity(); select * into observed from private.render_validation_jobs j where j.job_id=p_job_id; if not found then raise exception 'rendered validation job not found' using errcode='42501'; end if;
 if observed.request_sequence is not null then perform 1 from private.render_preview_selections s where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(observed.client_id,observed.compile_job_id,observed.table_version,observed.content_hash,observed.source_digest) for update; end if;
 select * into job from private.render_validation_jobs j where j.job_id=p_job_id for update; select * into binding from private.render_service_binding(job.client_id); perform private.render_requester_current(job); select * into claim from private.render_validation_claims c where c.job_id=job.job_id and c.claim_id=p_claim_id for share;
 if not found or (claim.connection_identity,claim.role_oid,claim.renderer_version,claim.capability_reference) is distinct from (binding.connection_identity,binding.role_oid,binding.renderer_version,binding.capability_reference) then raise exception 'renderer claim is not owned or current' using errcode='42501'; end if;
 if p_completion_request_id is null or p_completion_request_id<>btrim(p_completion_request_id) or length(p_completion_request_id) not between 1 and 128 or p_service_outcome not in ('succeeded','failed','unknown') or p_validation_status not in ('passed','failed','unavailable') or (p_validation_status='passed' and p_service_outcome<>'succeeded') or (p_service_outcome<>'succeeded' and p_validation_status<>'unavailable') or p_result_digest !~ '^[0-9a-f]{64}$' then raise exception 'invalid renderer terminal result' using errcode='22023'; end if;
 expected_prefix:='clients/'||job.client_id||'/rendered-validation/'||job.job_id||'/'; if p_result_reference is null or not starts_with(p_result_reference,expected_prefix) or p_result_reference like '%..%' then raise exception 'renderer result reference is invalid' using errcode='22023'; end if;
 select * into saved from private.render_validation_results r where r.job_id=job.job_id; if found then if (saved.claim_id,saved.completion_request_id,saved.service_outcome,saved.validation_status,saved.result_digest,saved.result_reference,saved.raw_source_sha256) is distinct from (p_claim_id,p_completion_request_id,p_service_outcome,p_validation_status,p_result_digest,p_result_reference,null::text) then raise exception 'renderer terminal replay conflict' using errcode='22023'; end if; return query select saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at; return; end if;
 if job.status<>'held' then raise exception 'rendered validation job is terminal' using errcode='40001'; end if; perform private.render_service_binding(job.client_id); perform private.render_requester_current(job);
 insert into private.render_validation_results(job_id,claim_id,completion_request_id,service_outcome,validation_status,result_digest,result_reference,connection_identity,role_oid,renderer_version,capability_reference,client_id,table_version,source_digest,content_hash,artifact_key) values(job.job_id,claim.claim_id,p_completion_request_id,p_service_outcome,p_validation_status,p_result_digest,p_result_reference,claim.connection_identity,claim.role_oid,claim.renderer_version,claim.capability_reference,job.client_id,job.table_version,job.source_digest,job.content_hash,job.artifact_key) returning * into saved;
 update private.render_validation_jobs set status=case when p_service_outcome='unknown' then 'unknown' when p_service_outcome='failed' then 'failed' else p_validation_status end where render_validation_jobs.job_id=job.job_id returning * into job; return query select saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at;
end $$;

create function private.complete_exact_rendered_validation_job(p_job_id uuid,p_claim_id uuid,p_completion_request_id text,p_service_outcome text,p_validation_status text,p_result_digest text,p_result_reference text,p_raw_source_sha256 text)
returns table(job_id uuid,status text,result_digest text,result_reference text,completed_at timestamptz,raw_source_sha256 text)
language plpgsql volatile security definer set search_path='' as $$
declare observed private.render_validation_jobs%rowtype; job private.render_validation_jobs%rowtype; claim private.render_validation_claims%rowtype; binding private.render_service_bindings%rowtype; saved private.render_validation_results%rowtype; expected_prefix text;
begin
 perform private.lock_merchant_identity();
 select * into observed from private.render_validation_jobs j where j.job_id=p_job_id;
 if not found then raise exception 'rendered validation job not found' using errcode='42501'; end if;
 if observed.request_sequence is null then raise exception 'exact completion requires a v2 render request' using errcode='40001'; end if;
 perform 1 from private.render_preview_selections s where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(observed.client_id,observed.compile_job_id,observed.table_version,observed.content_hash,observed.source_digest) for update;
 if not found then raise exception 'render preview selection missing' using errcode='40001'; end if;
 select * into job from private.render_validation_jobs j where j.job_id=p_job_id for update;
 select * into binding from private.render_service_binding(job.client_id); perform private.render_requester_current(job); select * into claim from private.render_validation_claims c where c.job_id=job.job_id and c.claim_id=p_claim_id for share;
 if not found or (claim.connection_identity,claim.role_oid,claim.renderer_version,claim.capability_reference) is distinct from (binding.connection_identity,binding.role_oid,binding.renderer_version,binding.capability_reference) then raise exception 'renderer claim is not owned or current' using errcode='42501'; end if;
 if p_service_outcome is null or p_validation_status is null or p_result_digest is null or p_raw_source_sha256 is null or p_completion_request_id is null or p_completion_request_id<>btrim(p_completion_request_id) or length(p_completion_request_id) not between 1 and 128 or p_service_outcome not in ('succeeded','failed','unknown') or p_validation_status not in ('passed','failed','unavailable') or (p_validation_status='passed' and p_service_outcome<>'succeeded') or (p_service_outcome<>'succeeded' and p_validation_status<>'unavailable') or p_result_digest !~ '^[0-9a-f]{64}$' or p_raw_source_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'invalid exact renderer terminal result' using errcode='22023'; end if;
 expected_prefix:='clients/'||job.client_id||'/rendered-validation/'||job.job_id||'/'; if p_result_reference is null or not starts_with(p_result_reference,expected_prefix) or p_result_reference like '%..%' then raise exception 'renderer result reference is invalid' using errcode='22023'; end if;
 select * into saved from private.render_validation_results r where r.job_id=job.job_id; if found then if (saved.claim_id,saved.completion_request_id,saved.service_outcome,saved.validation_status,saved.result_digest,saved.result_reference,saved.raw_source_sha256,saved.evidence_version) is distinct from (p_claim_id,p_completion_request_id,p_service_outcome,p_validation_status,p_result_digest,p_result_reference,p_raw_source_sha256,'exact-render-v2') then raise exception 'renderer terminal replay conflict' using errcode='22023'; end if; return query select saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at,saved.raw_source_sha256; return; end if;
 if job.status<>'held' then raise exception 'rendered validation job is terminal' using errcode='40001'; end if; perform private.render_service_binding(job.client_id); perform private.render_requester_current(job);
 insert into private.render_validation_results(job_id,claim_id,completion_request_id,service_outcome,validation_status,result_digest,result_reference,connection_identity,role_oid,renderer_version,capability_reference,client_id,table_version,source_digest,content_hash,artifact_key,raw_source_sha256,evidence_version) values(job.job_id,claim.claim_id,p_completion_request_id,p_service_outcome,p_validation_status,p_result_digest,p_result_reference,claim.connection_identity,claim.role_oid,claim.renderer_version,claim.capability_reference,job.client_id,job.table_version,job.source_digest,job.content_hash,job.artifact_key,p_raw_source_sha256,'exact-render-v2') returning * into saved;
 update private.render_validation_jobs set status=case when p_service_outcome='unknown' then 'unknown' when p_service_outcome='failed' then 'failed' else p_validation_status end where render_validation_jobs.job_id=job.job_id returning * into job;
 if p_service_outcome='succeeded' and p_validation_status='passed' then update private.render_preview_selections s set selected_render_request_id=job.job_id,selected_request_sequence=job.request_sequence where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(job.client_id,job.compile_job_id,job.table_version,job.content_hash,job.source_digest) and (s.selected_request_sequence is null or s.selected_request_sequence<job.request_sequence); end if;
 return query select saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at,saved.raw_source_sha256;
end $$;

revoke all on table private.publication_reviews from public,anon,authenticated,aisles_renderer,aisles_publisher;
revoke all on function private.reject_publication_review_mutation(),private.publication_connection(text),private.publication_actor(text,uuid,uuid),private.publication_object(jsonb,text[],text),private.publication_review_json(private.publication_reviews),private.publication_job_json(private.render_validation_jobs),private.check_publication_actor(text,uuid,uuid),private.read_publication_render(text,uuid,uuid,uuid),private.record_publication_review(text,uuid,uuid,jsonb),private.read_publication_review(text,uuid,uuid,uuid),private.complete_exact_rendered_validation_job(uuid,uuid,text,text,text,text,text,text) from public,anon,authenticated,aisles_renderer;
revoke all on function private.complete_rendered_validation_job(uuid,uuid,text,text,text,text,text) from public,anon,authenticated;
grant usage on schema private to aisles_publisher;
grant execute on function private.check_publication_actor(text,uuid,uuid),private.read_publication_render(text,uuid,uuid,uuid),private.record_publication_review(text,uuid,uuid,jsonb),private.read_publication_review(text,uuid,uuid,uuid) to aisles_publisher;
grant execute on function private.complete_exact_rendered_validation_job(uuid,uuid,text,text,text,text,text,text) to aisles_renderer;

-- Preview callers keep their former columns and receive optional exact-byte
-- metadata. Legacy results stay null and cannot be mistaken for R2 evidence.
drop function public.read_current_render_preview(text,text);
drop function public.read_render_preview_history(text,uuid);
drop function private.read_current_render_preview(text,text);
drop function private.read_render_preview_history(text,uuid);
create function private.read_render_preview_history(p_client_id text,p_render_request_id uuid)
returns table(availability text,job_id uuid,compile_job_id uuid,client_id text,request_id text,request_sequence bigint,table_version text,source_digest text,content_hash text,artifact_key text,raw_source_sha256 text,status text,requested_at timestamptz,result jsonb,selected_render_request_id uuid,selected_request_sequence bigint)
language plpgsql volatile security definer set search_path='' as $$
declare job private.render_validation_jobs%rowtype; selection private.render_preview_selections%rowtype; raw text;
begin
 perform private.lock_merchant_identity(); perform private.render_preview_read_actor(p_client_id);
 select * into job from private.render_validation_jobs j where j.client_id=p_client_id and j.job_id=p_render_request_id;
 if not found then raise exception 'render preview request not found' using errcode='42501'; end if;
 if job.request_sequence is null then perform private.render_preview_read_actor(p_client_id); return query select 'unavailable',job.job_id,job.compile_job_id,job.client_id,job.request_id,null::bigint,job.table_version,job.source_digest,job.content_hash,job.artifact_key,null::text,job.status,job.requested_at,null::jsonb,null::uuid,null::bigint; return; end if;
 select * into selection from private.render_preview_selections s where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(job.client_id,job.compile_job_id,job.table_version,job.content_hash,job.source_digest) for share;
 select r.raw_source_sha256 into raw from private.render_validation_results r where r.job_id=job.job_id;
 select * into job from private.render_validation_jobs j where j.job_id=p_render_request_id for share;
 perform private.render_preview_read_actor(p_client_id);
 return query select case when job.status='passed' and raw is not null then 'selected-history' else 'unavailable' end,job.job_id,job.compile_job_id,job.client_id,job.request_id,job.request_sequence,job.table_version,job.source_digest,job.content_hash,job.artifact_key,raw,job.status,job.requested_at,(select x.result from private.saved_render_validation_job(job) x),selection.selected_render_request_id,selection.selected_request_sequence;
end $$;
create function private.read_current_render_preview(p_client_id text,p_table_version text)
returns table(availability text,job_id uuid,compile_job_id uuid,client_id text,request_id text,request_sequence bigint,table_version text,source_digest text,content_hash text,artifact_key text,raw_source_sha256 text,status text,requested_at timestamptz,result jsonb,selected_render_request_id uuid,selected_request_sequence bigint)
language plpgsql volatile security definer set search_path='' as $$
declare exact_compile_job_id uuid; exact_table_version text; exact_source_digest text; exact_content_hash text; selection private.render_preview_selections%rowtype; job private.render_validation_jobs%rowtype; matches integer; raw text;
begin
 perform private.lock_merchant_identity(); perform private.render_preview_read_actor(p_client_id);
 select count(*)::integer,min(c.job_id::text)::uuid,min(c.table_version),min(cc.source_digest),min(cc.content_hash) into matches,exact_compile_job_id,exact_table_version,exact_source_digest,exact_content_hash from private.compile_jobs c join private.compile_job_completions cc on cc.job_id=c.job_id where c.client_id=p_client_id and c.table_version=p_table_version and c.status='compiled' and (cc.table_version,cc.source_digest,cc.profile_digest,cc.artifact_key)=(c.table_version,c.source_digest,c.profile_digest,'clients/'||c.client_id||'/drafts/'||c.table_version||'.json');
 if matches>1 then raise exception 'render preview source is ambiguous' using errcode='40001'; end if;
 if matches=0 then perform private.render_preview_read_actor(p_client_id); return query select 'unavailable',null::uuid,null::uuid,p_client_id,null::text,null::bigint,p_table_version,null::text,null::text,null::text,null::text,null::text,null::timestamptz,null::jsonb,null::uuid,null::bigint; return; end if;
 select * into selection from private.render_preview_selections s where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(p_client_id,exact_compile_job_id,exact_table_version,exact_content_hash,exact_source_digest) for share;
 if not found or selection.selected_render_request_id is null then perform private.render_preview_read_actor(p_client_id); return query select 'unavailable',null::uuid,exact_compile_job_id,p_client_id,null::text,null::bigint,exact_table_version,exact_source_digest,exact_content_hash,null::text,null::text,null::text,null::timestamptz,null::jsonb,null::uuid,null::bigint; return; end if;
 if not exists(select 1 from private.render_preview_cutovers c where (c.client_id,c.compile_job_id,c.table_version,c.content_hash,c.source_digest)=(selection.client_id,selection.compile_job_id,selection.table_version,selection.content_hash,selection.source_digest)) then perform private.render_preview_read_actor(p_client_id); return query select 'cutover-required',null::uuid,selection.compile_job_id,p_client_id,null::text,null::bigint,selection.table_version,selection.source_digest,selection.content_hash,null::text,null::text,null::text,null::timestamptz,null::jsonb,selection.selected_render_request_id,selection.selected_request_sequence; return; end if;
 select * into job from private.render_validation_jobs j where j.job_id=selection.selected_render_request_id for share; select r.raw_source_sha256 into raw from private.render_validation_results r where r.job_id=job.job_id;
 if not found or job.status<>'passed' or job.request_sequence<>selection.selected_request_sequence or raw is null then raise exception 'selected render preview is inconsistent' using errcode='40001'; end if;
 perform private.render_preview_read_actor(p_client_id);
 return query select 'selected',job.job_id,job.compile_job_id,job.client_id,job.request_id,job.request_sequence,job.table_version,job.source_digest,job.content_hash,job.artifact_key,raw,job.status,job.requested_at,(select x.result from private.saved_render_validation_job(job) x),selection.selected_render_request_id,selection.selected_request_sequence;
end $$;
create function public.read_current_render_preview(p_client_id text,p_table_version text) returns table(availability text,job_id uuid,compile_job_id uuid,client_id text,request_id text,request_sequence bigint,table_version text,source_digest text,content_hash text,artifact_key text,raw_source_sha256 text,status text,requested_at timestamptz,result jsonb,selected_render_request_id uuid,selected_request_sequence bigint) language sql volatile security invoker set search_path='' as $$ select * from private.read_current_render_preview(p_client_id,p_table_version) $$;
create function public.read_render_preview_history(p_client_id text,p_render_request_id uuid) returns table(availability text,job_id uuid,compile_job_id uuid,client_id text,request_id text,request_sequence bigint,table_version text,source_digest text,content_hash text,artifact_key text,raw_source_sha256 text,status text,requested_at timestamptz,result jsonb,selected_render_request_id uuid,selected_request_sequence bigint) language sql volatile security invoker set search_path='' as $$ select * from private.read_render_preview_history(p_client_id,p_render_request_id) $$;
revoke all on function private.read_current_render_preview(text,text),private.read_render_preview_history(text,uuid),public.read_current_render_preview(text,text),public.read_render_preview_history(text,uuid) from public,anon;
grant execute on function private.read_current_render_preview(text,text),private.read_render_preview_history(text,uuid),public.read_current_render_preview(text,text),public.read_render_preview_history(text,uuid) to authenticated;

-- A terminal reconciliation is a read of the original commit, never a new authorization.
create function private.reconcile_exact_rendered_validation_completion(p_job_id uuid,p_claim_id uuid,p_completion_request_id text,p_service_outcome text,p_validation_status text,p_result_digest text,p_result_reference text,p_raw_source_sha256 text)
returns table(reconciliation_status text,job_id uuid,status text,result_digest text,result_reference text,completed_at timestamptz,raw_source_sha256 text,evidence_version text)
language plpgsql volatile security definer set search_path='' as $$
declare observed private.render_validation_jobs%rowtype; job private.render_validation_jobs%rowtype; claim private.render_validation_claims%rowtype; binding private.render_service_bindings%rowtype; saved private.render_validation_results%rowtype;
begin
 perform private.lock_merchant_identity();
 select * into observed from private.render_validation_jobs j where j.job_id=p_job_id;
 if not found then raise exception 'rendered validation job not found' using errcode='42501'; end if;
 if observed.request_sequence is not null then
  perform 1 from private.render_preview_selections s where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(observed.client_id,observed.compile_job_id,observed.table_version,observed.content_hash,observed.source_digest) for share;
  if not found then raise exception 'render preview selection missing' using errcode='40001'; end if;
 end if;
 select * into job from private.render_validation_jobs j where j.job_id=p_job_id for share;
 select * into binding from private.render_service_binding(job.client_id);
 select * into claim from private.render_validation_claims c where c.job_id=job.job_id and c.claim_id=p_claim_id for share;
 if not found or (claim.connection_identity,claim.role_oid,claim.renderer_version,claim.capability_reference) is distinct from (binding.connection_identity,binding.role_oid,binding.renderer_version,binding.capability_reference) then raise exception 'renderer claim is not owned or current' using errcode='42501'; end if;
 if p_completion_request_id is null or p_completion_request_id<>btrim(p_completion_request_id) or length(p_completion_request_id) not between 1 and 128 or p_service_outcome is null or p_service_outcome not in ('succeeded','failed','unknown') or p_validation_status is null or p_validation_status not in ('passed','failed','unavailable') or p_result_digest is null or p_result_digest !~ '^[0-9a-f]{64}$' or p_result_reference is null or p_raw_source_sha256 is null or p_raw_source_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'invalid completion reconciliation request' using errcode='22023'; end if;
 select * into binding from private.render_service_binding(job.client_id);
 select * into saved from private.render_validation_results r where r.job_id=job.job_id;
 if not found then return query select 'not-committed',job.job_id,job.status,null::text,null::text,null::timestamptz,null::text,null::text; return; end if;
 if (saved.claim_id,saved.completion_request_id,saved.service_outcome,saved.validation_status,saved.result_digest,saved.result_reference,saved.raw_source_sha256,saved.evidence_version) is distinct from (p_claim_id,p_completion_request_id,p_service_outcome,p_validation_status,p_result_digest,p_result_reference,p_raw_source_sha256,'exact-render-v2') then
  return query select 'conflict',saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at,saved.raw_source_sha256,saved.evidence_version; return;
 end if;
 return query select 'matched',saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at,saved.raw_source_sha256,saved.evidence_version;
end $$;

create or replace function private.reconcile_rendered_validation_completion(p_job_id uuid,p_claim_id uuid,p_completion_request_id text,p_service_outcome text,p_validation_status text,p_result_digest text,p_result_reference text)
returns table(reconciliation_status text,job_id uuid,status text,result_digest text,result_reference text,completed_at timestamptz)
language plpgsql volatile security definer set search_path='' as $$
declare observed private.render_validation_jobs%rowtype; job private.render_validation_jobs%rowtype; claim private.render_validation_claims%rowtype; binding private.render_service_bindings%rowtype; saved private.render_validation_results%rowtype;
begin
 perform private.lock_merchant_identity();
 select * into observed from private.render_validation_jobs j where j.job_id=p_job_id;
 if not found then raise exception 'rendered validation job not found' using errcode='42501'; end if;
 if observed.request_sequence is not null then
  perform 1 from private.render_preview_selections s where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(observed.client_id,observed.compile_job_id,observed.table_version,observed.content_hash,observed.source_digest) for share;
  if not found then raise exception 'render preview selection missing' using errcode='40001'; end if;
 end if;
 select * into job from private.render_validation_jobs j where j.job_id=p_job_id for share;
 select * into binding from private.render_service_binding(job.client_id);
 select * into claim from private.render_validation_claims c where c.job_id=job.job_id and c.claim_id=p_claim_id for share;
 if not found or (claim.connection_identity,claim.role_oid,claim.renderer_version,claim.capability_reference) is distinct from (binding.connection_identity,binding.role_oid,binding.renderer_version,binding.capability_reference) then raise exception 'renderer claim is not owned or current' using errcode='42501'; end if;
 if p_completion_request_id is null or p_service_outcome is null or p_validation_status is null or p_result_digest is null or p_result_reference is null then raise exception 'invalid completion reconciliation request' using errcode='22023'; end if;
 select * into binding from private.render_service_binding(job.client_id);
 select * into saved from private.render_validation_results r where r.job_id=job.job_id;
 if not found then return query select 'not-committed',job.job_id,job.status,null::text,null::text,null::timestamptz; return; end if;
 if saved.evidence_version is not null or saved.raw_source_sha256 is not null or (saved.claim_id,saved.completion_request_id,saved.service_outcome,saved.validation_status,saved.result_digest,saved.result_reference) is distinct from (p_claim_id,p_completion_request_id,p_service_outcome,p_validation_status,p_result_digest,p_result_reference) then
  return query select 'conflict',saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at; return;
 end if;
 return query select 'matched',saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at;
end $$;

revoke all on function private.reconcile_exact_rendered_validation_completion(uuid,uuid,text,text,text,text,text,text) from public,anon,authenticated,aisles_publisher;
grant execute on function private.reconcile_exact_rendered_validation_completion(uuid,uuid,text,text,text,text,text,text) to aisles_renderer;
