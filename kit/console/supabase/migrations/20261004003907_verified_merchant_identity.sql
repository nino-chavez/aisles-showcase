-- O1.3: merchant authority is a support-verified identity fact, not a membership inference.
-- People, account links and support assignments are deployment-administration owned.
-- Designated support records verification evidence through the constrained RPCs below.

-- Rare identity writes serialize on one protected revision row. Updating (rather than
-- only advisory-locking) it also rejects stale REPEATABLE READ snapshots with 40001.
create table private.merchant_identity_revision (singleton boolean primary key check (singleton), revision bigint not null);
insert into private.merchant_identity_revision values (true, 0);
create function private.lock_merchant_identity() returns void
language sql volatile security definer set search_path = '' as $$
  update private.merchant_identity_revision set revision = revision + 1 where singleton
$$;
revoke all on function private.lock_merchant_identity() from public, anon, authenticated;

create table private.merchant_people (
  person_id uuid primary key default gen_random_uuid(),
  affiliation_status text not null check (affiliation_status in ('independent', 'agency', 'former_agency', 'unknown')),
  source_reference text not null check (length(source_reference) between 1 and 256 and source_reference = btrim(source_reference)),
  recorded_at timestamptz not null default clock_timestamp()
);

create table private.merchant_person_accounts (
  user_id uuid primary key references auth.users (id) on delete restrict,
  person_id uuid not null references private.merchant_people (person_id) on delete restrict,
  source_reference text not null check (length(source_reference) between 1 and 256 and source_reference = btrim(source_reference)),
  linked_at timestamptz not null default clock_timestamp()
);
create index merchant_person_accounts_person_id on private.merchant_person_accounts (person_id);

create table private.merchant_person_affiliation_history (
  history_id uuid primary key default gen_random_uuid(),
  person_id uuid not null references private.merchant_people (person_id) on delete restrict,
  affiliation_status text not null check (affiliation_status in ('independent', 'agency', 'former_agency', 'unknown')),
  source_reference text not null check (length(source_reference) between 1 and 256 and source_reference = btrim(source_reference)),
  recorded_at timestamptz not null default clock_timestamp()
);

create function private.record_merchant_person_affiliation_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.affiliation_status is distinct from old.affiliation_status
    or new.source_reference is distinct from old.source_reference then
    insert into private.merchant_person_affiliation_history (person_id, affiliation_status, source_reference)
    values (new.person_id, new.affiliation_status, new.source_reference);
  end if;
  return new;
end
$$;

create trigger merchant_people_affiliation_history
after insert or update of affiliation_status, source_reference on private.merchant_people
for each row execute function private.record_merchant_person_affiliation_history();

-- Account bindings are immutable in this first version. Identity corrections require
-- a separate reviewed administration path; deleting/relinking cannot erase history.
create function private.preserve_merchant_account_binding() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'account identity corrections require a separate policy' using errcode='42501';
end $$;
create trigger preserve_merchant_account_binding before update or delete on private.merchant_person_accounts
for each row execute function private.preserve_merchant_account_binding();

create table private.agency_account_history (
  user_id uuid primary key references auth.users(id) on delete restrict,
  source_reference text not null,
  recorded_at timestamptz not null default clock_timestamp()
);
insert into private.agency_account_history(user_id,source_reference)
select distinct user_id, 'existing agency membership' from public.memberships where role in ('operator','principal');
create function private.remember_agency_membership() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.role in ('operator','principal') then
    insert into private.agency_account_history(user_id,source_reference)
    values(new.user_id,'agency membership:' || new.client_id) on conflict(user_id) do nothing;
    update private.merchant_people p set affiliation_status='agency', source_reference='agency account membership'
    where p.person_id=(select a.person_id from private.merchant_person_accounts a where a.user_id=new.user_id);
  end if;
  return new;
end $$;
create trigger remember_agency_membership after insert or update on public.memberships
for each row execute function private.remember_agency_membership();
create function private.remember_linked_agency_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists(select 1 from private.agency_account_history h where h.user_id=new.user_id) then
    update private.merchant_people set affiliation_status='agency',source_reference='linked known agency account'
    where person_id=new.person_id;
  end if;
  return new;
end $$;
create trigger remember_linked_agency_account after insert on private.merchant_person_accounts
for each row execute function private.remember_linked_agency_account();

