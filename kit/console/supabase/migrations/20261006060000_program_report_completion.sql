-- Immutable completion leaf for the one settled final program report.  Admission,
-- terminal serialization, and all browser authority remain in Core's pointer DO.
-- Do not add completion fields to public.read_reports: final_report_reviews hashes
-- to_jsonb(the whole row)::text, including its historical rows.

create table private.program_report_completions (
  job_id uuid primary key,
  report_id uuid not null unique references public.read_reports(id) on delete restrict,
  client_id text not null references public.clients(id) on delete restrict,
  run_id text not null,
  slot_id text not null check (slot_id='final'),
  request_id text not null check (length(request_id) between 1 and 128 and request_id=btrim(request_id)),
  requester_user_id uuid not null references auth.users(id) on delete restrict,
  requester_session_id uuid not null,
  requester_role text not null check (requester_role in ('operator','principal')),
  admitted_at timestamptz not null,
  run_snapshot_json text not null check (octet_length(run_snapshot_json) between 2 and 1048576),
  run_snapshot jsonb not null,
  run_digest text not null check (run_digest ~ '^[0-9a-f]{64}$'),
  computation_json text not null check (octet_length(computation_json) between 2 and 1048576),
  envelope_json text not null check (octet_length(envelope_json) between 2 and 1048576),
  envelope jsonb not null,
  envelope_digest text not null check (envelope_digest ~ '^[0-9a-f]{64}$'),
  report_digest text not null check (report_digest ~ '^[0-9a-f]{64}$'),
  stored_at timestamptz not null default clock_timestamp(),
  computed_by text not null check (computed_by='aisles-program-report-service-v1'),
  unique(client_id,request_id),
  unique(client_id,run_id,slot_id)
);
revoke all on private.program_report_completions from public,anon,authenticated,aisles_reporter;
alter table private.program_report_completions enable row level security;
alter table private.program_report_completions force row level security;

create function private.guard_program_report_immutable() returns trigger
language plpgsql set search_path='' as $$
begin raise exception 'program reports and completion receipts are immutable' using errcode='42501'; end $$;
create trigger program_report_completions_immutable before update or delete on private.program_report_completions
for each row execute function private.guard_program_report_immutable();
create trigger program_report_completions_no_truncate before truncate on private.program_report_completions
for each statement execute function private.guard_program_report_immutable();
create trigger read_reports_immutable before update or delete on public.read_reports
for each row execute function private.guard_program_report_immutable();
create trigger read_reports_no_truncate before truncate on public.read_reports
for each statement execute function private.guard_program_report_immutable();
revoke all on function private.guard_program_report_immutable() from public,anon,authenticated,aisles_reporter;

-- The encoding is deliberately small enough to share across Core and SQL:
-- SHA-256(UTF-8("aisles-program-report-v1\\n" + clientId + "\\n" + runId + "\\nfinal")), then the
-- first 16 bytes with RFC 4122 version=5 and variant=10.  It is not random.
create function private.program_report_final_id(p_client_id text,p_run_id text)
returns uuid language sql immutable strict set search_path='' as $$
 with d as (select sha256(convert_to('aisles-program-report-v1' || chr(10) || p_client_id || chr(10) || p_run_id || chr(10) || 'final','UTF8')) b)
 select (substr(encode(b,'hex'),1,8) || '-' || substr(encode(b,'hex'),9,4) || '-5' || substr(encode(b,'hex'),14,3) || '-' ||
         lpad(to_hex((get_byte(b,8) & 63) | 128),2,'0') || substr(encode(b,'hex'),19,2) || '-' || substr(encode(b,'hex'),21,12))::uuid from d
$$;

create function private.program_report_completion_receipt(p private.program_report_completions)
returns table(report_id uuid,job_id uuid,client_id text,run_id text,slot_id text,request_id text,report_digest text,envelope_digest text,stored_at timestamptz,requester jsonb)
language sql stable security definer set search_path='' as $$
 select p.report_id,p.job_id,p.client_id,p.run_id,p.slot_id,p.request_id,p.report_digest,p.envelope_digest,p.stored_at,
 jsonb_build_object('userId',p.requester_user_id::text,'sessionId',p.requester_session_id::text,'role',p.requester_role)
$$;

