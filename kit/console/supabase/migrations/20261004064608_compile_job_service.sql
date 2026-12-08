-- Durable compiler-job admission. This migration intentionally creates no LOGIN
-- identity, binding, or active profile: provisioning stays outside this boundary.
do $$ begin
 if not exists(select 1 from pg_roles where rolname='aisles_compile') then
  create role aisles_compile nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
 end if;
 if exists(select 1 from pg_roles where rolname='aisles_compile' and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls)) then
  raise exception 'aisles_compile must be a restricted NOLOGIN group';
 end if;
end $$;

create table private.compile_profiles (
 profile_id uuid primary key default gen_random_uuid(), client_id text not null references public.clients(id) on delete restrict,
 profile_key text not null check(length(btrim(profile_key)) between 1 and 128), profile_version text not null check(length(btrim(profile_version)) between 1 and 128),
 catalog_snapshot_id text not null check(length(btrim(catalog_snapshot_id)) between 1 and 256),
 provider_request_identity text not null check(length(btrim(provider_request_identity)) between 1 and 256), provider_request_version text not null check(length(btrim(provider_request_version)) between 1 and 128),
 timeout_ms integer not null check(timeout_ms between 1 and 600000), permitted_attempts integer not null check(permitted_attempts between 1 and 32), provider_unit_cap integer not null check(provider_unit_cap between 1 and 1000000),
 profile_digest text not null check(profile_digest ~ '^[0-9a-f]{64}$'), created_at timestamptz not null default clock_timestamp(),
 unique(client_id,profile_key,profile_version)
);
create table private.compile_profile_heads (client_id text primary key references public.clients(id) on delete restrict, profile_id uuid not null references private.compile_profiles(profile_id) on delete restrict);
create function private.forbid_compile_profile_mutation() returns trigger language plpgsql security definer set search_path='' as $$ begin raise exception 'compile profiles are immutable' using errcode='42501'; end $$;
create trigger compile_profiles_immutable before update or delete on private.compile_profiles for each row execute function private.forbid_compile_profile_mutation();
create table private.compile_service_bindings (
 connection_identity name primary key, role_oid oid not null, client_id text not null references public.clients(id) on delete restrict, capability_reference text not null check(length(btrim(capability_reference)) between 1 and 256), bound_at timestamptz not null default clock_timestamp()
);
create table private.compile_jobs (
 job_id uuid primary key default gen_random_uuid(), table_version text not null unique default gen_random_uuid()::text, client_id text not null references public.clients(id) on delete restrict,
 requester_user_id uuid not null references auth.users(id) on delete restrict, requester_session_id uuid not null, request_id text not null check(length(btrim(request_id)) between 1 and 128),
 input_id uuid not null references private.copy_compile_inputs(input_id) on delete restrict, source_import_id uuid not null references private.copy_import_requests(import_id) on delete restrict, source_hash text not null check(source_hash ~ '^[0-9a-f]{64}$'), source_digest text not null check(source_digest ~ '^[0-9a-f]{64}$'), source_snapshot jsonb not null,
 profile_id uuid not null references private.compile_profiles(profile_id) on delete restrict, profile_snapshot jsonb not null, profile_digest text not null check(profile_digest ~ '^[0-9a-f]{64}$'), request_payload jsonb not null, requested_at timestamptz not null default clock_timestamp(), status text not null default 'pending' check(status in ('pending','held','failed')), failed_at timestamptz, failure_key text, failure_code text, reserved_units integer not null default 0 check(reserved_units >= 0),
 unique(client_id,requester_user_id,request_id), check((status='failed') = (failed_at is not null)), check((status='failed') = (failure_key is not null and failure_code is not null)), check(status='failed' or (failure_key is null and failure_code is null)), check(status<>'pending' or reserved_units=0)
);
create table private.compile_job_claims (
 claim_id uuid primary key default gen_random_uuid(), job_id uuid not null unique references private.compile_jobs(job_id) on delete restrict,
 claim_request_id text not null check(length(btrim(claim_request_id)) between 1 and 128), connection_identity name not null, role_oid oid not null, claim_version bigint not null default 1 check(claim_version=1), claimed_at timestamptz not null default clock_timestamp(), unique(job_id,claim_request_id)
);
create table private.compile_job_reservations (
 reservation_id uuid primary key default gen_random_uuid(), job_id uuid not null references private.compile_jobs(job_id) on delete restrict, reservation_key text not null check(length(btrim(reservation_key)) between 1 and 128), payload_digest text not null check(payload_digest ~ '^[0-9a-f]{64}$'), units integer not null check(units>0), reserved_units_after integer not null check(reserved_units_after>=units), reserved_at timestamptz not null default clock_timestamp(), unique(job_id,reservation_key)
);
create function private.guard_compile_job_ledger() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' or tg_table_name<>'compile_jobs' then raise exception 'compile ledger identity is immutable' using errcode='42501'; end if;
 if (to_jsonb(new)-array['status','failed_at','failure_key','failure_code','reserved_units']) is distinct from
    (to_jsonb(old)-array['status','failed_at','failure_key','failure_code','reserved_units']) then
  raise exception 'compile job identity is immutable' using errcode='42501';
 end if;
 if old.status='failed' or (old.status='pending' and new.status<>'held') or (old.status='held' and new.status not in ('held','failed'))
  or new.reserved_units<old.reserved_units or new.reserved_units>(new.profile_snapshot->>'providerUnitCap')::integer
  or (new.status<>'held' and new.reserved_units<>old.reserved_units) then
  raise exception 'compile ledger transition refused' using errcode='40001';
 end if;
 return new;
