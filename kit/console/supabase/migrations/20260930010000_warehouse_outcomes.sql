-- Warehouse files are a third order source. Their source timestamp makes overlapping exports monotonic.
alter table measurement.outcomes
  drop constraint outcomes_source_check,
  add constraint outcomes_source_check check (source in ('webhook', 'reconcile', 'warehouse')),
  add column source_updated_at timestamptz;

-- The consumer needs the source timestamp in its monotonic WHERE clause and may update only outcome facts.
grant select (source_updated_at) on measurement.outcomes to aisles_ingest;
grant update (source_updated_at) on measurement.outcomes to aisles_ingest;
