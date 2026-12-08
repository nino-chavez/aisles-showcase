-- Core reloads this immutable inventory after its durable terminal claim has
-- blocked further report admissions. The principal ID comes from that saved
-- private-service context, never from a browser request. This receipt read does
-- not grant current human authority; Console owns the current session check.
create function private.reload_final_close_evidence(p_client_id text,p_run_id text,p_report_id uuid,p_review_id uuid,p_principal_user_id uuid)
returns table(review jsonb,reports jsonb)
language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
declare reviewed private.final_report_reviews%rowtype;
 selected public.read_reports%rowtype; inventory jsonb; inventory_count bigint; inventory_bytes bigint;
begin
 if p_client_id is distinct from current_setting('aisles.client_id',true) or p_principal_user_id is null then
   raise exception 'final close store binding is invalid' using errcode='42501';
 end if;
 if p_run_id is null or length(p_run_id) not between 1 and 128 or p_report_id is null or p_review_id is null then
   raise exception 'invalid final close request' using errcode='22023';
 end if;
 select * into reviewed from private.final_report_reviews r
 where r.review_id=p_review_id and r.client_id=p_client_id and r.report_id=p_report_id
 and r.run_id=p_run_id and r.principal_user_id=p_principal_user_id;
 if not found then raise exception 'final report review not found' using errcode='42501'; end if;
 select * into selected from public.read_reports r
 where r.id=p_report_id and r.client_id=p_client_id and r.run_id=p_run_id;
 if not found or selected.kind<>'read' or selected.status='not_yet_decided'
 or reviewed.report_serialization<>to_jsonb(selected)::text
 or reviewed.report_digest<>encode(sha256(convert_to(reviewed.report_serialization,'UTF8')),'hex') then
   raise exception 'final report evidence changed' using errcode='40001';
 end if;
 -- Bounds are transport limits, not the run's report allowance. Core checks that
 -- allowance against its immutable run. An oversized inventory is never truncated.
 select count(*),coalesce(sum(octet_length(to_jsonb(r)::text)),0) into inventory_count,inventory_bytes
 from public.read_reports r where r.client_id=p_client_id and r.run_id=p_run_id;
 if inventory_count>256 or inventory_bytes>1048576 then
   raise exception 'final report evidence unavailable' using errcode='54000';
 end if;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.as_of,r.id),'[]'::jsonb) into inventory
 from public.read_reports r where r.client_id=p_client_id and r.run_id=p_run_id;
 -- Check the assembled transport too; callers also enforce their total-response bound.
 if jsonb_array_length(inventory)>256 or octet_length(inventory::text)>1048576 then
   raise exception 'final report evidence unavailable' using errcode='54000';
 end if;
 return query select to_jsonb(receipt),inventory from private.final_report_review_receipt(reviewed) receipt;
end $$;
revoke all on function private.reload_final_close_evidence(text,text,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function private.reload_final_close_evidence(text,text,uuid,uuid,uuid) to aisles_reporter;