end $$;
create trigger compile_jobs_ledger before update or delete on private.compile_jobs for each row execute function private.guard_compile_job_ledger();
create trigger compile_claims_ledger before update or delete on private.compile_job_claims for each row execute function private.guard_compile_job_ledger();
create trigger compile_reservations_ledger before update or delete on private.compile_job_reservations for each row execute function private.guard_compile_job_ledger();

revoke all on table private.compile_profiles,private.compile_profile_heads,private.compile_service_bindings,private.compile_jobs,private.compile_job_claims,private.compile_job_reservations from public,anon,authenticated,aisles_compile;

create function private.compile_service_binding(p_client_id text)
returns private.compile_service_bindings language plpgsql volatile security definer set search_path='' as $$
declare binding private.compile_service_bindings%rowtype;
begin
 -- SECURITY DEFINER changes current_user. Only the actual connection identity
 -- and its provisioned OID can authorize this call, never JWT/GUC/SET ROLE.
 select b.* into binding from private.compile_service_bindings b join pg_roles r on r.rolname=b.connection_identity and r.oid=b.role_oid
 where b.client_id=p_client_id and b.connection_identity=session_user and r.rolcanlogin and not r.rolsuper and not r.rolbypassrls and not r.rolcreaterole and not r.rolcreatedb and not r.rolreplication and pg_has_role(session_user,'aisles_compile','USAGE') for share of b;
 if not found then raise exception 'compile service identity is not bound' using errcode='42501'; end if;
 return binding;
end $$;

create function private.compile_job_requester_current(p_job private.compile_jobs) returns void
language plpgsql volatile security definer set search_path='' as $$
begin
 perform 1 from public.memberships m join auth.sessions s on s.id=p_job.requester_session_id and s.user_id=m.user_id
 where m.client_id=p_job.client_id and m.user_id=p_job.requester_user_id and m.role in ('operator','principal') and (s.not_after is null or s.not_after>clock_timestamp()) for share of m,s;
 if not found then raise exception 'compile requester authority is no longer current' using errcode='42501'; end if;
 -- A row can remain unchanged while its expiry passes during a lock wait.
 if not exists(select 1 from auth.sessions s where s.id=p_job.requester_session_id and s.user_id=p_job.requester_user_id and (s.not_after is null or s.not_after>clock_timestamp())) then
  raise exception 'compile requester authority is no longer current' using errcode='42501';
 end if;
end $$;

