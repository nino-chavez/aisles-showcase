-- The console traces sessions through narrow, client-scoped RPCs. Measurement tables remain
-- absent from the Data API and inaccessible to authenticated users directly.

-- The existing (client_id, visitor_hash, at) index cannot resolve a session lookup because its
-- second key is visitor_hash. Before this index, EXPLAIN showed an Append of Seq Scans over every
-- exposure partition for client_id + session_id, so the trace's exposure-only lookup would scan it.
create index exposures_client_session_idx
  on measurement.exposures (client_id, session_id);

create function public.recent_sessions(target_client text, since timestamptz, max_rows integer default 50)
returns table (
  session_id text,
  started_at timestamptz,
  "group" text,
  traffic text,
  landing_state text,
  landing_outcome text,
  certainty numeric,
  classified boolean,
  table_version text,
  page_views bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(private.member_role(target_client), '') not in ('operator', 'principal') then
    return;
  end if;

  return query
  with eligible_sessions as materialized (
    select session_record.session_id
    from measurement.session_records as session_record
    where session_record.client_id = target_client
      and session_record.started_at >= since

    union

    select exposure.session_id
    from measurement.exposures as exposure
    where exposure.client_id = target_client
      and exposure.at >= since
  ), session_records as materialized (
    select distinct on (session_record.session_id)
      session_record.session_id,
      session_record.started_at,
      session_record."group",
      session_record.traffic,
      session_record.landing,
      session_record.table_version
    from measurement.session_records as session_record
    join eligible_sessions on eligible_sessions.session_id = session_record.session_id
    where session_record.client_id = target_client
    order by session_record.session_id, session_record.started_at desc
  ), session_exposures as materialized (
    -- eligible_sessions has already applied the client and since bounds. This second lookup reads
    -- the whole eligible session so its start and page-view count remain correct across the boundary.
    select
      exposure.session_id,
      pg_catalog.min(exposure.at) as started_at,
      case
        when pg_catalog.count(*) filter (where exposure."group" is null) = 0
         and pg_catalog.min(exposure."group") = pg_catalog.max(exposure."group")
          then pg_catalog.min(exposure."group")
        else null
      end as "group",
      case
        when pg_catalog.min(exposure.traffic) = pg_catalog.max(exposure.traffic)
          then pg_catalog.min(exposure.traffic)
        else null
      end as traffic,
      pg_catalog.count(*) as page_views
    from measurement.exposures as exposure
    join eligible_sessions on eligible_sessions.session_id = exposure.session_id
    where exposure.client_id = target_client
    group by exposure.session_id
  )
  select
    eligible_sessions.session_id,
    coalesce(session_records.started_at, session_exposures.started_at),
    coalesce(session_records."group", session_exposures."group"),
    coalesce(session_records.traffic, session_exposures.traffic),
    session_records.landing ->> 'state',
    session_records.landing ->> 'outcome',
    case
      when pg_catalog.jsonb_typeof(session_records.landing -> 'certainty') = 'number'
        then (session_records.landing ->> 'certainty')::numeric
      else null
    end,
    session_records.session_id is not null,
    session_records.table_version,
    coalesce(session_exposures.page_views, 0)
  from eligible_sessions
  left join session_records using (session_id)
  left join session_exposures using (session_id)
  order by coalesce(session_records.started_at, session_exposures.started_at) desc
  limit least(max_rows, 200);
end;
$$;

alter function public.recent_sessions(text, timestamptz, integer) owner to postgres;
revoke all on function public.recent_sessions(text, timestamptz, integer)
  from public, anon, authenticated, aisles_ingest, aisles_reporter;
grant execute on function public.recent_sessions(text, timestamptz, integer) to authenticated;

create function public.session_trace(target_client text, target_session text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  trace jsonb;
begin
  if coalesce(private.member_role(target_client), '') not in ('operator', 'principal') then
    return null;
  end if;

  with first_exposure as materialized (
    select
      exposure.session_id,
      exposure.at,
      exposure."group",
      exposure.traffic,
      exposure.pointer
    from measurement.exposures as exposure
    where exposure.client_id = target_client
      and exposure.session_id = target_session
    order by exposure.at
    limit 1
  ), session_record as materialized (
    select
      record.session_id,
      record.started_at,
      record."group",
      record.traffic,
      record.table_version,
      record.landing
    from measurement.session_records as record
    where record.client_id = target_client
      and record.session_id = target_session
    order by record.started_at desc
    limit 1
  )
  select pg_catalog.jsonb_build_object(
    'session', pg_catalog.jsonb_build_object(
      'sessionId', first_exposure.session_id,
      'startedAt', coalesce(session_record.started_at, first_exposure.at),
      'group', coalesce(session_record."group", first_exposure."group"),
      'traffic', coalesce(session_record.traffic, first_exposure.traffic),
      'tableVersion', coalesce(session_record.table_version, first_exposure.pointer ->> 'tableVersion'),
      'landing', session_record.landing,
      'classified', session_record.session_id is not null
    ),
    'pageViews', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'at', exposure.at,
          'pageType', exposure.page_type,
          'segment', exposure.segment,
          'pointer', exposure.pointer,
          'defaultBecause', exposure.default_because,
          'outcome', exposure.outcome,
          'adapterError', exposure.adapter_error,
          'responseMs', exposure.response_ms,
          'cacheStatus', exposure.cache_status,
          'zoneTests', exposure.zone_tests,
          'contentHash', exposure.content_hash
        ) order by exposure.at
      )
      from measurement.exposures as exposure
      where exposure.client_id = target_client
        and exposure.session_id = first_exposure.session_id
    ), '[]'::jsonb)
  )
  into trace
  from first_exposure
  left join session_record on true;

  return trace;
end;
$$;

alter function public.session_trace(text, text) owner to postgres;
revoke all on function public.session_trace(text, text)
  from public, anon, authenticated, aisles_ingest, aisles_reporter;
grant execute on function public.session_trace(text, text) to authenticated;
