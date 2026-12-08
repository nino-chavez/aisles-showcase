-- A principal's attestation is evidence of review, not a terminal run action.
-- The report itself remains in public.read_reports and is never copied or changed here.
create table private.final_report_reviews (
  review_id uuid primary key default gen_random_uuid(),
  client_id text not null references public.clients(id) on delete restrict,
  report_id uuid not null references public.read_reports(id) on delete restrict,
  run_id text not null,
  report_digest text not null check (report_digest ~ '^[0-9a-f]{64}$'),
  report_serialization text not null,
  principal_user_id uuid not null references auth.users(id) on delete restrict,
  principal_session_id uuid not null,
  request_id text not null check (length(request_id) between 1 and 128 and request_id=btrim(request_id)),
  attestation text not null check (attestation='reviewed-entire-final-report'),
  request_payload jsonb not null,
  reviewed_at timestamptz not null default clock_timestamp(),
  constraint final_report_reviews_request_unique unique(client_id,principal_user_id,request_id)
);
create index final_report_reviews_report on private.final_report_reviews(client_id,report_id,principal_user_id,reviewed_at desc);
revoke all on private.final_report_reviews from public, anon, authenticated;
alter table private.final_report_reviews enable row level security;
alter table private.final_report_reviews force row level security;
create function private.guard_final_report_review() returns trigger
language plpgsql set search_path='' as $$
begin raise exception 'final report reviews are immutable' using errcode='42501'; end $$;
create trigger final_report_reviews_immutable before update or delete on private.final_report_reviews
for each row execute function private.guard_final_report_review();
create trigger final_report_reviews_no_truncate before truncate on private.final_report_reviews
for each statement execute function private.guard_final_report_review();
revoke all on function private.guard_final_report_review() from public,anon,authenticated;

create function private.final_report_review_receipt(p_review private.final_report_reviews)
returns table(review_id uuid,client_id text,report_id uuid,run_id text,report_digest text,report_serialization text,principal_user_id uuid,principal_session_id uuid,request_id text,attestation text,reviewed_at timestamptz)
language sql immutable security definer set search_path='' as $$
 select p_review.review_id,p_review.client_id,p_review.report_id,p_review.run_id,p_review.report_digest,p_review.report_serialization,p_review.principal_user_id,p_review.principal_session_id,p_review.request_id,p_review.attestation,p_review.reviewed_at
$$;

create function private.review_final_report(p_client_id text,p_report_id uuid,p_request_id text,p_expected_report_digest text,p_attestation text)
returns table(review_id uuid,client_id text,report_id uuid,run_id text,report_digest text,report_serialization text,principal_user_id uuid,principal_session_id uuid,request_id text,attestation text,reviewed_at timestamptz)
language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
declare actor record; report_row public.read_reports%rowtype; existing private.final_report_reviews%rowtype;
 payload jsonb; serialization text; digest text;