create function private.compile_profile_snapshot(p_client_id text)
returns table(profile_id uuid,snapshot jsonb,profile_digest text) language plpgsql volatile security definer set search_path='' as $$
declare profile private.compile_profiles%rowtype;
begin
 select p.* into profile from private.compile_profile_heads h join private.compile_profiles p on p.profile_id=h.profile_id and p.client_id=h.client_id where h.client_id=p_client_id for share of h,p;
 if not found then raise exception 'current reviewed compile profile is required' using errcode='23514'; end if;
 snapshot:=jsonb_build_object('profileId',profile.profile_id,'profileKey',profile.profile_key,'profileVersion',profile.profile_version,'catalogSnapshotId',profile.catalog_snapshot_id,'providerRequestIdentity',profile.provider_request_identity,'providerRequestVersion',profile.provider_request_version,'timeoutMs',profile.timeout_ms,'permittedAttempts',profile.permitted_attempts,'providerUnitCap',profile.provider_unit_cap);
 if encode(sha256(convert_to(snapshot::text,'UTF8')),'hex')<>profile.profile_digest then raise exception 'compile profile digest is inconsistent' using errcode='23514'; end if;
 profile_id:=profile.profile_id; profile_digest:=profile.profile_digest; return next;
end $$;

-- Current source and profile are checked under locks. Historical status reads and
-- recording a terminal failure may still work after source/profile replacement.
create function private.assert_compile_job_material(p_job private.compile_jobs) returns void
language plpgsql volatile security definer set search_path='' as $$
declare input_row private.copy_compile_inputs%rowtype; receipt record; profile record; material record;
begin
 select * into input_row from private.copy_compile_inputs i where i.input_id=p_job.input_id and i.client_id=p_job.client_id for share;
 if not found then raise exception 'compile input not found' using errcode='42501'; end if;
 perform 1 from private.copy_import_heads h where h.client_id=p_job.client_id for share;
 perform 1 from private.copy_approval_submissions s where s.client_id=p_job.client_id for share;
 perform 1 from private.copy_approval_contexts c where c.client_id=p_job.client_id for share;
 perform 1 from private.copy_approval_validations v where v.client_id=p_job.client_id for share;
 select * into profile from private.compile_profile_snapshot(p_job.client_id);
 if (profile.profile_id,profile.snapshot,profile.profile_digest) is distinct from (p_job.profile_id,p_job.profile_snapshot,p_job.profile_digest) then
  raise exception 'compile profile is no longer current' using errcode='40001';
 end if;
 select * into receipt from private.read_copy_compile_input_row(input_row);
 select * into material from private.current_copy_compile_material(p_job.client_id);
 if not found or input_row.snapshot is distinct from material.snapshot then
  raise exception 'compile source is no longer current' using errcode='40001';
 end if;
 if jsonb_typeof(input_row.snapshot->'copyVariants') is distinct from 'array' then
  raise exception 'compile copy variants are invalid' using errcode='40001';
 end if;
 if jsonb_array_length(input_row.snapshot->'copyVariants')=0
  or input_row.snapshot->>'asOf' is distinct from to_char(input_row.as_of,'YYYY-MM-DD') then
  raise exception 'compile snapshot calendar or copy variants are invalid' using errcode='40001';
 end if;
 if receipt.current is distinct from true or (input_row.source_import_id,input_row.source_hash,input_row.digest,input_row.snapshot) is distinct from
  (p_job.source_import_id,p_job.source_hash,p_job.source_digest,p_job.source_snapshot)
  or encode(sha256(convert_to(input_row.snapshot::text,'UTF8')),'hex')<>input_row.digest
  or input_row.snapshot->>'sourceImportId' is distinct from input_row.source_import_id::text
  or input_row.snapshot->>'sourceHash' is distinct from input_row.source_hash then
  raise exception 'compile source is no longer current' using errcode='40001';
 end if;
 if input_row.as_of<>(clock_timestamp() at time zone 'UTC')::date then raise exception 'compile UTC date changed' using errcode='40001'; end if;
end $$;

create function private.saved_compile_job(p_job private.compile_jobs)
returns table(job_id uuid,table_version text,client_id text,request_id text,input_id uuid,source_import_id uuid,source_hash text,source_digest text,profile_id uuid,profile_digest text,requested_at timestamptz,status text,failed_at timestamptz,failure_code text,reserved_units integer)
language sql stable security definer set search_path='' as $$ select p_job.job_id,p_job.table_version,p_job.client_id,p_job.request_id,p_job.input_id,p_job.source_import_id,p_job.source_hash,p_job.source_digest,p_job.profile_id,p_job.profile_digest,p_job.requested_at,p_job.status,p_job.failed_at,p_job.failure_code,p_job.reserved_units $$;

