-- The order-event consumer joins cart links and reconciles only mutable outcome facts.
grant select on measurement.cart_links to aisles_ingest;
grant select (client_id, order_ref, placed_at) on measurement.outcomes to aisles_ingest;
grant update (status, value, source) on measurement.outcomes to aisles_ingest;

create policy cart_links_select_client on measurement.cart_links
  for select to aisles_ingest
  using (client_id = current_setting('aisles.client_id', true));

-- PostgreSQL also applies a SELECT policy while locating rows for UPDATE.
-- The column grant above confines that visibility to the three update keys.
create policy outcomes_select_update_lookup_client on measurement.outcomes
  for select to aisles_ingest
  using (client_id = current_setting('aisles.client_id', true));

create policy outcomes_update_client on measurement.outcomes
  for update to aisles_ingest
  using (client_id = current_setting('aisles.client_id', true))
  with check (client_id = current_setting('aisles.client_id', true));
