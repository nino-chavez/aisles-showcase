-- R4 follow-up.  195000 has already been exercised against the restricted
-- database, so do not rewrite it: install the stricter schedule gate forward.
-- The old target-aware function remains private and uncallable after this
-- migration; the public reporter entry point below always validates the whole
-- frozen run before it can reach the prior implementation.
alter function private.complete_program_report(text,text) rename to complete_program_report_v4_unchecked;

-- `complete_program_report_v3` was renamed with its receipt formatter, but
-- its body resolves the formatter name when it runs.  Pin that historical
-- body back to its historical return shape before exposing legacy replays.
do $$
declare source text;
begin
  select pg_get_functiondef('private.complete_program_report_v3(text,text)'::regprocedure) into source;
  execute replace(source, 'private.program_report_completion_receipt(existing)', 'private.program_report_completion_receipt_v3(existing)');
end $$;

create function private.assert_program_report_schedule(p_envelope_json text)
returns void language plpgsql immutable set search_path='' set timezone='UTC' as $$
declare
  e jsonb; run jsonb; calendar jsonb; cutoff jsonb;
  v_target text; v_started timestamptz; v_horizon timestamptz;
  v_timezone text; v_planned integer;
begin
  begin e:=p_envelope_json::jsonb; exception when others then raise exception 'invalid program report envelope' using errcode='22023'; end;
  perform private.assert_program_report_object(e,array['schemaVersion','jobId','reportId','requestId','target','savedCutoff','slotId','requester','admittedAt','runSnapshot','runDigest','runSnapshotJson','computation','computationJson'],'program report envelope');
  if jsonb_typeof(e->'target') is distinct from 'string' or jsonb_typeof(e->'runSnapshot') is distinct from 'object' or jsonb_typeof(e->'runSnapshotJson') is distinct from 'string' then
    raise exception 'invalid program report envelope' using errcode='22023';
  end if;
  v_target:=e->>'target';
  begin run:=(e->>'runSnapshotJson')::jsonb; exception when others then raise exception 'invalid program run' using errcode='22023'; end;
  if run is distinct from e->'runSnapshot' then raise exception 'run snapshot bytes do not match parsed snapshot' using errcode='22023'; end if;

  -- ADR-0023 calendar data is optional only for a legacy final run.  Any run
  -- that carries it, and every monthly report, must be a complete strict plan.
  if run ? 'reportCalendar' then
    perform private.assert_program_report_object(run,array['runId','clientId','checkId','holdoutShare','conversionWindowDays','refundWindowDays','startedAt','horizon','plannedReports','reportCalendar','launchedBy','status','endedAt'],'program run');
  else
    perform private.assert_program_report_object(run,array['runId','clientId','checkId','holdoutShare','conversionWindowDays','refundWindowDays','startedAt','horizon','plannedReports','launchedBy','status','endedAt'],'legacy program run');
  end if;
  if jsonb_typeof(run->'runId') is distinct from 'string' or jsonb_typeof(run->'clientId') is distinct from 'string' or jsonb_typeof(run->'checkId') is distinct from 'string'
     or jsonb_typeof(run->'holdoutShare') is distinct from 'number' or jsonb_typeof(run->'conversionWindowDays') is distinct from 'number' or jsonb_typeof(run->'refundWindowDays') is distinct from 'number'
     or jsonb_typeof(run->'startedAt') is distinct from 'string' or jsonb_typeof(run->'horizon') is distinct from 'string' or jsonb_typeof(run->'plannedReports') is distinct from 'number'
     or jsonb_typeof(run->'launchedBy') is distinct from 'string' or jsonb_typeof(run->'status') is distinct from 'string' or run->'endedAt' is distinct from 'null'::jsonb
     or (run->>'holdoutShare')::numeric<=0 or (run->>'holdoutShare')::numeric>=1
     or (run->>'conversionWindowDays') !~ '^[0-9]{1,4}$' or (run->>'refundWindowDays') !~ '^[0-9]{1,4}$' or (run->>'plannedReports') !~ '^[1-9][0-9]{0,5}$'
     or (run->>'startedAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$' or run->>'status' is distinct from 'running' then
    raise exception 'invalid program run' using errcode='22023';
  end if;
  begin
    v_started:=(run->>'startedAt')::timestamptz;
    if run->>'horizon' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      v_horizon:=((run->>'horizon')||'T00:00:00.000Z')::timestamptz;
    elsif run->>'horizon' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$' then
      v_horizon:=(run->>'horizon')::timestamptz;
    else raise exception 'bad horizon'; end if;
    if v_horizon<=v_started then raise exception 'bad interval'; end if;
  exception when others then raise exception 'invalid program run times' using errcode='22023'; end;

  if v_target is distinct from 'monthly' and v_target is distinct from 'final' then raise exception 'invalid report target' using errcode='22023'; end if;
  if v_target='monthly' and not (run ? 'reportCalendar') then raise exception 'monthly schedule is required' using errcode='22023'; end if;
  if not (run ? 'reportCalendar') then return; end if;
  calendar:=run->'reportCalendar';
  perform private.assert_program_report_object(calendar,array['ruleVersion','timeZone','monthlyCutoffs'],'program report calendar');
  if jsonb_typeof(calendar->'ruleVersion') is distinct from 'number' or calendar->>'ruleVersion' is distinct from '1'
     or jsonb_typeof(calendar->'timeZone') is distinct from 'string' or jsonb_typeof(calendar->'monthlyCutoffs') is distinct from 'array' then
    raise exception 'invalid program report calendar' using errcode='22023';
  end if;
  v_timezone:=calendar->>'timeZone';
  if v_timezone<> 'UTC' and position('/' in v_timezone)=0 then raise exception 'invalid program report timezone' using errcode='22023'; end if;
  begin perform clock_timestamp() at time zone v_timezone; exception when others then raise exception 'invalid program report timezone' using errcode='22023'; end;
  if jsonb_array_length(calendar->'monthlyCutoffs')>3660 or exists(select 1 from jsonb_array_elements(calendar->'monthlyCutoffs') x where jsonb_typeof(x) is distinct from 'string') then
    raise exception 'invalid monthly schedule' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_array_elements(calendar->'monthlyCutoffs') x where x#>>'{}' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$') then raise exception 'invalid monthly cutoff' using errcode='22023'; end if;
  begin
    if exists(select 1 from jsonb_array_elements(calendar->'monthlyCutoffs') x where to_char((x#>>'{}')::timestamptz at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') is distinct from x#>>'{}') then raise exception 'bad cutoff'; end if;
    if exists(with entries as (select ord,(x#>>'{}')::timestamptz as at from jsonb_array_elements(calendar->'monthlyCutoffs') with ordinality as s(x,ord)), ordered as (select at,lag(at) over(order by ord) as prior from entries) select 1 from ordered where at<=v_started or at>=v_horizon or (prior is not null and at<=prior)) then raise exception 'bad schedule'; end if;
  exception when others then raise exception 'monthly schedule is invalid or unavailable' using errcode='22023'; end;
  v_planned:=(run->>'plannedReports')::integer;
  if jsonb_array_length(calendar->'monthlyCutoffs')+1<>v_planned then raise exception 'monthly schedule is incomplete' using errcode='22023'; end if;
end $$;

create function private.complete_program_report(p_client_id text,p_envelope_json text)
returns table(report_id uuid,job_id uuid,client_id text,run_id text,target text,saved_cutoff text,slot_id text,request_id text,report_digest text,envelope_digest text,stored_at timestamptz,requester jsonb)
language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
declare e jsonb; legacy private.program_report_completions%rowtype;
begin
  begin e:=p_envelope_json::jsonb; exception when others then raise exception 'invalid program report envelope' using errcode='22023'; end;
  -- R3 completion envelopes never carried a target or saved cutoff.  Their
  -- only valid post-migration operation is an exact final replay, so retain
  -- the original validator and map its immutable receipt to the R4 shape.
  if not (e ? 'target') and not (e ? 'savedCutoff') then
    if p_client_id is null or p_client_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or current_setting('aisles.client_id',true) is distinct from p_client_id then raise exception 'reporter client binding required' using errcode='42501'; end if;
    select * into legacy from private.program_report_completions c where c.client_id=p_client_id and c.envelope_json=p_envelope_json;
    if not found then raise exception 'legacy report completion replay unavailable' using errcode='40001'; end if;
    return query
      select receipt.report_id,receipt.job_id,receipt.client_id,receipt.run_id,
             'final'::text,null::text,receipt.slot_id,receipt.request_id,
             receipt.report_digest,receipt.envelope_digest,receipt.stored_at,receipt.requester
      from private.program_report_completion_receipt_v3(legacy) receipt;
    return;
  end if;
  perform private.assert_program_report_schedule(p_envelope_json);
  return query select * from private.complete_program_report_v4_unchecked(p_client_id,p_envelope_json);
end $$;

revoke all on function private.assert_program_report_schedule(text),private.complete_program_report_v4_unchecked(text,text),private.complete_program_report(text,text) from public,anon,authenticated;
grant execute on function private.complete_program_report(text,text) to aisles_reporter;
