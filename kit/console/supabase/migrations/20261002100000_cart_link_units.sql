-- A cart link and the outcome joined through it carry the assignment unit the visit was measured
-- under (04, "Measurement unit for B2B": a signed-in buyer is assigned by company location), so a
-- read can count a location once and attribute its orders to that unit. Existing rows predate these
-- columns: a null assignment_unit means visitor assignment, as for exposures and session records
-- (20261001090000_assignment_units.sql).
alter table measurement.cart_links
  add column assignment_unit text,
  add column unit_hash text,
  add constraint cart_links_assignment_unit_check
    check (assignment_unit is null or assignment_unit in ('visitor', 'location')),
  add constraint cart_links_unit_hash_check
    check (
      (unit_hash is null or assignment_unit = 'location')
      and (assignment_unit <> 'location' or unit_hash is not null)
    );

alter table measurement.outcomes
  add column assignment_unit text,
  add column unit_hash text,
  add constraint outcomes_assignment_unit_check
    check (assignment_unit is null or assignment_unit in ('visitor', 'location')),
  add constraint outcomes_unit_hash_check
    check (
      (unit_hash is null or assignment_unit = 'location')
      and (assignment_unit <> 'location' or unit_hash is not null)
    );

-- The parent-table changes reach every existing and future partition. aisles_ingest already holds
-- INSERT on both parent tables, and aisles_reporter holds table-level SELECT on both, which covers
-- the new columns.