create function private.assert_program_report_object(p_value jsonb,p_keys text[],p_label text)
returns void language plpgsql immutable set search_path='' as $$
begin
 if jsonb_typeof(p_value) is distinct from 'object'
    or exists(select 1 from unnest(p_keys) k where not p_value ? k)
    or exists(select 1 from jsonb_object_keys(p_value) k where not k=any(p_keys)) then
   raise exception 'invalid % shape',p_label using errcode='22023';
 end if;
end $$;

create function private.assert_program_report_number(p_value jsonb,p_label text)
returns void language plpgsql immutable set search_path='' as $$
begin
 if jsonb_typeof(p_value) is distinct from 'number' then raise exception 'invalid %',p_label using errcode='22023'; end if;
end $$;

create function private.assert_program_report_result(p_value jsonb,p_label text)
returns void language plpgsql immutable set search_path='' as $$
begin
 perform private.assert_program_report_object(p_value,array['expected','ci','pValue','stddev','errorMessage'],p_label);
 perform private.assert_program_report_number(p_value->'expected',p_label);
 perform private.assert_program_report_number(p_value->'pValue',p_label);
 perform private.assert_program_report_number(p_value->'stddev',p_label);
 if jsonb_typeof(p_value->'ci') is distinct from 'array' or jsonb_array_length(p_value->'ci')<>2
    or jsonb_typeof(p_value->'ci'->0) is distinct from 'number' or jsonb_typeof(p_value->'ci'->1) is distinct from 'number'
    or jsonb_typeof(p_value->'errorMessage') not in ('string','null') then raise exception 'invalid %',p_label using errcode='22023'; end if;
end $$;

create function private.complete_program_report(p_client_id text,p_envelope_json text)
returns table(report_id uuid,job_id uuid,client_id text,run_id text,slot_id text,request_id text,report_digest text,envelope_digest text,stored_at timestamptz,requester jsonb)
language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
declare e jsonb; run jsonb; computation jsonb; body jsonb; report jsonb; requester_value jsonb;
 existing private.program_report_completions%rowtype; prior_count integer; expected uuid;
 v_job uuid; v_report uuid; v_run text; v_request text; v_admitted timestamptz; v_as_of timestamptz; v_cutoff timestamptz; v_horizon timestamptz; v_final_at timestamptz; v_client_kind text; v_key text;
 v_run_digest text; v_computation_json text; v_report_digest text; v_snapshot_json text;
