-- Membership writes are service operations. Caller-supplied approval labels and direct table writes are not.
revoke insert, update, delete on table public.memberships from authenticated;

create table private.membership_principal_counts (
  client_id text primary key references public.clients (id) on delete cascade,
  principal_count integer not null check (principal_count >= 0)
);

insert into private.membership_principal_counts (client_id, principal_count)
select c.id, count(m.user_id)::integer
from public.clients c
left join public.memberships m on m.client_id = c.id and m.role = 'principal'
group by c.id;

revoke all on table private.membership_principal_counts from public, anon, authenticated;

create function private.guard_membership_principals()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed integer;
begin
  if tg_op in ('UPDATE', 'DELETE') and auth.uid() is not null and old.user_id = auth.uid() then
    raise exception 'self membership change refused' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' and new.role = 'principal' then
    insert into private.membership_principal_counts (client_id, principal_count)
    values (new.client_id, 1)
    on conflict (client_id) do update
      set principal_count = membership_principal_counts.principal_count + 1;
  elsif tg_op = 'UPDATE' and old.role <> 'principal' and new.role = 'principal' then
    insert into private.membership_principal_counts (client_id, principal_count)
    values (new.client_id, 1)
    on conflict (client_id) do update
      set principal_count = membership_principal_counts.principal_count + 1;
  elsif (tg_op = 'DELETE' and old.role = 'principal')
    or (tg_op = 'UPDATE' and old.role = 'principal' and new.role <> 'principal') then
    update private.membership_principal_counts
    set principal_count = principal_count - 1
    where client_id = old.client_id and principal_count > 1;
    get diagnostics changed = row_count;
    if changed <> 1 then
      raise exception 'last principal removal refused' using errcode = '23514';
    end if;
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end
$$;

revoke all on function private.guard_membership_principals() from public, anon, authenticated;

create trigger memberships_guard_principals
before insert or update or delete on public.memberships
for each row execute function private.guard_membership_principals();

create table public.membership_merchant_authorizations (
  authorization_id uuid primary key default gen_random_uuid(),
  client_id text not null references public.clients (id),
  authorizing_user_id uuid not null references auth.users (id),
  authorizing_session_id uuid not null,
  target_user_id uuid not null references auth.users (id),
  target_role text not null check (target_role = 'merchant'),
  request_id text not null check (length(request_id) between 1 and 128 and request_id = btrim(request_id)),
  authorized_at timestamptz not null default now(),
  consumed_at timestamptz,
  consumed_by_user_id uuid references auth.users (id),
  consumed_by_session_id uuid,
  consumed_request_id text,
  constraint membership_merchant_authorizations_client_check
    check (length(client_id) between 1 and 128 and client_id = btrim(client_id)),
  constraint membership_merchant_authorizations_consumption_check check (
    (consumed_at is null and consumed_by_user_id is null and consumed_by_session_id is null and consumed_request_id is null)
    or
    (consumed_at is not null and consumed_by_user_id is not null and consumed_by_session_id is not null
      and consumed_request_id is not null and length(consumed_request_id) between 1 and 128
      and consumed_request_id = btrim(consumed_request_id))
  ),
  unique (client_id, authorizing_user_id, request_id)
);

create table public.membership_provisioning_audit (
  audit_id uuid primary key default gen_random_uuid(),
  client_id text not null references public.clients (id),
  actor_user_id uuid not null references auth.users (id),
  actor_session_id uuid not null,
  actor_role text not null check (actor_role = 'principal'),
  target_user_id uuid not null references auth.users (id),
  expected_role text check (expected_role is null or expected_role in ('operator', 'merchant', 'principal')),
  previous_role text check (previous_role is null or previous_role in ('operator', 'merchant', 'principal')),
  requested_role text check (requested_role is null or requested_role in ('operator', 'merchant', 'principal')),
  authorization_id uuid references public.membership_merchant_authorizations (authorization_id),
  authorizing_merchant_user_id uuid references auth.users (id),
  authorizing_merchant_session_id uuid,
  merchant_authorized_at timestamptz,
  request_id text not null check (length(request_id) between 1 and 128 and request_id = btrim(request_id)),
  applied_at timestamptz not null default now(),
  constraint membership_provisioning_audit_client_check
    check (length(client_id) between 1 and 128 and client_id = btrim(client_id)),
  constraint membership_provisioning_audit_authorization_check check (
    (requested_role = 'merchant' and authorization_id is not null and authorizing_merchant_user_id is not null
      and authorizing_merchant_session_id is not null and merchant_authorized_at is not null)
    or
    (requested_role is distinct from 'merchant' and authorization_id is null and authorizing_merchant_user_id is null
      and authorizing_merchant_session_id is null and merchant_authorized_at is null)
  ),
  unique (client_id, actor_user_id, request_id)
);

