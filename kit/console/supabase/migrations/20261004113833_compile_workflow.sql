-- Durable provider-attempt journal and immutable compiled result. This extends
-- the admission ledger; service callers retain execute-only access.
alter table private.compile_jobs drop constraint compile_jobs_status_check;
alter table private.compile_jobs drop constraint compile_jobs_check;
alter table private.compile_jobs drop constraint compile_jobs_check1;
alter table private.compile_jobs drop constraint compile_jobs_check2;
alter table private.compile_jobs drop constraint compile_jobs_check3;
alter table private.compile_jobs
 add constraint compile_jobs_status_check check(status in ('pending','held','failed','compiled')),
 add constraint compile_jobs_failure_check check((status='failed') = (failed_at is not null)),
 add constraint compile_jobs_failure_fields_check check((status='failed') = (failure_key is not null and failure_code is not null)),
 add constraint compile_jobs_nonfailure_fields_check check(status='failed' or (failure_key is null and failure_code is null)),
 add constraint compile_jobs_pending_units_check check(status<>'pending' or reserved_units=0);

create table private.compile_job_provider_attempts (
 attempt_id uuid primary key default gen_random_uuid(),
 job_id uuid not null references private.compile_jobs(job_id) on delete restrict,
 phase text not null check(phase in ('candidates','copy','scores')),
 payload_digest text not null check(payload_digest ~ '^[0-9a-f]{64}$'),
 reservation_id uuid not null references private.compile_job_reservations(reservation_id) on delete restrict,
 units integer not null check(units>0), reserved_units integer not null check(reserved_units>=units),
 state text not null check(state in ('started','succeeded')),
 response_json text, response_digest text check(response_digest is null or response_digest ~ '^[0-9a-f]{64}$'),
 started_at timestamptz not null default clock_timestamp(), succeeded_at timestamptz,
 unique(job_id,phase),
 check((state='started') = (response_json is null and response_digest is null and succeeded_at is null)),
 check((state='succeeded') = (response_json is not null and response_digest is not null and succeeded_at is not null))
);
create table private.compile_job_completions (
 job_id uuid primary key references private.compile_jobs(job_id) on delete restrict,
 table_version text not null unique, content_hash text not null check(content_hash ~ '^[0-9a-f]{64}$'),
 source_digest text not null check(source_digest ~ '^[0-9a-f]{64}$'), profile_digest text not null check(profile_digest ~ '^[0-9a-f]{64}$'),
 artifact_key text not null, completed_at timestamptz not null default clock_timestamp(),
 unique(job_id,table_version,content_hash,source_digest,profile_digest,artifact_key)
);
create function private.guard_compile_attempt_ledger() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='compile_job_completions' then raise exception 'compile completion is immutable' using errcode='42501'; end if;
 if tg_op='DELETE' then raise exception 'compile attempt ledger is immutable' using errcode='42501'; end if;
 if (to_jsonb(new)-array['state','response_json','response_digest','succeeded_at']) is distinct from (to_jsonb(old)-array['state','response_json','response_digest','succeeded_at']) or old.state<>'started' or new.state<>'succeeded' then raise exception 'compile attempt ledger is immutable' using errcode='42501'; end if;
 return new;
end $$;
create trigger compile_attempts_immutable before update or delete on private.compile_job_provider_attempts for each row execute function private.guard_compile_attempt_ledger();
create trigger compile_completions_immutable before update or delete on private.compile_job_completions for each row execute function private.guard_compile_attempt_ledger();

create or replace function private.guard_compile_job_ledger() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' or tg_table_name<>'compile_jobs' then raise exception 'compile ledger identity is immutable' using errcode='42501'; end if;
 if (to_jsonb(new)-array['status','failed_at','failure_key','failure_code','reserved_units']) is distinct from (to_jsonb(old)-array['status','failed_at','failure_key','failure_code','reserved_units']) then raise exception 'compile job identity is immutable' using errcode='42501'; end if;
 if old.status in ('failed','compiled') or (old.status='pending' and new.status<>'held') or (old.status='held' and new.status not in ('held','failed','compiled')) or new.reserved_units<old.reserved_units or new.reserved_units>(new.profile_snapshot->>'providerUnitCap')::integer or (new.status<>'held' and new.reserved_units<>old.reserved_units) then raise exception 'compile ledger transition refused' using errcode='40001'; end if;
 return new;
end $$;

