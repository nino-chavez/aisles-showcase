-- Enforce the retention contract from 03-technical-architecture.md, "Measurement path".

create function measurement.delete_expired(batch_limit integer default 50000)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  session_records_deleted integer;
  exposures_deleted integer;
  render_reports_deleted integer;
  reclassifications_deleted integer;
  cart_links_deleted integer;
  outcomes_deleted integer;
begin
  if batch_limit is null or batch_limit <= 0 then
    raise exception 'batch_limit must be greater than zero';
  end if;

  with expired as materialized (
    select tableoid, ctid
    from measurement.session_records
    where expires_at < pg_catalog.now()
    order by expires_at, tableoid, ctid
    limit batch_limit
  )
  delete from measurement.session_records as target
  using expired
  where target.tableoid = expired.tableoid and target.ctid = expired.ctid;
  get diagnostics session_records_deleted = row_count;

  with expired as materialized (
    select tableoid, ctid
    from measurement.exposures
    where expires_at < pg_catalog.now()
    order by expires_at, tableoid, ctid
    limit batch_limit
  )
  delete from measurement.exposures as target
  using expired
  where target.tableoid = expired.tableoid and target.ctid = expired.ctid;
  get diagnostics exposures_deleted = row_count;

  with expired as materialized (
    select tableoid, ctid
    from measurement.render_reports
    where expires_at < pg_catalog.now()
    order by expires_at, tableoid, ctid
    limit batch_limit
  )
  delete from measurement.render_reports as target
  using expired
  where target.tableoid = expired.tableoid and target.ctid = expired.ctid;
  get diagnostics render_reports_deleted = row_count;

  with expired as materialized (
    select tableoid, ctid
    from measurement.reclassifications
    where expires_at < pg_catalog.now()
    order by expires_at, tableoid, ctid
    limit batch_limit
  )
  delete from measurement.reclassifications as target
  using expired
  where target.tableoid = expired.tableoid and target.ctid = expired.ctid;
  get diagnostics reclassifications_deleted = row_count;

  with expired as materialized (
    select tableoid, ctid
    from measurement.cart_links
    where expires_at < pg_catalog.now()
    order by expires_at, tableoid, ctid
    limit batch_limit
  )
  delete from measurement.cart_links as target
  using expired
  where target.tableoid = expired.tableoid and target.ctid = expired.ctid;
  get diagnostics cart_links_deleted = row_count;

  with expired as materialized (
    select tableoid, ctid
    from measurement.outcomes
    where expires_at < pg_catalog.now()
    order by expires_at, tableoid, ctid
    limit batch_limit
  )
  delete from measurement.outcomes as target
  using expired
  where target.tableoid = expired.tableoid and target.ctid = expired.ctid;
  get diagnostics outcomes_deleted = row_count;

  return pg_catalog.jsonb_build_object(
    'session_records', session_records_deleted,
    'exposures', exposures_deleted,
    'render_reports', render_reports_deleted,
    'reclassifications', reclassifications_deleted,
    'cart_links', cart_links_deleted,
    'outcomes', outcomes_deleted
  );
end;
$$;

alter function measurement.delete_expired(integer) owner to postgres;
revoke all on function measurement.delete_expired(integer) from public, anon, authenticated, aisles_ingest;

create function measurement.forget_visitor(target_client text, target_visitor_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  session_records_deleted integer;
  cart_links_deleted integer;
  outcomes_deleted integer;
begin
  delete from measurement.outcomes
  where client_id = target_client and visitor_hash = target_visitor_hash;
  get diagnostics outcomes_deleted = row_count;

  delete from measurement.cart_links
  where client_id = target_client and visitor_hash = target_visitor_hash;
  get diagnostics cart_links_deleted = row_count;

  delete from measurement.session_records
  where client_id = target_client and visitor_hash = target_visitor_hash;
  get diagnostics session_records_deleted = row_count;

  -- Exposures intentionally carry no visitor hash, so consent withdrawal cannot select them
  -- without adding a stable identifier. Per 03-technical-architecture.md, "Measurement path",
  -- their mandatory expires_at bounds retention and the daily expiry job removes them.
  return pg_catalog.jsonb_build_object(
    'session_records', session_records_deleted,
    'cart_links', cart_links_deleted,
    'outcomes', outcomes_deleted
  );
end;
$$;

alter function measurement.forget_visitor(text, text) owner to postgres;
revoke all on function measurement.forget_visitor(text, text) from public, anon, authenticated, aisles_ingest;

create extension if not exists pg_cron;

select cron.unschedule('measurement-delete-expired')
where exists (select 1 from cron.job where jobname = 'measurement-delete-expired');
select cron.schedule(
  'measurement-delete-expired',
  '17 3 * * *',
  'select measurement.delete_expired()'
);

select cron.unschedule('measurement-ensure-partitions')
where exists (select 1 from cron.job where jobname = 'measurement-ensure-partitions');
select cron.schedule(
  'measurement-ensure-partitions',
  '27 3 * * *',
  'select measurement.ensure_partitions(2)'
);
