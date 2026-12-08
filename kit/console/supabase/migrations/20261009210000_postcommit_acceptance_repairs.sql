-- Forward-only repairs for post-commit acceptance findings. Historical receipts
-- and writers remain untouched; this migration tightens only current entrypoints.

create function private.assert_program_report_body(p_client_id text,p_envelope_json text)
returns void language plpgsql stable set search_path='' as $$
declare e jsonb; computation jsonb; report jsonb; run jsonb; v_key text; v_client_kind text;
begin
  begin e:=p_envelope_json::jsonb; computation:=(e->>'computationJson')::jsonb; report:=computation->'report'; run:=e->'runSnapshot';
  exception when others then raise exception 'invalid read report contract' using errcode='22023'; end;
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

end $$;

do $$ declare source text; begin
  select pg_get_functiondef('private.complete_program_report(text,text)'::regprocedure) into source;
  if position('private.assert_program_report_body(p_client_id,p_envelope_json)' in source)=0 then
    source:=replace(source,'perform private.assert_program_report_schedule(p_envelope_json);',E'perform private.assert_program_report_body(p_client_id,p_envelope_json);\n  perform private.assert_program_report_schedule(p_envelope_json);');
    if position('private.assert_program_report_body(p_client_id,p_envelope_json)' in source)=0 then raise exception 'current report writer insertion point missing'; end if;
    execute source;
  end if;
end $$;

revoke execute on function private.complete_program_report_v4_unchecked(text,text),private.complete_program_report_v3(text,text),private.load_program_report_completion_v3(text,uuid) from aisles_reporter;
revoke all on function private.assert_program_report_body(text,text) from public,anon,authenticated,aisles_reporter;

do $$ declare source text; signature text; begin
  foreach signature in array array['private.complete_rendered_validation_job(uuid,uuid,text,text,text,text,text)','private.complete_exact_rendered_validation_job(uuid,uuid,text,text,text,text,text,text)'] loop
    select pg_get_functiondef(signature::regprocedure) into source;
    if position('p_service_outcome=''succeeded'' and p_validation_status=''unavailable''' in source)=0 then
      source:=replace(source,'or (p_validation_status=''passed'' and p_service_outcome<>''succeeded'')','or (p_service_outcome=''succeeded'' and p_validation_status=''unavailable'') or (p_validation_status=''passed'' and p_service_outcome<>''succeeded'')');
      if position('p_service_outcome=''succeeded'' and p_validation_status=''unavailable''' in source)=0 then raise exception 'renderer completion insertion point missing: %',signature; end if;
      source:=replace(source,'if p_completion_request_id is null or p_completion_request_id<>','if p_service_outcome is null or p_validation_status is null or p_completion_request_id is null or p_completion_request_id<>');
      execute source;
    end if;
  end loop;
end $$;

-- AFTER triggers run only for the row operation the upsert actually performed.
-- An exception still rolls back the write and the serialized counter update.
create or replace function private.guard_membership_principals()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed integer;
begin
  if tg_op in ('UPDATE', 'DELETE') and auth.uid() is not null and old.user_id = auth.uid() then
    raise exception 'self membership change refused' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' and new.role = 'principal' then
    insert into private.membership_principal_counts (client_id, principal_count)
    values (new.client_id, 1)
    on conflict (client_id) do update
      set principal_count = membership_principal_counts.principal_count + 1;
  elsif tg_op = 'UPDATE' and old.role <> 'principal' and new.role = 'principal' then
    insert into private.membership_principal_counts (client_id, principal_count)
    values (new.client_id, 1)
    on conflict (client_id) do update
      set principal_count = membership_principal_counts.principal_count + 1;
  elsif (tg_op = 'DELETE' and old.role = 'principal')
    or (tg_op = 'UPDATE' and old.role = 'principal' and new.role <> 'principal') then
    update private.membership_principal_counts
    set principal_count = principal_count - 1
    where client_id = old.client_id and principal_count > 1;
    get diagnostics changed = row_count;
    if changed <> 1 then
      raise exception 'last principal removal refused' using errcode = '23514';
    end if;
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end
$$;

revoke all on function private.guard_membership_principals() from public, anon, authenticated;

drop trigger memberships_guard_principals on public.memberships;
create trigger memberships_guard_principals
after insert or update or delete on public.memberships
for each row execute function private.guard_membership_principals();

-- Repair any counter inflated by the previous BEFORE INSERT upsert path.
update private.membership_principal_counts c set principal_count=(
  select count(*)::integer from public.memberships m where m.client_id=c.client_id and m.role='principal'
);
