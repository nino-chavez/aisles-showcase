-- A renderer may attest what it rendered from one exact immutable compile
-- completion. This ledger does not verify artifact bytes or authorize review or
-- publication.
do $$ begin
 if not exists(select 1 from pg_roles where rolname='aisles_renderer') then
  create role aisles_renderer nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
 end if;
 if exists(select 1 from pg_roles where rolname='aisles_renderer' and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls)) then
  raise exception 'aisles_renderer must be a restricted NOLOGIN group';
 end if;
end $$;

create table private.render_service_bindings (
 connection_identity name primary key, role_oid oid not null,
 client_id text not null references public.clients(id) on delete restrict,
 renderer_version text not null check(length(btrim(renderer_version)) between 1 and 128),
 capability_reference text not null check(length(btrim(capability_reference)) between 1 and 256),
 bound_at timestamptz not null default clock_timestamp(), revoked_at timestamptz
);
create table private.render_validation_jobs (
 job_id uuid primary key default gen_random_uuid(), compile_job_id uuid not null unique references private.compile_jobs(job_id) on delete restrict,
 client_id text not null references public.clients(id) on delete restrict,
 requester_user_id uuid not null references auth.users(id) on delete restrict, requester_session_id uuid not null,
 request_id text not null check(length(btrim(request_id)) between 1 and 128),
 table_version text not null, source_digest text not null check(source_digest ~ '^[0-9a-f]{64}$'),
 content_hash text not null check(content_hash ~ '^[0-9a-f]{64}$'), artifact_key text not null,
 request_payload jsonb not null, status text not null default 'pending' check(status in ('pending','held','passed','failed','unknown')),
 requested_at timestamptz not null default clock_timestamp(), unique(client_id,requester_user_id,request_id)
);
create table private.render_validation_claims (
 claim_id uuid primary key default gen_random_uuid(), job_id uuid not null unique references private.render_validation_jobs(job_id) on delete restrict,
 claim_request_id text not null check(length(btrim(claim_request_id)) between 1 and 128), connection_identity name not null, role_oid oid not null,
 renderer_version text not null, capability_reference text not null, claimed_at timestamptz not null default clock_timestamp(), unique(job_id,claim_request_id)
);
create table private.render_validation_results (
 job_id uuid primary key references private.render_validation_jobs(job_id) on delete restrict,
 claim_id uuid not null unique references private.render_validation_claims(claim_id) on delete restrict,
 completion_request_id text not null check(length(btrim(completion_request_id)) between 1 and 128),
 service_outcome text not null check(service_outcome in ('succeeded','failed','unknown')),
 validation_status text not null check(validation_status in ('passed','failed','unavailable')),
 result_digest text not null check(result_digest ~ '^[0-9a-f]{64}$'), result_reference text not null,
 connection_identity name not null, role_oid oid not null, renderer_version text not null, capability_reference text not null,
 client_id text not null, table_version text not null, source_digest text not null, content_hash text not null, artifact_key text not null,
 completed_at timestamptz not null default clock_timestamp(),
 check(validation_status<>'passed' or service_outcome='succeeded'),
 check(service_outcome='succeeded' or validation_status='unavailable')
);

create function private.guard_render_validation_ledger() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' then raise exception 'rendered validation ledger is immutable' using errcode='42501'; end if;
 if tg_table_name='render_validation_jobs' and (to_jsonb(new)-array['status'])=(to_jsonb(old)-array['status'])
  and old.status in ('pending','held') and new.status in ('held','passed','failed','unknown') then return new; end if;
 raise exception 'rendered validation ledger is immutable' using errcode='42501';
end $$;
create trigger render_jobs_immutable before update or delete on private.render_validation_jobs for each row execute function private.guard_render_validation_ledger();
create trigger render_claims_immutable before update or delete on private.render_validation_claims for each row execute function private.guard_render_validation_ledger();
create trigger render_results_immutable before update or delete on private.render_validation_results for each row execute function private.guard_render_validation_ledger();

create function private.render_service_binding(p_client_id text) returns private.render_service_bindings
language plpgsql volatile security definer set search_path='' as $$
declare binding private.render_service_bindings%rowtype;
begin
 select b.* into binding from private.render_service_bindings b join pg_roles r on r.rolname=b.connection_identity and r.oid=b.role_oid
 where b.client_id=p_client_id and b.connection_identity=session_user and b.revoked_at is null and r.rolcanlogin
 and not r.rolsuper and not r.rolbypassrls and not r.rolcreaterole and not r.rolcreatedb and not r.rolreplication
 and pg_has_role(session_user,'aisles_renderer','USAGE') for share of b;
 if not found then raise exception 'renderer service identity is not bound' using errcode='42501'; end if;
 return binding;
