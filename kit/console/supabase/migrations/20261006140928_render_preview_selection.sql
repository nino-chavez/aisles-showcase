-- ADR-0020 R1: database sequencing and selection only. Existing rows remain
-- legacy (request_sequence is null) and are never enrolled or selected here.
alter table private.render_validation_jobs drop constraint render_validation_jobs_compile_job_id_key;
alter table private.render_validation_jobs add column request_sequence bigint;
alter table private.render_validation_jobs add constraint render_validation_jobs_request_sequence_positive check(request_sequence is null or request_sequence>0);

create table private.render_preview_selections (
 client_id text not null references public.clients(id) on delete restrict,
 compile_job_id uuid not null references private.compile_jobs(job_id) on delete restrict,
 table_version text not null,
 content_hash text not null check(content_hash ~ '^[0-9a-f]{64}$'),
 source_digest text not null check(source_digest ~ '^[0-9a-f]{64}$'),
 last_request_sequence bigint not null default 0 check(last_request_sequence>=0),
 selected_render_request_id uuid references private.render_validation_jobs(job_id) on delete restrict,
 selected_request_sequence bigint,
 primary key(client_id,compile_job_id,table_version,content_hash,source_digest),
 check((selected_render_request_id is null)=(selected_request_sequence is null)),
 check(selected_request_sequence is null or selected_request_sequence>0),
 check(selected_request_sequence is null or selected_request_sequence<=last_request_sequence)
);
create unique index render_validation_jobs_source_sequence on private.render_validation_jobs(client_id,compile_job_id,table_version,content_hash,source_digest,request_sequence) where request_sequence is not null;

create table private.render_preview_cutovers (
 client_id text not null,
 compile_job_id uuid not null,
 table_version text not null,
 content_hash text not null,
 source_digest text not null,
 fence_reference text not null check(length(btrim(fence_reference)) between 1 and 256),
 fenced_by name not null,
 fenced_role_oid oid not null,
 fenced_at timestamptz not null default clock_timestamp(),
 primary key(client_id,compile_job_id,table_version,content_hash,source_digest),
 foreign key(client_id,compile_job_id,table_version,content_hash,source_digest)
  references private.render_preview_selections(client_id,compile_job_id,table_version,content_hash,source_digest) on delete restrict
);

create function private.reject_render_preview_control_mutation() returns trigger language plpgsql security definer set search_path='' as $$
begin raise exception 'render preview control history is immutable' using errcode='42501'; end $$;
create trigger render_preview_cutovers_immutable before update or delete on private.render_preview_cutovers for each row execute function private.reject_render_preview_control_mutation();

