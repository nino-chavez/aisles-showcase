-- R5: bounded, reporter-only SQL projections for section-test sample and read.
-- Core owns DO/R2/KV reads and sends the frozen context/run snapshots.  This
-- migration validates those supplied identities; it does not pretend SQL can
-- read Core storage.

create table private.zone_test_result_completions (
  client_id text not null references public.clients(id) on delete restrict,
  request_id text not null check (request_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  section_run_id text not null check (section_run_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  terminal_run jsonb not null,
  terminal_digest text not null check (terminal_digest ~ '^[0-9a-f]{64}$'),
  admission_digest text not null check (admission_digest ~ '^[0-9a-f]{64}$'),
  result jsonb not null,
  result_digest text not null check (result_digest ~ '^[0-9a-f]{64}$'),
  stored_at timestamptz not null default clock_timestamp(),
  primary key (client_id, request_id),
  unique (client_id, section_run_id),
  check (octet_length(terminal_run::text) <= 1048576),
  check (octet_length(result::text) <= 1048576)
);
alter table private.zone_test_result_completions enable row level security;
alter table private.zone_test_result_completions force row level security;
revoke all on private.zone_test_result_completions from public,anon,authenticated,aisles_reporter;

create function private.reject_zone_test_result_completion_mutation() returns trigger language plpgsql security definer set search_path='' as $$
begin raise exception 'zone test result completions are immutable' using errcode='55000'; end $$;
create trigger zone_test_result_completions_immutable before update or delete on private.zone_test_result_completions for each row execute function private.reject_zone_test_result_completion_mutation();
create trigger zone_test_result_completions_no_truncate before truncate on private.zone_test_result_completions for each statement execute function private.reject_zone_test_result_completion_mutation();

create function private.zone_test_canonical_json(p_value jsonb) returns text
language plpgsql immutable strict set search_path='' as $$
declare answer text;
begin
 case jsonb_typeof(p_value)
 when 'object' then select '{'||coalesce(string_agg(to_json(key)::text||':'||private.zone_test_canonical_json(value),',' order by key collate "C"),'')||'}' into answer from jsonb_each(p_value);
 when 'array' then select '['||coalesce(string_agg(private.zone_test_canonical_json(value),',' order by ordinality),'')||']' into answer from jsonb_array_elements(p_value) with ordinality;
 else answer:=p_value::text;
 end case;
 return answer;
end $$;
create function private.zone_test_digest(p_value jsonb) returns text language sql immutable strict set search_path='' as $$
 select encode(sha256(convert_to(private.zone_test_canonical_json(p_value),'UTF8')),'hex')
$$;
create function private.zone_test_require_reporter(p_client_id text) returns void language plpgsql stable security definer set search_path='' as $$
begin
 if p_client_id is null or p_client_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
    or current_setting('aisles.client_id',true) is distinct from p_client_id then
   raise exception 'section-test reporter client binding required' using errcode='42501';
 end if;
end $$;

-- The context is a Core-frozen snapshot, not a browser request.  Check every
-- identity that SQL can check without inventing an R2/KV reader.
create function private.zone_test_sample_context(p_client_id text,p_program_run_id text,p_test_id text,p_context jsonb)
returns table(page_type text,zone_id text,table_version text,table_content_hash text,definition_hash text,treatment jsonb,profile_id text,profile_digest text,min_lift numeric,max_days integer,planned integer,source_cutoff timestamptz,conversion_days integer,refund_days integer)
language plpgsql stable security definer set search_path='' as $$
declare d jsonb; table_json jsonb; config_json jsonb; profile_json jsonb;
begin
 perform private.zone_test_require_reporter(p_client_id);
 if p_context is null or octet_length(p_context::text)>1048576 or jsonb_typeof(p_context)<>'object'
    or p_context->>'schema_version'<>'1' or p_context->>'client_id'<>p_client_id
    or p_context->>'program_run_id'<>p_program_run_id or p_context->>'test_id'<>p_test_id
    or p_context->'pointer'->>'clientId'<>p_client_id or p_context->'pointer'->>'program'<>'on'
    or p_context->'pointer'->'programRun'->>'runId'<>p_program_run_id
    or p_context->'program'->'run'->>'clientId'<>p_client_id or p_context->'program'->'run'->>'runId'<>p_program_run_id
    or p_context->'program'->'run'->>'status'<>'running'
    or p_context->'program'->'status'->>'status'<>'running'
    or p_context->'program'->'status'->>'at' is distinct from p_context->'program'->'run'->>'startedAt'
    or p_context->'table'->'json'->>'clientId'<>p_client_id
    or p_context->'table'->'json'->>'tableVersion' is distinct from p_context->'pointer'->>'tableVersion'
    or p_context->'pointer'->>'tableContentHash' !~ '^[0-9a-f]{64}$'
    or p_context->'table'->>'contentHash' is distinct from p_context->'pointer'->>'tableContentHash'
    or p_context->'config'->'json'->>'clientId'<>p_client_id or p_context->'profile'->'json'->>'clientId'<>p_client_id
    or p_context->'config'->>'digest' !~ '^[0-9a-f]{64}$' or p_context->'profile'->>'digest' !~ '^[0-9a-f]{64}$' or p_context->'table'->>'digest' !~ '^[0-9a-f]{64}$'
    or p_context->>'source_cutoff' is null then
   raise exception 'invalid frozen section-test sample context' using errcode='22023';
 end if;
 table_json:=p_context->'table'->'json'; config_json:=p_context->'config'->'json'; profile_json:=p_context->'profile'->'json';
 select value into d from jsonb_array_elements(table_json->'zoneTests') value where value->>'testId'=p_test_id;
 if d is null or jsonb_typeof(d->'treatmentByState')<>'object' or not exists(select 1 from jsonb_each(d->'treatmentByState'))
    or config_json->'measurement'->>'plannedZoneTests' !~ '^[1-9][0-9]*$'
    or profile_json->>'minimumDetectableLift' is null or profile_json->>'maxDays' !~ '^[1-9][0-9]*$' then
   raise exception 'frozen section-test definition is incomplete' using errcode='22023';
 end if;
  begin source_cutoff:=(p_context->>'source_cutoff')::timestamptz; exception when others then raise exception 'invalid frozen section-test source cutoff' using errcode='22023'; end;
  page_type:=d->>'pageType'; zone_id:=d->>'zoneId'; table_version:=table_json->>'tableVersion'; table_content_hash:=p_context->'pointer'->>'tableContentHash';
 definition_hash:=private.zone_test_digest(d); treatment:=d->'treatmentByState'; profile_id:=p_context->'profile'->>'id'; profile_digest:=p_context->'profile'->>'digest';
  min_lift:=(profile_json->>'minimumDetectableLift')::numeric; max_days:=(profile_json->>'maxDays')::integer; planned:=(config_json->'measurement'->>'plannedZoneTests')::integer;
  conversion_days:=(p_context->'program'->'run'->>'conversionWindowDays')::integer; refund_days:=(p_context->'program'->'run'->>'refundWindowDays')::integer;
  if page_type is null or zone_id is null or table_version is null or table_content_hash is null or profile_id is null or min_lift<=0 or conversion_days<0 or refund_days<0 then raise exception 'invalid frozen section-test definition' using errcode='22023'; end if;
 return next;
end $$;

-- Every global-kit shopper reaching this exact zone is in the declared 50/50
-- population.  That includes unclear and untreated states which render default.
create function private.load_zone_test_sample_rows(p_client_id text,p_global_program_run_id text,p_test_id text,p_source_context_json jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
 declare c record; unsigned jsonb; eligible_count integer; converted_count integer; observed_days integer; non_usd boolean;
begin
 perform set_config('statement_timeout','5000ms',true); perform set_config('lock_timeout','1000ms',true);
 select * into c from private.zone_test_sample_context(p_client_id,p_global_program_run_id,p_test_id,p_source_context_json);
 with eligible as materialized (
   select distinct on (coalesce(e.unit_hash,e.visitor_hash))
     coalesce(e.unit_hash,e.visitor_hash) as unit_key,e.at
   from measurement.exposures e
   join measurement.render_reports r
     on r.client_id=e.client_id and r.cache_key_hash=e.cache_key_hash and r.content_hash=e.content_hash
   where e.client_id=p_client_id and e.traffic='shopper' and e."group"='kit' and e.outcome='ok' and (e.default_because is null or (e.default_because='unclear' and r.state='unclear'))
     and e.pointer->>'program'='on' and e.pointer->'programRun'->>'runId'=p_global_program_run_id
     and e.pointer->>'tableVersion'=c.table_version and e.pointer->>'tableContentHash'=c.table_content_hash and e.page_type=c.page_type
     and r.table_version=c.table_version and r.page_type=c.page_type and (e.segment=(e.pointer->>'tableVersion')||'.'||(e.pointer->>'generation')||'.'||r.state or starts_with(e.segment,(e.pointer->>'tableVersion')||'.'||(e.pointer->>'generation')||'.'||r.state||'.')) and jsonb_typeof(r.zones->c.zone_id)='object'
     and r.zones->c.zone_id->>'shown' is not null
     and r.zones->c.zone_id->>'renderFallback' is null
     and e.at + make_interval(days=>c.conversion_days+c.refund_days)<=c.source_cutoff
   order by coalesce(e.unit_hash,e.visitor_hash),e.at
   limit 10001
 ), converted as materialized (
   select distinct e.unit_key
   from eligible e join measurement.outcomes o
     on o.client_id=p_client_id and coalesce(o.unit_hash,o.visitor_hash)=e.unit_key
   where o."group"='kit' and o.currency='USD' and o.status='matured' and o.matures_at<=c.source_cutoff
     and o.placed_at>=e.at and o.placed_at<e.at+make_interval(days=>c.conversion_days)
 ), currencies as materialized (
   select exists(select 1 from eligible e join measurement.outcomes o
     on o.client_id=p_client_id and coalesce(o.unit_hash,o.visitor_hash)=e.unit_key
     where o."group"='kit' and o.status='matured' and o.matures_at<=c.source_cutoff
       and o.placed_at>=e.at and o.placed_at<e.at+make_interval(days=>c.conversion_days) and o.currency<>'USD') as has_non_usd
 ), counts as (
   select count(*)::integer as eligible_count,
     (select count(*)::integer from converted) as converted_count,
     greatest(1,(max(e.at)::date-min(e.at)::date+1))::integer as observed_days
   from eligible e
 )
 select jsonb_build_object(
   'client_id',p_client_id,'program_run_id',p_global_program_run_id,'test_id',p_test_id,
   'page_type',c.page_type,'zone_id',c.zone_id,'table_version',c.table_version,'definition_hash',c.definition_hash,
   'treatment_by_state',c.treatment,'source_profile_id',c.profile_id,'source_profile_digest',c.profile_digest,
   'source_cutoff',to_char(c.source_cutoff at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'eligible_visitors',counts.eligible_count,'converted_visitors',counts.converted_count,'observed_days',counts.observed_days,
   'minimum_detectable_lift',c.min_lift,'max_days',c.max_days,'planned_zone_tests',c.planned),
   counts.eligible_count,counts.converted_count,counts.observed_days,currencies.has_non_usd
 into unsigned,eligible_count,converted_count,observed_days,non_usd
 from counts cross join currencies left join eligible e on true
 group by counts.eligible_count,counts.converted_count,counts.observed_days,currencies.has_non_usd;
 if eligible_count is null or eligible_count=0 or eligible_count>10000 or converted_count=0 or converted_count>=eligible_count
    or observed_days is null or non_usd or octet_length(unsigned::text)>1048000 then return null; end if;
 return unsigned||jsonb_build_object('source_digest',private.zone_test_digest(unsigned));
end $$;

create function private.zone_test_terminal(p_client_id text,p_section_run_id text,p_terminal jsonb)
returns table(test_id text,definition_hash text,table_version text,table_content_hash text,page_type text,zone_id text,global_program_run_id text,started_at timestamptz,horizon timestamptz,run_digest text)
language plpgsql stable security definer set search_path='' as $$
begin
 perform private.zone_test_require_reporter(p_client_id);
 if p_terminal is null or octet_length(p_terminal::text)>1048576 or jsonb_typeof(p_terminal)<>'object'
    or p_terminal->>'clientId'<>p_client_id or p_terminal->>'runId'<>p_section_run_id or p_terminal->>'status'<>'read'
    or p_terminal->>'testId' is null or p_terminal->>'definitionHash' !~ '^[0-9a-f]{64}$'
    or jsonb_typeof(p_terminal->'armHashes')<>'object' or jsonb_typeof(p_terminal->'admission')<>'object'
    or p_terminal->'admission'->>'tableVersion' is null or p_terminal->'admission'->>'contentHash' !~ '^[0-9a-f]{64}$'
    or p_terminal->'admission'->>'pageType' is null or p_terminal->'admission'->>'zoneId' is null
    or p_terminal->'admission'->>'programRunId' is null or jsonb_typeof(p_terminal->'admission'->'treatmentByState')<>'object'
    or not exists(select 1 from jsonb_each(p_terminal->'admission'->'treatmentByState')) then raise exception 'invalid terminal section-test proof' using errcode='22023'; end if;
 begin started_at:=(p_terminal->>'startedAt')::timestamptz; horizon:=(p_terminal->>'horizon')::timestamptz; exception when others then raise exception 'invalid terminal section-test window' using errcode='22023'; end;
 if horizon<=started_at then raise exception 'invalid terminal section-test window' using errcode='22023'; end if;
 test_id:=p_terminal->>'testId'; definition_hash:=p_terminal->>'definitionHash'; table_version:=p_terminal->'admission'->>'tableVersion'; table_content_hash:=p_terminal->'admission'->>'contentHash'; page_type:=p_terminal->'admission'->>'pageType'; zone_id:=p_terminal->'admission'->>'zoneId'; global_program_run_id:=p_terminal->'admission'->>'programRunId'; run_digest:=private.zone_test_digest(p_terminal); return next;
end $$;

create function private.load_zone_test_rows(p_client_id text,p_section_run_id text,p_terminal_run_json jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
declare t record; unsigned jsonb; answer jsonb; overflow boolean; invalid_rows integer;
begin
 perform set_config('statement_timeout','5000ms',true); perform set_config('lock_timeout','1000ms',true);
 select * into t from private.zone_test_terminal(p_client_id,p_section_run_id,p_terminal_run_json);
 with requested as materialized (
   select e.*,coalesce(e.unit_hash,e.visitor_hash) unit_key,z.value zone_test,count(*) over(partition by e.client_id,e.request_id,e.at) requested_entries
   from measurement.exposures e cross join lateral jsonb_array_elements(e.zone_tests) z(value)
   where e.client_id=p_client_id and z.value->>'runId'=p_section_run_id and z.value->>'testId'=t.test_id
 ), joined as materialized (
   select q.*,r.zones->t.zone_id fact,r.table_version rendered_table_version,r.page_type rendered_page_type,r.state rendered_state from requested q left join measurement.render_reports r
     on r.client_id=q.client_id and r.cache_key_hash=q.cache_key_hash and r.content_hash=q.content_hash
 ), checked as materialized (
   select j.*, coalesce((j.requested_entries=1 and j.traffic='shopper' and j."group"='kit' and j.outcome='ok' and (j.default_because is null or (j.default_because='unclear' and j.rendered_state='unclear'))
     and j.pointer->>'program'='on' and j.pointer->'programRun'->>'runId'=t.global_program_run_id
     and j.pointer->>'tableVersion'=t.table_version and j.pointer->>'tableContentHash'=t.table_content_hash
     and j.page_type=t.page_type and j.at>=t.started_at and j.at<t.horizon
     and j.zone_test->>'arm' in ('candidate','default') and j.rendered_table_version=t.table_version and j.rendered_page_type=t.page_type and j.segment=(j.pointer->>'tableVersion')||'.'||(j.pointer->>'generation')||'.'||j.rendered_state||'.'||p_section_run_id||':'||(j.zone_test->>'arm')
     and jsonb_typeof(j.fact)='object' and j.fact->>'renderFallback' is null
     and j.zone_test->>'observationDigest'=private.zone_test_digest(j.zone_test->'observation')
     and j.zone_test->'observation' @> jsonb_build_object('schemaVersion',1,'clientId',p_client_id,'programRunId',t.global_program_run_id,'runId',p_section_run_id,'testId',t.test_id,'definitionHash',t.definition_hash,'tableVersion',t.table_version,'tableContentHash',t.table_content_hash,'pageType',t.page_type,'zoneId',t.zone_id,'state',j.rendered_state,'arm',j.zone_test->>'arm','responseContentHash',j.content_hash,'cacheKeyHash',j.cache_key_hash,'renderFallback',null)
     and j.zone_test->'observation'->>'shownCandidate'=j.fact->>'shown'
     and (j.zone_test->'observation'->>'isDefault')::boolean=(j.fact->>'isDefault')::boolean
     and ((j.zone_test->>'arm'='candidate' and coalesce((j.fact->>'isDefault')::boolean,false)=false and j.fact->>'shown'=p_terminal_run_json->'admission'->'treatmentByState'->>j.rendered_state)
       or ((j.zone_test->>'arm'='default' or p_terminal_run_json->'admission'->'treatmentByState'->>j.rendered_state is null) and coalesce((j.fact->>'isDefault')::boolean,false)=true)) ),false) as valid
   from joined j
 ), exposure_rows as materialized (select * from checked where valid limit 10001), units as materialized (
   select unit_key,min(zone_test->>'arm') arm from exposure_rows group by unit_key
 ), orders as materialized (
   select o.*,coalesce(o.unit_hash,o.visitor_hash) unit_key from measurement.outcomes o
   where o.client_id=p_client_id and o."group"='kit' and o.placed_at>=t.started_at and o.placed_at<t.horizon+make_interval(days=>(p_terminal_run_json->'admission'->>'refundWindowDays')::integer) limit 10001
 ), links as materialized (
   select coalesce(l.unit_hash,l.visitor_hash) unit_key,count(*)::integer cart_links from measurement.cart_links l join units u on u.unit_key=coalesce(l.unit_hash,l.visitor_hash) where l.client_id=p_client_id and l."group"='kit' group by 1 limit 10001
 ) select jsonb_build_object('client_id',p_client_id,'program_run_id',t.global_program_run_id,'test_id',t.test_id,'table_version',t.table_version,'definition_hash',t.definition_hash,
  'exposures',coalesce((select jsonb_agg(jsonb_build_object('pointer',jsonb_build_object('tableVersion',e.pointer->>'tableVersion','tableContentHash',e.pointer->>'tableContentHash','program','on','programRun',jsonb_build_object('runId',t.global_program_run_id)),'zoneTests',jsonb_build_object('runId',p_section_run_id,'testId',t.test_id,'arm',e.zone_test->>'arm','observation',e.zone_test->'observation','observationDigest',e.zone_test->>'observationDigest'),'visitorHash',e.visitor_hash,'unitKey',e.unit_key,'assignmentUnit',coalesce(e.assignment_unit,'visitor'),'entryAt',to_char(e.at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'pageType',e.page_type,'cacheKeyHash',e.cache_key_hash,'contentHash',e.content_hash,'segment',e.rendered_state,'outcome','ok','defaultBecause',e.default_because,'render',jsonb_build_object('zoneId',t.zone_id,'shownCandidate',e.fact->>'shown','isDefault',(e.fact->>'isDefault')::boolean,'renderFallback',false)) order by e.unit_key,e.at) from exposure_rows e),'[]'::jsonb),
  'orders',coalesce((select jsonb_agg(jsonb_build_object('unitKey',case when u.unit_key is null then null else o.unit_key end,'group',case when u.unit_key is null then null when u.arm='candidate' then 'kit' else 'control' end,'placedAt',to_char(o.placed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'value',o.value,'currency',o.currency,'status',o.status,'maturesAt',to_char(o.matures_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) order by o.order_ref) from orders o left join units u on u.unit_key=o.unit_key),'[]'::jsonb),
  'cart_links',coalesce((select jsonb_agg(jsonb_build_object('unitKey',unit_key,'cartLinks',cart_links) order by unit_key) from links),'[]'::jsonb)),
  ((select count(*) from checked where not valid)>0 or (select count(*) from exposure_rows)>10000 or (select count(*) from orders)>10000 or (select count(*) from links)>10000),
  (select count(*) from checked where not valid)
  into unsigned,overflow,invalid_rows;
 if invalid_rows>0 then raise exception 'section-test source observation mismatch' using errcode='22023'; end if;
 if overflow or octet_length(unsigned::text)>1048000 then raise exception 'section-test source exceeds bounds' using errcode='54000'; end if;
 answer:=unsigned||jsonb_build_object('source_digest',private.zone_test_digest(unsigned)); return answer;
end; $$;

create function private.load_zone_test_result(p_client_id text,p_section_run_id text,p_admission_digest text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r private.zone_test_result_completions%rowtype;
begin perform private.zone_test_require_reporter(p_client_id); if p_admission_digest !~ '^[0-9a-f]{64}$' then raise exception 'invalid admission digest' using errcode='22023'; end if;
 select * into r from private.zone_test_result_completions where client_id=p_client_id and section_run_id=p_section_run_id;
 if not found then return null; end if; if r.admission_digest<>p_admission_digest or r.result_digest<>private.zone_test_digest(r.result) then raise exception 'section-test result conflict' using errcode='40001'; end if; return r.result; end $$;

-- Preserve the producer signed bytes: JSONB changes numeric spelling and locale ordering.
-- Their parsed value must equal the stored unsigned result before the byte digest is accepted.
create function private.complete_zone_test_result(p_client_id text,p_request_id text,p_section_run_id text,p_terminal_run_json jsonb,p_admission_digest text,p_result_json jsonb,p_unsigned_result_json text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare t record; existing private.zone_test_result_completions%rowtype; result_digest text;
begin
 perform private.zone_test_require_reporter(p_client_id); perform set_config('statement_timeout','5000ms',true); perform set_config('lock_timeout','1000ms',true);
 select * into t from private.zone_test_terminal(p_client_id,p_section_run_id,p_terminal_run_json);
 if p_request_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or p_admission_digest !~ '^[0-9a-f]{64}$' or p_admission_digest is distinct from private.zone_test_digest(p_terminal_run_json->'admission') or p_result_json is null or octet_length(p_result_json::text)>1048576
    or p_result_json->>'clientId'<>p_client_id or p_result_json->>'admissionDigest'<>p_admission_digest or p_result_json->>'sourceDigest' !~ '^[0-9a-f]{64}$'
    or p_result_json->'run' is distinct from p_terminal_run_json or p_unsigned_result_json is null or octet_length(p_unsigned_result_json)>1048576 or p_unsigned_result_json::jsonb is distinct from p_result_json-'resultDigest' or p_result_json->>'resultDigest' is distinct from encode(sha256(convert_to(p_unsigned_result_json,'UTF8')),'hex') then raise exception 'invalid section-test result receipt' using errcode='22023'; end if;
 result_digest:=private.zone_test_digest(p_result_json); perform pg_advisory_xact_lock(hashtextextended('section-test:'||p_client_id||':'||p_section_run_id,0));
 select * into existing from private.zone_test_result_completions where client_id=p_client_id and request_id=p_request_id for share;
 if found then if existing.terminal_run is distinct from p_terminal_run_json or existing.admission_digest<>p_admission_digest or existing.result is distinct from p_result_json then raise exception 'section-test replay conflict' using errcode='40001'; end if; return existing.result; end if;
 if exists(select 1 from private.zone_test_result_completions where client_id=p_client_id and section_run_id=p_section_run_id) then raise exception 'section-test result already completed' using errcode='40001'; end if;
 insert into private.zone_test_result_completions(client_id,request_id,section_run_id,terminal_run,terminal_digest,admission_digest,result,result_digest) values(p_client_id,p_request_id,p_section_run_id,p_terminal_run_json,t.run_digest,p_admission_digest,p_result_json,result_digest);
 return p_result_json;
end $$;

revoke all on function private.reject_zone_test_result_completion_mutation(),private.zone_test_canonical_json(jsonb),private.zone_test_digest(jsonb),private.zone_test_require_reporter(text),private.zone_test_sample_context(text,text,text,jsonb),private.load_zone_test_sample_rows(text,text,text,jsonb),private.zone_test_terminal(text,text,jsonb),private.load_zone_test_rows(text,text,jsonb),private.load_zone_test_result(text,text,text),private.complete_zone_test_result(text,text,text,jsonb,text,jsonb,text) from public,anon,authenticated;
grant usage on schema private to aisles_reporter;
grant execute on function private.load_zone_test_sample_rows(text,text,text,jsonb),private.load_zone_test_rows(text,text,jsonb),private.load_zone_test_result(text,text,text),private.complete_zone_test_result(text,text,text,jsonb,text,jsonb,text) to aisles_reporter;
