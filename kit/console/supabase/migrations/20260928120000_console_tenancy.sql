-- Console tenancy (04 §10; ADR-0010, "Tenancy"). Tenancy lives in the database: every table has row-level
-- security, and the helpers the policies call sit in a private schema that the API does not expose.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

create table public.clients (
  id text primary key,
  name text not null
);

create table public.memberships (
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null references public.clients (id) on delete cascade,
  role text not null check (role in ('operator', 'merchant', 'principal')),
  primary key (user_id, client_id)
);

-- The caller's role for one client, or null. Security definer, so it reads memberships without recursing into
-- their own policies; an empty search_path and fully qualified names, as ADR-0010 requires.
create function private.member_role(target_client text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select m.role
  from public.memberships m
  where m.user_id = auth.uid() and m.client_id = target_client
$$;

revoke all on function private.member_role(text) from public;
grant execute on function private.member_role(text) to authenticated;

alter table public.clients enable row level security;
alter table public.memberships enable row level security;

-- anon gets nothing. authenticated gets only the operations a policy below allows; clients are created by
-- migrations and the service, never through the API, so no insert, update or delete is granted on them.
revoke all on public.clients from anon, authenticated;
revoke all on public.memberships from anon, authenticated;
grant select on public.clients to authenticated;
grant select, insert, update, delete on public.memberships to authenticated;

create policy clients_select_members on public.clients
  for select to authenticated
  using (private.member_role(id) is not null);

-- A user reads their own memberships; a principal also reads its clients' memberships, to manage them.
create policy memberships_select on public.memberships
  for select to authenticated
  using (user_id = auth.uid() or private.member_role(client_id) = 'principal');

-- Only a principal of the client adds, changes or removes memberships for it, and never its own row, so
-- nobody changes their own role (principals included).
create policy memberships_insert_by_principal on public.memberships
  for insert to authenticated
  with check (private.member_role(client_id) = 'principal' and user_id <> auth.uid());

create policy memberships_update_by_principal on public.memberships
  for update to authenticated
  using (private.member_role(client_id) = 'principal' and user_id <> auth.uid())
  with check (private.member_role(client_id) = 'principal' and user_id <> auth.uid());

create policy memberships_delete_by_principal on public.memberships
  for delete to authenticated
  using (private.member_role(client_id) = 'principal' and user_id <> auth.uid());