end $$;

create function private.render_requester_current(p_job private.render_validation_jobs) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 perform 1 from public.memberships m join auth.sessions s on s.id=p_job.requester_session_id and s.user_id=m.user_id
 where m.client_id=p_job.client_id and m.user_id=p_job.requester_user_id and m.role in ('operator','principal')
 and (s.not_after is null or s.not_after>clock_timestamp()) for share of m,s;
 if not found or not exists(select 1 from auth.sessions s where s.id=p_job.requester_session_id and s.user_id=p_job.requester_user_id and (s.not_after is null or s.not_after>clock_timestamp()))
 then raise exception 'render requester authority is no longer current' using errcode='42501'; end if;
end $$;

create function private.saved_render_validation_job(p_job private.render_validation_jobs)
returns table(job_id uuid,compile_job_id uuid,client_id text,request_id text,table_version text,source_digest text,content_hash text,artifact_key text,status text,requested_at timestamptz,result jsonb)
language sql stable security definer set search_path='' as $$
 select p_job.job_id,p_job.compile_job_id,p_job.client_id,p_job.request_id,p_job.table_version,p_job.source_digest,p_job.content_hash,p_job.artifact_key,p_job.status,p_job.requested_at,
 case when r.job_id is null then null else jsonb_build_object('serviceOutcome',r.service_outcome,'validationStatus',r.validation_status,'resultDigest',r.result_digest,'resultReference',r.result_reference,'rendererVersion',r.renderer_version,'capabilityReference',r.capability_reference,'completedAt',r.completed_at,'evidenceClass','service-attested') end
 from private.render_validation_results r where r.job_id=p_job.job_id
 union all select p_job.job_id,p_job.compile_job_id,p_job.client_id,p_job.request_id,p_job.table_version,p_job.source_digest,p_job.content_hash,p_job.artifact_key,p_job.status,p_job.requested_at,null::jsonb
 where not exists(select 1 from private.render_validation_results r where r.job_id=p_job.job_id)
$$;

create function private.request_rendered_validation_job(p_client_id text,p_request_id text,p_compile_job_id uuid)
returns table(job_id uuid,compile_job_id uuid,client_id text,request_id text,table_version text,source_digest text,content_hash text,artifact_key text,status text,requested_at timestamptz,result jsonb)
language plpgsql volatile security definer set search_path='' as $$
declare actor record; compile private.compile_jobs%rowtype; completion private.compile_job_completions%rowtype; saved private.render_validation_jobs%rowtype; payload jsonb;
begin
 perform private.lock_merchant_identity(); select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal'],false);
 if p_request_id is null or p_request_id<>btrim(p_request_id) or length(p_request_id) not between 1 and 128 or p_compile_job_id is null then raise exception 'invalid rendered validation request' using errcode='22023'; end if;
 payload:=jsonb_build_object('compileJobId',p_compile_job_id);
 select * into saved from private.render_validation_jobs j where j.client_id=p_client_id and j.requester_user_id=actor.user_id and j.request_id=p_request_id;
 if found then
  if saved.request_payload<>payload then raise exception 'rendered validation request replay conflict' using errcode='22023'; end if;
  perform private.copy_approval_actor(p_client_id,array['operator','principal']); return query select * from private.saved_render_validation_job(saved); return;
 end if;
 select * into compile from private.compile_jobs j where j.job_id=p_compile_job_id and j.client_id=p_client_id for share;
 if not found then raise exception 'completed compile job not found' using errcode='42501'; end if;
 select * into completion from private.compile_job_completions c where c.job_id=compile.job_id for share;
 if compile.status<>'compiled' or not found then raise exception 'completed compile job required' using errcode='40001'; end if;
 if (completion.table_version,completion.source_digest,completion.profile_digest,completion.artifact_key) is distinct from
  (compile.table_version,compile.source_digest,compile.profile_digest,'clients/'||compile.client_id||'/drafts/'||compile.table_version||'.json')
 then raise exception 'exact compile completion is unavailable' using errcode='40001'; end if;
 select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal']);
 insert into private.render_validation_jobs(compile_job_id,client_id,requester_user_id,requester_session_id,request_id,table_version,source_digest,content_hash,artifact_key,request_payload)
 values(compile.job_id,compile.client_id,actor.user_id,actor.session_id,p_request_id,completion.table_version,completion.source_digest,completion.content_hash,completion.artifact_key,payload) returning * into saved;
 perform private.copy_approval_actor(p_client_id,array['operator','principal']); return query select * from private.saved_render_validation_job(saved);