begin
 if p_client_id is null or p_client_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
    or current_setting('aisles.client_id',true) is distinct from p_client_id then
   raise exception 'reporter client binding required' using errcode='42501';
 end if;
 if p_envelope_json is null or octet_length(p_envelope_json)>1048576 then raise exception 'invalid program report envelope' using errcode='22023'; end if;
 begin e:=p_envelope_json::jsonb; exception when others then raise exception 'invalid program report envelope' using errcode='22023'; end;
 perform private.assert_program_report_object(e,array['schemaVersion','jobId','reportId','requestId','slotId','requester','admittedAt','runSnapshot','runDigest','runSnapshotJson','computation','computationJson'],'program report envelope');
 if e->>'schemaVersion' is distinct from '1' or jsonb_typeof(e->'schemaVersion') is distinct from 'number' or jsonb_typeof(e->'jobId') is distinct from 'string' or jsonb_typeof(e->'reportId') is distinct from 'string' or jsonb_typeof(e->'slotId') is distinct from 'string' or e->>'slotId' is distinct from 'final'
    or jsonb_typeof(e->'requestId') is distinct from 'string' or length(e->>'requestId') not between 1 and 128 or e->>'requestId' is distinct from btrim(e->>'requestId')
    or jsonb_typeof(e->'admittedAt') is distinct from 'string' or jsonb_typeof(e->'runDigest') is distinct from 'string'
    or jsonb_typeof(e->'runSnapshotJson') is distinct from 'string' or jsonb_typeof(e->'computationJson') is distinct from 'string' then
   raise exception 'invalid program report envelope' using errcode='22023';
 end if;
 begin v_job:=(e->>'jobId')::uuid; v_report:=(e->>'reportId')::uuid; v_admitted:=(e->>'admittedAt')::timestamptz; exception when others then raise exception 'invalid program report identity' using errcode='22023'; end;
 if e->>'admittedAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$' or v_admitted>clock_timestamp() then raise exception 'admission must be current UTC ISO' using errcode='22023'; end if;
 v_request:=e->>'requestId'; v_snapshot_json:=e->>'runSnapshotJson'; v_computation_json:=e->>'computationJson';
 if octet_length(v_snapshot_json) not between 2 and 1048576 or octet_length(v_computation_json) not between 2 and 1048576 then raise exception 'program report bytes exceed bound' using errcode='22023'; end if;
 begin run:=v_snapshot_json::jsonb; body:=v_computation_json::jsonb; exception when others then raise exception 'program report canonical bytes are not JSON' using errcode='22023'; end;
 if run is distinct from e->'runSnapshot' then raise exception 'run snapshot bytes do not match parsed snapshot' using errcode='22023'; end if;
 v_run_digest:=e->>'runDigest';
 if (v_run_digest ~ '^[0-9a-f]{64}$') is distinct from true or v_run_digest is distinct from encode(sha256(convert_to(v_snapshot_json,'UTF8')),'hex') then raise exception 'run digest mismatch' using errcode='22023'; end if;
 perform private.assert_program_report_object(run,array['runId','clientId','checkId','holdoutShare','conversionWindowDays','refundWindowDays','startedAt','horizon','plannedReports','launchedBy','status','endedAt'],'program run');
 if run->>'clientId' is distinct from p_client_id or jsonb_typeof(run->'clientId') is distinct from 'string' or jsonb_typeof(run->'runId') is distinct from 'string' or run->>'runId' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
    or jsonb_typeof(run->'checkId') is distinct from 'string' or run->>'checkId' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or jsonb_typeof(run->'launchedBy') is distinct from 'string' or length(run->>'launchedBy') not between 1 and 128
    or jsonb_typeof(run->'holdoutShare') is distinct from 'number' or (run->>'holdoutShare')::numeric<=0 or (run->>'holdoutShare')::numeric>=1
    or jsonb_typeof(run->'conversionWindowDays') is distinct from 'number' or (run->>'conversionWindowDays') !~ '^[0-9]{1,4}$'
    or jsonb_typeof(run->'refundWindowDays') is distinct from 'number' or (run->>'refundWindowDays') !~ '^[0-9]{1,4}$'
    or jsonb_typeof(run->'plannedReports') is distinct from 'number' or (run->>'plannedReports') !~ '^[1-9][0-9]{0,5}$'
    or jsonb_typeof(run->'horizon') is distinct from 'string' or jsonb_typeof(run->'startedAt') is distinct from 'string'
    or jsonb_typeof(run->'status') is distinct from 'string' or run->>'status' is distinct from 'running' or run->'endedAt' is distinct from 'null'::jsonb then raise exception 'invalid final program run' using errcode='22023'; end if;
 begin v_run:=run->>'runId'; if (run->>'horizon') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (run->>'startedAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$' then raise exception 'bad'; end if; v_horizon:=((run->>'horizon')||'T00:00:00.000Z')::timestamptz; if v_horizon<=(run->>'startedAt')::timestamptz then raise exception 'bad'; end if; exception when others then raise exception 'invalid program run times' using errcode='22023'; end;
 expected:=private.program_report_final_id(p_client_id,v_run);
 if v_job is distinct from expected or v_report is distinct from expected then raise exception 'program report identity is not deterministic' using errcode='22023'; end if;
 requester_value:=e->'requester'; perform private.assert_program_report_object(requester_value,array['userId','sessionId','role'],'requester');
 if jsonb_typeof(requester_value->'userId') is distinct from 'string' or jsonb_typeof(requester_value->'sessionId') is distinct from 'string' or jsonb_typeof(requester_value->'role') is distinct from 'string' then raise exception 'invalid requester' using errcode='22023'; end if;
 begin perform (requester_value->>'userId')::uuid; perform (requester_value->>'sessionId')::uuid; exception when others then raise exception 'invalid requester' using errcode='22023'; end;
 if requester_value->>'role' not in ('operator','principal') then raise exception 'invalid requester' using errcode='22023'; end if;
 -- Requester is immutable admission provenance from the protected DO. Current
 -- caller authority is checked by Console; a renewed session must not rewrite it.
 computation:=e->'computation'; perform private.assert_program_report_object(computation,array['report','clientId','runId','asOf','cutoff','sourceProfileId','sourceProfileDigest','configVersion','configDigest','runDigest','coreVersion','computedBy','bodyDigest'],'final computation');
 if computation-'bodyDigest' is distinct from body
    or exists(select 1 from unnest(array['clientId','runId','asOf','cutoff','sourceProfileId','sourceProfileDigest','configVersion','configDigest','runDigest','coreVersion','computedBy','bodyDigest']) k where jsonb_typeof(computation->k) is distinct from 'string')
    or computation->>'clientId' is distinct from p_client_id or computation->>'runId' is distinct from v_run
    or computation->>'runDigest' is distinct from v_run_digest or computation->>'computedBy' is distinct from 'aisles-program-report-computation-v1'
    or computation->>'sourceProfileId' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or computation->>'configVersion' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or length(computation->>'coreVersion') not between 1 and 512
    or computation->>'sourceProfileDigest' !~ '^[0-9a-f]{64}$' or computation->>'configDigest' !~ '^[0-9a-f]{64}$'
    or computation->>'bodyDigest' !~ '^[0-9a-f]{64}$' or computation->>'bodyDigest' is distinct from encode(sha256(convert_to(v_computation_json,'UTF8')),'hex') then
   raise exception 'invalid final computation binding' using errcode='22023';
 end if;
 report:=computation->'report';
 -- SQL is deliberately a transport/structural verifier, not a second statistics
 -- engine. Core computed the body; this rejects malformed report objects but does
 -- not recompute statistics, joins, or conclusions.
 if jsonb_typeof(report) is distinct from 'object'
    or exists(select 1 from unnest(array['asOf','cutoff','status','trafficCounted','arms','srm','metrics','unjoinedBound','diagnostics']) k where not report ? k)
    or exists(select 1 from jsonb_object_keys(report) k where not k=any(array['asOf','cutoff','status','trafficCounted','arms','srm','metrics','unjoinedBound','diagnostics','multiDevice','delivery','cost','trust']))
    or jsonb_typeof(report->'asOf') is distinct from 'string' or jsonb_typeof(report->'cutoff') is distinct from 'string' or jsonb_typeof(report->'status') is distinct from 'string'
    or report->>'asOf' is distinct from computation->>'asOf' or report->>'cutoff' is distinct from computation->>'cutoff'
    or report->>'status' not in ('blocked_srm','not_yet_decided','blocked_unjoined','read')
    or jsonb_typeof(report->'trafficCounted') is distinct from 'array' or jsonb_array_length(report->'trafficCounted')<1
    or exists(select 1 from jsonb_array_elements(report->'trafficCounted') x where jsonb_typeof(x) is distinct from 'string')
    or jsonb_typeof(report->'arms') is distinct from 'object' or jsonb_typeof(report->'arms'->'control') is distinct from 'object' or jsonb_typeof(report->'arms'->'kit') is distinct from 'object'
    or jsonb_typeof(report->'srm') is distinct from 'object' or jsonb_typeof(report->'diagnostics') is distinct from 'object'
    or (report->>'status'='blocked_srm' and (report->'metrics' is distinct from 'null'::jsonb or report->'unjoinedBound' is distinct from 'null'::jsonb))
    or (report->>'status'<>'blocked_srm' and (report->'metrics'='null'::jsonb or report->'unjoinedBound'='null'::jsonb)) then raise exception 'invalid read report contract' using errcode='22023'; end if;
 perform private.assert_program_report_object(report->'arms'->'control',array['n','converters','revenueSum','revenueSumSquares','orderCountSum','orderCountSumSquares','revenueOrderSumOfProducts'],'control arm');
 perform private.assert_program_report_object(report->'arms'->'kit',array['n','converters','revenueSum','revenueSumSquares','orderCountSum','orderCountSumSquares','revenueOrderSumOfProducts'],'kit arm');
 if exists(select 1 from jsonb_each(report->'arms'->'control') x where jsonb_typeof(x.value) is distinct from 'number') or exists(select 1 from jsonb_each(report->'arms'->'kit') x where jsonb_typeof(x.value) is distinct from 'number') then raise exception 'invalid read report arms' using errcode='22023'; end if;
 perform private.assert_program_report_object(report->'srm',array['holdoutShare','pValue','threshold','passed'],'read report srm');
 if jsonb_typeof(report->'srm'->'holdoutShare') is distinct from 'number' or jsonb_typeof(report->'srm'->'pValue') is distinct from 'number' or jsonb_typeof(report->'srm'->'threshold') is distinct from 'number' or jsonb_typeof(report->'srm'->'passed') is distinct from 'boolean' or (report->'srm'->>'holdoutShare')::numeric is distinct from (run->>'holdoutShare')::numeric then raise exception 'invalid read report srm' using errcode='22023'; end if;
 perform private.assert_program_report_object(report->'diagnostics',array['units','unitsFolded','locationsSwitchedGroup','visitorsExcludedMixedGroup','visitorsWindowStillOpen','ordersAnotherCurrency','ordersGroupMismatch','joinedOrdersByArm','joinRateByArm','unjoinedOrdersInRange','unjoinedOrdersOutOfRange'],'read report diagnostics');
 perform private.assert_program_report_object(report->'diagnostics'->'units',array['visitor','location'],'read report units');
 perform private.assert_program_report_object(report->'diagnostics'->'joinedOrdersByArm',array['control','kit'],'read report joined orders');
 perform private.assert_program_report_object(report->'diagnostics'->'joinRateByArm',array['control','kit'],'read report join rates');
 if exists(select 1 from jsonb_each(report->'diagnostics'->'units') x where jsonb_typeof(x.value) is distinct from 'number') or exists(select 1 from jsonb_each(report->'diagnostics'->'joinedOrdersByArm') x where jsonb_typeof(x.value) is distinct from 'number') then raise exception 'invalid read report diagnostics' using errcode='22023'; end if;
 foreach v_key in array array['control','kit'] loop
   perform private.assert_program_report_object(report->'diagnostics'->'joinRateByArm'->v_key,array['visitors','visitorsWithCartLink','rate'],'read report join rate');
   if exists(select 1 from jsonb_each(report->'diagnostics'->'joinRateByArm'->v_key) x where jsonb_typeof(x.value) is distinct from 'number') then raise exception 'invalid read report join rate' using errcode='22023'; end if;
 end loop;
 if exists(select 1 from jsonb_each(report->'diagnostics') x where x.key not in ('units','joinedOrdersByArm','joinRateByArm') and jsonb_typeof(x.value) is distinct from 'number') then raise exception 'invalid read report diagnostics' using errcode='22023'; end if;
 if report->>'status'<>'blocked_srm' then
   perform private.assert_program_report_object(report->'metrics',array['conversion','revenuePerVisitor','averageOrderValue'],'read report metrics');
   perform private.assert_program_report_result(report->'metrics'->'conversion','conversion result'); perform private.assert_program_report_result(report->'metrics'->'revenuePerVisitor','revenue result'); perform private.assert_program_report_result(report->'metrics'->'averageOrderValue','aov result');
   perform private.assert_program_report_object(report->'unjoinedBound',array['orders','observedConclusion','kitExtreme','controlExtreme','blocked'],'read report unjoined bound');
   if jsonb_typeof(report->'unjoinedBound'->'orders') is distinct from 'number' or jsonb_typeof(report->'unjoinedBound'->'observedConclusion') is distinct from 'number' or report->'unjoinedBound'->>'observedConclusion' not in ('-1','0','1') or jsonb_typeof(report->'unjoinedBound'->'blocked') is distinct from 'boolean' then raise exception 'invalid read report unjoined bound' using errcode='22023'; end if;
   foreach v_key in array array['kitExtreme','controlExtreme'] loop perform private.assert_program_report_object(report->'unjoinedBound'->v_key,array['addedConverters','result','conclusion'],'read report extreme'); perform private.assert_program_report_number(report->'unjoinedBound'->v_key->'addedConverters','read report extreme'); perform private.assert_program_report_result(report->'unjoinedBound'->v_key->'result','read report extreme result'); if jsonb_typeof(report->'unjoinedBound'->v_key->'conclusion') is distinct from 'number' or report->'unjoinedBound'->v_key->>'conclusion' not in ('-1','0','1') then raise exception 'invalid read report extreme' using errcode='22023'; end if; end loop;
 end if;
 select kind into v_client_kind from public.clients where id=p_client_id;
 if v_client_kind is null or (v_client_kind='client' and report->'trafficCounted' is distinct from '["shopper"]'::jsonb) or (v_client_kind='reference' and report->'trafficCounted' is distinct from '["shopper","simulated"]'::jsonb) then raise exception 'invalid counted traffic for client kind' using errcode='22023'; end if;
 begin v_as_of:=(computation->>'asOf')::timestamptz; v_cutoff:=(computation->>'cutoff')::timestamptz; exception when others then raise exception 'invalid computation times' using errcode='22023'; end;
 v_final_at:=v_horizon + ((run->>'refundWindowDays')::integer * interval '1 day');
 if computation->>'asOf' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$' or computation->>'cutoff' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$'
    or v_cutoff is distinct from v_horizon or v_as_of is distinct from v_final_at
    or v_admitted<v_final_at or v_admitted>clock_timestamp() or v_as_of>clock_timestamp() then raise exception 'final report is not mature or has invalid window' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('program-report-client:'||p_client_id,0));
 select * into existing from private.program_report_completions c where c.client_id=p_client_id and c.request_id=v_request for share;
 if found then
  if existing.envelope_json is distinct from p_envelope_json or existing.job_id is distinct from v_job or existing.report_id is distinct from v_report or existing.requester_user_id is distinct from (requester_value->>'userId')::uuid or existing.requester_session_id is distinct from (requester_value->>'sessionId')::uuid then raise exception 'program report replay conflict' using errcode='40001'; end if;
  return query select * from private.program_report_completion_receipt(existing); return;
 end if;
 select count(*) into prior_count from public.read_reports r where r.client_id=p_client_id and r.run_id=v_run and r.kind='read';
 if prior_count>1 then raise exception 'ambiguous existing final report inventory' using errcode='40001'; end if;
 if prior_count=1 then raise exception 'final report slot unavailable' using errcode='40001'; end if;
 select count(*) into prior_count from public.read_reports r where r.client_id=p_client_id and r.run_id=v_run;
 if prior_count >= (run->>'plannedReports')::integer then raise exception 'program report allowance exhausted' using errcode='40001'; end if;
 insert into public.read_reports(id,client_id,run_id,kind,as_of,status,config_version,planned_reports,core_version,report,computed_at,computed_by)
 values(v_report,p_client_id,v_run,'read',v_as_of,report->>'status',computation->>'configVersion',(run->>'plannedReports')::integer,computation->>'coreVersion',report,clock_timestamp(),'aisles-program-report-service-v1');
 select encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex') into v_report_digest from public.read_reports r where r.id=v_report;
 insert into private.program_report_completions(job_id,report_id,client_id,run_id,slot_id,request_id,requester_user_id,requester_session_id,requester_role,admitted_at,run_snapshot_json,run_snapshot,run_digest,computation_json,envelope_json,envelope,envelope_digest,report_digest,computed_by)
 values(v_job,v_report,p_client_id,v_run,'final',v_request,(requester_value->>'userId')::uuid,(requester_value->>'sessionId')::uuid,requester_value->>'role',v_admitted,v_snapshot_json,run,v_run_digest,v_computation_json,p_envelope_json,e,encode(sha256(convert_to(p_envelope_json,'UTF8')),'hex'),v_report_digest,'aisles-program-report-service-v1')
 returning * into existing;
 return query select * from private.program_report_completion_receipt(existing);