create or replace function private.request_rendered_validation_job(p_client_id text,p_request_id text,p_compile_job_id uuid)
returns table(job_id uuid,compile_job_id uuid,client_id text,request_id text,table_version text,source_digest text,content_hash text,artifact_key text,status text,requested_at timestamptz,result jsonb)
language plpgsql volatile security definer set search_path='' as $$
declare actor record; compile private.compile_jobs%rowtype; completion private.compile_job_completions%rowtype; saved private.render_validation_jobs%rowtype; selection private.render_preview_selections%rowtype; payload jsonb; next_sequence bigint;
begin
 perform private.lock_merchant_identity(); select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal'],false);
 if p_request_id is null or p_request_id<>btrim(p_request_id) or length(p_request_id) not between 1 and 128 or p_compile_job_id is null then raise exception 'invalid rendered validation request' using errcode='22023'; end if;
 payload:=jsonb_build_object('compileJobId',p_compile_job_id);
 select * into saved from private.render_validation_jobs j where j.client_id=p_client_id and j.requester_user_id=actor.user_id and j.request_id=p_request_id;
 if found and saved.request_payload<>payload then raise exception 'rendered validation request replay conflict' using errcode='22023'; end if;
 if found and saved.request_sequence is null then
  perform private.copy_approval_actor(p_client_id,array['operator','principal']); return query select * from private.saved_render_validation_job(saved); return;
 end if;
 select * into compile from private.compile_jobs j where j.job_id=p_compile_job_id and j.client_id=p_client_id;
 if not found then raise exception 'completed compile job not found' using errcode='42501'; end if;
 select * into completion from private.compile_job_completions c where c.job_id=compile.job_id;
 if compile.status<>'compiled' or not found then raise exception 'completed compile job required' using errcode='40001'; end if;
 if (completion.table_version,completion.source_digest,completion.profile_digest,completion.artifact_key) is distinct from (compile.table_version,compile.source_digest,compile.profile_digest,'clients/'||compile.client_id||'/drafts/'||compile.table_version||'.json') then raise exception 'exact compile completion is unavailable' using errcode='40001'; end if;
 insert into private.render_preview_selections(client_id,compile_job_id,table_version,content_hash,source_digest)
 values(compile.client_id,compile.job_id,completion.table_version,completion.content_hash,completion.source_digest) on conflict do nothing;
 select * into selection from private.render_preview_selections s where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(compile.client_id,compile.job_id,completion.table_version,completion.content_hash,completion.source_digest) for update;
 select * into compile from private.compile_jobs j where j.job_id=p_compile_job_id and j.client_id=p_client_id for share;
 select * into completion from private.compile_job_completions c where c.job_id=compile.job_id for share;
 if (completion.table_version,completion.source_digest,completion.content_hash,completion.artifact_key) is distinct from (selection.table_version,selection.source_digest,selection.content_hash,'clients/'||selection.client_id||'/drafts/'||selection.table_version||'.json') then raise exception 'exact compile completion changed while waiting' using errcode='40001'; end if;
 if saved.job_id is not null then
  select * into saved from private.render_validation_jobs j where j.job_id=saved.job_id for share;
  if saved.request_payload<>payload then raise exception 'rendered validation request replay conflict' using errcode='22023'; end if;
  perform private.copy_approval_actor(p_client_id,array['operator','principal']); return query select * from private.saved_render_validation_job(saved); return;
 end if;
 if selection.last_request_sequence=9223372036854775807 then raise exception 'render request sequence exhausted' using errcode='54000'; end if;
 next_sequence:=selection.last_request_sequence+1;
 select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal']);
 update private.render_preview_selections s set last_request_sequence=next_sequence where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(selection.client_id,selection.compile_job_id,selection.table_version,selection.content_hash,selection.source_digest);
 insert into private.render_validation_jobs(compile_job_id,client_id,requester_user_id,requester_session_id,request_id,table_version,source_digest,content_hash,artifact_key,request_payload,request_sequence)
 values(compile.job_id,compile.client_id,actor.user_id,actor.session_id,p_request_id,completion.table_version,completion.source_digest,completion.content_hash,completion.artifact_key,payload,next_sequence) returning * into saved;
 perform private.copy_approval_actor(p_client_id,array['operator','principal']); return query select * from private.saved_render_validation_job(saved);
end $$;

create function private.reconcile_rendered_validation_completion(p_job_id uuid,p_claim_id uuid,p_completion_request_id text,p_service_outcome text,p_validation_status text,p_result_digest text,p_result_reference text)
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
 if (saved.claim_id,saved.completion_request_id,saved.service_outcome,saved.validation_status,saved.result_digest,saved.result_reference) is distinct from (p_claim_id,p_completion_request_id,p_service_outcome,p_validation_status,p_result_digest,p_result_reference) then
  return query select 'conflict',saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at; return;
 end if;
 return query select 'matched',saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at;
end $$;

create or replace function private.claim_rendered_validation_job(p_job_id uuid,p_claim_request_id text)
returns table(claim_id uuid,job_id uuid,claimed_at timestamptz) language plpgsql volatile security definer set search_path='' as $$
declare observed private.render_validation_jobs%rowtype; job private.render_validation_jobs%rowtype; binding private.render_service_bindings%rowtype; saved private.render_validation_claims%rowtype;
begin
 perform private.lock_merchant_identity(); select * into observed from private.render_validation_jobs j where j.job_id=p_job_id;
 if not found then raise exception 'rendered validation job not found' using errcode='42501'; end if;
 if observed.request_sequence is not null then perform 1 from private.render_preview_selections s where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(observed.client_id,observed.compile_job_id,observed.table_version,observed.content_hash,observed.source_digest) for update; end if;
 select * into job from private.render_validation_jobs j where j.job_id=p_job_id for update;
 select * into binding from private.render_service_binding(job.client_id); perform private.render_requester_current(job);
 if p_claim_request_id is null or p_claim_request_id<>btrim(p_claim_request_id) or length(p_claim_request_id) not between 1 and 128 then raise exception 'invalid renderer claim request' using errcode='22023'; end if;
 select * into saved from private.render_validation_claims c where c.job_id=p_job_id;
 if found then if (saved.claim_request_id,saved.connection_identity,saved.role_oid) is distinct from (p_claim_request_id,binding.connection_identity,binding.role_oid) then raise exception 'rendered validation job already claimed' using errcode='40001'; end if;
 else
  if job.status<>'pending' then raise exception 'rendered validation job is terminal' using errcode='40001'; end if;
  perform private.render_service_binding(job.client_id); perform private.render_requester_current(job);
  insert into private.render_validation_claims(job_id,claim_request_id,connection_identity,role_oid,renderer_version,capability_reference) values(job.job_id,p_claim_request_id,binding.connection_identity,binding.role_oid,binding.renderer_version,binding.capability_reference) returning * into saved;
  update private.render_validation_jobs set status='held' where render_validation_jobs.job_id=job.job_id;
 end if;
 return query select saved.claim_id,saved.job_id,saved.claimed_at;