end $$;

create function private.read_rendered_validation_job(p_client_id text,p_job_id uuid)
returns table(job_id uuid,compile_job_id uuid,client_id text,request_id text,table_version text,source_digest text,content_hash text,artifact_key text,status text,requested_at timestamptz,result jsonb)
language plpgsql volatile security definer set search_path='' as $$
declare saved private.render_validation_jobs%rowtype;
begin
 perform private.lock_merchant_identity(); perform private.copy_approval_actor(p_client_id,array['operator','principal'],false);
 select * into saved from private.render_validation_jobs j where j.client_id=p_client_id and j.job_id=p_job_id for share;
 if not found then raise exception 'rendered validation job not found' using errcode='42501'; end if;
 perform private.copy_approval_actor(p_client_id,array['operator','principal']); return query select * from private.saved_render_validation_job(saved);
end $$;

create function private.claim_rendered_validation_job(p_job_id uuid,p_claim_request_id text)
returns table(claim_id uuid,job_id uuid,claimed_at timestamptz) language plpgsql volatile security definer set search_path='' as $$
declare job private.render_validation_jobs%rowtype; binding private.render_service_bindings%rowtype; saved private.render_validation_claims%rowtype;
begin
 perform private.lock_merchant_identity(); select * into job from private.render_validation_jobs j where j.job_id=p_job_id for update;
 if not found then raise exception 'rendered validation job not found' using errcode='42501'; end if;
 select * into binding from private.render_service_binding(job.client_id); perform private.render_requester_current(job);
 if p_claim_request_id is null or p_claim_request_id<>btrim(p_claim_request_id) or length(p_claim_request_id) not between 1 and 128 then raise exception 'invalid renderer claim request' using errcode='22023'; end if;
 select * into saved from private.render_validation_claims c where c.job_id=p_job_id;
 if found then
  if (saved.claim_request_id,saved.connection_identity,saved.role_oid) is distinct from (p_claim_request_id,binding.connection_identity,binding.role_oid) then raise exception 'rendered validation job already claimed' using errcode='40001'; end if;
 else
  if job.status<>'pending' then raise exception 'rendered validation job is terminal' using errcode='40001'; end if;
  perform private.render_service_binding(job.client_id); perform private.render_requester_current(job);
  insert into private.render_validation_claims(job_id,claim_request_id,connection_identity,role_oid,renderer_version,capability_reference)
  values(job.job_id,p_claim_request_id,binding.connection_identity,binding.role_oid,binding.renderer_version,binding.capability_reference) returning * into saved;
  update private.render_validation_jobs set status='held' where render_validation_jobs.job_id=job.job_id;
 end if;
 return query select saved.claim_id,saved.job_id,saved.claimed_at;
end $$;

