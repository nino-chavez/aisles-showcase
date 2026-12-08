-- Use the identity revision shared lock that conflicts with the canonical
-- merchant-withdrawal update, then lock the actor's concrete authority rows.
-- No identity fact is changed by a read or by admitting a safe summary.
create function private.lock_console_refusal_store_authority(p_client_id text, p_user_id uuid, p_session_id uuid)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare actor_role text;
begin
  perform 1 from private.merchant_identity_revision where singleton for share;
  perform a.user_id from private.merchant_person_accounts a
    join private.merchant_people p on p.person_id = a.person_id
    where a.user_id = p_user_id for share of a,p;
  select m.role into actor_role from public.memberships m
    join auth.sessions s on s.id = p_session_id and s.user_id = m.user_id
    where m.client_id = p_client_id and m.user_id = p_user_id
      and m.role in ('operator','merchant','principal')
      and (s.not_after is null or s.not_after > clock_timestamp())
    for share of m,s;
  if not found then return false; end if;
  if actor_role = 'merchant' then
    perform b.verification_id from private.merchant_membership_verifications b
      join private.merchant_verification_events e on e.verification_id = b.verification_id
      where b.client_id = p_client_id and b.user_id = p_user_id for share of b,e;
    return private.has_verified_merchant_authority(p_client_id,p_user_id,p_session_id);
  end if;
  return true;
end
$$;
revoke all on function private.lock_console_refusal_store_authority(text,uuid,uuid) from public,anon,authenticated;

-- Console HTTP refusals that happen before Core admits a command. This table is
-- deliberately private to browser roles; the authenticated reader below returns
-- only a safe same-store Activity projection.
create table public.console_refusal_audit (
  event_id uuid primary key,
  actor_user_id uuid not null references auth.users (id),
  actor_session_id uuid not null,
  attempted_client_id text not null check (length(attempted_client_id) between 1 and 128 and attempted_client_id = btrim(attempted_client_id)),
  requested_activity_client_id text,
  activity_client_id text references public.clients (id),
  source text not null check (source = 'console_http'),
  action text not null check (action in ('controls_request', 'finalClose')),
  reason text not null check (reason in ('invalid_request', 'store_authority_refused', 'final_close_evidence_refused')),
  refused_at timestamptz not null default clock_timestamp(),
  constraint console_refusal_audit_activity_target_check check (activity_client_id is null or activity_client_id = attempted_client_id)
);

create index console_refusal_audit_activity_order on public.console_refusal_audit (activity_client_id, refused_at desc, event_id desc) where activity_client_id is not null;

alter table public.console_refusal_audit enable row level security;
revoke all on table public.console_refusal_audit from public, anon, authenticated;

create function private.record_console_refusal_audit(
  p_event_id uuid,
  p_actor_user_id uuid,
  p_actor_session_id uuid,
  p_attempted_client_id text,
  p_activity_client_id text,
  p_action text,
  p_reason text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  existing public.console_refusal_audit%rowtype;
  visible_client_id text;
begin
  perform set_config('statement_timeout', '5000ms', true);
  perform set_config('lock_timeout', '1000ms', true);

  if p_event_id is null or p_actor_user_id is null or p_actor_session_id is null
    or p_attempted_client_id is null or length(p_attempted_client_id) not between 1 and 128 or p_attempted_client_id <> btrim(p_attempted_client_id)
    or (p_activity_client_id is not null and (p_activity_client_id <> p_attempted_client_id or not exists (select 1 from public.clients where id = p_activity_client_id)))
    or p_action is null or p_action not in ('controls_request', 'finalClose')
    or p_reason is null or p_reason not in ('invalid_request', 'store_authority_refused', 'final_close_evidence_refused') then
    raise exception 'invalid console refusal audit event' using errcode = '22023';
  end if;

  -- Lock identity/membership before session, following the canonical lock order.
  if p_activity_client_id is not null and p_reason <> 'store_authority_refused'
    and private.lock_console_refusal_store_authority(p_activity_client_id,p_actor_user_id,p_actor_session_id) then
    visible_client_id := p_activity_client_id;
  end if;
  -- A withdrawal still has a private audit while its verified session is live.
  perform 1 from auth.sessions s where s.id = p_actor_session_id and s.user_id = p_actor_user_id
    and (s.not_after is null or s.not_after > clock_timestamp()) for share;
  if not found then raise exception 'live actor session required' using errcode = '42501'; end if;

  insert into public.console_refusal_audit (
    event_id, actor_user_id, actor_session_id, attempted_client_id, requested_activity_client_id, activity_client_id, source, action, reason
  ) values (
    p_event_id, p_actor_user_id, p_actor_session_id, p_attempted_client_id, p_activity_client_id, visible_client_id, 'console_http', p_action, p_reason
  ) on conflict (event_id) do nothing
  returning * into existing;

  if existing.event_id is null then
    select * into existing from public.console_refusal_audit where event_id = p_event_id;
    if existing.actor_user_id <> p_actor_user_id or existing.actor_session_id <> p_actor_session_id
      or existing.attempted_client_id <> p_attempted_client_id or existing.requested_activity_client_id is distinct from p_activity_client_id
      or existing.source <> 'console_http' or existing.action <> p_action or existing.reason <> p_reason then
      raise exception 'console refusal audit event conflict' using errcode = '22023';
    end if;
  end if;
end
$$;

revoke all on function private.record_console_refusal_audit(uuid, uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant usage on schema private to service_role;
grant execute on function private.record_console_refusal_audit(uuid, uuid, uuid, text, text, text, text) to service_role;

create function public.record_console_refusal_audit(
  p_event_id uuid,
  p_actor_user_id uuid,
  p_actor_session_id uuid,
  p_attempted_client_id text,
  p_activity_client_id text,
  p_action text,
  p_reason text
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_console_refusal_audit(p_event_id, p_actor_user_id, p_actor_session_id, p_attempted_client_id, p_activity_client_id, p_action, p_reason)
$$;

revoke all on function public.record_console_refusal_audit(uuid, uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_console_refusal_audit(uuid, uuid, uuid, text, text, text, text) to service_role;

create function public.read_console_refusal_activity(p_client_id text, p_limit integer default 50)
returns table (event_id uuid, actor_user_id uuid, refused_at timestamptz, action text, reason text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid activity limit' using errcode = '22023';
  end if;
  perform set_config('lock_timeout','1000ms',true);
  if not private.lock_console_refusal_store_authority(p_client_id,auth.uid(),
    case when coalesce(auth.jwt()->>'session_id','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then (auth.jwt()->>'session_id')::uuid end) then
    raise exception 'current store authority required' using errcode = '42501';
  end if;
  return query
    select r.event_id, r.actor_user_id, r.refused_at, r.action, r.reason
    from public.console_refusal_audit r
    where r.activity_client_id = p_client_id
    order by r.refused_at desc, r.event_id desc
    limit p_limit;
end
$$;

revoke all on function public.read_console_refusal_activity(text, integer) from public, anon;
grant execute on function public.read_console_refusal_activity(text, integer) to authenticated;
