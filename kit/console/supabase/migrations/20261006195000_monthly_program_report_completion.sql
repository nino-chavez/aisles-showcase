-- R4: one immutable receipt per saved final/monthly slot.  Adding the two
-- columns with defaults is PostgreSQL's non-rewriting backfill: existing final
-- envelope bytes, deterministic identities, digests, receipts and stored time
-- are not updated (the table's immutability trigger remains armed).
alter table private.program_report_completions
  drop constraint program_report_completions_slot_id_check,
  add column target text not null default 'final',
  add column saved_cutoff timestamptz;

alter table private.program_report_completions
  add constraint program_report_completions_target_check check (target in ('final','monthly')),
  add constraint program_report_completions_slot_check check (
    (target='final' and saved_cutoff is null and slot_id='final') or
    (target='monthly' and saved_cutoff is not null and slot_id=
      'monthly:' || to_char(saved_cutoff at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  );

alter table private.program_report_completions
  drop constraint program_report_completions_client_id_run_id_slot_id_key;
create unique index program_report_completions_immutable_slot_key
  on private.program_report_completions(client_id,run_id,target,coalesce(saved_cutoff,'-infinity'::timestamptz));

-- Shared Core/SQL monthly identity: SHA-256 of the exact saved cutoff bytes.
create function private.program_report_monthly_id(p_client_id text,p_run_id text,p_saved_cutoff text)
returns uuid language sql immutable strict set search_path='' as $$
 with d as (select sha256(convert_to('aisles-program-report-v1'||chr(10)||p_client_id||chr(10)||p_run_id||chr(10)||'monthly'||chr(10)||p_saved_cutoff,'UTF8')) b)
 select (substr(encode(b,'hex'),1,8)||'-'||substr(encode(b,'hex'),9,4)||'-5'||substr(encode(b,'hex'),14,3)||'-'||lpad(to_hex((get_byte(b,8)&63)|128),2,'0')||substr(encode(b,'hex'),19,2)||'-'||substr(encode(b,'hex'),21,12))::uuid from d
$$;

-- Keep the R3 functions available only as migration history.  The new names
-- make it impossible for a new Core envelope to accidentally take final-only
-- validation, while preserving their immutable old receipts for audit.
alter function private.program_report_completion_receipt(private.program_report_completions) rename to program_report_completion_receipt_v3;
alter function private.complete_program_report(text,text) rename to complete_program_report_v3;
alter function private.load_program_report_completion(text,uuid) rename to load_program_report_completion_v3;

create function private.program_report_completion_receipt(p private.program_report_completions)
returns table(report_id uuid,job_id uuid,client_id text,run_id text,target text,saved_cutoff text,slot_id text,request_id text,report_digest text,envelope_digest text,stored_at timestamptz,requester jsonb)
language sql stable security definer set search_path='' as $$
 select p.report_id,p.job_id,p.client_id,p.run_id,p.target,
        case when p.saved_cutoff is null then null else to_char(p.saved_cutoff at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
        p.slot_id,p.request_id,p.report_digest,p.envelope_digest,p.stored_at,
        jsonb_build_object('userId',p.requester_user_id::text,'sessionId',p.requester_session_id::text,'role',p.requester_role)
$$;

create function private.complete_program_report(p_client_id text,p_envelope_json text)
returns table(report_id uuid,job_id uuid,client_id text,run_id text,target text,saved_cutoff text,slot_id text,request_id text,report_digest text,envelope_digest text,stored_at timestamptz,requester jsonb)
language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
declare
 e jsonb; run jsonb; computation jsonb; body jsonb; report jsonb; requester_value jsonb;
 existing private.program_report_completions%rowtype; prior_count integer;
 v_target text; v_saved_text text; v_saved timestamptz; v_slot text; v_expected uuid;
 v_job uuid; v_report uuid; v_run text; v_request text; v_admitted timestamptz;
 v_as_of timestamptz; v_cutoff timestamptz; v_horizon timestamptz; v_final_at timestamptz;
 v_run_digest text; v_snapshot_json text; v_computation_json text; v_report_digest text;
begin
 if p_client_id is null or p_client_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or current_setting('aisles.client_id',true) is distinct from p_client_id then raise exception 'reporter client binding required' using errcode='42501'; end if;
 if p_envelope_json is null or octet_length(p_envelope_json)>1048576 then raise exception 'invalid program report envelope' using errcode='22023'; end if;
 begin e:=p_envelope_json::jsonb; exception when others then raise exception 'invalid program report envelope' using errcode='22023'; end;
 perform private.assert_program_report_object(e,array['schemaVersion','jobId','reportId','requestId','target','savedCutoff','slotId','requester','admittedAt','runSnapshot','runDigest','runSnapshotJson','computation','computationJson'],'program report envelope');
 v_target:=e->>'target'; v_saved_text:=e->>'savedCutoff'; v_slot:=e->>'slotId';
 if e->>'schemaVersion' is distinct from '1' or jsonb_typeof(e->'schemaVersion')<>'number' or v_target not in ('final','monthly')
    or jsonb_typeof(e->'savedCutoff') not in ('string','null') or jsonb_typeof(e->'slotId')<>'string'
    or jsonb_typeof(e->'requestId')<>'string' or e->>'requestId' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
    or jsonb_typeof(e->'admittedAt')<>'string' or jsonb_typeof(e->'runSnapshotJson')<>'string' or jsonb_typeof(e->'computationJson')<>'string' then raise exception 'invalid program report envelope' using errcode='22023'; end if;
 begin v_job:=(e->>'jobId')::uuid; v_report:=(e->>'reportId')::uuid; v_admitted:=(e->>'admittedAt')::timestamptz; exception when others then raise exception 'invalid program report identity' using errcode='22023'; end;
 if e->>'admittedAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$' or v_admitted>clock_timestamp() then raise exception 'admission must be current UTC ISO' using errcode='22023'; end if;
 v_request:=e->>'requestId'; v_snapshot_json:=e->>'runSnapshotJson'; v_computation_json:=e->>'computationJson';
 if octet_length(v_snapshot_json) not between 2 and 1048576 or octet_length(v_computation_json) not between 2 and 1048576 then raise exception 'program report bytes exceed bound' using errcode='22023'; end if;
 begin run:=v_snapshot_json::jsonb; body:=v_computation_json::jsonb; exception when others then raise exception 'program report canonical bytes are not JSON' using errcode='22023'; end;
 if run is distinct from e->'runSnapshot' or e->>'runDigest' !~ '^[0-9a-f]{64}$' or e->>'runDigest' is distinct from encode(sha256(convert_to(v_snapshot_json,'UTF8')),'hex') then raise exception 'run snapshot or digest mismatch' using errcode='22023'; end if;
 v_run_digest:=e->>'runDigest';
 if jsonb_typeof(run)<>'object' or exists(select 1 from jsonb_object_keys(run) k where not k=any(array['runId','clientId','checkId','holdoutShare','conversionWindowDays','refundWindowDays','startedAt','horizon','plannedReports','reportCalendar','launchedBy','status','endedAt']))
    or run->>'clientId' is distinct from p_client_id or run->>'runId' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or run->>'status'<>'running' or run->'endedAt' is distinct from 'null'::jsonb
    or jsonb_typeof(run->'plannedReports')<>'number' or run->>'plannedReports' !~ '^[1-9][0-9]{0,5}$' or jsonb_typeof(run->'refundWindowDays')<>'number' or run->>'refundWindowDays' !~ '^[0-9]{1,4}$' then raise exception 'invalid program run' using errcode='22023'; end if;
 begin v_run:=run->>'runId'; if run->>'horizon' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then v_horizon:=((run->>'horizon')||'T00:00:00.000Z')::timestamptz; elsif run->>'horizon' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$' then v_horizon:=(run->>'horizon')::timestamptz; else raise exception 'bad'; end if; if v_horizon<=(run->>'startedAt')::timestamptz then raise exception 'bad'; end if; exception when others then raise exception 'invalid program run times' using errcode='22023'; end;
 if v_target='final' then
   if e->'savedCutoff' is distinct from 'null'::jsonb or v_slot<>'final' then raise exception 'invalid final slot' using errcode='22023'; end if;
   v_expected:=private.program_report_final_id(p_client_id,v_run);
 else
   if v_saved_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$' or v_slot<>'monthly:'||v_saved_text then raise exception 'invalid monthly slot' using errcode='22023'; end if;
   begin v_saved:=v_saved_text::timestamptz; exception when others then raise exception 'invalid monthly cutoff' using errcode='22023'; end;
   if to_char(v_saved at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')<>v_saved_text
      or jsonb_typeof(run->'reportCalendar')<>'object' or exists(select 1 from jsonb_object_keys(run->'reportCalendar') k where not k=any(array['ruleVersion','timeZone','monthlyCutoffs']))
      or run->'reportCalendar'->>'ruleVersion'<>'1' or jsonb_typeof(run->'reportCalendar'->'monthlyCutoffs')<>'array'
      or not exists(select 1 from jsonb_array_elements_text(run->'reportCalendar'->'monthlyCutoffs') x where x=v_saved_text)
      or jsonb_array_length(run->'reportCalendar'->'monthlyCutoffs')+1<>(run->>'plannedReports')::integer
      or v_saved<=(run->>'startedAt')::timestamptz or v_saved>=v_horizon then raise exception 'monthly schedule is invalid or unavailable' using errcode='22023'; end if;
   if exists(select 1 from (select x::timestamptz at time zone 'UTC' as cutoff,lag(x::timestamptz at time zone 'UTC') over() as prior from jsonb_array_elements_text(run->'reportCalendar'->'monthlyCutoffs') x) c where c.prior is not null and c.cutoff<=c.prior) then raise exception 'monthly schedule is not ordered' using errcode='22023'; end if;
   v_expected:=private.program_report_monthly_id(p_client_id,v_run,v_saved_text);
 end if;
 if v_job is distinct from v_expected or v_report is distinct from v_expected then raise exception 'program report identity is not deterministic' using errcode='22023'; end if;
 requester_value:=e->'requester'; perform private.assert_program_report_object(requester_value,array['userId','sessionId','role'],'requester');
 if requester_value->>'role' not in ('operator','principal') then raise exception 'invalid requester' using errcode='22023'; end if;
 begin perform (requester_value->>'userId')::uuid; perform (requester_value->>'sessionId')::uuid; exception when others then raise exception 'invalid requester' using errcode='22023'; end;
 computation:=e->'computation'; perform private.assert_program_report_object(computation,array['report','clientId','runId','asOf','cutoff','sourceProfileId','sourceProfileDigest','configVersion','configDigest','runDigest','coreVersion','computedBy','bodyDigest'],'program report computation');
 if computation-'bodyDigest' is distinct from body or computation->>'clientId'<>p_client_id or computation->>'runId'<>v_run or computation->>'runDigest'<>v_run_digest
    or computation->>'computedBy'<>'aisles-program-report-computation-v1' or computation->>'sourceProfileDigest' !~ '^[0-9a-f]{64}$' or computation->>'configDigest' !~ '^[0-9a-f]{64}$' or computation->>'bodyDigest' is distinct from encode(sha256(convert_to(v_computation_json,'UTF8')),'hex') then raise exception 'invalid computation binding' using errcode='22023'; end if;
 report:=computation->'report';
 if jsonb_typeof(report)<>'object' or report->>'asOf' is distinct from computation->>'asOf' or report->>'cutoff' is distinct from computation->>'cutoff' or report->>'status' not in ('blocked_srm','not_yet_decided','blocked_unjoined','read') then raise exception 'invalid read report contract' using errcode='22023'; end if;
 begin v_as_of:=(computation->>'asOf')::timestamptz; v_cutoff:=(computation->>'cutoff')::timestamptz; exception when others then raise exception 'invalid computation times' using errcode='22023'; end;
 if computation->>'asOf' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$' or computation->>'cutoff' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$' then raise exception 'invalid computation times' using errcode='22023'; end if;
 if v_target='final' then
   v_final_at:=v_horizon+((run->>'refundWindowDays')::integer*interval '1 day');
   if v_cutoff<>v_horizon or v_as_of<>v_final_at or v_admitted<v_final_at or v_as_of>clock_timestamp() then raise exception 'final report is not mature or has invalid window' using errcode='22023'; end if;
 else
   if v_cutoff<>v_saved or v_as_of<>(v_saved+((run->>'refundWindowDays')::integer*interval '1 day')) or v_admitted<v_as_of or v_as_of>clock_timestamp() then raise exception 'monthly report is not mature or has invalid window' using errcode='22023'; end if;
 end if;
 perform pg_advisory_xact_lock(hashtextextended('program-report-client:'||p_client_id,0));
 select * into existing from private.program_report_completions c where c.client_id=p_client_id and c.request_id=v_request for share;
 if found then
   if existing.envelope_json is distinct from p_envelope_json or existing.job_id<>v_job or existing.report_id<>v_report then raise exception 'program report replay conflict' using errcode='40001'; end if;
   return query select * from private.program_report_completion_receipt(existing); return;
 end if;
 if v_target='final' and exists(select 1 from public.read_reports r where r.client_id=p_client_id and r.run_id=v_run and r.kind='read') then raise exception 'final report slot unavailable' using errcode='40001'; end if;
 if exists(select 1 from private.program_report_completions c where c.client_id=p_client_id and c.run_id=v_run and c.target=v_target and c.saved_cutoff is not distinct from v_saved) then raise exception 'program report slot unavailable' using errcode='40001'; end if;
 select count(*) into prior_count from public.read_reports r where r.client_id=p_client_id and r.run_id=v_run;
 if prior_count>=(run->>'plannedReports')::integer then raise exception 'program report allowance exhausted' using errcode='40001'; end if;
 insert into public.read_reports(id,client_id,run_id,kind,as_of,status,config_version,planned_reports,core_version,report,computed_at,computed_by)
 values(v_report,p_client_id,v_run,case when v_target='final' then 'read' else 'running' end,v_as_of,report->>'status',computation->>'configVersion',(run->>'plannedReports')::integer,computation->>'coreVersion',report,clock_timestamp(),'aisles-program-report-service-v1');
 select encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex') into v_report_digest from public.read_reports r where r.id=v_report;
 insert into private.program_report_completions(job_id,report_id,client_id,run_id,target,saved_cutoff,slot_id,request_id,requester_user_id,requester_session_id,requester_role,admitted_at,run_snapshot_json,run_snapshot,run_digest,computation_json,envelope_json,envelope,envelope_digest,report_digest,computed_by)
 values(v_job,v_report,p_client_id,v_run,v_target,v_saved,v_slot,v_request,(requester_value->>'userId')::uuid,(requester_value->>'sessionId')::uuid,requester_value->>'role',v_admitted,v_snapshot_json,run,v_run_digest,v_computation_json,p_envelope_json,e,encode(sha256(convert_to(p_envelope_json,'UTF8')),'hex'),v_report_digest,'aisles-program-report-service-v1') returning * into existing;
 return query select * from private.program_report_completion_receipt(existing);
end $$;

create function private.load_program_report_completion(p_client_id text,p_job_id uuid)
returns table(report_id uuid,job_id uuid,client_id text,run_id text,target text,saved_cutoff text,slot_id text,request_id text,report_digest text,envelope_digest text,stored_at timestamptz,requester jsonb,report jsonb)
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare completion private.program_report_completions%rowtype; row_json jsonb; current_digest text;
begin
 if p_client_id is null or p_client_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or p_job_id is null or current_setting('aisles.client_id',true) is distinct from p_client_id then raise exception 'reporter client binding required' using errcode='42501'; end if;
 select * into completion from private.program_report_completions c where c.client_id=p_client_id and c.job_id=p_job_id;
 if not found then return; end if;
 select to_jsonb(r),encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex') into row_json,current_digest from public.read_reports r where r.id=completion.report_id and r.client_id=p_client_id;
 if row_json is null or octet_length(row_json::text)>1048576 or completion.report_digest is distinct from current_digest then raise exception 'program report completion changed' using errcode='40001'; end if;
 return query select receipt.report_id,receipt.job_id,receipt.client_id,receipt.run_id,receipt.target,receipt.saved_cutoff,receipt.slot_id,receipt.request_id,receipt.report_digest,receipt.envelope_digest,receipt.stored_at,receipt.requester,row_json from private.program_report_completion_receipt(completion) receipt;
end $$;

revoke all on function private.program_report_monthly_id(text,text,text),private.program_report_completion_receipt(private.program_report_completions),private.complete_program_report(text,text),private.load_program_report_completion(text,uuid) from public,anon,authenticated;
grant execute on function private.complete_program_report(text,text),private.load_program_report_completion(text,uuid) to aisles_reporter;
