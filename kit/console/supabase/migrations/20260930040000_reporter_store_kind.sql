-- The read counts simulated traffic only for a reference store, so the reporter must learn its store's kind
-- (04 §6, containment). It sees two columns of one row: the store it is bound to through aisles.client_id.
grant select (id, kind) on public.clients to aisles_reporter;

create policy clients_select_reporter_bound on public.clients
  for select to aisles_reporter
  using (id = current_setting('aisles.client_id', true));
