-- Stored analysis outputs. The console reads these fixed records through tenancy RLS; only
-- aisles-core's constrained reporter login reads measurement rows and writes new reports.

create table public.read_reports (
  id uuid primary key default gen_random_uuid(),
  client_id text not null references public.clients (id),
  kind text not null check (kind in ('running', 'read')),
  as_of timestamptz not null,
  status text not null check (status in ('blocked_srm', 'not_yet_decided', 'blocked_unjoined', 'read')),
  config_version text not null,
  planned_reports integer not null check (planned_reports >= 1),
  core_version text not null,
  report jsonb not null check (jsonb_typeof(report) = 'object'),
  computed_at timestamptz not null default now(),
  computed_by text not null,
  unique (client_id, kind, as_of)
);

alter table public.read_reports enable row level security;
alter table public.read_reports force row level security;

revoke all on public.read_reports from public, anon, authenticated;
grant select on public.read_reports to authenticated;

create policy read_reports_select_members on public.read_reports
  for select to authenticated
  using (private.member_role(client_id) is not null);

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'aisles_reporter') then
    create role aisles_reporter login noinherit nobypassrls password null;
  end if;
end;
$$;

alter role aisles_reporter login noinherit nobypassrls;

revoke all on public.read_reports from aisles_reporter;
grant insert on public.read_reports to aisles_reporter;

create policy read_reports_insert_reporter_client on public.read_reports
  for insert to aisles_reporter
  with check (client_id = current_setting('aisles.client_id', true));

revoke all on all tables in schema measurement from aisles_reporter;
grant usage on schema measurement to aisles_reporter;
grant select on measurement.exposures, measurement.outcomes, measurement.cart_links to aisles_reporter;

create policy exposures_select_reporter_client on measurement.exposures
  for select to aisles_reporter
  using (client_id = current_setting('aisles.client_id', true));

create policy outcomes_select_reporter_client on measurement.outcomes
  for select to aisles_reporter
  using (client_id = current_setting('aisles.client_id', true));

create policy cart_links_select_reporter_client on measurement.cart_links
  for select to aisles_reporter
  using (client_id = current_setting('aisles.client_id', true));