create function private.request_compile_job(p_client_id text,p_request_id text,p_input_id uuid)
returns table(job_id uuid,table_version text,client_id text,request_id text,input_id uuid,source_import_id uuid,source_hash text,source_digest text,profile_id uuid,profile_digest text,requested_at timestamptz,status text,failed_at timestamptz,failure_code text,reserved_units integer)
language plpgsql volatile security definer set search_path='' as $$
declare actor record; saved private.compile_jobs%rowtype; input_row private.copy_compile_inputs%rowtype; input_receipt record; profile record; material record; new_job private.compile_jobs%rowtype; payload jsonb;
begin
 perform private.lock_merchant_identity(); select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal'],false);
 if p_request_id is null or p_request_id<>btrim(p_request_id) or length(p_request_id) not between 1 and 128 or p_input_id is null then raise exception 'invalid compile job request' using errcode='22023'; end if;
 payload:=jsonb_build_object('requestId',p_request_id,'inputId',p_input_id);
 select * into saved from private.compile_jobs j where j.client_id=p_client_id and j.requester_user_id=actor.user_id and j.request_id=p_request_id;
 if found then if saved.request_payload<>payload then raise exception 'compile job replay conflict' using errcode='22023'; end if; perform private.assert_compile_job_material(saved); perform private.copy_approval_actor(p_client_id,array['operator','principal']); return query select * from private.saved_compile_job(saved); return; end if;
 select * into input_row from private.copy_compile_inputs i where i.client_id=p_client_id and i.input_id=p_input_id for share;
 if not found then raise exception 'compile input not found' using errcode='42501'; end if;
 select * into input_receipt from private.read_copy_compile_input_row(input_row);
 if not input_receipt.current or (case when jsonb_typeof(input_row.snapshot->'copyVariants')='array' then jsonb_array_length(input_row.snapshot->'copyVariants') else 0 end)=0 then raise exception 'compile input is not current' using errcode='40001'; end if;
 select * into profile from private.compile_profile_snapshot(p_client_id);
 select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal']);
 select * into input_receipt from private.read_copy_compile_input_row(input_row);
 if not input_receipt.current then raise exception 'compile input changed while waiting' using errcode='40001'; end if;
 new_job.client_id:=p_client_id; new_job.input_id:=input_row.input_id;
 new_job.source_import_id:=input_row.source_import_id; new_job.source_hash:=input_row.source_hash;
 new_job.source_digest:=input_row.digest; new_job.source_snapshot:=input_row.snapshot;
 new_job.profile_id:=profile.profile_id; new_job.profile_snapshot:=profile.snapshot; new_job.profile_digest:=profile.profile_digest;
 perform private.assert_compile_job_material(new_job);
 select * into actor from private.copy_approval_actor(p_client_id,array['operator','principal']);
 if input_row.as_of<>(clock_timestamp() at time zone 'UTC')::date then raise exception 'compile UTC date changed' using errcode='40001'; end if;
 insert into private.compile_jobs(client_id,requester_user_id,requester_session_id,request_id,input_id,source_import_id,source_hash,source_digest,source_snapshot,profile_id,profile_snapshot,profile_digest,request_payload)
 values(p_client_id,actor.user_id,actor.session_id,p_request_id,p_input_id,input_row.source_import_id,input_row.source_hash,input_row.digest,input_row.snapshot,profile.profile_id,profile.snapshot,profile.profile_digest,payload) returning * into new_job;
 return query select * from private.saved_compile_job(new_job);
end $$;

create function private.read_compile_job(p_client_id text,p_job_id uuid)
returns table(job_id uuid,table_version text,client_id text,request_id text,input_id uuid,source_import_id uuid,source_hash text,source_digest text,profile_id uuid,profile_digest text,requested_at timestamptz,status text,failed_at timestamptz,failure_code text,reserved_units integer)
language plpgsql volatile security definer set search_path='' as $$ declare saved private.compile_jobs%rowtype; begin
 perform private.lock_merchant_identity(); perform private.copy_approval_actor(p_client_id,array['operator','principal'],false); select * into saved from private.compile_jobs j where j.client_id=p_client_id and j.job_id=p_job_id; if not found then raise exception 'compile job not found' using errcode='42501'; end if; perform private.copy_approval_actor(p_client_id,array['operator','principal']); return query select * from private.saved_compile_job(saved); end $$;

