-- R4 forward repair.  195000 and 195100 may already be installed, so repair
-- the target-aware writer from its catalog definition instead of touching any
-- immutable receipt.  A fresh chain already has the corrected body.
do $$
declare source text;
  old_horizon text := 'v_horizon:=((run->>''horizon'')||''T00:00:00.000Z'')::timestamptz;';
  new_horizon text := 'if run->>''horizon'' ~ ''^[0-9]{4}-[0-9]{2}-[0-9]{2}$'' then v_horizon:=((run->>''horizon'')||''T00:00:00.000Z'')::timestamptz; elsif run->>''horizon'' ~ ''^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$'' then v_horizon:=(run->>''horizon'')::timestamptz; else raise exception ''bad''; end if;';
begin
  select pg_get_functiondef('private.complete_program_report_v4_unchecked(text,text)'::regprocedure) into source;
  if position(old_horizon in source)>0 then
    execute replace(source,old_horizon,new_horizon);
  elsif position(new_horizon in source)=0 then
    raise exception 'unexpected complete_program_report_v4_unchecked definition';
  end if;
end $$;

-- The historical envelope shape is replay-only.  Its former writer remains
-- private history, but this public entry point now requires the exact receipt
-- before it can map that receipt to the R4 response shape.
create or replace function private.complete_program_report(p_client_id text,p_envelope_json text)
returns table(report_id uuid,job_id uuid,client_id text,run_id text,target text,saved_cutoff text,slot_id text,request_id text,report_digest text,envelope_digest text,stored_at timestamptz,requester jsonb)
language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
declare e jsonb; legacy private.program_report_completions%rowtype;
begin
  begin e:=p_envelope_json::jsonb; exception when others then raise exception 'invalid program report envelope' using errcode='22023'; end;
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

revoke all on function private.complete_program_report(text,text) from public,anon,authenticated;
grant execute on function private.complete_program_report(text,text) to aisles_reporter;
