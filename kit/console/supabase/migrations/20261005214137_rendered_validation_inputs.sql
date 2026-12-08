-- Execute-only renderer input seam. It returns saved immutable identities, not
-- caller-supplied values or compile snapshots, catalogs, secrets, or actors.
create function private.load_rendered_validation_job(p_job_id uuid,p_claim_id uuid)
returns table(
 job_id uuid, claim_id uuid, compile_job_id uuid, client_id text,
 table_version text, source_digest text, content_hash text, artifact_key text,
 renderer_version text, capability_reference text, claimed_at timestamptz,
 status text
)
language plpgsql volatile security definer set search_path='' as $$
declare
 job private.render_validation_jobs%rowtype;
 claim private.render_validation_claims%rowtype;
 binding private.render_service_bindings%rowtype;
 compile private.compile_jobs%rowtype;
 completion private.compile_job_completions%rowtype;
begin
 perform private.lock_merchant_identity();
 select * into job from private.render_validation_jobs j
 where j.job_id=p_job_id for share;
 if not found then raise exception 'rendered validation job not found' using errcode='42501'; end if;

 select * into binding from private.render_service_binding(job.client_id);
 perform private.render_requester_current(job);
 select * into claim from private.render_validation_claims c
 where c.job_id=job.job_id and c.claim_id=p_claim_id for share;
 if not found
  or (claim.connection_identity,claim.role_oid) is distinct from (binding.connection_identity,binding.role_oid)
 then raise exception 'renderer claim is not owned' using errcode='42501'; end if;
 if (claim.renderer_version,claim.capability_reference) is distinct from
    (binding.renderer_version,binding.capability_reference)
 then raise exception 'renderer claim capability is no longer current' using errcode='42501'; end if;
 if job.status<>'held' then raise exception 'rendered validation job is terminal' using errcode='40001'; end if;

 select * into compile from private.compile_jobs c
 where c.job_id=job.compile_job_id and c.client_id=job.client_id for share;
 if not found then raise exception 'completed compile job not found' using errcode='42501'; end if;
 select * into completion from private.compile_job_completions c
 where c.job_id=compile.job_id for share;
 if compile.status<>'compiled' or not found then
  raise exception 'completed compile job required' using errcode='40001';
 end if;
 if (completion.table_version,completion.source_digest,completion.profile_digest,completion.artifact_key) is distinct from
    (compile.table_version,compile.source_digest,compile.profile_digest,'clients/'||compile.client_id||'/drafts/'||compile.table_version||'.json')
  or (job.client_id,job.compile_job_id,job.table_version,job.source_digest,job.content_hash,job.artifact_key) is distinct from
     (compile.client_id,compile.job_id,completion.table_version,completion.source_digest,completion.content_hash,completion.artifact_key)
 then raise exception 'exact compile completion is unavailable' using errcode='40001'; end if;

 -- Recheck every live authority after the material locks. This is deliberate
 -- even though the identity serialization function writes its counter row.
 select * into binding from private.render_service_binding(job.client_id);
 perform private.render_requester_current(job);
 select * into claim from private.render_validation_claims c
 where c.job_id=job.job_id and c.claim_id=p_claim_id for share;
 if not found
  or (claim.connection_identity,claim.role_oid) is distinct from (binding.connection_identity,binding.role_oid)
 then raise exception 'renderer claim is not owned' using errcode='42501'; end if;
 if (claim.renderer_version,claim.capability_reference) is distinct from
    (binding.renderer_version,binding.capability_reference)
 then raise exception 'renderer claim capability is no longer current' using errcode='42501'; end if;

 return query select job.job_id,claim.claim_id,job.compile_job_id,job.client_id,
  job.table_version,job.source_digest,job.content_hash,job.artifact_key,
  claim.renderer_version,claim.capability_reference,claim.claimed_at,job.status;
end $$;

revoke all on function private.load_rendered_validation_job(uuid,uuid) from public,anon,authenticated;
grant execute on function private.load_rendered_validation_job(uuid,uuid) to aisles_renderer;
