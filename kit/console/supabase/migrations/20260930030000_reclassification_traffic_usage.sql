-- Reclassification calls belong to the same traffic and cost boundaries as landing calls.
alter table measurement.reclassifications
  add column traffic text not null default 'shopper'
    check (traffic in ('shopper', 'synthetic', 'simulated')),
  add column input_tokens integer,
  add column output_tokens integer;

alter policy reclassifications_insert_client on measurement.reclassifications
  with check (
    client_id = current_setting('aisles.client_id', true)
    and (traffic <> 'simulated' or private.is_reference_client(client_id))
  );

grant select (client_id, session_id, "group", traffic, landing, started_at)
  on measurement.session_records to aisles_reporter;
grant select on measurement.reclassifications to aisles_reporter;

create policy session_records_select_reporter_client on measurement.session_records
  for select to aisles_reporter
  using (client_id = current_setting('aisles.client_id', true));

create policy reclassifications_select_reporter_client on measurement.reclassifications
  for select to aisles_reporter
  using (client_id = current_setting('aisles.client_id', true));