end $$;

create or replace function private.complete_rendered_validation_job(p_job_id uuid,p_claim_id uuid,p_completion_request_id text,p_service_outcome text,p_validation_status text,p_result_digest text,p_result_reference text)
returns table(job_id uuid,status text,result_digest text,result_reference text,completed_at timestamptz)
language plpgsql volatile security definer set search_path='' as $$
declare observed private.render_validation_jobs%rowtype; job private.render_validation_jobs%rowtype; claim private.render_validation_claims%rowtype; binding private.render_service_bindings%rowtype; saved private.render_validation_results%rowtype; expected_prefix text;
begin
 perform private.lock_merchant_identity(); select * into observed from private.render_validation_jobs j where j.job_id=p_job_id;
 if not found then raise exception 'rendered validation job not found' using errcode='42501'; end if;
 if observed.request_sequence is not null then perform 1 from private.render_preview_selections s where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(observed.client_id,observed.compile_job_id,observed.table_version,observed.content_hash,observed.source_digest) for update; if not found then raise exception 'render preview selection missing' using errcode='40001'; end if; end if;
 select * into job from private.render_validation_jobs j where j.job_id=p_job_id for update;
 select * into binding from private.render_service_binding(job.client_id); perform private.render_requester_current(job);
 select * into claim from private.render_validation_claims c where c.job_id=job.job_id and c.claim_id=p_claim_id for share;
 if not found or (claim.connection_identity,claim.role_oid) is distinct from (binding.connection_identity,binding.role_oid) then raise exception 'renderer claim is not owned' using errcode='42501'; end if;
 if (claim.renderer_version,claim.capability_reference) is distinct from (binding.renderer_version,binding.capability_reference) then raise exception 'renderer claim capability is no longer current' using errcode='42501'; end if;
 if p_completion_request_id is null or p_completion_request_id<>btrim(p_completion_request_id) or length(p_completion_request_id) not between 1 and 128 or p_service_outcome is null or p_validation_status is null or p_service_outcome not in ('succeeded','failed','unknown') or p_validation_status not in ('passed','failed','unavailable') or (p_validation_status='passed' and p_service_outcome<>'succeeded') or (p_service_outcome<>'succeeded' and p_validation_status<>'unavailable') or p_result_digest is null or p_result_digest !~ '^[0-9a-f]{64}$' then raise exception 'invalid renderer terminal result' using errcode='22023'; end if;
 expected_prefix:='clients/'||job.client_id||'/rendered-validation/'||job.job_id||'/';
 if p_result_reference is null or not starts_with(p_result_reference,expected_prefix) or p_result_reference like '%..%' then raise exception 'renderer result reference is invalid' using errcode='22023'; end if;
 select * into saved from private.render_validation_results r where r.job_id=job.job_id;
 if found then
  if (saved.claim_id,saved.completion_request_id,saved.service_outcome,saved.validation_status,saved.result_digest,saved.result_reference) is distinct from (p_claim_id,p_completion_request_id,p_service_outcome,p_validation_status,p_result_digest,p_result_reference) then raise exception 'renderer terminal replay conflict' using errcode='22023'; end if;
  return query select saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at; return;
 end if;
 if job.status<>'held' then raise exception 'rendered validation job is terminal' using errcode='40001'; end if;
 perform private.render_service_binding(job.client_id); perform private.render_requester_current(job);
 insert into private.render_validation_results(job_id,claim_id,completion_request_id,service_outcome,validation_status,result_digest,result_reference,connection_identity,role_oid,renderer_version,capability_reference,client_id,table_version,source_digest,content_hash,artifact_key)
 values(job.job_id,claim.claim_id,p_completion_request_id,p_service_outcome,p_validation_status,p_result_digest,p_result_reference,claim.connection_identity,claim.role_oid,claim.renderer_version,claim.capability_reference,job.client_id,job.table_version,job.source_digest,job.content_hash,job.artifact_key) returning * into saved;
 update private.render_validation_jobs set status=case when p_service_outcome='unknown' then 'unknown' when p_service_outcome='failed' then 'failed' else p_validation_status end where render_validation_jobs.job_id=job.job_id returning * into job;
 if job.request_sequence is not null and p_service_outcome='succeeded' and p_validation_status='passed' then
  update private.render_preview_selections s set selected_render_request_id=job.job_id,selected_request_sequence=job.request_sequence
  where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(job.client_id,job.compile_job_id,job.table_version,job.content_hash,job.source_digest)
  and (s.selected_request_sequence is null or s.selected_request_sequence<job.request_sequence);
 end if;
 return query select saved.job_id,job.status,saved.result_digest,saved.result_reference,saved.completed_at;
