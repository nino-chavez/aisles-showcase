create function private.current_operator_control_authority(p_client_id text)
returns table (client_id text, user_id uuid, session_id uuid, role text)
language sql
stable
security definer
set search_path = ''
as $$
  select m.client_id, m.user_id, s.id, m.role
  from public.memberships m
  join auth.sessions s
    on s.id = case
      when coalesce(auth.jwt() ->> 'session_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      then (auth.jwt() ->> 'session_id')::uuid
    end
   and s.user_id = m.user_id
  where auth.uid() is not null
    and m.user_id = auth.uid()
    and m.client_id = p_client_id
    and m.role in ('operator', 'merchant', 'principal')
    and (s.not_after is null or s.not_after > now())
    and length(p_client_id) between 1 and 128
    and p_client_id = btrim(p_client_id)
$$;

revoke all on function private.current_operator_control_authority(text) from public, anon;
grant execute on function private.current_operator_control_authority(text) to authenticated;

create function public.operator_control_authority(p_client_id text)
returns table (client_id text, user_id uuid, session_id uuid, role text)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.current_operator_control_authority(p_client_id)
$$;

revoke all on function public.operator_control_authority(text) from public, anon;
grant execute on function public.operator_control_authority(text) to authenticated;

create table public.operator_control_approvals (
  approval_id uuid primary key default gen_random_uuid(),
  client_id text not null references public.clients (id),
  user_id uuid not null references auth.users (id),
  session_id uuid not null,
  request_id text not null check (length(request_id) between 1 and 128 and request_id = btrim(request_id)),
  scope text not null check (scope in ('program', 'zone')),
  zone_id text check (zone_id is null or (length(zone_id) between 1 and 128 and zone_id = btrim(zone_id))),
  off_action_id text not null check (length(off_action_id) between 1 and 128 and off_action_id = btrim(off_action_id)),
  approved_at timestamptz not null default now(),
  constraint operator_control_approvals_client_id_check check (length(client_id) between 1 and 128 and client_id = btrim(client_id)),
  constraint operator_control_approvals_zone_scope_check check ((scope = 'program' and zone_id is null) or (scope = 'zone' and zone_id is not null)),
  unique (client_id, user_id, request_id)
);

alter table public.operator_control_approvals enable row level security;
revoke all on table public.operator_control_approvals from anon, authenticated;
grant select on table public.operator_control_approvals to authenticated;

create policy operator_control_approvals_select_member
on public.operator_control_approvals for select to authenticated
using (user_id = auth.uid() and private.member_role(client_id) is not null);

create function private.record_operator_control_approval(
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

revoke all on function private.record_operator_control_approval(text, text, text, text, text) from public, anon;
grant execute on function private.record_operator_control_approval(text, text, text, text, text) to authenticated;

create function public.record_operator_control_approval(
  p_client_id text,
  p_request_id text,
  p_scope text,
  p_zone_id text,
  p_off_action_id text
)
returns setof public.operator_control_approvals
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.record_operator_control_approval(p_client_id, p_request_id, p_scope, p_zone_id, p_off_action_id)
$$;

revoke all on function public.record_operator_control_approval(text, text, text, text, text) from public, anon;
grant execute on function public.record_operator_control_approval(text, text, text, text, text) to authenticated;