create function private.claim_compile_job(p_job_id uuid,p_claim_request_id text)
returns table(claim_id uuid,job_id uuid,claim_version bigint) language plpgsql volatile security definer set search_path='' as $$
declare job private.compile_jobs%rowtype; binding private.compile_service_bindings%rowtype; saved private.compile_job_claims%rowtype;
begin
 perform private.lock_merchant_identity();
 select * into job from private.compile_jobs j where j.job_id=p_job_id for update;
 if not found then raise exception 'compile job not found' using errcode='42501'; end if;
 select * into binding from private.compile_service_binding(job.client_id);
 perform private.compile_job_requester_current(job);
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

-- Called only inside a globally serialized service operation. It checks the
-- stored claim against this connection and the person who requested this job.
create function private.assert_compile_job_claim(p_job private.compile_jobs,p_claim_id uuid) returns void
language plpgsql volatile security definer set search_path='' as $$
declare claim private.compile_job_claims%rowtype; binding private.compile_service_bindings%rowtype;
begin
 select * into claim from private.compile_job_claims c where c.claim_id=p_claim_id and c.job_id=p_job.job_id for share;
 if not found then raise exception 'compile claim not found' using errcode='42501'; end if;
 select * into binding from private.compile_service_binding(p_job.client_id);
 if (claim.connection_identity,claim.role_oid) is distinct from (binding.connection_identity,binding.role_oid) then raise exception 'compile claim identity changed' using errcode='42501'; end if;
 perform private.compile_job_requester_current(p_job);
end $$;

create function private.load_compile_job(p_job_id uuid,p_claim_id uuid)
returns table(job_id uuid,table_version text,source_snapshot jsonb,source_snapshot_json text,source_digest text,profile_snapshot jsonb,profile_snapshot_json text,profile_digest text,status text)
language plpgsql volatile security definer set search_path='' as $$
declare job private.compile_jobs%rowtype;
begin
 perform private.lock_merchant_identity();
 select * into job from private.compile_jobs j where j.job_id=p_job_id for share;
 perform private.assert_compile_job_claim(job,p_claim_id);
 if job.status<>'held' then raise exception 'compile job is terminal' using errcode='40001'; end if;
 perform private.assert_compile_job_material(job);
 perform private.assert_compile_job_claim(job,p_claim_id);
 if job.source_snapshot->>'asOf' is distinct from to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') then raise exception 'compile UTC date changed' using errcode='40001'; end if;
 return query select job.job_id,job.table_version,job.source_snapshot,job.source_snapshot::text,job.source_digest,job.profile_snapshot,job.profile_snapshot::text,job.profile_digest,job.status;
end $$;

create function private.reserve_compile_units(p_job_id uuid,p_claim_id uuid,p_reservation_key text,p_payload_digest text,p_units integer)
returns table(reservation_id uuid,job_id uuid,units integer,reserved_units integer) language plpgsql volatile security definer set search_path='' as $$
declare job private.compile_jobs%rowtype; saved private.compile_job_reservations%rowtype; cap integer;
begin
 perform private.lock_merchant_identity();
 select * into job from private.compile_jobs j where j.job_id=p_job_id for update;
 perform private.assert_compile_job_claim(job,p_claim_id);
 if job.status<>'held' then raise exception 'compile job is terminal' using errcode='40001'; end if;
 if p_reservation_key is null or p_reservation_key<>btrim(p_reservation_key) or length(p_reservation_key) not between 1 and 128
  or p_payload_digest is null or p_payload_digest !~ '^[0-9a-f]{64}$' or p_units is null or p_units<=0 then raise exception 'invalid compile reservation' using errcode='22023'; end if;
 perform private.assert_compile_job_material(job);
 perform private.assert_compile_job_claim(job,p_claim_id);
 if job.source_snapshot->>'asOf' is distinct from to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') then raise exception 'compile UTC date changed' using errcode='40001'; end if;
 select * into saved from private.compile_job_reservations r where r.job_id=p_job_id and r.reservation_key=p_reservation_key;
 if found then
  if saved.payload_digest<>p_payload_digest or saved.units<>p_units then raise exception 'compile reservation replay conflict' using errcode='22023'; end if;
 else
  cap:=(job.profile_snapshot->>'providerUnitCap')::integer;
  -- Subtraction avoids integer overflow even for a hostile direct SQL caller.
  if cap is null or p_units>cap-job.reserved_units then raise exception 'compile provider cap exceeded' using errcode='23514'; end if;
  update private.compile_jobs j set reserved_units=j.reserved_units+p_units where j.job_id=p_job_id returning * into job;
  insert into private.compile_job_reservations(job_id,reservation_key,payload_digest,units,reserved_units_after)
  values(p_job_id,p_reservation_key,p_payload_digest,p_units,job.reserved_units) returning * into saved;
 end if;
 return query select saved.reservation_id,saved.job_id,saved.units,saved.reserved_units_after;