end $$;

create or replace function private.load_rendered_validation_job(p_job_id uuid,p_claim_id uuid)
returns table(job_id uuid,claim_id uuid,compile_job_id uuid,client_id text,table_version text,source_digest text,content_hash text,artifact_key text,renderer_version text,capability_reference text,claimed_at timestamptz,status text)
language plpgsql volatile security definer set search_path='' as $$
declare observed private.render_validation_jobs%rowtype; job private.render_validation_jobs%rowtype; claim private.render_validation_claims%rowtype; binding private.render_service_bindings%rowtype; compile private.compile_jobs%rowtype; completion private.compile_job_completions%rowtype;
begin
 perform private.lock_merchant_identity(); select * into observed from private.render_validation_jobs j where j.job_id=p_job_id;
 if not found then raise exception 'rendered validation job not found' using errcode='42501'; end if;
 if observed.request_sequence is not null then perform 1 from private.render_preview_selections s where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(observed.client_id,observed.compile_job_id,observed.table_version,observed.content_hash,observed.source_digest) for share; end if;
 select * into job from private.render_validation_jobs j where j.job_id=p_job_id for share;
 select * into binding from private.render_service_binding(job.client_id); perform private.render_requester_current(job);
 select * into claim from private.render_validation_claims c where c.job_id=job.job_id and c.claim_id=p_claim_id for share;
 if not found or (claim.connection_identity,claim.role_oid) is distinct from (binding.connection_identity,binding.role_oid) or (claim.renderer_version,claim.capability_reference) is distinct from (binding.renderer_version,binding.capability_reference) then raise exception 'renderer claim is not owned or current' using errcode='42501'; end if;
 if job.status<>'held' then raise exception 'rendered validation job is terminal' using errcode='40001'; end if;
 select * into compile from private.compile_jobs c where c.job_id=job.compile_job_id and c.client_id=job.client_id for share;
 select * into completion from private.compile_job_completions c where c.job_id=compile.job_id for share;
 if compile.status<>'compiled' or not found or (job.client_id,job.compile_job_id,job.table_version,job.source_digest,job.content_hash,job.artifact_key) is distinct from (compile.client_id,compile.job_id,completion.table_version,completion.source_digest,completion.content_hash,completion.artifact_key) then raise exception 'exact compile completion is unavailable' using errcode='40001'; end if;
 select * into binding from private.render_service_binding(job.client_id); perform private.render_requester_current(job);
 return query select job.job_id,claim.claim_id,job.compile_job_id,job.client_id,job.table_version,job.source_digest,job.content_hash,job.artifact_key,claim.renderer_version,claim.capability_reference,claim.claimed_at,job.status;
end $$;

create function private.render_preview_read_actor(p_client_id text) returns void language plpgsql volatile security definer set search_path='' as $$
begin perform private.copy_approval_actor(p_client_id,array['operator','principal','merchant'],false); end $$;