create function private.complete_rendered_validation_job(p_job_id uuid,p_claim_id uuid,p_completion_request_id text,p_service_outcome text,p_validation_status text,p_result_digest text,p_result_reference text)
returns table(job_id uuid,status text,result_digest text,result_reference text,completed_at timestamptz)
language plpgsql volatile security definer set search_path='' as $$
declare job private.render_validation_jobs%rowtype; claim private.render_validation_claims%rowtype; binding private.render_service_bindings%rowtype; saved private.render_validation_results%rowtype; expected_prefix text;
begin
 perform private.lock_merchant_identity(); select * into job from private.render_validation_jobs j where j.job_id=p_job_id for update;
 if not found then raise exception 'rendered validation job not found' using errcode='42501'; end if;
 select * into binding from private.render_service_binding(job.client_id); perform private.render_requester_current(job);
 select * into claim from private.render_validation_claims c where c.job_id=job.job_id and c.claim_id=p_claim_id for share;
 if not found or (claim.connection_identity,claim.role_oid) is distinct from (binding.connection_identity,binding.role_oid) then raise exception 'renderer claim is not owned' using errcode='42501'; end if;
 if (claim.renderer_version,claim.capability_reference) is distinct from (binding.renderer_version,binding.capability_reference) then raise exception 'renderer claim capability is no longer current' using errcode='42501'; end if;
 if p_completion_request_id is null or p_completion_request_id<>btrim(p_completion_request_id) or length(p_completion_request_id) not between 1 and 128
 or p_service_outcome is null or p_validation_status is null or p_service_outcome not in ('succeeded','failed','unknown') or p_validation_status not in ('passed','failed','unavailable')
 or (p_validation_status='passed' and p_service_outcome<>'succeeded') or (p_service_outcome<>'succeeded' and p_validation_status<>'unavailable')
 or p_result_digest is null or p_result_digest !~ '^[0-9a-f]{64}$' then raise exception 'invalid renderer terminal result' using errcode='22023'; end if;
 expected_prefix:='clients/'||job.client_id||'/rendered-validation/'||job.job_id||'/';
 if p_result_reference is null or not starts_with(p_result_reference,expected_prefix) or p_result_reference like '%..%' then raise exception 'renderer result reference is invalid' using errcode='22023'; end if;
 select * into saved from private.render_validation_results r where r.job_id=job.job_id;
 if found then
  if (saved.claim_id,saved.completion_request_id,saved.service_outcome,saved.validation_status,saved.result_digest,saved.result_reference) is distinct from
   (p_claim_id,p_completion_request_id,p_service_outcome,p_validation_status,p_result_digest,p_result_reference) then raise exception 'renderer terminal replay conflict' using errcode='22023'; end if;
  return query select saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at; return;
 end if;
 if job.status<>'held' then raise exception 'rendered validation job is terminal' using errcode='40001'; end if;
 perform private.render_service_binding(job.client_id); perform private.render_requester_current(job);
 insert into private.render_validation_results(job_id,claim_id,completion_request_id,service_outcome,validation_status,result_digest,result_reference,connection_identity,role_oid,renderer_version,capability_reference,client_id,table_version,source_digest,content_hash,artifact_key)
 values(job.job_id,claim.claim_id,p_completion_request_id,p_service_outcome,p_validation_status,p_result_digest,p_result_reference,claim.connection_identity,claim.role_oid,claim.renderer_version,claim.capability_reference,job.client_id,job.table_version,job.source_digest,job.content_hash,job.artifact_key) returning * into saved;
 update private.render_validation_jobs set status=case when p_service_outcome='unknown' then 'unknown' when p_service_outcome='failed' then 'failed' else p_validation_status end
 where render_validation_jobs.job_id=job.job_id returning * into job;
 return query select saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at;
end $$;

revoke all on table private.render_service_bindings,private.render_validation_jobs,private.render_validation_claims,private.render_validation_results from public,anon,authenticated,aisles_renderer;
revoke all on function private.guard_render_validation_ledger(),private.render_service_binding(text),private.render_requester_current(private.render_validation_jobs),private.saved_render_validation_job(private.render_validation_jobs),private.request_rendered_validation_job(text,text,uuid),private.read_rendered_validation_job(text,uuid),private.claim_rendered_validation_job(uuid,text),private.complete_rendered_validation_job(uuid,uuid,text,text,text,text,text) from public,anon,authenticated;
grant usage on schema private to aisles_renderer;
grant execute on function private.claim_rendered_validation_job(uuid,text),private.complete_rendered_validation_job(uuid,uuid,text,text,text,text,text) to aisles_renderer;
grant execute on function private.request_rendered_validation_job(text,text,uuid),private.read_rendered_validation_job(text,uuid) to authenticated;
create function public.request_rendered_validation_job(p_client_id text,p_request_id text,p_compile_job_id uuid) returns table(job_id uuid,compile_job_id uuid,client_id text,request_id text,table_version text,source_digest text,content_hash text,artifact_key text,status text,requested_at timestamptz,result jsonb) language sql volatile security invoker set search_path='' as $$ select * from private.request_rendered_validation_job(p_client_id,p_request_id,p_compile_job_id) $$;
create function public.read_rendered_validation_job(p_client_id text,p_job_id uuid) returns table(job_id uuid,compile_job_id uuid,client_id text,request_id text,table_version text,source_digest text,content_hash text,artifact_key text,status text,requested_at timestamptz,result jsonb) language sql volatile security invoker set search_path='' as $$ select * from private.read_rendered_validation_job(p_client_id,p_job_id) $$;
revoke all on function public.request_rendered_validation_job(text,text,uuid),public.read_rendered_validation_job(text,uuid) from public,anon;
grant execute on function public.request_rendered_validation_job(text,text,uuid),public.read_rendered_validation_job(text,uuid) to authenticated;
