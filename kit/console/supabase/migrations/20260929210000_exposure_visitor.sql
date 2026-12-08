-- Exposures are the denominator for the intent-to-treat read. New adapters attach the
-- assigned visitor and group; rows from earlier adapters remain valid, nullable records.
alter table measurement.exposures
  add column visitor_hash text,
  add column "group" text check ("group" in ('kit', 'control'));

-- This parent index creates and attaches matching indexes for the existing partitions,
-- including the default partition. PostgreSQL creates matching child indexes for future
-- partitions made by measurement.ensure_partitions as well.
create index exposures_client_visitor_at_idx
  on measurement.exposures (client_id, visitor_hash, at);

create or replace function measurement.forget_visitor(target_client text, target_visitor_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  session_records_deleted integer;
  exposures_deleted integer;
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

  -- Rows written before 2026-09-30 carry no visitor hash and expire on schedule.
  delete from measurement.exposures
  where client_id = target_client and visitor_hash = target_visitor_hash;
  get diagnostics exposures_deleted = row_count;

  return pg_catalog.jsonb_build_object(
    'session_records', session_records_deleted,
    'exposures', exposures_deleted,
    'cart_links', cart_links_deleted,
    'outcomes', outcomes_deleted
  );
end;
$$;

alter function measurement.forget_visitor(text, text) owner to postgres;
revoke all on function measurement.forget_visitor(text, text) from public, anon, authenticated, aisles_ingest;