create function private.read_render_preview_history(p_client_id text,p_render_request_id uuid)
returns table(availability text,job_id uuid,compile_job_id uuid,client_id text,request_id text,request_sequence bigint,table_version text,source_digest text,content_hash text,artifact_key text,status text,requested_at timestamptz,result jsonb,selected_render_request_id uuid,selected_request_sequence bigint)
language plpgsql volatile security definer set search_path='' as $$
declare job private.render_validation_jobs%rowtype; selection private.render_preview_selections%rowtype;
begin
 perform private.lock_merchant_identity(); perform private.render_preview_read_actor(p_client_id);
 select * into job from private.render_validation_jobs j where j.client_id=p_client_id and j.job_id=p_render_request_id;
 if not found then raise exception 'render preview request not found' using errcode='42501'; end if;
 if job.request_sequence is null then perform private.render_preview_read_actor(p_client_id); return query select 'unavailable',job.job_id,job.compile_job_id,job.client_id,job.request_id,null::bigint,job.table_version,job.source_digest,job.content_hash,job.artifact_key,job.status,job.requested_at,null::jsonb,null::uuid,null::bigint; return; end if;
 select * into selection from private.render_preview_selections s where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(job.client_id,job.compile_job_id,job.table_version,job.content_hash,job.source_digest) for share;
 select * into job from private.render_validation_jobs j where j.job_id=p_render_request_id for share;
 perform private.render_preview_read_actor(p_client_id);
 return query select case when job.status='passed' then 'selected-history' else 'unavailable' end,job.job_id,job.compile_job_id,job.client_id,job.request_id,job.request_sequence,job.table_version,job.source_digest,job.content_hash,job.artifact_key,job.status,job.requested_at,(select x.result from private.saved_render_validation_job(job) x),selection.selected_render_request_id,selection.selected_request_sequence;
end $$;

create function private.read_current_render_preview(p_client_id text,p_table_version text)
returns table(availability text,job_id uuid,compile_job_id uuid,client_id text,request_id text,request_sequence bigint,table_version text,source_digest text,content_hash text,artifact_key text,status text,requested_at timestamptz,result jsonb,selected_render_request_id uuid,selected_request_sequence bigint)
language plpgsql volatile security definer set search_path='' as $$
declare exact_compile_job_id uuid; exact_table_version text; exact_source_digest text; exact_content_hash text; selection private.render_preview_selections%rowtype; job private.render_validation_jobs%rowtype; matches integer;
begin
 perform private.lock_merchant_identity(); perform private.render_preview_read_actor(p_client_id);
 select count(*)::integer,min(c.job_id::text)::uuid,min(c.table_version),min(cc.source_digest),min(cc.content_hash) into matches,exact_compile_job_id,exact_table_version,exact_source_digest,exact_content_hash
 from private.compile_jobs c join private.compile_job_completions cc on cc.job_id=c.job_id where c.client_id=p_client_id and c.table_version=p_table_version and c.status='compiled' and (cc.table_version,cc.source_digest,cc.profile_digest,cc.artifact_key)=(c.table_version,c.source_digest,c.profile_digest,'clients/'||c.client_id||'/drafts/'||c.table_version||'.json');
 if matches>1 then raise exception 'render preview source is ambiguous' using errcode='40001'; end if;
 if matches=0 then perform private.render_preview_read_actor(p_client_id); return query select 'unavailable',null::uuid,null::uuid,p_client_id,null::text,null::bigint,p_table_version,null::text,null::text,null::text,null::text,null::timestamptz,null::jsonb,null::uuid,null::bigint; return; end if;
 select * into selection from private.render_preview_selections s where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(p_client_id,exact_compile_job_id,exact_table_version,exact_content_hash,exact_source_digest) for share;
 if not found or selection.selected_render_request_id is null then perform private.render_preview_read_actor(p_client_id); return query select 'unavailable',null::uuid,exact_compile_job_id,p_client_id,null::text,null::bigint,exact_table_version,exact_source_digest,exact_content_hash,null::text,null::text,null::timestamptz,null::jsonb,null::uuid,null::bigint; return; end if;
 if not exists(select 1 from private.render_preview_cutovers c where (c.client_id,c.compile_job_id,c.table_version,c.content_hash,c.source_digest)=(selection.client_id,selection.compile_job_id,selection.table_version,selection.content_hash,selection.source_digest)) then perform private.render_preview_read_actor(p_client_id); return query select 'cutover-required',null::uuid,selection.compile_job_id,p_client_id,null::text,null::bigint,selection.table_version,selection.source_digest,selection.content_hash,null::text,null::text,null::timestamptz,null::jsonb,selection.selected_render_request_id,selection.selected_request_sequence; return; end if;
 select * into job from private.render_validation_jobs j where j.job_id=selection.selected_render_request_id for share;
 if not found or job.status<>'passed' or job.request_sequence<>selection.selected_request_sequence then raise exception 'selected render preview is inconsistent' using errcode='40001'; end if;
 perform private.render_preview_read_actor(p_client_id);
 return query select 'selected',job.job_id,job.compile_job_id,job.client_id,job.request_id,job.request_sequence,job.table_version,job.source_digest,job.content_hash,job.artifact_key,job.status,job.requested_at,(select x.result from private.saved_render_validation_job(job) x),selection.selected_render_request_id,selection.selected_request_sequence;
