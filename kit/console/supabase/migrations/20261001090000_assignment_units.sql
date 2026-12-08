-- B2B adapters may assign by company location. Existing rows predate these columns: a null
-- assignment_unit means visitor assignment, and remains valid without a location hash.
alter table measurement.session_records
  add column assignment_unit text,
  add column unit_hash text,
  add constraint session_records_assignment_unit_check
    check (assignment_unit is null or assignment_unit in ('visitor', 'location')),
  add constraint session_records_unit_hash_check
    check (
      (unit_hash is null or assignment_unit = 'location')
      and (assignment_unit <> 'location' or unit_hash is not null)
    );

alter table measurement.exposures
  add column assignment_unit text,
  add column unit_hash text,
  add constraint exposures_assignment_unit_check
    check (assignment_unit is null or assignment_unit in ('visitor', 'location')),
  add constraint exposures_unit_hash_check
    check (
      (unit_hash is null or assignment_unit = 'location')
      and (assignment_unit <> 'location' or unit_hash is not null)
    );

-- The parent-table changes reach every existing and future partition.

-- aisles_ingest already holds INSERT on both parent tables. The reporter already has SELECT on
-- exposures, while session_records uses a narrow column allow-list that intentionally excludes
-- customer_hash.
grant select (assignment_unit, unit_hash)
  on measurement.session_records to aisles_reporter;
