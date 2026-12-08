\set ON_ERROR_STOP on

insert into public.clients (id, name)
values ('measurement-client-a', 'Measurement client A'),
       ('measurement-client-b', 'Measurement client B');

-- The pre-existing reference client is upgraded by the store-kind migration.
do $$
declare
  reference_kind text;
begin
  select kind into reference_kind
  from public.clients
  where id = 'kibble-and-co';

  if reference_kind <> 'reference' then
    raise exception 'kibble-and-co kind is %, expected reference', reference_kind;
  end if;
end;
$$;

-- The login role has the required attributes and only its intended table and column privileges.
do $$
declare
  role_record record;
  insert_tables text[];
  table_privileges text[];
  outcome_column_privileges text[];
  reference_function text := 'private.is_reference_client(text)';
begin
  select rolcanlogin, rolinherit, rolbypassrls
  into role_record
  from pg_roles
  where rolname = 'aisles_ingest';

  if role_record is null
     or not role_record.rolcanlogin
     or role_record.rolinherit
     or role_record.rolbypassrls then
    raise exception 'aisles_ingest does not have login, noinherit, nobypassrls';
  end if;

  select array_agg(table_name order by table_name)
  into insert_tables
  from information_schema.role_table_grants
  where grantee = 'aisles_ingest'
    and table_schema = 'measurement'
    and privilege_type = 'INSERT';

  if insert_tables is distinct from array[
    'cart_links', 'exposures', 'outcomes', 'reclassifications', 'render_reports', 'session_records'
  ] then
    raise exception 'aisles_ingest insert grants are %', insert_tables;
  end if;

  select array_agg(format('%s:%s', class.relname, privilege.privilege_type) order by class.relname, privilege.privilege_type)
  into table_privileges
  from pg_class class
  join pg_namespace namespace on namespace.oid = class.relnamespace
  cross join lateral aclexplode(coalesce(class.relacl, acldefault('r', class.relowner))) privilege
  where namespace.nspname = 'measurement'
    and privilege.grantee = 'aisles_ingest'::regrole;

  if table_privileges is distinct from array[
    'cart_links:INSERT', 'cart_links:SELECT',
    'exposures:INSERT',
    'outcomes:INSERT',
    'reclassifications:INSERT',
    'render_reports:INSERT',
    'session_records:INSERT'
  ] then
    raise exception 'aisles_ingest table grants are %', table_privileges;
  end if;

  select array_agg(format('%s:%s', column_name, privilege_type) order by column_name, privilege_type)
  into outcome_column_privileges
  from information_schema.column_privileges
  where grantee = 'aisles_ingest'
    and table_schema = 'measurement'
    and table_name = 'outcomes'
    and privilege_type <> 'INSERT';

  if outcome_column_privileges is distinct from array[
    'client_id:SELECT', 'order_ref:SELECT', 'placed_at:SELECT', 'source:UPDATE',
    'source_updated_at:SELECT', 'source_updated_at:UPDATE',
    'status:SELECT', 'status:UPDATE', 'value:SELECT', 'value:UPDATE'
  ] then
    raise exception 'aisles_ingest outcome column grants are %', outcome_column_privileges;
  end if;

  if not pg_catalog.has_function_privilege('aisles_ingest', reference_function, 'EXECUTE')
     or pg_catalog.has_function_privilege('anon', reference_function, 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', reference_function, 'EXECUTE')
     or pg_catalog.has_function_privilege('aisles_reporter', reference_function, 'EXECUTE') then
    raise exception 'is_reference_client execution grants are incorrect';
  end if;
end;
$$;

-- With the transaction-local client set, a matching insert succeeds and a cross-client insert fails.
begin;
set local role aisles_ingest;
select set_config('aisles.client_id', 'measurement-client-a', true);
insert into measurement.session_records (
  client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at
)
values (
  'measurement-client-a', 'session-success', 'visitor-hash', null, 'kit',
  '{"state":"browse","probabilities":{"browse":1},"certainty":1,"signals":[],"configVersion":"config-1","provider":{"id":"fixed","version":"1"},"outcome":"ok","latencyMs":1}',
  'table-1', date_trunc('month', current_timestamp), date_trunc('month', current_timestamp) + interval '2 months'
);
insert into measurement.exposures (
  client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
  cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at,
  visitor_hash, "group"
)
values (
  'measurement-client-a', 'session-success', 'request-success', 'home', 'home', 'browse', '{}', 1,
  'hit', 'ok', null, null, '[]', 'cache-success', null, current_timestamp, current_timestamp + interval '2 months',
  'exposure-visitor-hash', 'kit'
);
insert into measurement.render_reports
values (
  'measurement-client-a', 'cache-success', 'content-success', current_timestamp, 'table-1', 1,
  'home', 'browse', '{}', 1, current_timestamp + interval '2 months'
);
insert into measurement.reclassifications (
  client_id, session_id, "from", "to", probabilities, at, expires_at, traffic, input_tokens, output_tokens
)
values (
  'measurement-client-a', 'session-success', 'browse', 'search', '{}', current_timestamp,
  current_timestamp + interval '2 months', 'synthetic', 123, 45
);
insert into measurement.cart_links (
  client_id, join_token, cart_key, visitor_hash, "group", at, delete_after, expires_at
)
values (
  'measurement-client-a', 'token-success', 'cart-success', 'visitor-hash', 'kit', current_timestamp,
  current_timestamp + interval '7 days', current_timestamp + interval '2 months'
);
insert into measurement.session_records (
  client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at, traffic
)
values (
  'measurement-client-a', 'session-synthetic', 'visitor-hash', null, 'kit', '{}'::jsonb, null,
  date_trunc('month', current_timestamp) + interval '1 day', current_timestamp + interval '2 months', 'synthetic'
);
insert into measurement.exposures (
  client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
  cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at, traffic
)
values (
  'measurement-client-a', 'session-synthetic', 'request-synthetic', 'home', 'home', 'browse', '{}', 1,
  'hit', 'ok', null, null, '[]', 'cache-synthetic', null,
  current_timestamp + interval '1 day', current_timestamp + interval '2 months', 'synthetic'
);
insert into measurement.cart_links (
  client_id, join_token, cart_key, visitor_hash, "group", at, delete_after, expires_at, traffic
)
values (
  'measurement-client-a', 'token-synthetic', 'cart-synthetic', 'visitor-hash', 'kit', current_timestamp + interval '1 day',
  current_timestamp + interval '7 days', current_timestamp + interval '2 months', 'synthetic'
);
insert into measurement.outcomes (
  client_id, order_ref, joined_by, "group", visitor_hash, placed_at, value, currency,
  status, matures_at, source, expires_at
)
values
  ('measurement-client-a', 'order-success', 'token', 'kit', 'visitor-hash', date_trunc('month', current_timestamp),
   100, 'USD', 'pending', current_timestamp + interval '7 days', 'webhook', current_timestamp + interval '2 months'),
  ('measurement-client-a', 'order-matured', 'token', 'kit', 'visitor-hash', date_trunc('month', current_timestamp) + interval '1 day',
   125, 'USD', 'matured', current_timestamp - interval '1 day', 'webhook', current_timestamp + interval '2 months');
do $$
begin
  begin
    insert into measurement.session_records (
      client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at
    )
    values (
      'measurement-client-b', 'session-cross-client', 'visitor-hash', null, 'kit', '{}'::jsonb, null,
      date_trunc('month', current_timestamp), date_trunc('month', current_timestamp) + interval '2 months'
    );
    raise exception 'cross-client insert unexpectedly succeeded';
  exception
    when insufficient_privilege then null;
  end;
end;
$$;
commit;

-- Existing ingest policies accept omitted traffic as shopper and explicit synthetic traffic.
do $$
declare
  default_traffic text[];
  synthetic_traffic text[];
  reclassification_call text[];
begin
  select array[
    (select traffic from measurement.session_records where session_id = 'session-success'),
    (select traffic from measurement.exposures where request_id = 'request-success'),
    (select traffic from measurement.cart_links where join_token = 'token-success')
  ] into default_traffic;
  if default_traffic is distinct from array['shopper', 'shopper', 'shopper'] then
    raise exception 'omitted traffic stored as %, expected shopper rows', default_traffic;
  end if;

  select array[
    (select traffic from measurement.session_records where session_id = 'session-synthetic'),
    (select traffic from measurement.exposures where request_id = 'request-synthetic'),
    (select traffic from measurement.cart_links where join_token = 'token-synthetic')
  ] into synthetic_traffic;
  if synthetic_traffic is distinct from array['synthetic', 'synthetic', 'synthetic'] then
    raise exception 'explicit synthetic traffic stored as %', synthetic_traffic;
  end if;

  select array[traffic, input_tokens::text, output_tokens::text]
  into reclassification_call
  from measurement.reclassifications
  where client_id = 'measurement-client-a' and session_id = 'session-success';
  if reclassification_call is distinct from array['synthetic', '123', '45'] then
    raise exception 'reclassification traffic and token usage stored as %', reclassification_call;
  end if;
end;
$$;

-- Simulated traffic is accepted for the reference store and denied for a client store.
begin;
set local role aisles_ingest;
select set_config('aisles.client_id', 'kibble-and-co', true);
insert into measurement.session_records (
  client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at, traffic
) values (
  'kibble-and-co', 'reference-simulated-session', 'visitor-hash', null, 'kit', '{}'::jsonb, null,
  current_timestamp + interval '2 days', current_timestamp + interval '2 months', 'simulated'
);
insert into measurement.exposures (
  client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
  cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at, traffic
) values (
  'kibble-and-co', 'reference-simulated-session', 'reference-simulated-exposure', 'home', 'home', 'browse', '{}', 1,
  'hit', 'ok', null, null, '[]', 'reference-simulated-cache', null,
  current_timestamp + interval '2 days', current_timestamp + interval '2 months', 'simulated'
);
insert into measurement.cart_links (
  client_id, join_token, cart_key, visitor_hash, "group", at, delete_after, expires_at, traffic
) values (
  'kibble-and-co', 'reference-simulated-token', 'reference-simulated-cart', 'visitor-hash', 'kit',
  current_timestamp + interval '2 days', current_timestamp + interval '7 days', current_timestamp + interval '2 months', 'simulated'
);
insert into measurement.reclassifications (
  client_id, session_id, "from", "to", probabilities, at, expires_at, traffic, input_tokens, output_tokens
) values (
  'kibble-and-co', 'reference-simulated-session', 'browse', 'search', '{}',
  current_timestamp + interval '2 days', current_timestamp + interval '2 months', 'simulated', 8, 5
);
commit;

begin;
set local role aisles_ingest;
select set_config('aisles.client_id', 'measurement-client-a', true);
do $$
begin
  begin
    insert into measurement.exposures (
      client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
      cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at, traffic
    ) values (
      'measurement-client-a', 'client-simulated-session', 'client-simulated-exposure', 'home', 'home', 'browse', '{}', 1,
      'hit', 'ok', null, null, '[]', 'client-simulated-cache', null,
      current_timestamp + interval '2 days', current_timestamp + interval '2 months', 'simulated'
    );
    raise exception 'client store accepted simulated exposure';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into measurement.reclassifications (
      client_id, session_id, "from", "to", probabilities, at, expires_at, traffic
    ) values (
      'measurement-client-a', 'client-simulated-session', 'browse', 'search', '{}',
      current_timestamp + interval '2 days', current_timestamp + interval '2 months', 'simulated'
    );
    raise exception 'client store accepted simulated reclassification';
  exception when insufficient_privilege then null;
  end;
end;
$$;
rollback;

-- A client kind cannot be recast after creation.
do $$
begin
  begin
    update public.clients set kind = 'reference' where id = 'measurement-client-a';
    raise exception 'client kind changed after creation';
  exception when raise_exception then
    if sqlerrm <> 'a client kind is fixed at creation' then
      raise;
    end if;
  end;
end;
$$;

-- Break-check: dropping the reference-store condition lets a client-store simulated exposure through.
begin;
alter policy exposures_insert_client on measurement.exposures
  with check (client_id = current_setting('aisles.client_id', true));
set local role aisles_ingest;
select set_config('aisles.client_id', 'measurement-client-a', true);
insert into measurement.exposures (
  client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
  cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at, traffic
) values (
  'measurement-client-a', 'client-simulated-break-session', 'client-simulated-break-exposure', 'home', 'home', 'browse', '{}', 1,
  'hit', 'ok', null, null, '[]', 'client-simulated-break-cache', null,
  current_timestamp + interval '2 days', current_timestamp + interval '2 months', 'simulated'
);
rollback;

-- Ingest accepts exposures with the assigned visitor and group, and old adapters can omit both.
do $$
declare
  exposure_assignment text[];
begin
  select array[
    (select visitor_hash from measurement.exposures where request_id = 'request-success'),
    (select "group" from measurement.exposures where request_id = 'request-success'),
    (select visitor_hash from measurement.exposures where request_id = 'request-synthetic'),
    (select "group" from measurement.exposures where request_id = 'request-synthetic')
  ] into exposure_assignment;
  if exposure_assignment is distinct from array['exposure-visitor-hash', 'kit', null, null] then
    raise exception 'exposure visitor assignment stored as %, expected assigned and omitted rows', exposure_assignment;
  end if;
end;
$$;

-- Ingest records the whole assignment unit. Older events remain valid with both columns null.
begin;
set local role aisles_ingest;
select set_config('aisles.client_id', 'measurement-client-a', true);
insert into measurement.session_records (
  client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at,
  assignment_unit, unit_hash
) values
  ('measurement-client-a', 'assignment-session-location', 'visitor-hash', null, 'kit', '{}'::jsonb, null,
   date_trunc('month', current_timestamp), current_timestamp + interval '2 months', 'location', 'location-hash'),
  ('measurement-client-a', 'assignment-session-visitor', 'visitor-hash', null, 'kit', '{}'::jsonb, null,
   date_trunc('month', current_timestamp), current_timestamp + interval '2 months', 'visitor', null),
  ('measurement-client-a', 'assignment-session-legacy', 'visitor-hash', null, 'kit', '{}'::jsonb, null,
   date_trunc('month', current_timestamp), current_timestamp + interval '2 months', null, null);
insert into measurement.exposures (
  client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
  cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at,
  assignment_unit, unit_hash
) values
  ('measurement-client-a', 'assignment-session-location', 'assignment-exposure-location', 'home', 'home', 'browse', '{}', 1,
   'hit', 'ok', null, null, '[]', 'assignment-location', null, date_trunc('month', current_timestamp),
   current_timestamp + interval '2 months', 'location', 'location-hash'),
  ('measurement-client-a', 'assignment-session-visitor', 'assignment-exposure-visitor', 'home', 'home', 'browse', '{}', 1,
   'hit', 'ok', null, null, '[]', 'assignment-visitor', null, date_trunc('month', current_timestamp),
   current_timestamp + interval '2 months', 'visitor', null),
  ('measurement-client-a', 'assignment-session-legacy', 'assignment-exposure-legacy', 'home', 'home', 'browse', '{}', 1,
   'hit', 'ok', null, null, '[]', 'assignment-legacy', null, date_trunc('month', current_timestamp),
   current_timestamp + interval '2 months', null, null);
set local role postgres;
do $$
declare
  session_values text[];
  exposure_values text[];
  session_partition text;
  exposure_partition text;
  missing_partition_columns text[];
begin
  select array[assignment_unit, unit_hash]
  into session_values
  from measurement.session_records
  where session_id = 'assignment-session-location';
  select array[assignment_unit, unit_hash]
  into exposure_values
  from measurement.exposures
  where request_id = 'assignment-exposure-location';
  if session_values is distinct from array['location', 'location-hash']
     or exposure_values is distinct from array['location', 'location-hash'] then
    raise exception 'location assignment values were not stored: session %, exposure %', session_values, exposure_values;
  end if;

  select tableoid::regclass::text into session_partition
  from measurement.session_records
  where session_id = 'assignment-session-location';
  select tableoid::regclass::text into exposure_partition
  from measurement.exposures
  where request_id = 'assignment-exposure-location';
  if session_partition !~ '^measurement\.session_records_[0-9]{4}_[0-9]{2}$'
     or exposure_partition !~ '^measurement\.exposures_[0-9]{4}_[0-9]{2}$' then
    raise exception 'assignment rows did not land in monthly partitions: session %, exposure %',
      session_partition, exposure_partition;
  end if;

  select array_agg(format('%s.%s', partition.relid::regclass, required.column_name)
                   order by partition.relid::regclass::text, required.column_name)
  into missing_partition_columns
  from (values ('measurement.session_records'::regclass), ('measurement.exposures'::regclass)) parent(parent_table)
  cross join lateral pg_partition_tree(parent.parent_table) partition
  cross join (values ('assignment_unit'), ('unit_hash')) required(column_name)
  left join pg_attribute attribute
    on attribute.attrelid = partition.relid
   and attribute.attname = required.column_name
   and attribute.attnum > 0
   and not attribute.attisdropped
  where partition.isleaf
    and attribute.attnum is null;
  if missing_partition_columns is not null then
    raise exception 'assignment columns are missing from partitions: %', missing_partition_columns;
  end if;
end;
$$;

-- Both partitioned tables reject a missing location hash, a visitor hash, and an unknown unit.
set local role aisles_ingest;
do $$
declare
  target_table text;
  invalid_assignment record;
begin
  foreach target_table in array array['session_records', 'exposures'] loop
    for invalid_assignment in
      select * from (values
        ('location', null::text, 'location without a hash'),
        ('visitor', 'location-hash', 'visitor with a location hash'),
        ('team', null::text, 'unknown assignment unit')
      ) as assignments(unit, hash, description)
    loop
      begin
        if target_table = 'session_records' then
          insert into measurement.session_records (
            client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at,
            assignment_unit, unit_hash
          ) values (
            'measurement-client-a', 'invalid-assignment-' || invalid_assignment.description, 'visitor-hash', null, 'kit',
            '{}'::jsonb, null, date_trunc('month', current_timestamp), current_timestamp + interval '2 months',
            invalid_assignment.unit, invalid_assignment.hash
          );
        else
          insert into measurement.exposures (
            client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
            cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at,
            assignment_unit, unit_hash
          ) values (
            'measurement-client-a', 'invalid-assignment-session', 'invalid-assignment-' || invalid_assignment.description,
            'home', 'home', 'browse', '{}', 1, 'hit', 'ok', null, null, '[]',
            'invalid-assignment-' || invalid_assignment.description, null, date_trunc('month', current_timestamp),
            current_timestamp + interval '2 months', invalid_assignment.unit, invalid_assignment.hash
          );
        end if;
        raise exception '% accepted %', target_table, invalid_assignment.description;
      exception when check_violation then null;
      end;
    end loop;
  end loop;
end;
$$;
commit;

-- Break-check: dropping the unit-hash checks admits a visitor hash, proving the rejection test above would fail.
begin;
alter table measurement.session_records drop constraint session_records_unit_hash_check;
alter table measurement.exposures drop constraint exposures_unit_hash_check;
set local role aisles_ingest;
select set_config('aisles.client_id', 'measurement-client-a', true);
insert into measurement.session_records (
  client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at,
  assignment_unit, unit_hash
) values (
  'measurement-client-a', 'assignment-break-session', 'visitor-hash', null, 'kit', '{}'::jsonb, null,
  date_trunc('month', current_timestamp), current_timestamp + interval '2 months', 'visitor', 'location-hash'
);
insert into measurement.exposures (
  client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
  cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at,
  assignment_unit, unit_hash
) values (
  'measurement-client-a', 'assignment-break-session', 'assignment-break-exposure', 'home', 'home', 'browse', '{}', 1,
  'hit', 'ok', null, null, '[]', 'assignment-break', null, date_trunc('month', current_timestamp),
  current_timestamp + interval '2 months', 'visitor', 'location-hash'
);
rollback;

-- Each measurement record rejects an unrecognized traffic marker.
begin;
set local role aisles_ingest;
select set_config('aisles.client_id', 'measurement-client-a', true);
do $$
begin
  begin
    insert into measurement.session_records (
      client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at, traffic
    ) values (
      'measurement-client-a', 'session-other', 'visitor-hash', null, 'kit', '{}'::jsonb, null,
      date_trunc('month', current_timestamp) + interval '2 days', current_timestamp + interval '2 months', 'other'
    );
    raise exception 'session_records accepted other traffic';
  exception when check_violation then null;
  end;

  begin
    insert into measurement.exposures (
      client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
      cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at, traffic
    ) values (
      'measurement-client-a', 'session-other', 'request-other', 'home', 'home', 'browse', '{}', 1,
      'hit', 'ok', null, null, '[]', 'cache-other', null,
      current_timestamp + interval '2 days', current_timestamp + interval '2 months', 'other'
    );
    raise exception 'exposures accepted other traffic';
  exception when check_violation then null;
  end;

  begin
    insert into measurement.exposures (
      client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
      cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at,
      visitor_hash, "group"
    ) values (
      'measurement-client-a', 'session-other', 'request-other-group', 'home', 'home', 'browse', '{}', 1,
      'hit', 'ok', null, null, '[]', 'cache-other-group', null,
      current_timestamp + interval '2 days', current_timestamp + interval '2 months', 'visitor-hash', 'other'
    );
    raise exception 'exposures accepted other group';
  exception when check_violation then null;
  end;

  begin
    insert into measurement.cart_links (
      client_id, join_token, cart_key, visitor_hash, "group", at, delete_after, expires_at, traffic
    ) values (
      'measurement-client-a', 'token-other', null, 'visitor-hash', 'kit', current_timestamp + interval '2 days',
      current_timestamp + interval '7 days', current_timestamp + interval '2 months', 'other'
    );
    raise exception 'cart_links accepted other traffic';
  exception when check_violation then null;
  end;

  begin
    insert into measurement.reclassifications (
      client_id, session_id, "from", "to", probabilities, at, expires_at, traffic
    ) values (
      'measurement-client-a', 'session-other', 'browse', 'search', '{}',
      current_timestamp + interval '2 days', current_timestamp + interval '2 months', 'other'
    );
    raise exception 'reclassifications accepted other traffic';
  exception when check_violation then null;
  end;
end;
$$;
rollback;

-- Seed another client's rows outside the ingest role. Later checks must not observe or update them.
insert into measurement.cart_links (
  client_id, join_token, cart_key, visitor_hash, "group", at, delete_after, expires_at
)
values (
  'measurement-client-b', 'token-client-b', 'cart-client-b', 'visitor-hash', 'control', current_timestamp,
  current_timestamp + interval '7 days', current_timestamp + interval '2 months'
);
insert into measurement.outcomes (
  client_id, order_ref, joined_by, "group", visitor_hash, placed_at, value, currency,
  status, matures_at, source, expires_at
)
values (
  'measurement-client-b', 'order-client-b', 'token', 'control', 'visitor-hash', date_trunc('month', current_timestamp),
  200, 'USD', 'pending', current_timestamp + interval '7 days', 'webhook', current_timestamp + interval '2 months'
);

insert into measurement.exposures (
  client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
  cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at,
  visitor_hash, "group"
)
values (
  'measurement-client-b', 'session-client-b', 'request-client-b', 'home', 'home', 'browse', '{}', 1,
  'hit', 'ok', null, null, '[]', 'cache-client-b', null, current_timestamp, current_timestamp + interval '2 months',
  'exposure-visitor-hash', 'control'
);
insert into measurement.session_records (
  client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at
)
values (
  'measurement-client-b', 'session-client-b', 'visitor-hash', null, 'control', '{}', null,
  current_timestamp, current_timestamp + interval '2 months'
);
insert into measurement.reclassifications (
  client_id, session_id, "from", "to", probabilities, at, expires_at
)
values (
  'measurement-client-b', 'session-client-b', 'browse', 'search', '{}', current_timestamp,
  current_timestamp + interval '2 months'
);

-- The ingest role reads only its client's cart links and changes only mutable, non-matured outcome facts.
begin;
set local role aisles_ingest;
select set_config('aisles.client_id', 'measurement-client-a', true);
do $$
declare
  own_cart_links integer;
  other_cart_links integer;
  updated_rows integer;
  unchanged_rows integer;
  matured_rows integer;
  cross_client_updates integer;
  protected_column text;
begin
  select count(*) into own_cart_links
  from measurement.cart_links
  where client_id = 'measurement-client-a';
  if own_cart_links <> 2 then
    raise exception 'aisles_ingest saw % own cart links, expected two', own_cart_links;
  end if;

  select count(*) into other_cart_links
  from measurement.cart_links
  where client_id = 'measurement-client-b';
  if other_cart_links <> 0 then
    raise exception 'aisles_ingest saw % cross-client cart links', other_cart_links;
  end if;

  update measurement.outcomes
  set status = 'cancelled', value = 75, source = 'reconcile'
  where client_id = 'measurement-client-a'
    and order_ref = 'order-success'
    and placed_at = date_trunc('month', current_timestamp)
    and (status, value) is distinct from ('cancelled', 75)
    and status <> 'matured';
  get diagnostics updated_rows = row_count;
  if updated_rows <> 1 then
    raise exception 'aisles_ingest updated % own outcomes, expected one', updated_rows;
  end if;

  update measurement.outcomes
  set status = 'cancelled', value = 75, source = 'reconcile'
  where client_id = 'measurement-client-a'
    and order_ref = 'order-success'
    and placed_at = date_trunc('month', current_timestamp)
    and (status, value) is distinct from ('cancelled', 75)
    and status <> 'matured';
  get diagnostics unchanged_rows = row_count;
  if unchanged_rows <> 0 then
    raise exception 'aisles_ingest updated % unchanged outcomes', unchanged_rows;
  end if;

  update measurement.outcomes
  set status = 'cancelled', value = 75, source = 'reconcile'
  where client_id = 'measurement-client-a'
    and order_ref = 'order-matured'
    and placed_at = date_trunc('month', current_timestamp) + interval '1 day'
    and (status, value) is distinct from ('cancelled', 75)
    and status <> 'matured';
  get diagnostics matured_rows = row_count;
  if matured_rows <> 0 then
    raise exception 'aisles_ingest updated % matured outcomes', matured_rows;
  end if;

  update measurement.outcomes
  set status = 'cancelled', value = 175, source = 'reconcile'
  where client_id = 'measurement-client-b'
    and order_ref = 'order-client-b'
    and placed_at = date_trunc('month', current_timestamp)
    and (status, value) is distinct from ('cancelled', 175)
    and status <> 'matured';
  get diagnostics cross_client_updates = row_count;
  if cross_client_updates <> 0 then
    raise exception 'aisles_ingest updated % cross-client outcomes', cross_client_updates;
  end if;

  foreach protected_column in array array[
    'client_id', 'order_ref', 'joined_by', 'group', 'visitor_hash', 'placed_at',
    'currency', 'matures_at', 'expires_at'
  ] loop
    begin
      execute format('update measurement.outcomes set %I = %I where false', protected_column, protected_column);
      raise exception 'aisles_ingest unexpectedly updated measurement.outcomes.%', protected_column;
    exception when insufficient_privilege then null;
    end;
  end loop;
end;
$$;
commit;

-- Warehouse files carry their own update time. The consumer changes an outcome only for newer source data.
begin;
set local role aisles_ingest;
select set_config('aisles.client_id', 'measurement-client-a', true);
insert into measurement.outcomes (
  client_id, order_ref, joined_by, "group", visitor_hash, placed_at, value, currency,
  status, matures_at, source, expires_at, source_updated_at
) values (
  'measurement-client-a', 'warehouse-order', 'token', 'kit', 'warehouse-visitor',
  date_trunc('month', current_timestamp) + interval '2 days', 50, 'USD', 'pending',
  current_timestamp + interval '7 days', 'warehouse', current_timestamp + interval '2 months', '2101-01-01T00:00:00Z'
);
do $$
declare
  older_rows integer;
  newer_rows integer;
  matured_rows integer;
  stored_status text;
  stored_value numeric;
  stored_updated_at timestamptz;
begin
  -- $new is the warehouse file's updated_at. This is the same changed-and-not-matured guard the consumer uses.
  update measurement.outcomes
  set status = 'cancelled', value = 40, source = 'warehouse', source_updated_at = '2100-01-01T00:00:00Z'
  where client_id = 'measurement-client-a'
    and order_ref = 'warehouse-order'
    and placed_at = date_trunc('month', current_timestamp) + interval '2 days'
    and (status, value) is distinct from ('cancelled', 40)
    and status <> 'matured'
    and (source_updated_at is null or source_updated_at < '2100-01-01T00:00:00Z');
  get diagnostics older_rows = row_count;
  if older_rows <> 0 then
    raise exception 'older warehouse update changed % outcomes', older_rows;
  end if;

  select status, value, source_updated_at
  into stored_status, stored_value, stored_updated_at
  from measurement.outcomes
  where client_id = 'measurement-client-a'
    and order_ref = 'warehouse-order'
    and placed_at = date_trunc('month', current_timestamp) + interval '2 days';
  if stored_status <> 'pending' or stored_value <> 50 or stored_updated_at <> '2101-01-01T00:00:00Z'::timestamptz then
    raise exception 'older warehouse update changed the stored outcome';
  end if;

  update measurement.outcomes
  set status = 'cancelled', value = 40, source = 'warehouse', source_updated_at = '2102-01-01T00:00:00Z'
  where client_id = 'measurement-client-a'
    and order_ref = 'warehouse-order'
    and placed_at = date_trunc('month', current_timestamp) + interval '2 days'
    and (status, value) is distinct from ('cancelled', 40)
    and status <> 'matured'
    and (source_updated_at is null or source_updated_at < '2102-01-01T00:00:00Z');
  get diagnostics newer_rows = row_count;
  if newer_rows <> 1 then
    raise exception 'newer warehouse update changed % outcomes', newer_rows;
  end if;

  select status, value, source_updated_at
  into stored_status, stored_value, stored_updated_at
  from measurement.outcomes
  where client_id = 'measurement-client-a'
    and order_ref = 'warehouse-order'
    and placed_at = date_trunc('month', current_timestamp) + interval '2 days';
  if stored_status <> 'cancelled' or stored_value <> 40 or stored_updated_at <> '2102-01-01T00:00:00Z'::timestamptz then
    raise exception 'newer warehouse update did not change the stored outcome';
  end if;

  update measurement.outcomes
  set status = 'cancelled', value = 75, source = 'warehouse', source_updated_at = '2102-01-01T00:00:00Z'
  where client_id = 'measurement-client-a'
    and order_ref = 'order-matured'
    and placed_at = date_trunc('month', current_timestamp) + interval '1 day'
    and (status, value) is distinct from ('cancelled', 75)
    and status <> 'matured'
    and (source_updated_at is null or source_updated_at < '2102-01-01T00:00:00Z');
  get diagnostics matured_rows = row_count;
  if matured_rows <> 0 then
    raise exception 'warehouse update changed % matured outcomes', matured_rows;
  end if;
end;
$$;
commit;

-- Without the transaction-local client, cart-link reads produce no rows.
begin;
set local role aisles_ingest;
do $$
declare
  visible_cart_links integer;
begin
  select count(*) into visible_cart_links from measurement.cart_links;
  if visible_cart_links <> 0 then
    raise exception 'aisles_ingest saw % cart links without aisles.client_id', visible_cart_links;
  end if;
end;
$$;
rollback;

-- With the client setting absent, every measurement table refuses an insert.
begin;
set local role aisles_ingest;
do $$
begin
  begin
    insert into measurement.session_records (
      client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at
    ) values (
      'measurement-client-a', 'unset-session', 'visitor', null, 'kit', '{}', null,
      current_timestamp, current_timestamp + interval '1 month'
    );
    raise exception 'session_records accepted an insert without aisles.client_id';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into measurement.exposures (
      client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
      cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at
    ) values (
      'measurement-client-a', 'session', 'unset-request', 'home', 'home', 'browse', '{}', 1,
      'hit', 'ok', null, null, '[]', 'cache', null, current_timestamp, current_timestamp + interval '1 month'
    );
    raise exception 'exposures accepted an insert without aisles.client_id';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into measurement.render_reports
    values ('measurement-client-a', 'cache', 'content', current_timestamp, null, 1, 'home', 'browse', '{}', 1, current_timestamp + interval '1 month');
    raise exception 'render_reports accepted an insert without aisles.client_id';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into measurement.reclassifications (
      client_id, session_id, "from", "to", probabilities, at, expires_at
    ) values (
      'measurement-client-a', 'session', 'browse', 'search', '{}', current_timestamp, current_timestamp + interval '1 month'
    );
    raise exception 'reclassifications accepted an insert without aisles.client_id';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into measurement.cart_links (
      client_id, join_token, cart_key, visitor_hash, "group", at, delete_after, expires_at
    ) values (
      'measurement-client-a', 'unset-token', null, 'visitor', 'kit', current_timestamp,
      current_timestamp + interval '7 days', current_timestamp + interval '1 month'
    );
    raise exception 'cart_links accepted an insert without aisles.client_id';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into measurement.outcomes (
      client_id, order_ref, joined_by, "group", visitor_hash, placed_at, value, currency,
      status, matures_at, source, expires_at
    ) values (
      'measurement-client-a', 'unset-order', null, null, null, current_timestamp, 1, 'USD', 'pending',
      current_timestamp + interval '7 days', 'webhook', current_timestamp + interval '1 month'
    );
    raise exception 'outcomes accepted an insert without aisles.client_id';
  exception when insufficient_privilege then null;
  end;
end;
$$;
rollback;

-- The ingest role cannot read other tables or delete or truncate any measurement rows.
begin;
set local role aisles_ingest;
do $$
declare
  table_name text;
begin
  begin
    perform * from measurement.session_records;
    raise exception 'aisles_ingest unexpectedly selected measurement rows';
  exception when insufficient_privilege then null;
  end;
  foreach table_name in array array[
    'session_records', 'exposures', 'render_reports', 'reclassifications'
  ] loop
    begin
      execute format('select 1 from measurement.%I limit 1', table_name);
      raise exception 'aisles_ingest unexpectedly selected measurement.%', table_name;
    exception when insufficient_privilege then null;
    end;
  end loop;
  begin
    perform currency from measurement.outcomes;
    raise exception 'aisles_ingest unexpectedly selected protected outcome columns';
  exception when insufficient_privilege then null;
  end;
  foreach table_name in array array[
    'session_records', 'exposures', 'render_reports', 'reclassifications', 'cart_links', 'outcomes'
  ] loop
    begin
      execute format('delete from measurement.%I where false', table_name);
      raise exception 'aisles_ingest unexpectedly deleted measurement.%', table_name;
    exception when insufficient_privilege then null;
    end;
    begin
      execute format('truncate measurement.%I', table_name);
      raise exception 'aisles_ingest unexpectedly truncated measurement.%', table_name;
    exception when insufficient_privilege then null;
    end;
  end loop;
end;
$$;
rollback;

-- API roles cannot read or write any measurement table.
begin;
set local role anon;
do $$
declare
  table_name text;
  operation text;
  command text;
begin
  foreach table_name in array array[
    'session_records', 'exposures', 'render_reports', 'reclassifications', 'cart_links', 'outcomes'
  ] loop
    foreach operation in array array['select', 'insert', 'update', 'delete'] loop
      command := case operation
        when 'select' then format('select 1 from measurement.%I limit 1', table_name)
        when 'insert' then format('insert into measurement.%I default values', table_name)
        when 'update' then format('update measurement.%I set client_id = client_id where false', table_name)
        when 'delete' then format('delete from measurement.%I where false', table_name)
      end;
      begin
        execute command;
        raise exception 'anon unexpectedly allowed % on measurement.%', operation, table_name;
      exception
        when insufficient_privilege then null;
      end;
    end loop;
  end loop;
end;
$$;
rollback;

begin;
set local role authenticated;
do $$
declare
  table_name text;
  operation text;
  command text;
begin
  foreach table_name in array array[
    'session_records', 'exposures', 'render_reports', 'reclassifications', 'cart_links', 'outcomes'
  ] loop
    foreach operation in array array['select', 'insert', 'update', 'delete'] loop
      command := case operation
        when 'select' then format('select 1 from measurement.%I limit 1', table_name)
        when 'insert' then format('insert into measurement.%I default values', table_name)
        when 'update' then format('update measurement.%I set client_id = client_id where false', table_name)
        when 'delete' then format('delete from measurement.%I where false', table_name)
      end;
      begin
        execute command;
        raise exception 'authenticated unexpectedly allowed % on measurement.%', operation, table_name;
      exception
        when insufficient_privilege then null;
      end;
    end loop;
  end loop;
end;
$$;
rollback;

-- Redelivery under ON CONFLICT DO NOTHING leaves one record.
begin;
set local role aisles_ingest;
select set_config('aisles.client_id', 'measurement-client-a', true);
insert into measurement.session_records (
  client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at
)
values (
  'measurement-client-a', 'session-redelivery', 'visitor', null, 'control', '{}', null,
  date_trunc('month', current_timestamp) + interval '1 day', current_timestamp + interval '2 months'
)
on conflict do nothing;
insert into measurement.session_records (
  client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at
)
values (
  'measurement-client-a', 'session-redelivery', 'visitor', null, 'control', '{}', null,
  date_trunc('month', current_timestamp) + interval '1 day', current_timestamp + interval '2 months'
)
on conflict do nothing;
commit;

do $$
declare
  row_count integer;
begin
  select count(*) into row_count
  from measurement.session_records
  where client_id = 'measurement-client-a' and session_id = 'session-redelivery';
  if row_count <> 1 then
    raise exception 'redelivery produced % rows instead of one', row_count;
  end if;
end;
$$;

-- Current-month rows use the monthly partition, and provisioning it again is idempotent.
select measurement.ensure_partitions(3);
select measurement.ensure_partitions(3);

insert into measurement.exposures (
  client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
  cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at
)
values (
  'measurement-client-a', 'partition-session', 'partition-request', 'home', 'home', 'browse', '{}', 10,
  'miss', 'ok', null, null, '[]', 'cache-hash', 'content-hash',
  date_trunc('month', current_timestamp) + interval '2 days', current_timestamp + interval '2 months'
);

do $$
declare
  actual_partition text;
  expected_partition text;
  monthly_partition_count integer;
  indexed_partitions text[];
begin
  select tableoid::regclass::text into actual_partition
  from measurement.exposures
  where request_id = 'partition-request';
  expected_partition := 'measurement.exposures_' || to_char(current_timestamp at time zone 'UTC', 'YYYY_MM');
  if actual_partition <> expected_partition then
    raise exception 'row landed in %, expected %', actual_partition, expected_partition;
  end if;

  select count(*) into monthly_partition_count
  from pg_inherits i
  join pg_class child on child.oid = i.inhrelid
  join pg_class parent on parent.oid = i.inhparent
  join pg_namespace namespace on namespace.oid = child.relnamespace
  where namespace.nspname = 'measurement'
    and parent.relname = 'exposures'
    and child.relname = 'exposures_' || to_char(current_timestamp at time zone 'UTC', 'YYYY_MM');
  if monthly_partition_count <> 1 then
    raise exception 'ensure_partitions created % current exposure partitions', monthly_partition_count;
  end if;

  select array_agg(child.relname order by child.relname)
  into indexed_partitions
  from pg_inherits index_partition
  join pg_class child on child.oid = index_partition.inhrelid
  where index_partition.inhparent = 'measurement.exposures_client_visitor_at_idx'::regclass
    and child.relname in (
      'exposures_default_client_id_visitor_hash_at_idx',
      'exposures_' || to_char((current_timestamp at time zone 'UTC') + interval '3 months', 'YYYY_MM') || '_client_id_visitor_hash_at_idx'
    );
  if indexed_partitions is distinct from array[
    'exposures_' || to_char((current_timestamp at time zone 'UTC') + interval '3 months', 'YYYY_MM') || '_client_id_visitor_hash_at_idx',
    'exposures_default_client_id_visitor_hash_at_idx'
  ] then
    raise exception 'exposure visitor index did not reach default and future partitions: %', indexed_partitions;
  end if;
end;
$$;

-- Partitions provisioned after the traffic migration inherit each column and its shopper default.
insert into measurement.session_records (
  client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at
)
values (
  'measurement-client-a', 'future-session', 'visitor-hash', null, 'kit', '{}'::jsonb, null,
  (date_trunc('month', current_timestamp at time zone 'UTC') + interval '3 months 1 day') at time zone 'UTC',
  current_timestamp + interval '6 months'
);
insert into measurement.exposures (
  client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
  cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at
)
values (
  'measurement-client-a', 'future-session', 'future-request', 'home', 'home', 'browse', '{}', 1,
  'hit', 'ok', null, null, '[]', 'future-cache', null,
  (date_trunc('month', current_timestamp at time zone 'UTC') + interval '3 months 1 day') at time zone 'UTC',
  current_timestamp + interval '6 months'
);
insert into measurement.cart_links (
  client_id, join_token, cart_key, visitor_hash, "group", at, delete_after, expires_at
)
values (
  'measurement-client-a', 'future-token', null, 'visitor-hash', 'kit',
  (date_trunc('month', current_timestamp at time zone 'UTC') + interval '3 months 1 day') at time zone 'UTC',
  current_timestamp + interval '4 months', current_timestamp + interval '6 months'
);

do $$
declare
  expected_suffix text := to_char((current_timestamp at time zone 'UTC') + interval '3 months', 'YYYY_MM');
  actual_partitions text[];
  stored_traffic text[];
begin
  select array[
    (select tableoid::regclass::text from measurement.session_records where session_id = 'future-session'),
    (select tableoid::regclass::text from measurement.exposures where request_id = 'future-request'),
    (select tableoid::regclass::text from measurement.cart_links where join_token = 'future-token')
  ] into actual_partitions;
  if actual_partitions is distinct from array[
    'measurement.session_records_' || expected_suffix,
    'measurement.exposures_' || expected_suffix,
    'measurement.cart_links_' || expected_suffix
  ] then
    raise exception 'future rows landed in %, expected % partitions', actual_partitions, expected_suffix;
  end if;

  select array[
    (select traffic from measurement.session_records where session_id = 'future-session'),
    (select traffic from measurement.exposures where request_id = 'future-request'),
    (select traffic from measurement.cart_links where join_token = 'future-token')
  ] into stored_traffic;
  if stored_traffic is distinct from array['shopper', 'shopper', 'shopper'] then
    raise exception 'future partitions stored traffic as %, expected shopper rows', stored_traffic;
  end if;
end;
$$;

-- Parent-table columns match the six records in 04 §6, plus the required expires_at on CartLink.
do $$
declare
  target_table text;
  expected_columns text[];
  actual_columns text[];
begin
  for target_table, expected_columns in
    select * from (values
      ('session_records', array['client_id','session_id','visitor_hash','customer_hash','group','landing','table_version','started_at','expires_at','traffic','assignment_unit','unit_hash']),
      ('exposures', array['client_id','session_id','request_id','page_type','url_class','segment','pointer','response_ms','cache_status','outcome','adapter_error','default_because','zone_tests','cache_key_hash','content_hash','at','expires_at','traffic','visitor_hash','group','assignment_unit','unit_hash']),
      ('render_reports', array['client_id','cache_key_hash','content_hash','rendered_at','table_version','generation','page_type','state','zones','render_ms','expires_at']),
      ('reclassifications', array['client_id','session_id','from','to','probabilities','at','expires_at','traffic','input_tokens','output_tokens']),
      ('cart_links', array['client_id','join_token','cart_key','visitor_hash','group','at','delete_after','expires_at','traffic']),
      ('outcomes', array['client_id','order_ref','joined_by','group','visitor_hash','placed_at','value','currency','status','matures_at','source','expires_at','source_updated_at'])
    ) expected(table_name, columns)
  loop
    select array_agg(column_name order by ordinal_position)
    into actual_columns
    from information_schema.columns
    where table_schema = 'measurement' and information_schema.columns.table_name = target_table;

    if actual_columns is distinct from expected_columns then
      raise exception 'measurement.% columns are %, expected %', target_table, actual_columns, expected_columns;
    end if;
  end loop;
end;
$$;

-- RLS is enabled and forced on every parent and physical partition.
do $$
declare
  unsecured_tables text[];
begin
  select array_agg(class.relname order by class.relname)
  into unsecured_tables
  from pg_class class
  join pg_namespace namespace on namespace.oid = class.relnamespace
  where namespace.nspname = 'measurement'
    and class.relkind in ('p', 'r')
    and (not class.relrowsecurity or not class.relforcerowsecurity);

  if unsecured_tables is not null then
    raise exception 'measurement tables without enabled and forced RLS: %', unsecured_tables;
  end if;
end;
$$;

-- Expiry deletes at most the requested batch from each table, reports each count, and keeps live rows.
insert into measurement.session_records (
  client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at
)
values
  ('measurement-client-a', 'expiry-session-1', 'expiry-visitor', null, 'kit', '{}', null,
   date_trunc('month', current_timestamp) + interval '4 days', current_timestamp - interval '2 days'),
  ('measurement-client-a', 'expiry-session-2', 'expiry-visitor', null, 'kit', '{}', null,
   date_trunc('month', current_timestamp) + interval '5 days', current_timestamp - interval '1 day'),
  ('measurement-client-a', 'expiry-session-live', 'expiry-visitor', null, 'kit', '{}', null,
   date_trunc('month', current_timestamp) + interval '6 days', current_timestamp + interval '1 day');

insert into measurement.exposures (
  client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
  cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at
)
values
  ('measurement-client-a', 'expiry-session-1', 'expiry-request-1', 'home', 'home', 'browse', '{}', 1,
   'hit', 'ok', null, null, '[]', 'expiry-cache-1', null,
   date_trunc('month', current_timestamp) + interval '4 days', current_timestamp - interval '2 days'),
  ('measurement-client-a', 'expiry-session-2', 'expiry-request-2', 'home', 'home', 'browse', '{}', 1,
   'hit', 'ok', null, null, '[]', 'expiry-cache-2', null,
   date_trunc('month', current_timestamp) + interval '5 days', current_timestamp - interval '1 day'),
  ('measurement-client-a', 'expiry-session-live', 'expiry-request-live', 'home', 'home', 'browse', '{}', 1,
   'hit', 'ok', null, null, '[]', 'expiry-cache-live', null,
   date_trunc('month', current_timestamp) + interval '6 days', current_timestamp + interval '1 day');

insert into measurement.render_reports
values
  ('measurement-client-a', 'expiry-render-cache-1', 'expiry-content-1',
   date_trunc('month', current_timestamp) + interval '4 days', null, 1, 'home', 'browse', '{}', 1,
   current_timestamp - interval '2 days'),
  ('measurement-client-a', 'expiry-render-cache-2', 'expiry-content-2',
   date_trunc('month', current_timestamp) + interval '5 days', null, 1, 'home', 'browse', '{}', 1,
   current_timestamp - interval '1 day'),
  ('measurement-client-a', 'expiry-render-cache-live', 'expiry-content-live',
   date_trunc('month', current_timestamp) + interval '6 days', null, 1, 'home', 'browse', '{}', 1,
   current_timestamp + interval '1 day');

insert into measurement.reclassifications (
  client_id, session_id, "from", "to", probabilities, at, expires_at
)
values
  ('measurement-client-a', 'expiry-session-1', 'browse', 'search', '{}',
   date_trunc('month', current_timestamp) + interval '4 days', current_timestamp - interval '2 days'),
  ('measurement-client-a', 'expiry-session-2', 'browse', 'search', '{}',
   date_trunc('month', current_timestamp) + interval '5 days', current_timestamp - interval '1 day'),
  ('measurement-client-a', 'expiry-session-live', 'browse', 'search', '{}',
   date_trunc('month', current_timestamp) + interval '6 days', current_timestamp + interval '1 day');

insert into measurement.cart_links (
  client_id, join_token, cart_key, visitor_hash, "group", at, delete_after, expires_at
)
values
  ('measurement-client-a', 'expiry-token-1', 'expiry-cart-1', 'expiry-visitor', 'kit',
   date_trunc('month', current_timestamp) + interval '4 days', current_timestamp + interval '7 days',
   current_timestamp - interval '2 days'),
  ('measurement-client-a', 'expiry-token-2', 'expiry-cart-2', 'expiry-visitor', 'kit',
   date_trunc('month', current_timestamp) + interval '5 days', current_timestamp + interval '7 days',
   current_timestamp - interval '1 day'),
  ('measurement-client-a', 'expiry-token-live', 'expiry-cart-live', 'expiry-visitor', 'kit',
   date_trunc('month', current_timestamp) + interval '6 days', current_timestamp + interval '7 days',
   current_timestamp + interval '1 day');

insert into measurement.outcomes (
  client_id, order_ref, joined_by, "group", visitor_hash, placed_at, value, currency,
  status, matures_at, source, expires_at
)
values
  ('measurement-client-a', 'expiry-order-1', 'token', 'kit', 'expiry-visitor',
   date_trunc('month', current_timestamp) + interval '4 days', 10, 'USD', 'matured',
   current_timestamp - interval '3 days', 'webhook', current_timestamp - interval '2 days'),
  ('measurement-client-a', 'expiry-order-2', 'token', 'kit', 'expiry-visitor',
   date_trunc('month', current_timestamp) + interval '5 days', 20, 'USD', 'matured',
   current_timestamp - interval '2 days', 'webhook', current_timestamp - interval '1 day'),
  ('measurement-client-a', 'expiry-order-live', 'token', 'kit', 'expiry-visitor',
   date_trunc('month', current_timestamp) + interval '6 days', 30, 'USD', 'pending',
   current_timestamp + interval '7 days', 'webhook', current_timestamp + interval '1 day');

do $$
declare
  expected_counts jsonb := jsonb_build_object(
    'session_records', 1,
    'exposures', 1,
    'render_reports', 1,
    'reclassifications', 1,
    'cart_links', 1,
    'outcomes', 1
  );
  actual_counts jsonb;
  remaining_expired_counts integer[];
  live_counts integer[];
begin
  actual_counts := measurement.delete_expired(1);
  if actual_counts is distinct from expected_counts then
    raise exception 'first expiry batch reported %, expected %', actual_counts, expected_counts;
  end if;

  select array[
    (select count(*)::integer from measurement.session_records where session_id like 'expiry-%' and expires_at < current_timestamp),
    (select count(*)::integer from measurement.exposures where request_id like 'expiry-%' and expires_at < current_timestamp),
    (select count(*)::integer from measurement.render_reports where cache_key_hash like 'expiry-render-%' and expires_at < current_timestamp),
    (select count(*)::integer from measurement.reclassifications where session_id like 'expiry-%' and expires_at < current_timestamp),
    (select count(*)::integer from measurement.cart_links where join_token like 'expiry-%' and expires_at < current_timestamp),
    (select count(*)::integer from measurement.outcomes where order_ref like 'expiry-%' and expires_at < current_timestamp)
  ] into remaining_expired_counts;
  if remaining_expired_counts is distinct from array[1, 1, 1, 1, 1, 1] then
    raise exception 'batch limit left expired counts %, expected one per table', remaining_expired_counts;
  end if;

  actual_counts := measurement.delete_expired();
  if actual_counts is distinct from expected_counts then
    raise exception 'second expiry batch reported %, expected %', actual_counts, expected_counts;
  end if;

  select array[
    (select count(*)::integer from measurement.session_records where session_id = 'expiry-session-live'),
    (select count(*)::integer from measurement.exposures where request_id = 'expiry-request-live'),
    (select count(*)::integer from measurement.render_reports where cache_key_hash = 'expiry-render-cache-live'),
    (select count(*)::integer from measurement.reclassifications where session_id = 'expiry-session-live'),
    (select count(*)::integer from measurement.cart_links where join_token = 'expiry-token-live'),
    (select count(*)::integer from measurement.outcomes where order_ref = 'expiry-order-live')
  ] into live_counts;
  if live_counts is distinct from array[1, 1, 1, 1, 1, 1] then
    raise exception 'expiry removed live rows: %', live_counts;
  end if;
end;
$$;

-- Maturity changes only due pending outcomes, preserves source, and respects the per-call batch limit.
insert into measurement.outcomes (
  client_id, order_ref, joined_by, "group", visitor_hash, placed_at, value, currency,
  status, matures_at, source, expires_at
)
values
  ('measurement-client-a', 'maturity-due-first', 'token', 'kit', 'maturity-visitor',
   date_trunc('month', current_timestamp) + interval '10 days', 10, 'USD', 'pending',
   current_timestamp - interval '2 days', 'webhook', current_timestamp + interval '2 months'),
  ('measurement-client-a', 'maturity-due-second', 'token', 'kit', 'maturity-visitor',
   date_trunc('month', current_timestamp) + interval '11 days', 20, 'USD', 'pending',
   current_timestamp - interval '1 day', 'reconcile', current_timestamp + interval '2 months'),
  ('measurement-client-a', 'maturity-not-due', 'token', 'kit', 'maturity-visitor',
   date_trunc('month', current_timestamp) + interval '12 days', 30, 'USD', 'pending',
   current_timestamp + interval '1 day', 'webhook', current_timestamp + interval '2 months'),
  ('measurement-client-a', 'maturity-cancelled', 'token', 'kit', 'maturity-visitor',
   date_trunc('month', current_timestamp) + interval '13 days', 40, 'USD', 'cancelled',
   current_timestamp - interval '1 day', 'reconcile', current_timestamp + interval '2 months'),
  ('measurement-client-a', 'maturity-refunded', 'token', 'kit', 'maturity-visitor',
   date_trunc('month', current_timestamp) + interval '14 days', 50, 'USD', 'refunded',
   current_timestamp - interval '1 day', 'webhook', current_timestamp + interval '2 months');

do $$
declare
  first_batch bigint;
  second_batch bigint;
  statuses text[];
  sources text[];
begin
  first_batch := measurement.mature_outcomes(1);
  if first_batch <> 1 then
    raise exception 'first maturity batch returned %, expected one', first_batch;
  end if;

  select array_agg(status order by matures_at, order_ref)
  into statuses
  from measurement.outcomes
  where order_ref like 'maturity-%';
  if statuses is distinct from array['matured', 'cancelled', 'pending', 'refunded', 'pending'] then
    raise exception 'first maturity batch stored statuses %, expected one due pending row matured', statuses;
  end if;

  second_batch := measurement.mature_outcomes();
  if second_batch <> 1 then
    raise exception 'second maturity batch returned %, expected one', second_batch;
  end if;

  select array_agg(status order by matures_at, order_ref)
  into statuses
  from measurement.outcomes
  where order_ref like 'maturity-%';
  if statuses is distinct from array['matured', 'cancelled', 'matured', 'refunded', 'pending'] then
    raise exception 'maturity stored statuses %, expected only due pending rows matured', statuses;
  end if;

  select array_agg(source order by matures_at, order_ref)
  into sources
  from measurement.outcomes
  where order_ref like 'maturity-%';
  if sources is distinct from array['webhook', 'reconcile', 'reconcile', 'webhook', 'webhook'] then
    raise exception 'maturity changed sources to %', sources;
  end if;
end;
$$;

-- Consent withdrawal is client-scoped even when two clients use the same visitor hash.
insert into measurement.session_records (
  client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at
)
values
  ('measurement-client-a', 'forget-session-a', 'shared-forget-hash', null, 'kit', '{}', null,
   date_trunc('month', current_timestamp) + interval '7 days', current_timestamp + interval '2 months'),
  ('measurement-client-a', 'forget-session-keep', 'keep-forget-hash', null, 'control', '{}', null,
   date_trunc('month', current_timestamp) + interval '8 days', current_timestamp + interval '2 months'),
  ('measurement-client-b', 'forget-session-b', 'shared-forget-hash', null, 'control', '{}', null,
   date_trunc('month', current_timestamp) + interval '7 days', current_timestamp + interval '2 months');

insert into measurement.exposures (
  client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
  cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash, content_hash, at, expires_at,
  visitor_hash, "group"
)
values
  ('measurement-client-a', 'forget-session-a', 'forget-exposure-a', 'home', 'home', 'browse', '{}', 1,
   'hit', 'ok', null, null, '[]', 'forget-cache-a', null,
   date_trunc('month', current_timestamp) + interval '7 days', current_timestamp + interval '2 months',
   'shared-forget-hash', 'kit'),
  ('measurement-client-a', 'forget-session-keep', 'forget-exposure-keep', 'home', 'home', 'browse', '{}', 1,
   'hit', 'ok', null, null, '[]', 'forget-cache-keep', null,
   date_trunc('month', current_timestamp) + interval '8 days', current_timestamp + interval '2 months',
   'keep-forget-hash', 'control'),
  ('measurement-client-a', 'forget-session-null', 'forget-exposure-null', 'home', 'home', 'browse', '{}', 1,
   'hit', 'ok', null, null, '[]', 'forget-cache-null', null,
   date_trunc('month', current_timestamp) + interval '9 days', current_timestamp + interval '2 months',
   null, null),
  ('measurement-client-b', 'forget-session-b', 'forget-exposure-b', 'home', 'home', 'browse', '{}', 1,
   'hit', 'ok', null, null, '[]', 'forget-cache-b', null,
   date_trunc('month', current_timestamp) + interval '7 days', current_timestamp + interval '2 months',
   'shared-forget-hash', 'control');

insert into measurement.cart_links (
  client_id, join_token, cart_key, visitor_hash, "group", at, delete_after, expires_at
)
values
  ('measurement-client-a', 'forget-token-a', 'forget-cart-a', 'shared-forget-hash', 'kit',
   date_trunc('month', current_timestamp) + interval '7 days', current_timestamp + interval '7 days',
   current_timestamp + interval '2 months'),
  ('measurement-client-a', 'forget-token-keep', 'forget-cart-keep', 'keep-forget-hash', 'control',
   date_trunc('month', current_timestamp) + interval '8 days', current_timestamp + interval '7 days',
   current_timestamp + interval '2 months'),
  ('measurement-client-b', 'forget-token-b', 'forget-cart-b', 'shared-forget-hash', 'control',
   date_trunc('month', current_timestamp) + interval '7 days', current_timestamp + interval '7 days',
   current_timestamp + interval '2 months');

insert into measurement.outcomes (
  client_id, order_ref, joined_by, "group", visitor_hash, placed_at, value, currency,
  status, matures_at, source, expires_at
)
values
  ('measurement-client-a', 'forget-order-a', 'token', 'kit', 'shared-forget-hash',
   date_trunc('month', current_timestamp) + interval '7 days', 10, 'USD', 'pending',
   current_timestamp + interval '7 days', 'webhook', current_timestamp + interval '2 months'),
  ('measurement-client-a', 'forget-order-keep', 'token', 'control', 'keep-forget-hash',
   date_trunc('month', current_timestamp) + interval '8 days', 20, 'USD', 'pending',
   current_timestamp + interval '7 days', 'webhook', current_timestamp + interval '2 months'),
  ('measurement-client-b', 'forget-order-b', 'token', 'control', 'shared-forget-hash',
   date_trunc('month', current_timestamp) + interval '7 days', 30, 'USD', 'pending',
   current_timestamp + interval '7 days', 'webhook', current_timestamp + interval '2 months');

do $$
declare
  actual_counts jsonb;
  client_a_target_counts integer[];
  client_a_kept_counts integer[];
  client_b_counts integer[];
begin
  actual_counts := measurement.forget_visitor('measurement-client-a', 'shared-forget-hash');

  select array[
    (select count(*)::integer from measurement.session_records where client_id = 'measurement-client-b' and visitor_hash = 'shared-forget-hash'),
    (select count(*)::integer from measurement.exposures where client_id = 'measurement-client-b' and visitor_hash = 'shared-forget-hash'),
    (select count(*)::integer from measurement.cart_links where client_id = 'measurement-client-b' and visitor_hash = 'shared-forget-hash'),
    (select count(*)::integer from measurement.outcomes where client_id = 'measurement-client-b' and visitor_hash = 'shared-forget-hash')
  ] into client_b_counts;
  if client_b_counts is distinct from array[1, 1, 1, 1] then
    raise exception 'forget_visitor crossed client boundary: %', client_b_counts;
  end if;

  if actual_counts is distinct from jsonb_build_object(
    'session_records', 1,
    'exposures', 1,
    'cart_links', 1,
    'outcomes', 1
  ) then
    raise exception 'forget_visitor reported unexpected counts: %', actual_counts;
  end if;

  select array[
    (select count(*)::integer from measurement.session_records where client_id = 'measurement-client-a' and visitor_hash = 'shared-forget-hash'),
    (select count(*)::integer from measurement.exposures where client_id = 'measurement-client-a' and visitor_hash = 'shared-forget-hash'),
    (select count(*)::integer from measurement.cart_links where client_id = 'measurement-client-a' and visitor_hash = 'shared-forget-hash'),
    (select count(*)::integer from measurement.outcomes where client_id = 'measurement-client-a' and visitor_hash = 'shared-forget-hash')
  ] into client_a_target_counts;
  if client_a_target_counts is distinct from array[0, 0, 0, 0] then
    raise exception 'forget_visitor left target rows: %', client_a_target_counts;
  end if;

  select array[
    (select count(*)::integer from measurement.session_records where client_id = 'measurement-client-a' and visitor_hash = 'keep-forget-hash'),
    (select count(*)::integer from measurement.exposures where request_id = 'forget-exposure-keep'),
    (select count(*)::integer from measurement.cart_links where client_id = 'measurement-client-a' and visitor_hash = 'keep-forget-hash'),
    (select count(*)::integer from measurement.outcomes where client_id = 'measurement-client-a' and visitor_hash = 'keep-forget-hash'),
    (select count(*)::integer from measurement.exposures where request_id = 'forget-exposure-null')
  ] into client_a_kept_counts;
  if client_a_kept_counts is distinct from array[1, 1, 1, 1, 1] then
    raise exception 'forget_visitor removed unrelated or scheduled-expiry rows: %', client_a_kept_counts;
  end if;

end;
$$;

-- Retention and maturity functions are postgres-owned definers with no API or ingest execution path.
do $$
declare
  function_signature regprocedure;
  function_record record;
  target_role text;
begin
  foreach function_signature in array array[
    'measurement.delete_expired(integer)'::regprocedure,
    'measurement.forget_visitor(text,text)'::regprocedure,
    'measurement.mature_outcomes(integer)'::regprocedure
  ] loop
    select owner.rolname as owner_name, procedure.prosecdef, procedure.proconfig
    into function_record
    from pg_proc procedure
    join pg_roles owner on owner.oid = procedure.proowner
    where procedure.oid = function_signature;

    if function_record.owner_name <> 'postgres'
       or not function_record.prosecdef
       or function_record.proconfig is distinct from array['search_path=""'] then
      raise exception 'retention function % has settings owner=%, definer=%, config=%',
        function_signature, function_record.owner_name, function_record.prosecdef, function_record.proconfig;
    end if;

    foreach target_role in array array['anon', 'authenticated', 'aisles_ingest'] loop
      if has_function_privilege(target_role, function_signature, 'EXECUTE') then
        raise exception '% can execute %', target_role, function_signature;
      end if;
    end loop;
  end loop;
end;
$$;

-- The reporter login can read only its configured client's analysis inputs and can write one fixed report.
do $$
declare
  role_record record;
  table_privileges text[];
  session_column_privileges text[];
  reporter_policies text[];
begin
  select rolcanlogin, rolinherit, rolbypassrls
  into role_record
  from pg_roles
  where rolname = 'aisles_reporter';

  if role_record is null
     or not role_record.rolcanlogin
     or role_record.rolinherit
     or role_record.rolbypassrls then
    raise exception 'aisles_reporter does not have login, noinherit, nobypassrls';
  end if;

  select array_agg(format('%s.%s:%s', namespace.nspname, class.relname, privilege.privilege_type)
                   order by namespace.nspname, class.relname, privilege.privilege_type)
  into table_privileges
  from pg_class class
  join pg_namespace namespace on namespace.oid = class.relnamespace
  cross join lateral aclexplode(coalesce(class.relacl, acldefault('r', class.relowner))) privilege
  where namespace.nspname in ('measurement', 'public')
    and privilege.grantee = 'aisles_reporter'::regrole;

  if table_privileges is distinct from array[
    'measurement.cart_links:SELECT',
    'measurement.exposures:SELECT',
    'measurement.outcomes:SELECT',
    'measurement.reclassifications:SELECT',
    'public.read_reports:INSERT'
  ] then
    raise exception 'aisles_reporter table grants are %', table_privileges;
  end if;

  select array_agg(format('%s:%s', column_name, privilege_type) order by column_name, privilege_type)
  into session_column_privileges
  from information_schema.column_privileges
  where grantee = 'aisles_reporter'
    and table_schema = 'measurement'
    and table_name = 'session_records';

  if session_column_privileges is distinct from array[
    'assignment_unit:SELECT', 'client_id:SELECT', 'group:SELECT', 'landing:SELECT', 'session_id:SELECT',
    'started_at:SELECT', 'traffic:SELECT', 'unit_hash:SELECT'
  ] then
    raise exception 'aisles_reporter session-record column grants are %', session_column_privileges;
  end if;

  select array_agg(format('%s.%s', schemaname, policyname) order by schemaname, policyname)
  into reporter_policies
  from pg_policies
  where roles @> array['aisles_reporter']::name[];

  if reporter_policies is distinct from array[
    'measurement.cart_links_select_reporter_client',
    'measurement.exposures_select_reporter_client',
    'measurement.outcomes_select_reporter_client',
    'measurement.reclassifications_select_reporter_client',
    'measurement.session_records_select_reporter_client',
    'public.clients_select_reporter_bound',
    'public.read_reports_insert_reporter_client'
  ] then
    raise exception 'aisles_reporter policies are %', reporter_policies;
  end if;

  if has_function_privilege('aisles_reporter', 'private.member_role(text)', 'EXECUTE')
     or has_function_privilege('aisles_reporter', 'measurement.delete_expired(integer)', 'EXECUTE')
     or has_function_privilege('aisles_reporter', 'measurement.forget_visitor(text,text)', 'EXECUTE')
     or has_function_privilege('aisles_reporter', 'measurement.mature_outcomes(integer)', 'EXECUTE') then
    raise exception 'aisles_reporter has an unneeded function grant';
  end if;
end;
$$;

-- Break-check: a table-wide session-record grant exposes a hash and makes the later denial fail.
begin;
grant select on measurement.session_records to aisles_reporter;
set local role aisles_reporter;
select set_config('aisles.client_id', 'measurement-client-a', true);
do $$
begin
  perform visitor_hash
  from measurement.session_records
  where client_id = 'measurement-client-a' and session_id = 'session-success';
end;
$$;
rollback;

-- Break-check: opening the reporter exposure policy exposes the other client. This transaction rolls back.
begin;
alter policy exposures_select_reporter_client on measurement.exposures using (true);
set local role aisles_reporter;
select set_config('aisles.client_id', 'measurement-client-a', true);
do $$
declare
  exposed_cross_client_rows integer;
begin
  select count(*) into exposed_cross_client_rows
  from measurement.exposures
  where client_id = 'measurement-client-b' and request_id = 'request-client-b';
  if exposed_cross_client_rows <> 1 then
    raise exception 'broken reporter policy exposed %, expected the named cross-client row', exposed_cross_client_rows;
  end if;
end;
$$;
rollback;

begin;
set local role aisles_reporter;
select set_config('aisles.client_id', 'measurement-client-a', true);
do $$
declare
  own_exposures integer;
  own_outcomes integer;
  own_cart_links integer;
  own_session_records integer;
  own_reclassifications integer;
  other_exposures integer;
  other_outcomes integer;
  other_cart_links integer;
  other_session_records integer;
  other_reclassifications integer;
begin
  select count(*) into own_exposures
  from measurement.exposures
  where request_id in ('request-success', 'request-synthetic');
  select count(*) into own_outcomes
  from measurement.outcomes
  where order_ref in ('order-success', 'order-matured');
  select count(*) into own_cart_links
  from measurement.cart_links
  where join_token in ('token-success', 'token-synthetic');
  select count(*) into own_session_records
  from measurement.session_records
  where session_id in ('session-success', 'session-synthetic');
  perform client_id, session_id, "group", traffic, landing, started_at
  from measurement.session_records
  where session_id = 'session-success';
  perform assignment_unit, unit_hash
  from measurement.session_records
  where session_id = 'assignment-session-location';
  perform assignment_unit, unit_hash
  from measurement.exposures
  where request_id = 'assignment-exposure-location';
  select count(*) into own_reclassifications
  from measurement.reclassifications
  where session_id = 'session-success';
  perform * from measurement.reclassifications where session_id = 'session-success';
  select count(*) into other_exposures
  from measurement.exposures
  where request_id = 'request-client-b';
  select count(*) into other_outcomes
  from measurement.outcomes
  where order_ref = 'order-client-b';
  select count(*) into other_cart_links
  from measurement.cart_links
  where join_token = 'token-client-b';
  select count(*) into other_session_records
  from measurement.session_records
  where session_id = 'session-client-b';
  select count(*) into other_reclassifications
  from measurement.reclassifications
  where session_id = 'session-client-b';

  if array[own_exposures, own_outcomes, own_cart_links, own_session_records, own_reclassifications]
       is distinct from array[2, 2, 2, 2, 1] then
    raise exception 'aisles_reporter saw own rows %, expected {2,2,2,2,1}',
      array[own_exposures, own_outcomes, own_cart_links, own_session_records, own_reclassifications];
  end if;
  if array[other_exposures, other_outcomes, other_cart_links, other_session_records, other_reclassifications]
       is distinct from array[0, 0, 0, 0, 0] then
    raise exception 'aisles_reporter saw cross-client rows %, expected {0,0,0,0,0}',
      array[other_exposures, other_outcomes, other_cart_links, other_session_records, other_reclassifications];
  end if;

  begin
    perform visitor_hash from measurement.session_records;
    raise exception 'aisles_reporter unexpectedly read session_records.visitor_hash';
  exception when insufficient_privilege then null;
  end;
  begin
    perform customer_hash from measurement.session_records;
    raise exception 'aisles_reporter unexpectedly read session_records.customer_hash';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into measurement.exposures default values;
    raise exception 'aisles_reporter unexpectedly inserted measurement.exposures';
  exception when insufficient_privilege then null;
  end;
end;
$$;

insert into public.read_reports (
  client_id, run_id, kind, as_of, status, config_version, planned_reports, core_version, report, computed_by
)
values (
  'measurement-client-a', 'measurement-run-1', 'running', '2026-10-01T00:00:00Z', 'not_yet_decided', 'config-1', 1, 'core-1',
  '{"status":"not_yet_decided"}', 'aisles-core'
);

do $$
begin
  begin
    insert into public.read_reports (
      client_id, run_id, kind, as_of, status, config_version, planned_reports, core_version, report, computed_by
    ) values (
      'measurement-client-a', 'measurement-run-1', 'running', '2026-10-01T00:00:00Z', 'not_yet_decided', 'config-1', 1, 'core-1',
      '{"status":"not_yet_decided"}', 'aisles-core'
    );
    raise exception 'read_reports accepted duplicate reports in one run';
  exception when unique_violation then null;
  end;
  begin
    insert into public.read_reports (
      client_id, run_id, kind, as_of, status, config_version, planned_reports, core_version, report, computed_by
    ) values (
      'measurement-client-a', 'measurement-run-2', 'running', '2026-10-01T00:00:00Z', 'not_yet_decided', 'config-1', 1, 'core-1',
      '{"status":"not_yet_decided"}', 'aisles-core'
    );
  end;
  begin
    insert into public.read_reports (
      client_id, kind, as_of, status, config_version, planned_reports, core_version, report, computed_by
    ) values (
      'measurement-client-a', 'read', '2026-10-02T00:00:00Z', 'read', 'config-1', 1, 'core-1',
      '{"status":"read"}', 'aisles-core'
    );
    raise exception 'read_reports accepted a final read without a run';
  exception when check_violation then null;
  end;
  begin
    insert into public.read_reports (
      client_id, run_id, kind, as_of, status, config_version, planned_reports, core_version, report, computed_by
    ) values (
      'measurement-client-a', 'measurement-run-1', 'read', '2026-10-02T00:00:00Z', 'read', 'config-1', 1, 'core-1', '[]', 'aisles-core'
    );
    raise exception 'read_reports accepted a non-object report body';
  exception when check_violation then null;
  end;
  begin
    update public.read_reports set computed_by = 'changed' where client_id = 'measurement-client-a';
    raise exception 'aisles_reporter unexpectedly updated a report';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.read_reports where client_id = 'measurement-client-a';
    raise exception 'aisles_reporter unexpectedly deleted a report';
  exception when insufficient_privilege then null;
  end;
end;
$$;
commit;

-- Break-check: without the read-needs-a-run constraint, the reporter can write a final read with no run.
begin;
alter table public.read_reports drop constraint read_reports_read_requires_run;
set local role aisles_reporter;
select set_config('aisles.client_id', 'measurement-client-a', true);
insert into public.read_reports (
  client_id, kind, as_of, status, config_version, planned_reports, core_version, report, computed_by
)
values (
  'measurement-client-a', 'read', '2026-10-02T00:00:00Z', 'read', 'config-1', 1, 'core-1',
  '{"status":"read"}', 'aisles-core'
);
rollback;

begin;
set local role aisles_reporter;
select set_config('aisles.client_id', 'measurement-client-b', true);
insert into public.read_reports (
  client_id, run_id, kind, as_of, status, config_version, planned_reports, core_version, report, computed_by
)
values (
  'measurement-client-b', 'measurement-run-1', 'running', '2026-10-01T00:00:00Z', 'not_yet_decided', 'config-1', 1, 'core-1',
  '{"status":"not_yet_decided"}', 'aisles-core'
);
commit;

-- Mirror the Supabase JWT test setup so the report policy exercises private.member_role.
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$$;

insert into auth.users (id)
values ('00000000-0000-4000-8000-0000000000a1'),
       ('00000000-0000-4000-8000-0000000000b1'),
       ('00000000-0000-4000-8000-0000000000b2'),
       ('00000000-0000-4000-8000-0000000000c1'),
       ('00000000-0000-4000-8000-0000000000d1');
insert into public.memberships (user_id, client_id, role)
values ('00000000-0000-4000-8000-0000000000a1', 'measurement-client-a', 'operator'),
       ('00000000-0000-4000-8000-0000000000b2', 'measurement-client-b', 'operator'),
       ('00000000-0000-4000-8000-0000000000c1', 'measurement-client-a', 'principal'),
       ('00000000-0000-4000-8000-0000000000d1', 'measurement-client-a', 'merchant');

-- Trace fixtures use the same session ID in both clients so every read must carry the client boundary.
insert into measurement.session_records (
  client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version,
  started_at, expires_at, traffic
)
values
  (
    'measurement-client-a', 'trace-shared', 'trace-visitor-a', 'trace-customer-a', 'kit',
    '{"state":"browse","probabilities":{"browse":0.82,"search":0.18},"certainty":0.82,"signals":[{"name":"entry","value":"home"}],"configVersion":"config-trace","provider":{"id":"fixed","version":"1"},"outcome":"ok","latencyMs":12}',
    'trace-table-a', '2101-01-01T00:00:00Z', '2102-01-01T00:00:00Z', 'shopper'
  ),
  (
    'measurement-client-b', 'trace-shared', 'trace-visitor-b', 'trace-customer-b', 'control',
    '{"state":"search","probabilities":{"browse":0.1,"search":0.9},"certainty":0.9,"signals":[],"configVersion":"config-b","provider":{"id":"fixed","version":"1"},"outcome":"ok","latencyMs":9}',
    'trace-table-b', '2101-01-01T00:00:00Z', '2102-01-01T00:00:00Z', 'synthetic'
  ),
  (
    'measurement-client-a', 'trace-failed', 'trace-visitor-failed', null, 'control',
    '{"signals":[],"outcome":"error","error":"timeout","latencyMs":50}',
    null, '2101-01-02T00:00:00Z', '2102-01-01T00:00:00Z', 'shopper'
  );

insert into measurement.exposures (
  client_id, session_id, request_id, page_type, url_class, segment, pointer, response_ms,
  cache_status, outcome, adapter_error, default_because, zone_tests, cache_key_hash,
  content_hash, at, expires_at, traffic, visitor_hash, "group"
)
values
  (
    'measurement-client-a', 'trace-shared', 'trace-request-a-1', 'home', 'home', 'browse',
    '{"hero":"hero-a"}', 12, 'miss', 'ok', null, null,
    '[{"zone":"hero","candidates":["hero-a","hero-b"],"chosen":"hero-a","why":"ranked first"}]',
    'trace-cache-a-1', 'trace-content-a-1', '2101-01-01T00:01:00Z', '2102-01-01T00:00:00Z',
    'shopper', 'trace-exposure-visitor-a', 'kit'
  ),
  (
    'measurement-client-a', 'trace-shared', 'trace-request-a-2', 'product', 'product', 'browse',
    '{"details":"details-default"}', 20, 'hit', 'error', 'adapter timeout', 'timeout',
    '[{"zone":"details","candidates":["details-a"],"chosen":"details-default","why":"timeout"}]',
    'trace-cache-a-2', 'trace-content-a-2', '2101-01-01T00:02:00Z', '2102-01-01T00:00:00Z',
    'shopper', 'trace-exposure-visitor-a', 'kit'
  ),
  (
    'measurement-client-b', 'trace-shared', 'trace-request-b-1', 'category', 'category', 'search',
    '{"grid":"grid-b"}', 9, 'hit', 'ok', null, null, '[]',
    'trace-cache-b-1', 'trace-content-b-1', '2101-01-01T00:01:30Z', '2102-01-01T00:00:00Z',
    'synthetic', 'trace-exposure-visitor-b', 'control'
  ),
  (
    'measurement-client-a', 'trace-exposure-only', 'trace-exposure-only-a-1', 'home', 'home', 'browse',
    '{"tableVersion":"trace-exposure-table-a","hero":"hero-exposure-a"}', 11, 'miss', 'ok', null, null,
    '[]', 'trace-exposure-only-cache-a-1', 'trace-exposure-only-content-a-1',
    '2101-01-03T00:01:00Z', '2102-01-01T00:00:00Z', 'shopper', 'trace-exposure-visitor-a', 'kit'
  ),
  (
    'measurement-client-a', 'trace-exposure-only', 'trace-exposure-only-a-2', 'product', 'product', 'browse',
    '{"tableVersion":"trace-exposure-table-a","details":"details-exposure-a"}', 16, 'hit', 'ok', null, null,
    '[]', 'trace-exposure-only-cache-a-2', 'trace-exposure-only-content-a-2',
    '2101-01-03T00:02:00Z', '2102-01-01T00:00:00Z', 'shopper', 'trace-exposure-visitor-a', 'kit'
  ),
  (
    'measurement-client-b', 'trace-exposure-only', 'trace-exposure-only-b-1', 'category', 'category', 'search',
    '{"tableVersion":"trace-exposure-table-b","grid":"grid-exposure-b"}', 8, 'hit', 'ok', null, null,
    '[]', 'trace-exposure-only-cache-b-1', 'trace-exposure-only-content-b-1',
    '2101-01-03T00:01:30Z', '2102-01-01T00:00:00Z', 'synthetic', 'trace-exposure-visitor-b', 'control'
  ),
  (
    'measurement-client-a', 'trace-exposure-disagrees', 'trace-exposure-disagrees-a-1', 'home', 'home', 'browse',
    '{}', 9, 'hit', 'ok', null, null, '[]', 'trace-exposure-disagrees-cache-a-1', null,
    '2101-01-01T00:03:00Z', '2102-01-01T00:00:00Z', 'shopper', null, 'kit'
  ),
  (
    'measurement-client-a', 'trace-exposure-disagrees', 'trace-exposure-disagrees-a-2', 'product', 'product', 'browse',
    '{}', 10, 'hit', 'ok', null, null, '[]', 'trace-exposure-disagrees-cache-a-2', null,
    '2101-01-01T00:04:00Z', '2102-01-01T00:00:00Z', 'shopper', null, 'control'
  ),
  (
    'measurement-client-a', 'trace-exposure-ungrouped', 'trace-exposure-ungrouped-a-1', 'home', 'home', 'browse',
    '{}', 7, 'hit', 'ok', null, null, '[]', 'trace-exposure-ungrouped-cache-a-1', null,
    '2101-01-01T00:05:00Z', '2102-01-01T00:00:00Z', 'shopper', null, null
  );

-- More than 200 matching sessions prove the RPC's hard response cap.
insert into measurement.session_records (
  client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version,
  started_at, expires_at, traffic
)
select
  'measurement-client-a',
  'trace-cap-' || pg_catalog.lpad(series::text, 3, '0'),
  'trace-cap-visitor-' || series::text,
  null,
  'kit',
  '{"state":"browse","certainty":1,"outcome":"ok"}'::jsonb,
  'trace-cap-table',
  '2100-01-01T00:00:00Z'::timestamptz + pg_catalog.make_interval(secs => series),
  '2102-01-01T00:00:00Z',
  'shopper'
from pg_catalog.generate_series(1, 201) as series;

-- An operator sees the complete public result shape, newest-first list, and client-scoped trace.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated"}', true);
do $$
declare
  recent record;
  failed record;
  unclassified record;
  disagreeing_group record;
  ungrouped record;
  visible_sessions bigint;
  capped_sessions bigint;
  first_session text;
  second_session text;
  trace jsonb;
  object_keys text[];
  page_view_keys text[];
begin
  select * into recent
  from public.recent_sessions('measurement-client-a', '2101-01-01T00:00:00Z')
  where session_id = 'trace-shared';
  if recent is null
     or recent.started_at <> '2101-01-01T00:00:00Z'::timestamptz
     or recent."group" <> 'kit'
     or recent.traffic <> 'shopper'
     or recent.landing_state <> 'browse'
     or recent.landing_outcome <> 'ok'
     or recent.certainty <> 0.82
     or not recent.classified
     or recent.table_version <> 'trace-table-a'
     or recent.page_views <> 2 then
    raise exception 'operator received an incomplete recent session: %', recent;
  end if;

  select * into failed
  from public.recent_sessions('measurement-client-a', '2101-01-01T00:00:00Z')
  where session_id = 'trace-failed';
  if failed is null
     or failed.landing_state is not null
     or failed.landing_outcome <> 'error'
     or failed.certainty is not null then
    raise exception 'failed landing was not nullable in the recent list: %', failed;
  end if;

  select * into unclassified
  from public.recent_sessions('measurement-client-a', '2101-01-01T00:00:00Z')
  where session_id = 'trace-exposure-only';
  if unclassified is null
     or unclassified.started_at <> '2101-01-03T00:01:00Z'::timestamptz
     or unclassified."group" <> 'kit'
     or unclassified.traffic <> 'shopper'
     or unclassified.landing_state is not null
     or unclassified.landing_outcome is not null
     or unclassified.certainty is not null
     or unclassified.classified
     or unclassified.table_version is not null
     or unclassified.page_views <> 2 then
    raise exception 'operator received the wrong exposure-only recent session: %', unclassified;
  end if;

  select * into disagreeing_group
  from public.recent_sessions('measurement-client-a', '2101-01-01T00:00:00Z')
  where session_id = 'trace-exposure-disagrees';
  if disagreeing_group is null or disagreeing_group."group" is not null then
    raise exception 'disagreeing exposure groups produced %', disagreeing_group;
  end if;

  select * into ungrouped
  from public.recent_sessions('measurement-client-a', '2101-01-01T00:00:00Z')
  where session_id = 'trace-exposure-ungrouped';
  if ungrouped is null or ungrouped."group" is not null then
    raise exception 'ungrouped exposures produced %', ungrouped;
  end if;

  select session_id into first_session
  from public.recent_sessions('measurement-client-a', '2101-01-01T00:00:00Z', 2)
  limit 1;
  select session_id into second_session
  from public.recent_sessions('measurement-client-a', '2101-01-01T00:00:00Z', 2)
  offset 1 limit 1;
  if array[first_session, second_session] is distinct from array['trace-exposure-only', 'trace-failed'] then
    raise exception 'recent sessions were not newest first: %', array[first_session, second_session];
  end if;

  select count(*) into capped_sessions
  from public.recent_sessions('measurement-client-a', '2100-01-01T00:00:00Z', 500);
  if capped_sessions <> 200 then
    raise exception 'recent sessions returned % rows instead of the 200-row cap', capped_sessions;
  end if;

  trace := public.session_trace('measurement-client-a', 'session-success');
  if trace -> 'session' ->> 'sessionId' <> 'session-success'
     or pg_catalog.jsonb_array_length(trace -> 'pageViews') <> 1 then
    raise exception 'operator received an incomplete session trace: %', trace;
  end if;

  trace := public.session_trace('measurement-client-a', 'trace-shared');
  if trace -> 'session' ->> 'sessionId' <> 'trace-shared'
     or trace -> 'session' ->> 'tableVersion' <> 'trace-table-a'
     or trace -> 'session' ->> 'group' <> 'kit'
     or trace -> 'session' ->> 'traffic' <> 'shopper'
     or trace -> 'session' ->> 'classified' <> 'true'
     or trace -> 'session' -> 'landing' is distinct from
       '{"state":"browse","probabilities":{"browse":0.82,"search":0.18},"certainty":0.82,"signals":[{"name":"entry","value":"home"}],"configVersion":"config-trace","provider":{"id":"fixed","version":"1"},"outcome":"ok","latencyMs":12}'::jsonb
     or pg_catalog.jsonb_array_length(trace -> 'pageViews') <> 2
     or trace #>> '{pageViews,0,pageType}' <> 'home'
     or trace #>> '{pageViews,1,pageType}' <> 'product'
     or trace #>> '{pageViews,1,defaultBecause}' <> 'timeout'
     or trace #>> '{pageViews,1,adapterError}' <> 'adapter timeout'
     or trace #>> '{pageViews,0,contentHash}' <> 'trace-content-a-1'
     or trace #>> '{pageViews,1,contentHash}' <> 'trace-content-a-2' then
    raise exception 'operator received the wrong client trace: %', trace;
  end if;

  trace := public.session_trace('measurement-client-a', 'trace-exposure-only');
  if trace -> 'session' ->> 'sessionId' <> 'trace-exposure-only'
     or trace -> 'session' ->> 'startedAt' <> '2101-01-03T00:01:00+00:00'
     or trace -> 'session' ->> 'tableVersion' <> 'trace-exposure-table-a'
     or trace -> 'session' ->> 'group' <> 'kit'
     or trace -> 'session' ->> 'traffic' <> 'shopper'
     or trace -> 'session' -> 'landing' is distinct from 'null'::jsonb
     or trace -> 'session' ->> 'classified' <> 'false'
     or pg_catalog.jsonb_array_length(trace -> 'pageViews') <> 2
     or trace #>> '{pageViews,0,pageType}' <> 'home'
     or trace #>> '{pageViews,1,pageType}' <> 'product' then
    raise exception 'operator received the wrong exposure-only trace: %', trace;
  end if;

  select pg_catalog.array_agg(key order by key) into object_keys
  from pg_catalog.jsonb_object_keys(trace) as key;
  if object_keys is distinct from array['pageViews', 'session'] then
    raise exception 'trace top-level keys are %', object_keys;
  end if;

  select pg_catalog.array_agg(key order by key) into object_keys
  from pg_catalog.jsonb_object_keys(trace -> 'session') as key;
  if object_keys is distinct from array['classified', 'group', 'landing', 'sessionId', 'startedAt', 'tableVersion', 'traffic'] then
    raise exception 'trace session keys are %', object_keys;
  end if;

  select pg_catalog.array_agg(key order by key) into page_view_keys
  from pg_catalog.jsonb_object_keys(trace #> '{pageViews,0}') as key;
  if page_view_keys is distinct from array[
    'adapterError', 'at', 'cacheStatus', 'contentHash', 'defaultBecause', 'outcome',
    'pageType', 'pointer', 'responseMs', 'segment', 'zoneTests'
  ] then
    raise exception 'trace page-view keys are %', page_view_keys;
  end if;

  if trace::text ~ '"(visitor_hash|customer_hash)"[[:space:]]*:' then
    raise exception 'trace exposed a visitor or customer hash: %', trace;
  end if;
  if public.session_trace('measurement-client-a', 'missing-session') is not null then
    raise exception 'missing session returned a trace';
  end if;

  select count(*) into visible_sessions
  from public.recent_sessions('measurement-client-a', '2101-01-01T00:00:00Z');
  if visible_sessions <> 5 then
    raise exception 'operator saw % trace fixtures for client A', visible_sessions;
  end if;

  select count(*) into visible_sessions
  from public.recent_sessions('measurement-client-b', '-infinity'::timestamptz);
  if visible_sessions <> 0
     or public.session_trace('measurement-client-b', 'trace-shared') is not null
     or public.session_trace('measurement-client-b', 'trace-exposure-only') is not null then
    raise exception 'client A operator crossed into client B';
  end if;
end;
$$;
rollback;

-- Break-check: replacing the role lookup leaks the other client's exposure-only trace. Roll back the defect.
begin;
create or replace function private.member_role(target_client text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select 'operator'
$$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated"}', true);
do $$
declare
  trace jsonb;
begin
  trace := public.session_trace('measurement-client-b', 'trace-exposure-only');
  if trace -> 'session' ->> 'tableVersion' <> 'trace-exposure-table-b'
     or trace -> 'session' ->> 'classified' <> 'false' then
    raise exception 'broken role lookup did not expose the other client exposure-only trace: %', trace;
  end if;
end;
$$;
rollback;

-- A principal has the same read path as an operator.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000c1","role":"authenticated"}', true);
do $$
declare
  visible_sessions bigint;
  trace jsonb;
begin
  select count(*) into visible_sessions
  from public.recent_sessions('measurement-client-a', '2101-01-01T00:00:00Z');
  trace := public.session_trace('measurement-client-a', 'trace-shared');
  if visible_sessions <> 5
     or trace -> 'session' ->> 'tableVersion' <> 'trace-table-a'
     or pg_catalog.jsonb_array_length(trace -> 'pageViews') <> 2 then
    raise exception 'principal saw sessions=% and trace=%', visible_sessions, trace;
  end if;
end;
$$;
rollback;

-- A merchant of A, a member of B only, and a non-member see no rows or trace for A.
do $$
declare
  caller uuid;
  visible_sessions bigint;
  trace jsonb;
  exposure_only_trace jsonb;
begin
  foreach caller in array array[
    '00000000-0000-4000-8000-0000000000d1'::uuid,
    '00000000-0000-4000-8000-0000000000b2'::uuid,
    '00000000-0000-4000-8000-0000000000b1'::uuid
  ] loop
    perform pg_catalog.set_config(
      'request.jwt.claims',
      pg_catalog.jsonb_build_object('sub', caller, 'role', 'authenticated')::text,
      true
    );
    set local role authenticated;
    select count(*) into visible_sessions
    from public.recent_sessions('measurement-client-a', '-infinity'::timestamptz);
    trace := public.session_trace('measurement-client-a', 'trace-shared');
    exposure_only_trace := public.session_trace('measurement-client-a', 'trace-exposure-only');
    reset role;
    if visible_sessions <> 0 or trace is not null or exposure_only_trace is not null then
      raise exception 'unauthorized caller % saw sessions=% trace=% exposure-only=%',
        caller, visible_sessions, trace, exposure_only_trace;
    end if;
  end loop;
end;
$$;

-- Both RPCs are stable postgres-owned definers with an empty search path and no non-console grants.
do $$
declare
  function_signature regprocedure;
  function_record record;
  target_role text;
begin
  foreach function_signature in array array[
    'public.recent_sessions(text,timestamptz,integer)'::regprocedure,
    'public.session_trace(text,text)'::regprocedure
  ] loop
    select owner.rolname as owner_name, procedure.prosecdef, procedure.provolatile, procedure.proconfig
    into function_record
    from pg_proc procedure
    join pg_roles owner on owner.oid = procedure.proowner
    where procedure.oid = function_signature;

    if function_record.owner_name <> 'postgres'
       or not function_record.prosecdef
       or function_record.provolatile <> 's'
       or function_record.proconfig is distinct from array['search_path=""'] then
      raise exception 'trace function % has settings owner=%, definer=%, volatility=%, config=%',
        function_signature, function_record.owner_name, function_record.prosecdef,
        function_record.provolatile, function_record.proconfig;
    end if;

    if not pg_catalog.has_function_privilege('authenticated', function_signature, 'EXECUTE') then
      raise exception 'authenticated cannot execute %', function_signature;
    end if;
    foreach target_role in array array['anon', 'aisles_ingest', 'aisles_reporter'] loop
      if pg_catalog.has_function_privilege(target_role, function_signature, 'EXECUTE') then
        raise exception '% can execute %', target_role, function_signature;
      end if;
    end loop;
  end loop;
end;
$$;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated"}', true);
do $$
declare
  own_reports integer;
  other_reports integer;
begin
  select count(*) into own_reports from public.read_reports where client_id = 'measurement-client-a';
  select count(*) into other_reports from public.read_reports where client_id = 'measurement-client-b';
  if own_reports <> 2 or other_reports <> 0 then
    raise exception 'authenticated member saw own=% and other=% reports', own_reports, other_reports;
  end if;
  begin
    update public.read_reports set computed_by = 'changed' where client_id = 'measurement-client-a';
    raise exception 'authenticated unexpectedly updated a report';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.read_reports where client_id = 'measurement-client-a';
    raise exception 'authenticated unexpectedly deleted a report';
  exception when insufficient_privilege then null;
  end;
end;
$$;
rollback;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000b1","role":"authenticated"}', true);
do $$
declare
  visible_reports integer;
begin
  select count(*) into visible_reports from public.read_reports;
  if visible_reports <> 0 then
    raise exception 'authenticated non-member saw % reports', visible_reports;
  end if;
end;
$$;
rollback;

-- The reporter learns only its bound store's kind: two columns of one row.
insert into public.clients (id, name) values ('kind-a', 'Kind A'), ('kind-b', 'Kind B') on conflict do nothing;
begin;
set local role aisles_reporter;
select set_config('aisles.client_id', 'kind-a', true);
do $$
declare
  seen integer;
  denied boolean := false;
begin
  select count(*) into seen from public.clients where id = 'kind-a' and kind = 'client';
  if seen <> 1 then raise exception 'aisles_reporter did not see its bound store kind'; end if;
  select count(*) into seen from public.clients where id = 'kind-b';
  if seen <> 0 then raise exception 'aisles_reporter saw another store'; end if;
  begin
    perform name from public.clients where id = 'kind-a';
  exception when insufficient_privilege then denied := true;
  end;
  if not denied then raise exception 'aisles_reporter read a column beyond id and kind'; end if;
end;
$$;
rollback;

-- ADR-0004's multi-device check: the reporter learns which visitor hashes belong to a signed-in customer seen on
-- more than one device, for its bound store and counted traffic only, and never a customer hash.
insert into public.clients (id, name) values ('device-a', 'Device A'), ('device-b', 'Device B') on conflict do nothing;
begin;
insert into measurement.session_records (client_id, session_id, visitor_hash, customer_hash, "group", landing, table_version, started_at, expires_at, traffic)
select client_id, session_id, visitor_hash, customer_hash, 'kit',
  '{"state":"browse","probabilities":{"browse":1},"certainty":1,"signals":[],"configVersion":"config-1","provider":{"id":"fixed","version":"1"},"outcome":"ok","latencyMs":1}',
  'table-1', date_trunc('month', current_timestamp) + started, date_trunc('month', current_timestamp) + interval '2 months', traffic
from (values
  ('device-a', 'd-1', 'phone-1', 'customer-two-devices', interval '1 hour', 'shopper'),
  ('device-a', 'd-2', 'laptop-1', 'customer-two-devices', interval '2 hours', 'shopper'),
  ('device-a', 'd-3', 'phone-2', 'customer-one-device', interval '1 hour', 'shopper'),
  ('device-a', 'd-4', 'phone-2', 'customer-one-device', interval '3 hours', 'shopper'),
  ('device-a', 'd-5', 'anon-1', null, interval '1 hour', 'shopper'),
  ('device-a', 'd-6', 'anon-2', null, interval '1 hour', 'shopper'),
  ('device-a', 'd-7', 'suite-1', 'customer-suite', interval '1 hour', 'synthetic'),
  ('device-a', 'd-8', 'suite-2', 'customer-suite', interval '1 hour', 'synthetic'),
  ('device-a', 'd-9', 'late-1', 'customer-late', interval '1 hour', 'shopper'),
  ('device-a', 'd-10', 'late-2', 'customer-late', interval '20 days', 'shopper'),
  ('device-b', 'd-11', 'other-1', 'customer-other', interval '1 hour', 'shopper'),
  ('device-b', 'd-12', 'other-2', 'customer-other', interval '2 hours', 'shopper')
) as rows(client_id, session_id, visitor_hash, customer_hash, started, traffic);
set local role aisles_reporter;
select set_config('aisles.client_id', 'device-a', true);
do $$
declare
  found text[];
  cutoff timestamptz := date_trunc('month', current_timestamp) + interval '10 days';
begin
  select array_agg(visitor_hash order by visitor_hash) into found
  from measurement.multi_device_visitors(array['shopper'], cutoff);
  if found is distinct from array['laptop-1', 'phone-1'] then
    raise exception 'multi-device visitors for shopper traffic were %, expected {laptop-1,phone-1}', found;
  end if;
  select array_agg(visitor_hash order by visitor_hash) into found
  from measurement.multi_device_visitors(array['shopper', 'synthetic'], cutoff);
  if found is distinct from array['laptop-1', 'phone-1', 'suite-1', 'suite-2'] then
    raise exception 'multi-device visitors did not follow the counted traffic: %', found;
  end if;
  select array_agg(visitor_hash order by visitor_hash) into found
  from measurement.multi_device_visitors(array['shopper'], cutoff + interval '30 days');
  if found is distinct from array['laptop-1', 'late-1', 'late-2', 'phone-1'] then
    raise exception 'multi-device visitors did not follow the cutoff: %', found;
  end if;
end;
$$;
select set_config('aisles.client_id', 'device-b', true);
do $$
declare seen integer;
begin
  select count(*) into seen from measurement.multi_device_visitors(array['shopper'], now() + interval '1 year')
  where visitor_hash in ('phone-1', 'laptop-1');
  if seen <> 0 then raise exception 'multi-device visitors crossed stores'; end if;
end;
$$;
rollback;
begin;
set local role aisles_ingest;
do $$
declare refused boolean := false;
begin
  begin
    perform * from measurement.multi_device_visitors(array['shopper'], now());
  exception when insufficient_privilege then refused := true;
  end;
  if not refused then raise exception 'aisles_ingest could call multi_device_visitors'; end if;
end;
$$;
rollback;

-- Two running reports with no run and the same client, kind and as-of time are one too many.
insert into public.clients (id, name) values ('dup-a', 'Dup A') on conflict do nothing;
do $$
declare refused boolean := false;
begin
  insert into public.read_reports (client_id, run_id, kind, as_of, status, config_version, planned_reports, core_version, report, computed_by)
  values ('dup-a', null, 'running', '2026-10-01T00:00:00Z', 'not_yet_decided', 'v', 1, 'c', '{}'::jsonb, 't');
  begin
    insert into public.read_reports (client_id, run_id, kind, as_of, status, config_version, planned_reports, core_version, report, computed_by)
    values ('dup-a', null, 'running', '2026-10-01T00:00:00Z', 'not_yet_decided', 'v', 1, 'c', '{}'::jsonb, 't');
  exception when unique_violation then refused := true;
  end;
  if not refused then raise exception 'a second run-less report for the same client, kind and as-of was accepted'; end if;
  delete from public.read_reports where client_id = 'dup-a';
end;
$$;

-- Measurement cron jobs have the exact UTC schedules and commands from the contract.
do $$
declare
  actual_jobs text[];
begin
  select array_agg(format('%s|%s|%s', jobname, schedule, command) order by jobname)
  into actual_jobs
  from cron.job
  where jobname in ('measurement-delete-expired', 'measurement-ensure-partitions', 'measurement-mature-outcomes');

  if actual_jobs is distinct from array[
    'measurement-delete-expired|17 3 * * *|select measurement.delete_expired()',
    'measurement-ensure-partitions|27 3 * * *|select measurement.ensure_partitions(2)',
    'measurement-mature-outcomes|37 3 * * *|select measurement.mature_outcomes()'
  ] then
    raise exception 'measurement cron jobs are %', actual_jobs;
  end if;
end;
$$;

-- Reapplying the scheduling statements replaces each named job instead of adding duplicates.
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
select cron.unschedule('measurement-mature-outcomes')
where exists (select 1 from cron.job where jobname = 'measurement-mature-outcomes');
select cron.schedule(
  'measurement-mature-outcomes',
  '37 3 * * *',
  'select measurement.mature_outcomes()'
);

do $$
declare
  duplicate_jobs text[];
begin
  select array_agg(format('%s:%s', jobname, count) order by jobname)
  into duplicate_jobs
  from (
    select jobname, count(*)
    from cron.job
    where jobname in ('measurement-delete-expired', 'measurement-ensure-partitions', 'measurement-mature-outcomes')
    group by jobname
  ) jobs;

  if duplicate_jobs is distinct from array[
    'measurement-delete-expired:1',
    'measurement-ensure-partitions:1',
    'measurement-mature-outcomes:1'
  ] then
    raise exception 'measurement cron job counts are %', duplicate_jobs;
  end if;
end;
$$;
