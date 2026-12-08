-- Preserve exact cart-link provenance on new outcomes. Legacy unknown rows stay
-- NULL: no guessed backfill and no claim that old synthetic orders are identified.
alter table measurement.outcomes add column traffic text
  check (traffic in ('shopper','simulated','synthetic'));
-- Match the existing simulated-traffic boundary on exposures and cart links.
alter policy outcomes_insert_client on measurement.outcomes
  with check (client_id = current_setting('aisles.client_id', true)
    and (traffic is null or traffic <> 'simulated' or private.is_reference_client(client_id)));

-- Reference stores count signed simulated visits, as program reports already do.
-- Synthetic release traffic is excluded before validation, so it neither contributes
-- nor poisons an otherwise valid section result. Existing malformed eligible rows
-- still fail closed. CREATE OR REPLACE preserves the reporter-only grants.
create or replace function private.load_zone_test_sample_rows(p_client_id text,p_global_program_run_id text,p_test_id text,p_source_context_json jsonb)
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
   where e.client_id=p_client_id and (e.traffic='shopper' or (e.traffic='simulated' and private.is_reference_client(p_client_id))) and e."group"='kit' and e.outcome='ok' and (e.default_because is null or (e.default_because='unclear' and r.state='unclear'))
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
   where (o.traffic is null or o.traffic='shopper' or (o.traffic='simulated' and private.is_reference_client(p_client_id))) and o."group"='kit' and o.currency='USD' and o.status='matured' and o.matures_at<=c.source_cutoff
     and o.placed_at>=e.at and o.placed_at<e.at+make_interval(days=>c.conversion_days)
 ), currencies as materialized (
   select exists(select 1 from eligible e join measurement.outcomes o
     on o.client_id=p_client_id and coalesce(o.unit_hash,o.visitor_hash)=e.unit_key
     where (o.traffic is null or o.traffic='shopper' or (o.traffic='simulated' and private.is_reference_client(p_client_id))) and o."group"='kit' and o.status='matured' and o.matures_at<=c.source_cutoff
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


-- Repeated reports for the same response bytes are one proof, regardless of
-- rendered_at. Collapse only identical proof fields. Conflicting reports keep
-- matching_proofs > 1 and fail the existing observation-mismatch check.
-- No row, payload or timeout ceiling is raised. Existing grants are preserved.
create or replace function private.load_zone_test_rows(p_client_id text,p_section_run_id text,p_terminal_run_json jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' set timezone='UTC' as $$
declare t record; unsigned jsonb; answer jsonb; overflow boolean; invalid_rows integer;
begin
 perform set_config('statement_timeout','5000ms',true); perform set_config('lock_timeout','1000ms',true);
 select * into t from private.zone_test_terminal(p_client_id,p_section_run_id,p_terminal_run_json);
 with requested as materialized (
   select e.*,coalesce(e.unit_hash,e.visitor_hash) unit_key,z.value zone_test,count(*) over(partition by e.client_id,e.request_id,e.at) requested_entries
   from measurement.exposures e cross join lateral jsonb_array_elements(e.zone_tests) z(value)
   where e.client_id=p_client_id and (e.traffic='shopper' or (e.traffic='simulated' and private.is_reference_client(p_client_id))) and z.value->>'runId'=p_section_run_id and z.value->>'testId'=t.test_id
 ), joined as materialized (
   select q.*,r.fact,r.rendered_table_version,r.rendered_page_type,r.rendered_state,r.matching_proofs
   from requested q left join lateral (
     select proof.*,count(*) over() matching_proofs from (
       select distinct r.zones->t.zone_id fact,r.table_version rendered_table_version,
         r.page_type rendered_page_type,r.state rendered_state
       from measurement.render_reports r
       where r.client_id=q.client_id and r.cache_key_hash=q.cache_key_hash and r.content_hash=q.content_hash
     ) proof
   ) r on true
 ), checked as materialized (
   select j.*, coalesce((j.requested_entries=1 and j.matching_proofs=1 and (j.traffic='shopper' or (j.traffic='simulated' and private.is_reference_client(p_client_id))) and j."group"='kit' and j.outcome='ok' and (j.default_because is null or (j.default_because='unclear' and j.rendered_state='unclear'))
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
   where o.client_id=p_client_id and (o.traffic is null or o.traffic='shopper' or (o.traffic='simulated' and private.is_reference_client(p_client_id))) and o."group"='kit' and o.placed_at>=t.started_at and o.placed_at<t.horizon+make_interval(days=>(p_terminal_run_json->'admission'->>'refundWindowDays')::integer) limit 10001
 ), links as materialized (
   select coalesce(l.unit_hash,l.visitor_hash) unit_key,count(*)::integer cart_links from measurement.cart_links l join units u on u.unit_key=coalesce(l.unit_hash,l.visitor_hash) where l.client_id=p_client_id and (l.traffic='shopper' or (l.traffic='simulated' and private.is_reference_client(p_client_id))) and l."group"='kit' group by 1 limit 10001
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