end $$;

create function private.load_program_report_completion(p_client_id text,p_job_id uuid)
returns table(report_id uuid,job_id uuid,client_id text,run_id text,slot_id text,request_id text,report_digest text,envelope_digest text,stored_at timestamptz,requester jsonb,report jsonb)
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare completion private.program_report_completions%rowtype; row_json jsonb; current_digest text;
begin
 if p_client_id is null or p_client_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or p_job_id is null or current_setting('aisles.client_id',true) is distinct from p_client_id then raise exception 'reporter client binding required' using errcode='42501'; end if;
 select * into completion from private.program_report_completions c where c.client_id=p_client_id and c.job_id=p_job_id;
 if not found then return; end if;
 select to_jsonb(r),encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex') into row_json,current_digest from public.read_reports r where r.id=completion.report_id and r.client_id=p_client_id;
 if row_json is null or octet_length(row_json::text)>1048576 or completion.report_digest is distinct from current_digest then raise exception 'program report completion changed' using errcode='40001'; end if;
 return query select receipt.report_id,receipt.job_id,receipt.client_id,receipt.run_id,receipt.slot_id,receipt.request_id,receipt.report_digest,receipt.envelope_digest,receipt.stored_at,receipt.requester,row_json from private.program_report_completion_receipt(completion) receipt;
end $$;

revoke insert,update,delete,truncate on public.read_reports from aisles_reporter;
grant usage on schema private to aisles_reporter;
revoke all on function private.program_report_final_id(text,text),private.program_report_completion_receipt(private.program_report_completions),private.assert_program_report_object(jsonb,text[],text),private.complete_program_report(text,text),private.load_program_report_completion(text,uuid) from public,anon,authenticated;
revoke all on function private.assert_program_report_number(jsonb,text),private.assert_program_report_result(jsonb,text) from public,anon,authenticated,aisles_reporter;
grant execute on function private.complete_program_report(text,text),private.load_program_report_completion(text,uuid) to aisles_reporter;