begin
 -- This lock covers membership and the live Auth session. It is repeated after
 -- each potentially blocking read/write, so a replay never bypasses revocation.
 select * into actor from private.copy_approval_actor(p_client_id,array['principal']);
 if p_report_id is null or p_request_id is null or length(p_request_id) not between 1 and 128 or p_request_id<>btrim(p_request_id)
    or p_expected_report_digest is null or p_expected_report_digest !~ '^[0-9a-f]{64}$' or p_attestation is null or p_attestation<>'reviewed-entire-final-report' then
   raise exception 'invalid final report review request' using errcode='22023';
 end if;
 select * into report_row from public.read_reports r
 where r.id=p_report_id and r.client_id=p_client_id for share;
 if not found or report_row.run_id is null or report_row.kind<>'read' or report_row.status='not_yet_decided' then
   raise exception 'final report not found' using errcode='42501';
 end if;
 serialization:=to_jsonb(report_row)::text;
 digest:=encode(sha256(convert_to(serialization,'UTF8')),'hex');
 if digest<>p_expected_report_digest then raise exception 'final report digest is stale' using errcode='40001'; end if;
 payload:=jsonb_build_object('reportId',p_report_id,'expectedReportDigest',p_expected_report_digest,'attestation',p_attestation);
 select * into existing from private.final_report_reviews r
 where r.client_id=p_client_id and r.principal_user_id=actor.user_id and r.request_id=p_request_id for share;
 if found then
   perform private.copy_approval_actor(p_client_id,array['principal']);
   if existing.request_payload<>payload then raise exception 'final report review replay conflict' using errcode='22023'; end if;
   return query select * from private.final_report_review_receipt(existing); return;
 end if;
 perform private.copy_approval_actor(p_client_id,array['principal']);
 insert into private.final_report_reviews(client_id,report_id,run_id,report_digest,report_serialization,principal_user_id,principal_session_id,request_id,attestation,request_payload)
 values(p_client_id,p_report_id,report_row.run_id,digest,serialization,actor.user_id,actor.session_id,p_request_id,p_attestation,payload)
 on conflict on constraint final_report_reviews_request_unique do nothing returning * into existing;
 if not found then
   select * into existing from private.final_report_reviews r where r.client_id=p_client_id and r.principal_user_id=actor.user_id and r.request_id=p_request_id for share;
   perform private.copy_approval_actor(p_client_id,array['principal']);
   if existing.review_id is null or existing.request_payload<>payload then raise exception 'final report review replay conflict' using errcode='22023'; end if;
 end if;
 perform private.copy_approval_actor(p_client_id,array['principal']);
 return query select * from private.final_report_review_receipt(existing);
end $$;

create function private.read_my_final_report_reviews(p_client_id text,p_report_id uuid)
returns table(report_id uuid,client_id text,run_id text,report_digest text,report_serialization text,reviews jsonb)
language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
declare actor record; report_row public.read_reports%rowtype; serialization text;
begin
 select * into actor from private.copy_approval_actor(p_client_id,array['principal']);
 select * into report_row from public.read_reports r where r.id=p_report_id and r.client_id=p_client_id for share;
 if not found or report_row.run_id is null or report_row.kind<>'read' or report_row.status='not_yet_decided' then raise exception 'final report not found' using errcode='42501'; end if;
 serialization:=to_jsonb(report_row)::text;
 perform private.copy_approval_actor(p_client_id,array['principal']);
 return query select report_row.id,report_row.client_id,report_row.run_id,
 encode(sha256(convert_to(serialization,'UTF8')),'hex'),serialization,
 coalesce((select jsonb_agg(jsonb_build_object('reviewId',r.review_id,'reportId',r.report_id,'runId',r.run_id,'digest',r.report_digest,'principalUserId',r.principal_user_id,'principalSessionId',r.principal_session_id,'requestId',r.request_id,'attestation',r.attestation,'reviewedAt',r.reviewed_at) order by r.reviewed_at desc)
 from (select f.* from private.final_report_reviews f where f.client_id=p_client_id and f.report_id=p_report_id and f.principal_user_id=actor.user_id order by f.reviewed_at desc limit 32) r),'[]'::jsonb);
end $$;

revoke all on function private.final_report_review_receipt(private.final_report_reviews), private.review_final_report(text,uuid,text,text,text), private.read_my_final_report_reviews(text,uuid) from public,anon,authenticated;
grant execute on function private.review_final_report(text,uuid,text,text,text), private.read_my_final_report_reviews(text,uuid) to authenticated;
create function public.review_final_report(p_client_id text,p_report_id uuid,p_request_id text,p_expected_report_digest text,p_attestation text)
returns table(review_id uuid,client_id text,report_id uuid,run_id text,report_digest text,report_serialization text,principal_user_id uuid,principal_session_id uuid,request_id text,attestation text,reviewed_at timestamptz)
language sql volatile security invoker set search_path='' as $$ select * from private.review_final_report(p_client_id,p_report_id,p_request_id,p_expected_report_digest,p_attestation) $$;
create function public.read_my_final_report_reviews(p_client_id text,p_report_id uuid)
returns table(report_id uuid,client_id text,run_id text,report_digest text,report_serialization text,reviews jsonb)
language sql volatile security invoker set search_path='' as $$ select * from private.read_my_final_report_reviews(p_client_id,p_report_id) $$;
revoke all on function public.review_final_report(text,uuid,text,text,text), public.read_my_final_report_reviews(text,uuid) from public,anon;
grant execute on function public.review_final_report(text,uuid,text,text,text), public.read_my_final_report_reviews(text,uuid) to authenticated;

