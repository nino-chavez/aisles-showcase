-- A Console-local terminal denial happens before Core is allowed to load final
-- report evidence or admit the command. Keep its minimal receipt separate from
-- Core's control-request ledger; it contains no report, review, or evidence ID.
-- Provenance is an authenticated RPC role check, not proof that a Console HTTP
-- request or fully qualified final-close command occurred.
create table public.final_close_role_refusals (
  refusal_id uuid primary key default gen_random_uuid(),
  client_id text not null references public.clients (id),
  actor_user_id uuid not null references auth.users (id),
  actor_session_id uuid not null,
  source text not null check (source = 'authenticated_rpc'),
  action text not null check (action = 'finalClose'),
  reason text not null check (reason = 'principal_role_required'),
  request_id text not null check (length(request_id) between 1 and 128 and request_id = btrim(request_id)),
  refused_at timestamptz not null default clock_timestamp(),
  constraint final_close_role_refusals_client_check check (length(client_id) between 1 and 128 and client_id = btrim(client_id)),
  unique (client_id, actor_user_id, request_id, action)
);

alter table public.final_close_role_refusals enable row level security;
revoke all on table public.final_close_role_refusals from public, anon, authenticated;
grant select on table public.final_close_role_refusals to authenticated;

create policy final_close_role_refusals_select_actor
on public.final_close_role_refusals for select to authenticated
using (actor_user_id = auth.uid() and exists (
  select 1 from private.current_operator_control_authority(client_id) a
  where a.user_id = actor_user_id
));

create function private.record_final_close_role_refusal(p_client_id text, p_request_id text)
returns setof public.final_close_role_refusals
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  authority record;
  receipt public.final_close_role_refusals%rowtype;
begin
  perform set_config('statement_timeout', '5000ms', true);
  perform set_config('lock_timeout', '1000ms', true);
  perform private.lock_merchant_identity();
  perform private.lock_merchant_people(array[auth.uid()]);
  perform m.user_id from public.memberships m join auth.sessions s on s.user_id=m.user_id
    where m.client_id=p_client_id and m.user_id=auth.uid() and s.id::text=auth.jwt()->>'session_id' for share of m,s;
  select * into authority from private.current_operator_control_authority(p_client_id);
  if authority.role is distinct from 'operator' and authority.role is distinct from 'merchant' then
    raise exception 'nonprincipal operator authority required' using errcode = '42501';
  end if;
  if p_request_id is null or length(p_request_id) not between 1 and 128 or p_request_id <> btrim(p_request_id) then
    raise exception 'invalid final close refusal request' using errcode = '22023';
  end if;

  insert into public.final_close_role_refusals (client_id, actor_user_id, actor_session_id, source, action, reason, request_id)
  values (authority.client_id, authority.user_id, authority.session_id, 'authenticated_rpc', 'finalClose', 'principal_role_required', p_request_id)
  on conflict (client_id, actor_user_id, request_id, action) do nothing
  returning * into receipt;

  if receipt.refusal_id is null then
    select * into receipt
    from public.final_close_role_refusals r
    where r.client_id = authority.client_id
      and r.actor_user_id = authority.user_id
      and r.request_id = p_request_id
      and r.action = 'finalClose';
    if receipt.actor_session_id <> authority.session_id or receipt.reason <> 'principal_role_required' then
      raise exception 'final close refusal request conflict' using errcode = '22023';
    end if;
  end if;
  return next receipt;
end
$$;

revoke all on function private.record_final_close_role_refusal(text, text) from public, anon;
grant execute on function private.record_final_close_role_refusal(text, text) to authenticated;

create function public.record_final_close_role_refusal(p_client_id text, p_request_id text)
returns setof public.final_close_role_refusals
language sql
volatile
security invoker
set search_path = ''
as $$
  select * from private.record_final_close_role_refusal(p_client_id, p_request_id)
$$;

revoke all on function public.record_final_close_role_refusal(text, text) from public, anon;
grant execute on function public.record_final_close_role_refusal(text, text) to authenticated;
