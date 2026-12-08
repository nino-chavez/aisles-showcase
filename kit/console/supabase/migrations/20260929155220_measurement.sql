-- Measurement records (04 §6; ADR-0010). The schema is intentionally absent from the Data API's
-- exposed schemas. Events arrive through Hyperdrive as the insert-only aisles_ingest login.

create schema measurement;
revoke all on schema measurement from public;

create table measurement.session_records (
  client_id text not null references public.clients (id),
  session_id text not null,
  visitor_hash text not null,
  customer_hash text,
  "group" text not null check ("group" in ('kit', 'control')),
  landing jsonb not null,
  table_version text,
  started_at timestamptz not null,
  expires_at timestamptz not null,
  primary key (client_id, session_id, started_at)
) partition by range (started_at);

create table measurement.exposures (
  client_id text not null references public.clients (id),
  session_id text not null,
  request_id text not null,
  page_type text not null,
  url_class text not null,
  segment text not null,
  pointer jsonb not null,
  response_ms integer not null,
  cache_status text not null check (cache_status in ('hit', 'miss', 'bypass')),
  outcome text not null check (outcome in ('ok', 'error')),
  adapter_error text,
  default_because text check (
    default_because in (
      'control',
      'program_off',
      'zone_off',
      'no_table',
      'timeout',
      'breaker_open',
      'unclear',
      'stale_pointer'
    )
  ),
  zone_tests jsonb not null,
  cache_key_hash text not null,
  content_hash text,
  at timestamptz not null,
  expires_at timestamptz not null,
  primary key (client_id, request_id, at)
) partition by range (at);

create table measurement.render_reports (
  client_id text not null references public.clients (id),
  cache_key_hash text not null,
  content_hash text not null,
  rendered_at timestamptz not null,
  table_version text,
  generation bigint not null,
  page_type text not null,
  state text not null,
  zones jsonb not null,
  render_ms integer not null,
  expires_at timestamptz not null,
  primary key (client_id, cache_key_hash, content_hash, rendered_at)
) partition by range (rendered_at);

create table measurement.reclassifications (
  client_id text not null references public.clients (id),
  session_id text not null,
  "from" text not null,
  "to" text not null,
  probabilities jsonb not null,
  at timestamptz not null,
  expires_at timestamptz not null,
  primary key (client_id, session_id, at)
) partition by range (at);

create table measurement.cart_links (
  client_id text not null references public.clients (id),
  join_token text not null,
  cart_key text,
  visitor_hash text not null,
  "group" text not null check ("group" in ('kit', 'control')),
  at timestamptz not null,
  delete_after timestamptz not null,
  expires_at timestamptz not null,
  primary key (client_id, join_token, at)
) partition by range (at);

create table measurement.outcomes (
  client_id text not null references public.clients (id),
  order_ref text not null,
  joined_by text check (joined_by in ('token', 'cartKey')),
  "group" text check ("group" in ('kit', 'control')),
  visitor_hash text,
  placed_at timestamptz not null,
  value numeric not null,
  currency text not null,
  status text not null check (status in ('pending', 'matured', 'cancelled', 'refunded')),
  matures_at timestamptz not null,
  source text not null check (source in ('webhook', 'reconcile')),
  expires_at timestamptz not null,
  primary key (client_id, order_ref, placed_at)
) partition by range (placed_at);

create index session_records_client_expires_idx
  on measurement.session_records (client_id, expires_at);
create index exposures_client_expires_idx
  on measurement.exposures (client_id, expires_at);
create index render_reports_client_expires_idx
  on measurement.render_reports (client_id, expires_at);
create index reclassifications_client_expires_idx
  on measurement.reclassifications (client_id, expires_at);
create index cart_links_client_expires_idx
  on measurement.cart_links (client_id, expires_at);
create index cart_links_client_cart_key_idx
  on measurement.cart_links (client_id, cart_key);
create index outcomes_client_expires_idx
  on measurement.outcomes (client_id, expires_at);

create function measurement.ensure_partitions(months_ahead integer)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  partition_month timestamptz;
  partition_end timestamptz;
  parent_table text;
  month_offset integer;