end $$;

create function private.record_render_preview_cutover(p_client_id text,p_compile_job_id uuid,p_table_version text,p_content_hash text,p_source_digest text,p_fence_reference text)
returns table(client_id text,compile_job_id uuid,table_version text,content_hash text,source_digest text,fence_reference text,fenced_at timestamptz)
language plpgsql volatile security definer set search_path='' as $$
declare binding private.render_service_bindings%rowtype; selection private.render_preview_selections%rowtype; job private.render_validation_jobs%rowtype; saved private.render_preview_cutovers%rowtype;
begin
 perform private.lock_merchant_identity(); select * into binding from private.render_service_binding(p_client_id);
 select * into selection from private.render_preview_selections s where (s.client_id,s.compile_job_id,s.table_version,s.content_hash,s.source_digest)=(p_client_id,p_compile_job_id,p_table_version,p_content_hash,p_source_digest) for update;
 if not found or selection.selected_render_request_id is null then raise exception 'selected render preview required before cutover' using errcode='40001'; end if;
 select * into job from private.render_validation_jobs j where j.job_id=selection.selected_render_request_id for share;
 if job.status<>'passed' then raise exception 'passed render preview required before cutover' using errcode='40001'; end if;
 if p_fence_reference is null or p_fence_reference<>btrim(p_fence_reference) or length(p_fence_reference) not between 1 and 256 then raise exception 'invalid render preview fence' using errcode='22023'; end if;
 select * into binding from private.render_service_binding(p_client_id);
 insert into private.render_preview_cutovers(client_id,compile_job_id,table_version,content_hash,source_digest,fence_reference,fenced_by,fenced_role_oid) values(p_client_id,p_compile_job_id,p_table_version,p_content_hash,p_source_digest,p_fence_reference,binding.connection_identity,binding.role_oid) on conflict do nothing;
 select * into saved from private.render_preview_cutovers c where (c.client_id,c.compile_job_id,c.table_version,c.content_hash,c.source_digest)=(p_client_id,p_compile_job_id,p_table_version,p_content_hash,p_source_digest);
 if saved.fence_reference<>p_fence_reference or (saved.fenced_by,saved.fenced_role_oid) is distinct from (binding.connection_identity,binding.role_oid) then raise exception 'render preview cutover replay conflict' using errcode='22023'; end if;
 return query select saved.client_id,saved.compile_job_id,saved.table_version,saved.content_hash,saved.source_digest,saved.fence_reference,saved.fenced_at;
end $$;

create function public.read_current_render_preview(p_client_id text,p_table_version text) returns table(availability text,job_id uuid,compile_job_id uuid,client_id text,request_id text,request_sequence bigint,table_version text,source_digest text,content_hash text,artifact_key text,status text,requested_at timestamptz,result jsonb,selected_render_request_id uuid,selected_request_sequence bigint) language sql volatile security invoker set search_path='' as $$ select * from private.read_current_render_preview(p_client_id,p_table_version) $$;
create function public.read_render_preview_history(p_client_id text,p_render_request_id uuid) returns table(availability text,job_id uuid,compile_job_id uuid,client_id text,request_id text,request_sequence bigint,table_version text,source_digest text,content_hash text,artifact_key text,status text,requested_at timestamptz,result jsonb,selected_render_request_id uuid,selected_request_sequence bigint) language sql volatile security invoker set search_path='' as $$ select * from private.read_render_preview_history(p_client_id,p_render_request_id) $$;

revoke all on table private.render_preview_selections,private.render_preview_cutovers from public,anon,authenticated,aisles_renderer;
revoke all on function private.reject_render_preview_control_mutation(),private.render_preview_read_actor(text),private.read_current_render_preview(text,text),private.read_render_preview_history(text,uuid),private.record_render_preview_cutover(text,uuid,text,text,text,text),private.reconcile_rendered_validation_completion(uuid,uuid,text,text,text,text,text) from public,anon,authenticated;
revoke all on function public.read_current_render_preview(text,text),public.read_render_preview_history(text,uuid) from public,anon;
grant execute on function private.record_render_preview_cutover(text,uuid,text,text,text,text) to aisles_renderer;
grant execute on function private.reconcile_rendered_validation_completion(uuid,uuid,text,text,text,text,text) to aisles_renderer;
grant execute on function private.read_current_render_preview(text,text),private.read_render_preview_history(text,uuid),public.read_current_render_preview(text,text),public.read_render_preview_history(text,uuid) to authenticated;