drop function private.load_compile_job(uuid,uuid);
create function private.load_compile_job(p_job_id uuid,p_claim_id uuid)
returns table(job_id uuid,client_id text,table_version text,source_snapshot jsonb,source_snapshot_json text,source_digest text,profile_snapshot jsonb,profile_snapshot_json text,profile_digest text,status text)
language plpgsql volatile security definer set search_path='' as $$
declare job private.compile_jobs%rowtype;
begin
 perform private.lock_merchant_identity(); select * into job from private.compile_jobs j where j.job_id=p_job_id for share; if not found then raise exception 'compile job not found' using errcode='42501'; end if;
 perform private.assert_compile_job_claim(job,p_claim_id); if job.status<>'held' then raise exception 'compile job is terminal' using errcode='40001'; end if;
 perform private.assert_compile_job_material(job); perform private.assert_compile_job_claim(job,p_claim_id);
 if job.source_snapshot->>'asOf' is distinct from to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') then raise exception 'compile UTC date changed' using errcode='40001'; end if;
 return query select job.job_id,job.client_id,job.table_version,job.source_snapshot,job.source_snapshot::text,job.source_digest,job.profile_snapshot,job.profile_snapshot::text,job.profile_digest,job.status;
end $$;

create function private.begin_compile_provider_attempt(p_job_id uuid,p_claim_id uuid,p_phase text,p_payload_digest text)
returns table(attempt_id uuid,job_id uuid,phase text,payload_digest text,units integer,reserved_units integer,state text,may_call boolean,response_json text,response_digest text)
language plpgsql volatile security definer set search_path='' as $$
declare job private.compile_jobs%rowtype; saved private.compile_job_provider_attempts%rowtype; reservation record; requested_units integer;
begin
 perform private.lock_merchant_identity(); select * into job from private.compile_jobs j where j.job_id=p_job_id for update; if not found then raise exception 'compile job not found' using errcode='42501'; end if;
 perform private.assert_compile_job_claim(job,p_claim_id); if job.status<>'held' then raise exception 'compile job is terminal' using errcode='40001'; end if;
 if p_phase is null or p_phase not in ('candidates','copy','scores') or p_payload_digest is null or p_payload_digest !~ '^[0-9a-f]{64}$' then raise exception 'invalid compile provider attempt' using errcode='22023'; end if;
 perform private.assert_compile_job_material(job); perform private.assert_compile_job_claim(job,p_claim_id);
 if job.source_snapshot->>'asOf' is distinct from to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') then raise exception 'compile UTC date changed' using errcode='40001'; end if;
 select * into saved from private.compile_job_provider_attempts a where a.job_id=p_job_id and a.phase=p_phase;
 if found then
  if saved.payload_digest<>p_payload_digest then raise exception 'compile provider attempt replay conflict' using errcode='22023'; end if;
  return query select saved.attempt_id,saved.job_id,saved.phase,saved.payload_digest,saved.units,saved.reserved_units,saved.state,false,saved.response_json,saved.response_digest; return;
 end if;
 requested_units:=(job.profile_snapshot->>'permittedAttempts')::integer; if requested_units is null or requested_units<1 then raise exception 'compile attempt units are invalid' using errcode='23514'; end if;
 select * into reservation from private.reserve_compile_units(p_job_id,p_claim_id,'provider:'||p_phase,p_payload_digest,requested_units);
 insert into private.compile_job_provider_attempts(job_id,phase,payload_digest,reservation_id,units,reserved_units,state)
 values(p_job_id,p_phase,p_payload_digest,reservation.reservation_id,reservation.units,reservation.reserved_units,'started') returning * into saved;
 return query select saved.attempt_id,saved.job_id,saved.phase,saved.payload_digest,saved.units,saved.reserved_units,saved.state,true,null::text,null::text;
end $$;