begin
  if months_ahead < 0 then
    raise exception 'months_ahead must be zero or greater';
  end if;

  for month_offset in 0..months_ahead loop
    partition_month := (
      date_trunc('month', current_timestamp at time zone 'UTC')
      + make_interval(months => month_offset)
    ) at time zone 'UTC';
    partition_end := partition_month + interval '1 month';

    foreach parent_table in array array[
      'session_records',
      'exposures',
      'render_reports',
      'reclassifications',
      'cart_links',
      'outcomes'
    ]::text[] loop
      execute format(
        'create table if not exists measurement.%I partition of measurement.%I for values from (%L) to (%L)',
        parent_table || '_' || to_char(partition_month at time zone 'UTC', 'YYYY_MM'),
        parent_table,
        partition_month,
        partition_end
      );
      execute format(
        'alter table measurement.%I enable row level security',
        parent_table || '_' || to_char(partition_month at time zone 'UTC', 'YYYY_MM')
      );
      execute format(
        'alter table measurement.%I force row level security',
        parent_table || '_' || to_char(partition_month at time zone 'UTC', 'YYYY_MM')
      );
    end loop;
  end loop;
end;
$$;

revoke all on function measurement.ensure_partitions(integer) from public;

select measurement.ensure_partitions(2);

create table measurement.session_records_default
  partition of measurement.session_records default;
create table measurement.exposures_default
  partition of measurement.exposures default;
create table measurement.render_reports_default
  partition of measurement.render_reports default;
create table measurement.reclassifications_default
  partition of measurement.reclassifications default;
create table measurement.cart_links_default
  partition of measurement.cart_links default;
create table measurement.outcomes_default
  partition of measurement.outcomes default;

alter table measurement.session_records_default enable row level security;
alter table measurement.session_records_default force row level security;
alter table measurement.exposures_default enable row level security;
alter table measurement.exposures_default force row level security;
alter table measurement.render_reports_default enable row level security;
alter table measurement.render_reports_default force row level security;
alter table measurement.reclassifications_default enable row level security;
alter table measurement.reclassifications_default force row level security;
alter table measurement.cart_links_default enable row level security;
alter table measurement.cart_links_default force row level security;
alter table measurement.outcomes_default enable row level security;
alter table measurement.outcomes_default force row level security;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'aisles_ingest') then
    create role aisles_ingest login noinherit nobypassrls;
  end if;
end;
$$;

alter role aisles_ingest login noinherit nobypassrls;

revoke all on all tables in schema measurement from public, anon, authenticated, aisles_ingest;
grant usage on schema measurement to aisles_ingest;
grant insert on
  measurement.session_records,
  measurement.exposures,
  measurement.render_reports,
  measurement.reclassifications,
  measurement.cart_links,
  measurement.outcomes
to aisles_ingest;

alter table measurement.session_records enable row level security;
alter table measurement.session_records force row level security;
alter table measurement.exposures enable row level security;
alter table measurement.exposures force row level security;
alter table measurement.render_reports enable row level security;
alter table measurement.render_reports force row level security;
alter table measurement.reclassifications enable row level security;
alter table measurement.reclassifications force row level security;
alter table measurement.cart_links enable row level security;
alter table measurement.cart_links force row level security;
alter table measurement.outcomes enable row level security;
alter table measurement.outcomes force row level security;

create policy session_records_insert_client on measurement.session_records
  for insert to aisles_ingest
  with check (client_id = current_setting('aisles.client_id', true));
create policy exposures_insert_client on measurement.exposures
  for insert to aisles_ingest
  with check (client_id = current_setting('aisles.client_id', true));
create policy render_reports_insert_client on measurement.render_reports
  for insert to aisles_ingest
  with check (client_id = current_setting('aisles.client_id', true));
create policy reclassifications_insert_client on measurement.reclassifications
  for insert to aisles_ingest
  with check (client_id = current_setting('aisles.client_id', true));
create policy cart_links_insert_client on measurement.cart_links
  for insert to aisles_ingest
  with check (client_id = current_setting('aisles.client_id', true));
create policy outcomes_insert_client on measurement.outcomes
  for insert to aisles_ingest
  with check (client_id = current_setting('aisles.client_id', true));