end $$;

create function private.fail_compile_job(p_job_id uuid,p_claim_id uuid,p_failure_key text,p_failure_code text)
returns table(job_id uuid,status text,failed_at timestamptz,failure_code text) language plpgsql volatile security definer set search_path='' as $$
declare job private.compile_jobs%rowtype;
begin
 perform private.lock_merchant_identity();
 select * into job from private.compile_jobs j where j.job_id=p_job_id for update;
 perform private.assert_compile_job_claim(job,p_claim_id);
 if p_failure_key is null or p_failure_key<>btrim(p_failure_key) or length(p_failure_key) not between 1 and 128 or p_failure_code is null or p_failure_code<>btrim(p_failure_code) or length(p_failure_code) not between 1 and 128 then raise exception 'invalid compile failure' using errcode='22023'; end if;
 if job.status='failed' then
  if job.failure_key<>p_failure_key or job.failure_code<>p_failure_code then raise exception 'compile failure replay conflict' using errcode='22023'; end if;
 else
  if job.status<>'held' then raise exception 'compile claim state is inconsistent' using errcode='40001'; end if;
  update private.compile_jobs j set status='failed',failed_at=clock_timestamp(),failure_key=p_failure_key,failure_code=p_failure_code where j.job_id=p_job_id returning * into job;
 end if;
 return query select job.job_id,job.status,job.failed_at,job.failure_code;
end $$;

revoke all on function private.guard_compile_job_ledger(),private.assert_compile_job_material(private.compile_jobs),private.assert_compile_job_claim(private.compile_jobs,uuid),private.forbid_compile_profile_mutation(),private.compile_service_binding(text),private.compile_job_requester_current(private.compile_jobs),private.compile_profile_snapshot(text),private.saved_compile_job(private.compile_jobs),private.request_compile_job(text,text,uuid),private.read_compile_job(text,uuid),private.claim_compile_job(uuid,text),private.load_compile_job(uuid,uuid),private.reserve_compile_units(uuid,uuid,text,text,integer),private.fail_compile_job(uuid,uuid,text,text) from public,anon,authenticated;
grant usage on schema private to aisles_compile; grant execute on function private.claim_compile_job(uuid,text),private.load_compile_job(uuid,uuid),private.reserve_compile_units(uuid,uuid,text,text,integer),private.fail_compile_job(uuid,uuid,text,text) to aisles_compile;
create function public.request_compile_job(p_client_id text,p_request_id text,p_input_id uuid) returns table(job_id uuid,table_version text,client_id text,request_id text,input_id uuid,source_import_id uuid,source_hash text,source_digest text,profile_id uuid,profile_digest text,requested_at timestamptz,status text,failed_at timestamptz,failure_code text,reserved_units integer) language sql volatile security invoker set search_path='' as $$ select * from private.request_compile_job(p_client_id,p_request_id,p_input_id) $$;
create function public.read_compile_job(p_client_id text,p_job_id uuid) returns table(job_id uuid,table_version text,client_id text,request_id text,input_id uuid,source_import_id uuid,source_hash text,source_digest text,profile_id uuid,profile_digest text,requested_at timestamptz,status text,failed_at timestamptz,failure_code text,reserved_units integer) language sql volatile security invoker set search_path='' as $$ select * from private.read_compile_job(p_client_id,p_job_id) $$;
revoke all on function public.request_compile_job(text,text,uuid),public.read_compile_job(text,uuid) from public,anon; grant execute on function public.request_compile_job(text,text,uuid),public.read_compile_job(text,uuid) to authenticated;

grant execute on function private.request_compile_job(text,text,uuid),private.read_compile_job(text,uuid) to authenticated;