alter table public.membership_merchant_authorizations enable row level security;
alter table public.membership_provisioning_audit enable row level security;
revoke all on table public.membership_merchant_authorizations from public, anon, authenticated;
revoke all on table public.membership_provisioning_audit from public, anon, authenticated;

create function private.record_membership_merchant_authorization(
  p_client_id text,
  p_target_user_id uuid,
  p_request_id text
)
returns setof public.membership_merchant_authorizations
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor record;
  receipt public.membership_merchant_authorizations%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('membership-target:' || p_target_user_id::text, 0));
  select m.client_id, m.user_id, s.id as session_id, m.role
  into actor
  from public.memberships m
  join auth.sessions s on s.id = case
      when coalesce(auth.jwt() ->> 'session_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      then (auth.jwt() ->> 'session_id')::uuid
    end
    and s.user_id = m.user_id
  where m.user_id = auth.uid() and m.client_id = p_client_id and m.role = 'merchant'
    and (s.not_after is null or s.not_after > clock_timestamp())
  for share of m, s;

  if actor.role is distinct from 'merchant' then
    raise exception 'merchant authority required' using errcode = '42501';
  end if;
  if p_target_user_id is null or p_target_user_id = actor.user_id
    or p_request_id is null or length(p_request_id) not between 1 and 128 or p_request_id <> btrim(p_request_id) then
    raise exception 'invalid merchant authorization' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.memberships
    where user_id = p_target_user_id and role in ('operator', 'principal')
  ) then
    raise exception 'known agency identity cannot receive merchant authority' using errcode = '42501';
  end if;

  insert into public.membership_merchant_authorizations (
    client_id, authorizing_user_id, authorizing_session_id, target_user_id, target_role, request_id
  ) values (
    actor.client_id, actor.user_id, actor.session_id, p_target_user_id, 'merchant', p_request_id
  )
  on conflict (client_id, authorizing_user_id, request_id) do nothing
  returning * into receipt;

  if receipt.authorization_id is null then
    select * into receipt
    from public.membership_merchant_authorizations a
    where a.client_id = actor.client_id and a.authorizing_user_id = actor.user_id and a.request_id = p_request_id;
    if receipt.authorizing_session_id <> actor.session_id or receipt.target_user_id <> p_target_user_id
      or receipt.target_role <> 'merchant' then
      raise exception 'merchant authorization request conflict' using errcode = '22023';
    end if;
  end if;
  return next receipt;
end
$$;

create function public.record_membership_merchant_authorization(
  p_client_id text,
  p_target_user_id uuid,
  p_request_id text
)
returns setof public.membership_merchant_authorizations
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.record_membership_merchant_authorization(p_client_id, p_target_user_id, p_request_id)
$$;