-- This read is a complete snapshot of the run's saved reports. The caller passes
-- these protected bytes, not browser-supplied report data, to the private Core RPC.
create function private.load_final_close_evidence(p_client_id text,p_run_id text,p_report_id uuid,p_review_id uuid)
returns table(review jsonb,reports jsonb)
language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
declare actor record; reviewed private.final_report_reviews%rowtype;
 selected public.read_reports%rowtype; inventory jsonb; inventory_count bigint; inventory_bytes bigint;
begin
 select * into actor from private.copy_approval_actor(p_client_id,array['principal']);
 if p_run_id is null or length(p_run_id) not between 1 and 128 or p_report_id is null or p_review_id is null then
   raise exception 'invalid final close request' using errcode='22023';
 end if;
 select * into reviewed from private.final_report_reviews r
 where r.review_id=p_review_id and r.client_id=p_client_id and r.report_id=p_report_id
 and r.run_id=p_run_id and r.principal_user_id=actor.user_id for share;
 if not found then raise exception 'final report review not found' using errcode='42501'; end if;
 select * into selected from public.read_reports r
 where r.id=p_report_id and r.client_id=p_client_id and r.run_id=p_run_id for share;
 if not found or selected.kind<>'read' or selected.status='not_yet_decided'
 or reviewed.report_serialization<>to_jsonb(selected)::text
 or reviewed.report_digest<>encode(sha256(convert_to(reviewed.report_serialization,'UTF8')),'hex') then
   raise exception 'final report evidence changed' using errcode='40001';
 end if;
 -- Bounds are transport limits, not the run's report allowance. Core checks that
 -- allowance against its immutable run. An oversized inventory is never truncated.
 select count(*),coalesce(sum(octet_length(to_jsonb(r)::text)),0) into inventory_count,inventory_bytes
 from public.read_reports r where r.client_id=p_client_id and r.run_id=p_run_id;
 if inventory_count>256 or inventory_bytes>4194304 then
   raise exception 'final report evidence unavailable' using errcode='54000';
 end if;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.as_of,r.id),'[]'::jsonb) into inventory
 from public.read_reports r where r.client_id=p_client_id and r.run_id=p_run_id;
 -- Repeat on the actual assembled snapshot: a concurrent insert may have become
 -- visible between SQL statements under READ COMMITTED.
 if jsonb_array_length(inventory)>256 or octet_length(inventory::text)>4194304 then
   raise exception 'final report evidence unavailable' using errcode='54000';
 end if;
 perform private.copy_approval_actor(p_client_id,array['principal']);
 return query select to_jsonb(receipt),inventory from private.final_report_review_receipt(reviewed) receipt;
end $$;
revoke all on function private.load_final_close_evidence(text,text,uuid,uuid) from public,anon;
grant execute on function private.load_final_close_evidence(text,text,uuid,uuid) to authenticated;
create function public.load_final_close_evidence(p_client_id text,p_run_id text,p_report_id uuid,p_review_id uuid)
returns table(review jsonb,reports jsonb)
language sql volatile security invoker set search_path='' as $$
 select * from private.load_final_close_evidence(p_client_id,p_run_id,p_report_id,p_review_id)
$$;
revoke all on function public.load_final_close_evidence(text,text,uuid,uuid) from public,anon;
grant execute on function public.load_final_close_evidence(text,text,uuid,uuid) to authenticated;