create function private.finish_compile_provider_attempt(p_job_id uuid,p_claim_id uuid,p_attempt_id uuid,p_payload_digest text,p_response_json text)
returns table(attempt_id uuid,job_id uuid,phase text,payload_digest text,units integer,reserved_units integer,state text,may_call boolean,response_json text,response_digest text)
language plpgsql volatile security definer set search_path='' as $$
declare job private.compile_jobs%rowtype; saved private.compile_job_provider_attempts%rowtype; digest text;
begin
 perform private.lock_merchant_identity(); select * into job from private.compile_jobs j where j.job_id=p_job_id for update; if not found then raise exception 'compile job not found' using errcode='42501'; end if;
 perform private.assert_compile_job_claim(job,p_claim_id); if job.status<>'held' then raise exception 'compile job is terminal' using errcode='40001'; end if;
 if p_attempt_id is null or p_payload_digest is null or p_payload_digest !~ '^[0-9a-f]{64}$' or p_response_json is null or octet_length(convert_to(p_response_json,'UTF8'))>1048576 then raise exception 'invalid compile provider response' using errcode='22023'; end if;
 begin perform p_response_json::jsonb; exception when others then raise exception 'invalid compile provider response' using errcode='22023'; end;
 perform private.assert_compile_job_material(job); perform private.assert_compile_job_claim(job,p_claim_id);
 if job.source_snapshot->>'asOf' is distinct from to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') then raise exception 'compile UTC date changed' using errcode='40001'; end if;
 select * into saved from private.compile_job_provider_attempts a where a.attempt_id=p_attempt_id and a.job_id=p_job_id for update; if not found then raise exception 'compile provider attempt not found' using errcode='42501'; end if;
 if saved.payload_digest<>p_payload_digest then raise exception 'compile provider attempt replay conflict' using errcode='22023'; end if;
 digest:=encode(sha256(convert_to(p_response_json,'UTF8')),'hex');
 if saved.state='succeeded' then
  if saved.response_json<>p_response_json or saved.response_digest<>digest then raise exception 'compile provider response replay conflict' using errcode='22023'; end if;
 else update private.compile_job_provider_attempts a set state='succeeded',response_json=p_response_json,response_digest=digest,succeeded_at=clock_timestamp() where a.attempt_id=saved.attempt_id returning a.* into saved;
 end if;
 return query select saved.attempt_id,saved.job_id,saved.phase,saved.payload_digest,saved.units,saved.reserved_units,saved.state,false,saved.response_json,saved.response_digest;
end $$;

create function private.complete_compile_job(p_job_id uuid,p_claim_id uuid,p_table_version text,p_content_hash text,p_source_digest text,p_profile_digest text,p_artifact_key text)
returns table(job_id uuid,table_version text,content_hash text,source_digest text,profile_digest text,artifact_key text,completed_at timestamptz,status text)
language plpgsql volatile security definer set search_path='' as $$
declare job private.compile_jobs%rowtype; saved private.compile_job_completions%rowtype; expected_key text;
begin
 perform private.lock_merchant_identity(); select * into job from private.compile_jobs j where j.job_id=p_job_id for update; if not found then raise exception 'compile job not found' using errcode='42501'; end if;
 perform private.assert_compile_job_claim(job,p_claim_id);
 select * into saved from private.compile_job_completions c where c.job_id=p_job_id;
 if found then
  if (saved.table_version,saved.content_hash,saved.source_digest,saved.profile_digest,saved.artifact_key) is distinct from (p_table_version,p_content_hash,p_source_digest,p_profile_digest,p_artifact_key) then raise exception 'compile completion replay conflict' using errcode='22023'; end if;
  return query select saved.job_id,saved.table_version,saved.content_hash,saved.source_digest,saved.profile_digest,saved.artifact_key,saved.completed_at,'compiled'::text; return;
 end if;
 if job.status<>'held' then raise exception 'compile job is terminal' using errcode='40001'; end if;
 if p_table_version is distinct from job.table_version or p_content_hash is null or p_content_hash !~ '^[0-9a-f]{64}$' or p_source_digest is distinct from job.source_digest or p_profile_digest is distinct from job.profile_digest then raise exception 'invalid compile completion' using errcode='22023'; end if;
 expected_key:='clients/'||job.client_id||'/drafts/'||job.table_version||'.json'; if p_artifact_key is distinct from expected_key then raise exception 'compile artifact key is invalid' using errcode='22023'; end if;
 perform private.assert_compile_job_material(job); perform private.assert_compile_job_claim(job,p_claim_id);
 if job.source_snapshot->>'asOf' is distinct from to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') then raise exception 'compile UTC date changed' using errcode='40001'; end if;
 if exists(select 1 from private.compile_job_provider_attempts a where a.job_id=p_job_id and a.state<>'succeeded') then raise exception 'compile provider result is not durable' using errcode='40001'; end if;
 insert into private.compile_job_completions(job_id,table_version,content_hash,source_digest,profile_digest,artifact_key) values(p_job_id,p_table_version,p_content_hash,p_source_digest,p_profile_digest,p_artifact_key) returning * into saved;
 update private.compile_jobs j set status='compiled' where j.job_id=p_job_id;
 return query select saved.job_id,saved.table_version,saved.content_hash,saved.source_digest,saved.profile_digest,saved.artifact_key,saved.completed_at,'compiled'::text;