create function private.provision_membership(
  p_client_id text,
  p_target_user_id uuid,
  p_expected_role text,
  p_requested_role text,
  p_request_id text,
  p_authorization_id uuid default null
)
returns setof public.membership_provisioning_audit
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor record;
  old_role text;
  receipt public.membership_provisioning_audit%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('membership-target:' || p_target_user_id::text, 0));
  select m.client_id, m.user_id, s.id as session_id, m.role
  into actor
  from public.memberships m
  join auth.sessions s on s.id = case
      when coalesce(auth.jwt() ->> 'session_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      then (auth.jwt() ->> 'session_id')::uuid
    end
    and s.user_id = m.user_id
  where m.user_id = auth.uid() and m.client_id = p_client_id and m.role = 'principal'
    and (s.not_after is null or s.not_after > clock_timestamp())
  for share of m, s;

  if actor.role is distinct from 'principal' then
    raise exception 'principal authority required' using errcode = '42501';
  end if;
  if p_target_user_id is null or p_target_user_id = actor.user_id
    or p_expected_role is not null and p_expected_role not in ('operator', 'merchant', 'principal')
    or p_requested_role is not null and p_requested_role not in ('operator', 'merchant', 'principal')
    or p_request_id is null or length(p_request_id) not between 1 and 128 or p_request_id <> btrim(p_request_id) then
    raise exception 'invalid membership provisioning request' using errcode = '22023';
  end if;

  select * into receipt
  from public.membership_provisioning_audit a
  where a.client_id = actor.client_id and a.actor_user_id = actor.user_id and a.request_id = p_request_id;
  if receipt.audit_id is not null then
    if receipt.target_user_id <> p_target_user_id
      or receipt.expected_role is distinct from p_expected_role
      or receipt.requested_role is distinct from p_requested_role
      or receipt.authorization_id is distinct from p_authorization_id then
      raise exception 'membership provisioning request conflict' using errcode = '22023';
    end if;
    return next receipt;
    return;
  end if;

  select role into old_role
  from public.memberships
  where client_id = actor.client_id and user_id = p_target_user_id
  for update;

  if old_role is distinct from p_expected_role then
    raise exception 'membership state conflict' using errcode = '40001';
  end if;

  if old_role = 'merchant' and p_requested_role is distinct from 'merchant' then
    raise exception 'merchant membership change requires a separate policy' using errcode = '42501';
  end if;
  if p_requested_role is null and old_role is null then
    raise exception 'membership not found' using errcode = '22023';
  end if;

  -- O1 forbids granting an agency identity M authority. No accepted identity-verification
  -- source exists yet; a current-membership absence check cannot establish that fact.
  if p_requested_role = 'merchant' then
    raise exception 'merchant identity verification required; provisioning unsupported' using errcode = '0A000';
  elsif p_authorization_id is not null then
    raise exception 'merchant authorization cannot approve an agency role' using errcode = '22023';
  end if;

  if p_requested_role is null then
    delete from public.memberships where client_id = actor.client_id and user_id = p_target_user_id;
  else
    insert into public.memberships (client_id, user_id, role)
    values (actor.client_id, p_target_user_id, p_requested_role)
    on conflict (user_id, client_id) do update set role = excluded.role;
  end if;

  insert into public.membership_provisioning_audit (
    client_id, actor_user_id, actor_session_id, actor_role, target_user_id, expected_role, previous_role,
    requested_role, authorization_id, authorizing_merchant_user_id, authorizing_merchant_session_id,
    merchant_authorized_at, request_id
  ) values (
    actor.client_id, actor.user_id, actor.session_id, actor.role, p_target_user_id, p_expected_role, old_role,
    p_requested_role, null, null, null, null, p_request_id
  ) returning * into receipt;

  return next receipt;
end
$$;

create function public.provision_membership(
  p_client_id text,
  p_target_user_id uuid,
  p_expected_role text,
  p_requested_role text,
  p_request_id text,
  p_authorization_id uuid default null
)
returns setof public.membership_provisioning_audit
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.provision_membership(
    p_client_id, p_target_user_id, p_expected_role, p_requested_role, p_request_id, p_authorization_id
  )
$$;

revoke all on function private.record_membership_merchant_authorization(text, uuid, text) from public, anon;
revoke all on function public.record_membership_merchant_authorization(text, uuid, text) from public, anon;
revoke all on function private.provision_membership(text, uuid, text, text, text, uuid) from public, anon;
revoke all on function public.provision_membership(text, uuid, text, text, text, uuid) from public, anon;
grant execute on function private.record_membership_merchant_authorization(text, uuid, text) to authenticated;
grant execute on function public.record_membership_merchant_authorization(text, uuid, text) to authenticated;
grant execute on function private.provision_membership(text, uuid, text, text, text, uuid) to authenticated;
grant execute on function public.provision_membership(text, uuid, text, text, text, uuid) to authenticated;