create function private.lock_merchant_people(p_users uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform p.person_id from private.merchant_people p
  where p.person_id in (select a.person_id from private.merchant_person_accounts a where a.user_id=any(p_users))
  order by p.person_id for share;
end $$;
revoke all on function private.lock_merchant_people(uuid[]) from public, anon, authenticated;
revoke all on function private.preserve_merchant_account_binding(), private.remember_agency_membership(), private.remember_linked_agency_account() from public, anon, authenticated;

create function private.person_for_account(p_user_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select a.person_id from private.merchant_person_accounts a where a.user_id = p_user_id
$$;

create function private.person_is_merchant_eligible(p_person_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p.affiliation_status = 'independent'
    and not exists (
      select 1 from private.merchant_person_affiliation_history h
      where h.person_id = p.person_id and h.affiliation_status in ('agency', 'former_agency')
    )
  from private.merchant_people p
  where p.person_id = p_person_id
$$;

create table private.support_verifier_capabilities (
  user_id uuid primary key references auth.users (id) on delete restrict,
  assigned_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz,
  source_reference text not null check (length(source_reference) between 1 and 256 and source_reference = btrim(source_reference))
);

create table private.merchant_verification_events (
  verification_id uuid primary key default gen_random_uuid(),
  event_sequence bigint generated always as identity unique,
  client_id text not null references public.clients (id) on delete restrict,
  target_person_id uuid not null references private.merchant_people (person_id) on delete restrict,
  target_user_id uuid not null references auth.users (id) on delete restrict,
  verifier_user_id uuid not null references auth.users (id) on delete restrict,
  verifier_person_id uuid not null references private.merchant_people (person_id) on delete restrict,
  verifier_session_id uuid not null,
  request_id text not null check (length(request_id) between 1 and 128 and request_id = btrim(request_id)),
  evidence_reference text not null check (length(evidence_reference) between 1 and 256 and evidence_reference = btrim(evidence_reference)),
  state text not null check (state in ('verified', 'withdrawn')),
  recorded_at timestamptz not null default clock_timestamp(),
  supersedes_verification_id uuid references private.merchant_verification_events (verification_id),
  unique (client_id, verifier_user_id, request_id)
);
create index merchant_verification_events_current on private.merchant_verification_events (client_id, target_person_id, recorded_at desc);

-- Only a successful grant binds membership to evidence. Existing M rows get no
-- automatic adoption. Re-verification alone never restores a withdrawn grant.
create table private.merchant_membership_verifications (
  client_id text not null references public.clients(id),
  user_id uuid not null references auth.users(id),
  verification_id uuid not null references private.merchant_verification_events(verification_id),
  primary key(client_id,user_id)
);
alter table public.membership_merchant_authorizations
  add column target_verification_id uuid references private.merchant_verification_events(verification_id),
  add column authorizer_verification_id uuid references private.merchant_verification_events(verification_id);

create table private.merchant_bootstrap_states (
  client_id text primary key references public.clients (id) on delete restrict,
  state text not null check (state in ('fresh', 'established', 'legacy_unknown')),
  recorded_at timestamptz not null default clock_timestamp(),
  established_at timestamptz,
  constraint merchant_bootstrap_states_established check (
    (state = 'established' and established_at is not null) or (state <> 'established' and established_at is null)
  )
);

-- Existing client IDs have an unknown history and must never be relabelled fresh.
insert into private.merchant_bootstrap_states (client_id, state)
select c.id, 'legacy_unknown' from public.clients c;

create function private.mark_new_merchant_bootstrap_state()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.merchant_bootstrap_states (client_id, state) values (new.id, 'fresh');
  return new;
end
$$;

create trigger clients_mark_new_merchant_bootstrap_state
after insert on public.clients
for each row execute function private.mark_new_merchant_bootstrap_state();

create function private.close_merchant_bootstrap_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.role='merchant' then
    update private.merchant_bootstrap_states set state='established',established_at=clock_timestamp()
    where client_id=new.client_id and state='fresh';
  end if;
  return new;
end $$;
create trigger close_merchant_bootstrap_history after insert or update on public.memberships
for each row execute function private.close_merchant_bootstrap_history();
revoke all on function private.close_merchant_bootstrap_history(), private.mark_new_merchant_bootstrap_state() from public, anon, authenticated;

create function private.current_verified_merchant_verification(p_client_id text, p_person_id uuid)
returns setof private.merchant_verification_events
language sql
stable
security definer
set search_path = ''
as $$
  select e.*
  from private.merchant_verification_events e
  where e.client_id = p_client_id and e.target_person_id = p_person_id
  order by e.event_sequence desc
  limit 1
$$;

create function private.has_current_merchant_verification(p_client_id text, p_person_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.person_is_merchant_eligible(p_person_id)
    and (select e.state = 'verified'
      from private.merchant_verification_events e
      where e.client_id = p_client_id and e.target_person_id = p_person_id
      order by e.event_sequence desc limit 1)
$$;

create function private.has_verified_merchant_authority(p_client_id text, p_user_id uuid, p_session_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    join auth.sessions s on s.id = p_session_id and s.user_id = m.user_id
    join private.merchant_person_accounts a on a.user_id = m.user_id
    join private.merchant_membership_verifications b on b.client_id=m.client_id and b.user_id=m.user_id
    join lateral private.current_verified_merchant_verification(m.client_id,a.person_id) e on e.verification_id=b.verification_id and e.state='verified'
    where m.client_id = p_client_id and m.user_id = p_user_id and m.role = 'merchant'
      and (s.not_after is null or s.not_after > clock_timestamp())
      and private.has_current_merchant_verification(p_client_id, a.person_id)
  )
$$;

create or replace function private.member_role(target_client text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select m.role
  from public.memberships m
  where m.user_id = auth.uid() and m.client_id = target_client
    and (m.role <> 'merchant' or private.has_verified_merchant_authority(target_client, m.user_id,
      case when coalesce(auth.jwt() ->> 'session_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        then (auth.jwt() ->> 'session_id')::uuid end))
$$;

create or replace function private.current_operator_control_authority(p_client_id text)
returns table (client_id text, user_id uuid, session_id uuid, role text)
language sql stable security definer set search_path = ''
as $$
  select m.client_id, m.user_id, s.id, m.role
  from public.memberships m
  join auth.sessions s on s.id = case when coalesce(auth.jwt() ->> 'session_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      then (auth.jwt() ->> 'session_id')::uuid end and s.user_id = m.user_id
  where auth.uid() is not null and m.user_id = auth.uid() and m.client_id = p_client_id
    and m.role in ('operator', 'merchant', 'principal') and private.member_role(p_client_id) = m.role
    and (s.not_after is null or s.not_after > clock_timestamp())
    and length(p_client_id) between 1 and 128 and p_client_id = btrim(p_client_id)
$$;

create function private.current_support_verifier_authority()
returns table (user_id uuid, person_id uuid, session_id uuid)
language plpgsql volatile security definer set search_path = ''
as $$
begin
  return query select c.user_id, a.person_id, s.id
  from private.support_verifier_capabilities c
  join private.merchant_person_accounts a on a.user_id = c.user_id
  join auth.sessions s on s.id = case when coalesce(auth.jwt() ->> 'session_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      then (auth.jwt() ->> 'session_id')::uuid end and s.user_id = c.user_id
  where c.user_id = auth.uid() and c.revoked_at is null and (s.not_after is null or s.not_after > clock_timestamp())
  for share of c, a, s;
end
$$;

create function private.record_support_merchant_verification(p_client_id text, p_target_user_id uuid, p_evidence_reference text, p_request_id text)
returns setof private.merchant_verification_events
language plpgsql security definer set search_path = ''
as $$
declare verifier record; target_person uuid; receipt private.merchant_verification_events%rowtype;
begin
  perform private.lock_merchant_identity();
  select * into verifier from private.current_support_verifier_authority();
  perform private.lock_merchant_people(array[auth.uid()]);
  perform private.lock_merchant_people(array[p_target_user_id]);
  select a.person_id into target_person from private.merchant_person_accounts a where a.user_id = p_target_user_id for share;
  if verifier.user_id is null then raise exception 'support verifier authority required' using errcode = '42501'; end if;
  if p_client_id is null or length(p_client_id) not between 1 and 128 or p_client_id <> btrim(p_client_id)
    or p_target_user_id is null or p_request_id is null or length(p_request_id) not between 1 and 128 or p_request_id <> btrim(p_request_id)
    or p_evidence_reference is null or length(p_evidence_reference) not between 1 and 256 or p_evidence_reference <> btrim(p_evidence_reference) then
    raise exception 'invalid support verification request' using errcode = '22023'; end if;
  if target_person is null or target_person = verifier.person_id or private.person_is_merchant_eligible(target_person) is not true then
    raise exception 'merchant identity is ineligible for verification' using errcode = '42501'; end if;
  insert into private.merchant_verification_events (client_id,target_person_id,target_user_id,verifier_user_id,verifier_person_id,verifier_session_id,request_id,evidence_reference,state)
  values (p_client_id,target_person,p_target_user_id,verifier.user_id,verifier.person_id,verifier.session_id,p_request_id,p_evidence_reference,'verified')
  on conflict (client_id,verifier_user_id,request_id) do nothing returning * into receipt;
  if receipt.verification_id is null then
    select * into receipt from private.merchant_verification_events e where e.client_id=p_client_id and e.verifier_user_id=verifier.user_id and e.request_id=p_request_id;
    if receipt.target_user_id <> p_target_user_id or receipt.evidence_reference <> p_evidence_reference or receipt.state <> 'verified' then
      raise exception 'support verification request conflict' using errcode = '22023'; end if;
  end if;
  return next receipt;
end
$$;

create function public.record_support_merchant_verification(p_client_id text, p_target_user_id uuid, p_evidence_reference text, p_request_id text)
returns setof private.merchant_verification_events
language sql volatile security invoker set search_path = ''
as $$ select * from private.record_support_merchant_verification($1,$2,$3,$4) $$;

create function private.withdraw_support_merchant_verification(p_verification_id uuid, p_evidence_reference text, p_request_id text)
returns setof private.merchant_verification_events
language plpgsql security definer set search_path = ''
as $$
declare verifier record; prior private.merchant_verification_events%rowtype; receipt private.merchant_verification_events%rowtype;
begin
  perform private.lock_merchant_identity();
  select * into verifier from private.current_support_verifier_authority();
  perform private.lock_merchant_people(array[auth.uid()]);
  if verifier.user_id is null then raise exception 'support verifier authority required' using errcode = '42501'; end if;
  if p_verification_id is null or p_request_id is null or length(p_request_id) not between 1 and 128 or p_request_id <> btrim(p_request_id)
    or p_evidence_reference is null or length(p_evidence_reference) not between 1 and 256 or p_evidence_reference <> btrim(p_evidence_reference) then
    raise exception 'invalid support withdrawal request' using errcode = '22023'; end if;
  select * into prior from private.merchant_verification_events where verification_id=p_verification_id for share;
  if prior.verification_id is null then raise exception 'verification not found' using errcode = '22023'; end if;
  select * into receipt from private.merchant_verification_events e
    where e.client_id=prior.client_id and e.verifier_user_id=verifier.user_id and e.request_id=p_request_id;
  if receipt.verification_id is not null then
    if receipt.supersedes_verification_id is distinct from prior.verification_id or receipt.state<>'withdrawn' or receipt.evidence_reference<>p_evidence_reference then
      raise exception 'support withdrawal request conflict' using errcode='22023'; end if;
    return next receipt; return;
  end if;
  if prior.state <> 'verified' or prior.verification_id is distinct from
    (select e.verification_id from private.current_verified_merchant_verification(prior.client_id,prior.target_person_id) e) then
    raise exception 'verification state conflict' using errcode='40001'; end if;
  insert into private.merchant_verification_events (client_id,target_person_id,target_user_id,verifier_user_id,verifier_person_id,verifier_session_id,request_id,evidence_reference,state,supersedes_verification_id)
  values (prior.client_id,prior.target_person_id,prior.target_user_id,verifier.user_id,verifier.person_id,verifier.session_id,p_request_id,p_evidence_reference,'withdrawn',prior.verification_id)
  on conflict (client_id,verifier_user_id,request_id) do nothing returning * into receipt;
  if receipt.verification_id is null then
    select * into receipt from private.merchant_verification_events e where e.client_id=prior.client_id and e.verifier_user_id=verifier.user_id and e.request_id=p_request_id;
    if receipt.supersedes_verification_id <> prior.verification_id or receipt.state <> 'withdrawn' or receipt.evidence_reference <> p_evidence_reference then
      raise exception 'support withdrawal request conflict' using errcode = '22023'; end if;
  end if;
  return next receipt;
end
$$;

create function public.withdraw_support_merchant_verification(p_verification_id uuid, p_evidence_reference text, p_request_id text)
returns setof private.merchant_verification_events
language sql volatile security invoker set search_path = ''
as $$ select * from private.withdraw_support_merchant_verification($1,$2,$3) $$;

alter table public.membership_provisioning_audit add column verification_id uuid references private.merchant_verification_events (verification_id);
alter table public.membership_provisioning_audit drop constraint membership_provisioning_audit_authorization_check;
alter table public.membership_provisioning_audit add constraint membership_provisioning_audit_authorization_check check (
  (requested_role = 'merchant' and authorization_id is not null and verification_id is not null and authorizing_merchant_user_id is not null and authorizing_merchant_session_id is not null and merchant_authorized_at is not null)
  or (requested_role is distinct from 'merchant' and authorization_id is null and verification_id is null and authorizing_merchant_user_id is null and authorizing_merchant_session_id is null and merchant_authorized_at is null)
);

create or replace function private.record_membership_merchant_authorization(p_client_id text, p_target_user_id uuid, p_request_id text)
returns setof public.membership_merchant_authorizations
language plpgsql security definer set search_path = ''
as $$
declare actor record; target_person uuid; receipt public.membership_merchant_authorizations%rowtype;
begin
  perform private.lock_merchant_identity();
  perform pg_advisory_xact_lock(hashtextextended('merchant-store:' || coalesce(p_client_id,''), 0));
  perform pg_advisory_xact_lock(hashtextextended('membership-target:' || p_target_user_id::text, 0));
  select m.client_id,m.user_id,s.id as session_id,m.role into actor from public.memberships m join auth.sessions s on s.id = case when coalesce(auth.jwt() ->> 'session_id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then (auth.jwt() ->> 'session_id')::uuid end and s.user_id=m.user_id
    where m.user_id=auth.uid() and m.client_id=p_client_id and m.role='merchant' and (s.not_after is null or s.not_after>clock_timestamp()) for share of m,s;
  perform private.lock_merchant_people(array[actor.user_id,p_target_user_id]);
  if actor.role is distinct from 'merchant' or not private.has_verified_merchant_authority(p_client_id,actor.user_id,actor.session_id) then raise exception 'merchant authority required' using errcode='42501'; end if;
  if p_target_user_id is null or p_target_user_id=actor.user_id or p_request_id is null or length(p_request_id) not between 1 and 128 or p_request_id<>btrim(p_request_id) then raise exception 'invalid merchant authorization' using errcode='22023'; end if;
  select * into receipt from public.membership_merchant_authorizations a where a.client_id=actor.client_id and a.authorizing_user_id=actor.user_id and a.request_id=p_request_id;
  if receipt.authorization_id is not null then
    if receipt.authorizing_session_id<>actor.session_id or receipt.target_user_id<>p_target_user_id or receipt.target_role<>'merchant' then raise exception 'merchant authorization request conflict' using errcode='22023'; end if;
    return next receipt; return;
  end if;
  perform private.lock_merchant_people(array[actor.user_id,p_target_user_id]);
  select a.person_id into target_person from private.merchant_person_accounts a where a.user_id=p_target_user_id for share;
  if target_person is null or private.has_current_merchant_verification(p_client_id,target_person) is not true then raise exception 'merchant identity verification required' using errcode='42501'; end if;
  insert into public.membership_merchant_authorizations(client_id,authorizing_user_id,authorizing_session_id,target_user_id,target_role,request_id,target_verification_id,authorizer_verification_id)
  values(actor.client_id,actor.user_id,actor.session_id,p_target_user_id,'merchant',p_request_id,
    (select e.verification_id from private.current_verified_merchant_verification(p_client_id,target_person) e),
    (select b.verification_id from private.merchant_membership_verifications b where b.client_id=p_client_id and b.user_id=actor.user_id))
  on conflict(client_id,authorizing_user_id,request_id) do nothing returning * into receipt;
  return next receipt;
end
$$;

create or replace function private.provision_membership(p_client_id text,p_target_user_id uuid,p_expected_role text,p_requested_role text,p_request_id text,p_authorization_id uuid default null)
returns setof public.membership_provisioning_audit
language plpgsql security definer set search_path = ''
as $$
declare actor record; old_role text; receipt public.membership_provisioning_audit%rowtype; authz public.membership_merchant_authorizations%rowtype; target_person uuid; verification private.merchant_verification_events%rowtype;
begin
  perform private.lock_merchant_identity();
  perform pg_advisory_xact_lock(hashtextextended('merchant-store:' || coalesce(p_client_id,''), 0));
  perform pg_advisory_xact_lock(hashtextextended('membership-target:' || p_target_user_id::text, 0));
  select m.client_id,m.user_id,s.id as session_id,m.role into actor from public.memberships m join auth.sessions s on s.id=case when coalesce(auth.jwt()->>'session_id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then (auth.jwt()->>'session_id')::uuid end and s.user_id=m.user_id where m.user_id=auth.uid() and m.client_id=p_client_id and m.role='principal' and (s.not_after is null or s.not_after>clock_timestamp()) for share of m,s;
  if actor.role is distinct from 'principal' then raise exception 'principal authority required' using errcode='42501'; end if;
  if p_target_user_id is null or p_target_user_id=actor.user_id or p_expected_role is not null and p_expected_role not in ('operator','merchant','principal') or p_requested_role is not null and p_requested_role not in ('operator','merchant','principal') or p_request_id is null or length(p_request_id) not between 1 and 128 or p_request_id<>btrim(p_request_id) then raise exception 'invalid membership provisioning request' using errcode='22023'; end if;
  select * into receipt from public.membership_provisioning_audit a where a.client_id=actor.client_id and a.actor_user_id=actor.user_id and a.request_id=p_request_id;
  if receipt.audit_id is not null then if receipt.target_user_id<>p_target_user_id or receipt.expected_role is distinct from p_expected_role or receipt.requested_role is distinct from p_requested_role or receipt.authorization_id is distinct from p_authorization_id then raise exception 'membership provisioning request conflict' using errcode='22023'; end if; return next receipt; return; end if;
  select role into old_role from public.memberships where client_id=actor.client_id and user_id=p_target_user_id for update;
  if old_role is distinct from p_expected_role then raise exception 'membership state conflict' using errcode='40001'; end if;
  if old_role='merchant' and p_requested_role is distinct from 'merchant' then raise exception 'merchant membership change requires a separate policy' using errcode='42501'; end if;
  if p_requested_role is null and old_role is null then raise exception 'membership not found' using errcode='22023'; end if;
  if p_requested_role='merchant' then
    perform private.lock_merchant_people(array[actor.user_id,p_target_user_id]);
    select a.person_id into target_person from private.merchant_person_accounts a where a.user_id=p_target_user_id for share;
    select * into authz from public.membership_merchant_authorizations a where a.authorization_id=p_authorization_id and a.client_id=actor.client_id and a.target_user_id=p_target_user_id and a.target_role='merchant' for update;
    select * into verification from private.current_verified_merchant_verification(actor.client_id,target_person) for share;
    if authz.authorization_id is null or authz.consumed_at is not null or target_person is null or private.has_current_merchant_verification(actor.client_id,target_person) is not true then raise exception 'merchant identity verification or authorization required' using errcode='42501'; end if;
    perform private.lock_merchant_people(array[authz.authorizing_user_id]);
    perform m.user_id from public.memberships m join auth.sessions s on s.user_id=m.user_id and s.id=authz.authorizing_session_id
      where m.client_id=actor.client_id and m.user_id=authz.authorizing_user_id for share of m,s;
    if authz.target_verification_id is distinct from verification.verification_id or authz.authorizer_verification_id is distinct from
      (select b.verification_id from private.merchant_membership_verifications b where b.client_id=actor.client_id and b.user_id=authz.authorizing_user_id) then
      raise exception 'merchant verification changed since authorization' using errcode='42501'; end if;
    if not private.has_verified_merchant_authority(actor.client_id,authz.authorizing_user_id,authz.authorizing_session_id) then raise exception 'merchant authorization is no longer current' using errcode='42501'; end if;
    if private.person_for_account(actor.user_id) is null or private.person_for_account(actor.user_id)=target_person or verification.verifier_person_id=target_person or verification.verifier_person_id=private.person_for_account(actor.user_id) then raise exception 'independent verifier required' using errcode='42501'; end if;
    update public.membership_merchant_authorizations set consumed_at=clock_timestamp(),consumed_by_user_id=actor.user_id,consumed_by_session_id=actor.session_id,consumed_request_id=p_request_id where authorization_id=authz.authorization_id;
  elsif p_authorization_id is not null then raise exception 'merchant authorization cannot approve an agency role' using errcode='22023'; end if;
  if p_requested_role is null then delete from public.memberships where client_id=actor.client_id and user_id=p_target_user_id; else insert into public.memberships(client_id,user_id,role) values(actor.client_id,p_target_user_id,p_requested_role) on conflict(user_id,client_id) do update set role=excluded.role; end if;
  if p_requested_role='merchant' then
    insert into private.merchant_membership_verifications(client_id,user_id,verification_id)
    values(actor.client_id,p_target_user_id,verification.verification_id)
    on conflict(client_id,user_id) do update set verification_id=excluded.verification_id;
  end if;
  insert into public.membership_provisioning_audit(client_id,actor_user_id,actor_session_id,actor_role,target_user_id,expected_role,previous_role,requested_role,authorization_id,verification_id,authorizing_merchant_user_id,authorizing_merchant_session_id,merchant_authorized_at,request_id)
  values(actor.client_id,actor.user_id,actor.session_id,actor.role,p_target_user_id,p_expected_role,old_role,p_requested_role,case when p_requested_role='merchant' then authz.authorization_id end,case when p_requested_role='merchant' then verification.verification_id end,case when p_requested_role='merchant' then authz.authorizing_user_id end,case when p_requested_role='merchant' then authz.authorizing_session_id end,case when p_requested_role='merchant' then authz.authorized_at end,p_request_id) returning * into receipt;
  return next receipt;
end
$$;

create table private.merchant_bootstrap_receipts (
  receipt_id uuid primary key default gen_random_uuid(), client_id text not null references public.clients(id), actor_user_id uuid not null references auth.users(id), actor_session_id uuid not null,
  target_user_id uuid not null references auth.users(id), expected_role text check(expected_role is null or expected_role in ('operator','merchant','principal')),
  verification_id uuid not null references private.merchant_verification_events(verification_id), request_id text not null check(length(request_id) between 1 and 128 and request_id=btrim(request_id)), applied_at timestamptz not null default clock_timestamp(), unique(client_id,actor_user_id,request_id)
);

create function private.bootstrap_verified_merchant(p_client_id text,p_target_user_id uuid,p_expected_role text,p_request_id text)
returns setof private.merchant_bootstrap_receipts
language plpgsql security definer set search_path = ''
as $$
declare actor record; bootstrap_state private.merchant_bootstrap_states%rowtype; target_person uuid; verification private.merchant_verification_events%rowtype; old_role text; receipt private.merchant_bootstrap_receipts%rowtype;
begin
  perform private.lock_merchant_identity();
  perform pg_advisory_xact_lock(hashtextextended('merchant-store:' || coalesce(p_client_id,''),0)); perform pg_advisory_xact_lock(hashtextextended('membership-target:' || p_target_user_id::text,0));
  select m.client_id,m.user_id,s.id as session_id,m.role into actor from public.memberships m join auth.sessions s on s.id=case when coalesce(auth.jwt()->>'session_id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then (auth.jwt()->>'session_id')::uuid end and s.user_id=m.user_id where m.user_id=auth.uid() and m.client_id=p_client_id and m.role='principal' and (s.not_after is null or s.not_after>clock_timestamp()) for share of m,s;
  if actor.role is distinct from 'principal' then raise exception 'principal authority required' using errcode='42501'; end if;
  if p_target_user_id is null or p_target_user_id=actor.user_id or p_expected_role is not null and p_expected_role not in ('operator','merchant','principal') or p_request_id is null or length(p_request_id) not between 1 and 128 or p_request_id<>btrim(p_request_id) then raise exception 'invalid merchant bootstrap request' using errcode='22023'; end if;
  select * into receipt from private.merchant_bootstrap_receipts r where r.client_id=actor.client_id and r.actor_user_id=actor.user_id and r.request_id=p_request_id;
  if receipt.receipt_id is not null then if receipt.target_user_id<>p_target_user_id or receipt.expected_role is distinct from p_expected_role then raise exception 'merchant bootstrap request conflict' using errcode='22023'; end if; return next receipt; return; end if;
  select * into bootstrap_state from private.merchant_bootstrap_states where client_id=actor.client_id for update;
  if bootstrap_state.state is distinct from 'fresh' then raise exception 'merchant bootstrap is not eligible' using errcode='42501'; end if;
  if exists(select 1 from public.memberships where client_id=actor.client_id and role='merchant') then raise exception 'merchant bootstrap is not eligible' using errcode='42501'; end if;
  select role into old_role from public.memberships where client_id=actor.client_id and user_id=p_target_user_id for update;
  if old_role is distinct from p_expected_role then raise exception 'membership state conflict' using errcode='40001'; end if;
  perform private.lock_merchant_people(array[actor.user_id,p_target_user_id]);
  select a.person_id into target_person from private.merchant_person_accounts a where a.user_id=p_target_user_id for share;
  select * into verification from private.current_verified_merchant_verification(actor.client_id,target_person) for share;
  if private.person_for_account(actor.user_id) is null or private.person_for_account(actor.user_id)=target_person or target_person is null or private.has_current_merchant_verification(actor.client_id,target_person) is not true or verification.verifier_person_id=target_person or verification.verifier_person_id=private.person_for_account(actor.user_id) then raise exception 'current independent merchant verification required' using errcode='42501'; end if;
  insert into public.memberships(client_id,user_id,role) values(actor.client_id,p_target_user_id,'merchant') on conflict(user_id,client_id) do update set role='merchant';
  insert into private.merchant_membership_verifications(client_id,user_id,verification_id)
  values(actor.client_id,p_target_user_id,verification.verification_id);
  update private.merchant_bootstrap_states set state='established',established_at=clock_timestamp() where client_id=actor.client_id and state='fresh';
  insert into private.merchant_bootstrap_receipts(client_id,actor_user_id,actor_session_id,target_user_id,expected_role,verification_id,request_id) values(actor.client_id,actor.user_id,actor.session_id,p_target_user_id,p_expected_role,verification.verification_id,p_request_id) returning * into receipt;
  return next receipt;
end
$$;

create function public.bootstrap_verified_merchant(p_client_id text,p_target_user_id uuid,p_expected_role text,p_request_id text)
returns setof private.merchant_bootstrap_receipts language sql volatile security invoker set search_path = ''
as $$ select * from private.bootstrap_verified_merchant($1,$2,$3,$4) $$;

create or replace function private.record_operator_control_approval(
  p_client_id text,
  p_request_id text,
  p_scope text,
  p_zone_id text,
  p_off_action_id text
)
returns setof public.operator_control_approvals
language plpgsql
security definer
set search_path = ''
as $$
declare
  authority record;
  receipt public.operator_control_approvals%rowtype;
begin
  perform private.lock_merchant_identity();
  perform private.lock_merchant_people(array[auth.uid()]);
  perform m.user_id from public.memberships m join auth.sessions s on s.user_id=m.user_id
    where m.client_id=p_client_id and m.user_id=auth.uid() and s.id::text=auth.jwt()->>'session_id' for share of m,s;
  select * into authority from private.current_operator_control_authority(p_client_id);
  if authority.role is distinct from 'merchant' then
    raise exception 'merchant authority required' using errcode = '42501';
  end if;

  if p_request_id is null or length(p_request_id) not between 1 and 128 or p_request_id <> btrim(p_request_id)
    or p_off_action_id is null or length(p_off_action_id) not between 1 and 128 or p_off_action_id <> btrim(p_off_action_id)
    or p_scope not in ('program', 'zone')
    or (p_scope = 'program' and p_zone_id is not null)
    or (p_scope = 'zone' and (p_zone_id is null or length(p_zone_id) not between 1 and 128 or p_zone_id <> btrim(p_zone_id))) then
    raise exception 'invalid approval request' using errcode = '22023';
  end if;

  insert into public.operator_control_approvals (client_id, user_id, session_id, request_id, scope, zone_id, off_action_id)
  values (authority.client_id, authority.user_id, authority.session_id, p_request_id, p_scope, p_zone_id, p_off_action_id)
  on conflict (client_id, user_id, request_id) do nothing
  returning * into receipt;

  if receipt.approval_id is null then
    select * into receipt
    from public.operator_control_approvals a
    where a.client_id = authority.client_id and a.user_id = authority.user_id and a.request_id = p_request_id;
    if receipt.session_id <> authority.session_id or receipt.scope <> p_scope
      or receipt.zone_id is distinct from p_zone_id or receipt.off_action_id <> p_off_action_id then
      raise exception 'approval request conflict' using errcode = '22023';
    end if;
  end if;
  return next receipt;
end
$$;


revoke all on all tables in schema private from public, anon, authenticated;
revoke all on function private.record_merchant_person_affiliation_history() from public, anon, authenticated;
revoke all on function private.person_for_account(uuid) from public, anon, authenticated;
revoke all on function private.person_is_merchant_eligible(uuid) from public, anon, authenticated;
revoke all on function private.current_verified_merchant_verification(text,uuid) from public, anon, authenticated;
revoke all on function private.has_current_merchant_verification(text,uuid) from public, anon, authenticated;
revoke all on function private.has_verified_merchant_authority(text,uuid,uuid) from public, anon, authenticated;
revoke all on function private.current_support_verifier_authority() from public, anon, authenticated;
revoke all on function private.record_support_merchant_verification(text,uuid,text,text) from public, anon, authenticated;
revoke all on function private.withdraw_support_merchant_verification(uuid,text,text) from public, anon, authenticated;
revoke all on function private.bootstrap_verified_merchant(text,uuid,text,text) from public, anon, authenticated;
revoke all on function public.record_support_merchant_verification(text,uuid,text,text) from public, anon;
revoke all on function public.withdraw_support_merchant_verification(uuid,text,text) from public, anon;
revoke all on function public.bootstrap_verified_merchant(text,uuid,text,text) from public, anon;
grant execute on function public.record_support_merchant_verification(text,uuid,text,text) to authenticated;
grant execute on function public.withdraw_support_merchant_verification(uuid,text,text) to authenticated;
grant execute on function public.bootstrap_verified_merchant(text,uuid,text,text) to authenticated;
grant execute on function private.record_support_merchant_verification(text,uuid,text,text) to authenticated;
grant execute on function private.withdraw_support_merchant_verification(uuid,text,text) to authenticated;
grant execute on function private.bootstrap_verified_merchant(text,uuid,text,text) to authenticated;
