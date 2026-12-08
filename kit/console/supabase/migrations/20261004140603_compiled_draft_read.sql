-- Keep the existing status API stable. This authorized read also binds a
-- completed job to its immutable completion before the Console reads R2.
create function private.read_compile_draft(p_client_id text,p_job_id uuid)
returns table(job jsonb,content_hash text)
language plpgsql volatile security definer set search_path='' as $$
declare saved record; completion private.compile_job_completions%rowtype;
begin
 select * into saved from private.read_compile_job(p_client_id,p_job_id);
 if saved.status='compiled' then
  select * into completion from private.compile_job_completions c where c.job_id=p_job_id;
  if not found or (completion.table_version,completion.source_digest,completion.profile_digest,completion.artifact_key)
   is distinct from (saved.table_version,saved.source_digest,saved.profile_digest,'clients/'||saved.client_id||'/drafts/'||saved.table_version||'.json') then
   raise exception 'compile completion is unavailable' using errcode='40001';
  end if;
 end if;
 -- Recheck after the completion lookup; a session may expire while reading.
 perform private.copy_approval_actor(p_client_id,array['operator','principal']);
 return query select to_jsonb(saved),completion.content_hash;
end $$;
revoke all on function private.read_compile_draft(text,uuid) from public,anon,authenticated;
grant execute on function private.read_compile_draft(text,uuid) to authenticated;
create function public.read_compile_draft(p_client_id text,p_job_id uuid)
returns table(job jsonb,content_hash text)
language sql volatile security invoker set search_path='' as $$
 select * from private.read_compile_draft(p_client_id,p_job_id)
$$;
revoke all on function public.read_compile_draft(text,uuid) from public,anon;
grant execute on function public.read_compile_draft(text,uuid) to authenticated;