end $$;

create function private.read_compile_job_result(p_job_id uuid,p_claim_id uuid)
returns table(job_id uuid,status text,table_version text,content_hash text,source_digest text,profile_digest text,artifact_key text,completed_at timestamptz,failure_code text)
language plpgsql volatile security definer set search_path='' as $$
declare job private.compile_jobs%rowtype; saved private.compile_job_completions%rowtype;
begin
 perform private.lock_merchant_identity(); select * into job from private.compile_jobs j where j.job_id=p_job_id for share; if not found then raise exception 'compile job not found' using errcode='42501'; end if;
 perform private.assert_compile_job_claim(job,p_claim_id); select * into saved from private.compile_job_completions c where c.job_id=p_job_id;
 return query select job.job_id,job.status,job.table_version,saved.content_hash,saved.source_digest,saved.profile_digest,saved.artifact_key,saved.completed_at,job.failure_code;
end $$;

revoke all on table private.compile_job_provider_attempts,private.compile_job_completions from public,anon,authenticated,aisles_compile;
revoke all on function private.load_compile_job(uuid,uuid),private.guard_compile_attempt_ledger(),private.begin_compile_provider_attempt(uuid,uuid,text,text),private.finish_compile_provider_attempt(uuid,uuid,uuid,text,text),private.complete_compile_job(uuid,uuid,text,text,text,text,text),private.read_compile_job_result(uuid,uuid) from public,anon,authenticated;
grant execute on function private.claim_compile_job(uuid,text),private.load_compile_job(uuid,uuid),private.reserve_compile_units(uuid,uuid,text,text,integer),private.fail_compile_job(uuid,uuid,text,text),private.begin_compile_provider_attempt(uuid,uuid,text,text),private.finish_compile_provider_attempt(uuid,uuid,uuid,text,text),private.complete_compile_job(uuid,uuid,text,text,text,text,text),private.read_compile_job_result(uuid,uuid) to aisles_compile;

create or replace function private.claim_compile_job(p_job_id uuid,p_claim_request_id text)
returns table(claim_id uuid,job_id uuid,claim_version bigint) language plpgsql volatile security definer set search_path='' as $$
declare job private.compile_jobs%rowtype; binding private.compile_service_bindings%rowtype; saved private.compile_job_claims%rowtype;
begin
 perform private.lock_merchant_identity();
 select * into job from private.compile_jobs j where j.job_id=p_job_id for update;
 if not found then raise exception 'compile job not found' using errcode='42501'; end if;
 select * into binding from private.compile_service_binding(job.client_id);
 perform private.compile_job_requester_current(job);
 -- A completed instance may recover its exact claim, without granting work.
 if job.status='compiled' then
  select * into saved from private.compile_job_claims c where c.job_id=p_job_id;
  if not found or (saved.claim_request_id,saved.connection_identity,saved.role_oid) is distinct from (p_claim_request_id,binding.connection_identity,binding.role_oid) then raise exception 'compile claim replay conflict' using errcode='40001'; end if;
  return query select saved.claim_id,saved.job_id,saved.claim_version; return;
 end if;
 if job.status not in ('pending','held') then raise exception 'compile job is terminal' using errcode='40001'; end if;
 if p_claim_request_id is null or p_claim_request_id<>btrim(p_claim_request_id) or length(p_claim_request_id) not between 1 and 128 then raise exception 'invalid compile claim request' using errcode='22023'; end if;
 perform private.assert_compile_job_material(job);
 perform private.compile_service_binding(job.client_id);
 perform private.compile_job_requester_current(job);
 if job.source_snapshot->>'asOf' is distinct from to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') then raise exception 'compile UTC date changed' using errcode='40001'; end if;
 select * into saved from private.compile_job_claims c where c.job_id=p_job_id;
 if found then
  if (saved.claim_request_id,saved.connection_identity,saved.role_oid) is distinct from (p_claim_request_id,binding.connection_identity,binding.role_oid) then raise exception 'compile job already claimed' using errcode='40001'; end if;
 else
  if job.status<>'pending' then raise exception 'compile claim state is inconsistent' using errcode='40001'; end if;
  insert into private.compile_job_claims(job_id,claim_request_id,connection_identity,role_oid)
  values(job.job_id,p_claim_request_id,binding.connection_identity,binding.role_oid) returning * into saved;
  update private.compile_jobs j set status='held' where j.job_id=job.job_id;
 end if;
 return query select saved.claim_id,saved.job_id,saved.claim_version;
end $$;

