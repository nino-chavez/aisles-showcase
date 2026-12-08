import { disposableDatabaseUrl } from './disposable-database.js';
import { readFile } from 'node:fs/promises';

import postgres from 'postgres';
import { expect, it } from 'vitest';

import readE2eFixtureJson from '../../fixtures/analysis/read-e2e.json';
import { computeRead, type ReadInput, type ReadReport } from '../../src/analysis/read.js';
import { loadReadRows } from '../../src/analysis/read-source.js';
import { consoleMigrationPaths } from './console-migrations.js';
import { checkPublicationActor } from '../../src/publication/sql-store.js';
import { PublicationActorRefusedError } from '../../src/publication/operation.js';

const ROOT_URL = disposableDatabaseUrl();
const MIGRATIONS = await consoleMigrationPaths();

function databaseUrl(database: string): string {
  const url = new URL(ROOT_URL);
  url.pathname = `/${database}`;
  return url.toString();
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

async function createScratchMeasurementDatabase() {
  const database = `aisles_read_${crypto.randomUUID().replaceAll('-', '')}`;
  const root = postgres(ROOT_URL, { max: 1 });
  await root.unsafe(`create database ${quoteIdentifier(database)} template template0`);
  const sql = postgres(databaseUrl(database), { max: 1 });
  await sql.unsafe(`
    create schema auth;
    create table auth.users (id uuid primary key);
    create table auth.sessions (id uuid primary key, user_id uuid not null references auth.users, not_after timestamptz);
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
  `);
  for (const migrationPath of MIGRATIONS) {
    const migration = await readFile(migrationPath, 'utf8');
    await sql.unsafe(migration.replace(/^create extension if not exists pg_cron;[\s\S]*$/m, ''));
  }

  return {
    sql,
    connectionString: databaseUrl(database),
    async close() {
      await sql.end({ timeout: 5 });
      await root.unsafe(`drop database ${quoteIdentifier(database)}`);
      await root.end({ timeout: 5 });
    },
  };
}

it('recognizes the actual SQL refusal for an absent publication actor through a restricted publisher', async () => {
  const fixture = await createScratchMeasurementDatabase();
  const role = `publisher_contract_${crypto.randomUUID().replaceAll('-', '')}`;
  const password = crypto.randomUUID();
  let created = false;
  try {
    await fixture.sql.unsafe(`create role ${quoteIdentifier(role)} login password '${password}' in role aisles_publisher`);
    created = true;
    const connection = new URL(fixture.connectionString);
    connection.username = role;
    connection.password = password;
    await expect(checkPublicationActor(connection.toString(), {
      clientId: crypto.randomUUID(), userId: crypto.randomUUID(), sessionId: crypto.randomUUID(), role: 'operator',
    })).rejects.toBeInstanceOf(PublicationActorRefusedError);
  } finally {
    try { if (created) await fixture.sql.unsafe(`drop role ${quoteIdentifier(role)}`); }
    finally { await fixture.close(); }
  }
});

type ExposureRow = {
  clientId: string;
  visitorHash: string;
  group: 'kit' | 'control';
  traffic: 'shopper' | 'synthetic' | 'simulated';
  at: string;
  program: 'on' | 'off';
  snapshotId: string;
  expiresAt: string;
};

type CartLinkRow = {
  clientId: string;
  joinToken: string;
  cartKey: string | null;
  visitorHash: string;
  group: 'kit' | 'control';
  traffic: 'shopper' | 'synthetic' | 'simulated';
  at: string;
  deleteAfter: string;
  expiresAt: string;
};

type OutcomeRow = {
  clientId: string;
  orderRef: string;
  joinedBy: 'token' | 'cartKey' | null;
  group: 'kit' | 'control' | null;
  visitorHash: string | null;
  placedAt: string;
  value: number;
  currency: string;
  status: 'pending' | 'matured' | 'cancelled' | 'refunded';
  maturesAt: string;
  source: 'webhook' | 'reconcile';
  expiresAt: string;
};

type ReadE2EFixture = {
  settings: Pick<ReadInput, 'asOf' | 'config' | 'currency' | 'plannedReports'>;
  rows: { exposures: ExposureRow[]; outcomes: OutcomeRow[]; cartLinks: CartLinkRow[] };
  oracle: ReadReport;
};

const readE2eFixture = readE2eFixtureJson as unknown as ReadE2EFixture;

function expectClose(actual: number, expected: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(expected)));
}

function expectMetric(actual: NonNullable<ReadReport['metrics']>[keyof NonNullable<ReadReport['metrics']>], expected: NonNullable<ReadReport['metrics']>[keyof NonNullable<ReadReport['metrics']>]): void {
  expect(actual.errorMessage).toBe(expected.errorMessage);
  expectClose(actual.expected, expected.expected);
  expectClose(actual.ci[0], expected.ci[0]);
  expectClose(actual.ci[1], expected.ci[1]);
  expectClose(actual.pValue, expected.pValue);
  expectClose(actual.stddev, expected.stddev);
}

function expectOracleReport(actual: ReadReport, expected: ReadReport): void {
  expect(actual.asOf).toBe(expected.asOf);
  expect(actual.cutoff).toBe(expected.cutoff);
  expect(actual.status).toBe(expected.status);
  expect(actual.arms).toEqual(expected.arms);
  expect(actual.srm.passed).toBe(expected.srm.passed);
  expectClose(actual.srm.pValue, expected.srm.pValue);
  expectClose(actual.srm.threshold, expected.srm.threshold);
  expect(actual.metrics).not.toBeNull();
  expect(expected.metrics).not.toBeNull();
  for (const metric of ['conversion', 'revenuePerVisitor', 'averageOrderValue'] as const) {
    expectMetric(actual.metrics![metric], expected.metrics![metric]);
  }
  expect(actual.unjoinedBound).not.toBeNull();
  expect(expected.unjoinedBound).not.toBeNull();
  expect(actual.unjoinedBound!.orders).toBe(expected.unjoinedBound!.orders);
  expect(actual.unjoinedBound!.observedConclusion).toBe(expected.unjoinedBound!.observedConclusion);
  expect(actual.unjoinedBound!.blocked).toBe(expected.unjoinedBound!.blocked);
  for (const extreme of ['kitExtreme', 'controlExtreme'] as const) {
    expect(actual.unjoinedBound![extreme].addedConverters).toBe(expected.unjoinedBound![extreme].addedConverters);
    expect(actual.unjoinedBound![extreme].conclusion).toBe(expected.unjoinedBound![extreme].conclusion);
    expectMetric(actual.unjoinedBound![extreme].result, expected.unjoinedBound![extreme].result);
  }
  expect(actual.diagnostics.visitorsExcludedMixedGroup).toBe(expected.diagnostics.visitorsExcludedMixedGroup);
  expect(actual.diagnostics.visitorsWindowStillOpen).toBe(expected.diagnostics.visitorsWindowStillOpen);
  expect(actual.diagnostics.ordersAnotherCurrency).toBe(expected.diagnostics.ordersAnotherCurrency);
  expect(actual.diagnostics.ordersGroupMismatch).toBe(expected.diagnostics.ordersGroupMismatch);
  expect(actual.diagnostics.joinedOrdersByArm).toEqual(expected.diagnostics.joinedOrdersByArm);
  expect(actual.diagnostics.unjoinedOrdersInRange).toBe(expected.diagnostics.unjoinedOrdersInRange);
  expect(actual.diagnostics.unjoinedOrdersOutOfRange).toBe(expected.diagnostics.unjoinedOrdersOutOfRange);
  for (const arm of ['control', 'kit'] as const) {
    expect(actual.diagnostics.joinRateByArm[arm].visitors).toBe(expected.diagnostics.joinRateByArm[arm].visitors);
    expect(actual.diagnostics.joinRateByArm[arm].visitorsWithCartLink).toBe(expected.diagnostics.joinRateByArm[arm].visitorsWithCartLink);
    expectClose(actual.diagnostics.joinRateByArm[arm].rate, expected.diagnostics.joinRateByArm[arm].rate);
  }
}

it('loads allowed client outcomes while retaining null legacy provenance for a fixed-horizon read', async () => {
  const scratch = await createScratchMeasurementDatabase();
  try {
    await scratch.sql`
      insert into public.clients (id, name)
      values ('client-a', 'Client A'), ('client-b', 'Client B')
    `;
    const exposure = async (
      clientId: string,
      visitorHash: string | null,
      group: 'kit' | 'control',
      traffic: 'shopper' | 'synthetic',
      program: 'on' | 'off' | 'unknown',
      at: string,
    ) => scratch.sql`
      insert into measurement.exposures (
        client_id, session_id, request_id, visitor_hash, "group", page_type, url_class, segment,
        traffic, pointer, response_ms, cache_status, outcome, zone_tests, cache_key_hash, content_hash, at, expires_at
      ) values (
        ${clientId}, 'session', ${crypto.randomUUID()}, ${visitorHash}, ${group}, 'product-detail', 'product', 'all',
        ${traffic}, ${scratch.sql.json(program === 'unknown' ? { program: 'off', snapshotId: '' } : { program, snapshotId: 'snapshot' })}, 10, 'hit', 'ok', ${scratch.sql.json([])}, 'cache', 'content', ${at}, '2027-01-01T00:00:00.000Z'
      )
    `;
    await exposure('client-a', 'control-visitor', 'control', 'shopper', 'on', '2026-01-01T00:00:00.000Z');
    await exposure('client-a', 'kit-visitor', 'kit', 'shopper', 'on', '2026-01-01T00:00:00.000Z');
    await exposure('client-a', 'mixed-visitor', 'control', 'shopper', 'on', '2026-01-01T00:00:00.000Z');
    await exposure('client-a', 'mixed-visitor', 'kit', 'shopper', 'on', '2026-01-02T00:00:00.000Z');
    await exposure('client-a', 'synthetic-visitor', 'kit', 'synthetic', 'on', '2026-01-01T00:00:00.000Z');
    await exposure('client-a', 'program-off-visitor', 'kit', 'shopper', 'off', '2026-01-01T00:00:00.000Z');
    // A cold instance has no pointer yet: it records program 'off' with an empty snapshot ID, meaning unknown.
    await exposure('client-a', 'cold-instance-visitor', 'control', 'shopper', 'unknown', '2026-01-01T00:00:00.000Z');
    await exposure('client-a', null, 'kit', 'shopper', 'on', '2026-01-01T00:00:00.000Z');
    await exposure('client-b', 'other-client-visitor', 'kit', 'shopper', 'on', '2026-01-01T00:00:00.000Z');

    await scratch.sql`
      insert into measurement.cart_links (
        client_id, join_token, cart_key, visitor_hash, "group", traffic, at, delete_after, expires_at
      ) values
        ('client-a', 'control-cart-1', null, 'control-visitor', 'control', 'shopper', '2026-01-01T01:00:00.000Z', '2026-02-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'),
        ('client-a', 'control-cart-2', null, 'control-visitor', 'control', 'shopper', '2026-01-01T02:00:00.000Z', '2026-02-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'),
        ('client-a', 'kit-cart', null, 'kit-visitor', 'kit', 'shopper', '2026-01-01T01:00:00.000Z', '2026-02-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'),
        ('client-a', 'synthetic-cart', null, 'kit-visitor', 'kit', 'synthetic', '2026-01-01T02:00:00.000Z', '2026-02-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'),
        ('client-b', 'other-client-cart', null, 'other-client-visitor', 'kit', 'shopper', '2026-01-01T01:00:00.000Z', '2026-02-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')
    `;

    await scratch.sql`
      insert into measurement.outcomes (
        client_id, order_ref, joined_by, "group", visitor_hash, traffic, placed_at, value, currency, status, matures_at, source, expires_at
      ) values
        ('client-a', 'matured-control', 'token', 'control', 'control-visitor', 'shopper', '2026-01-01T12:00:00.000Z', 100, 'USD', 'matured', '2026-01-02T00:00:00.000Z', 'webhook', '2027-01-01T00:00:00.000Z'),
        ('client-a', 'pending-kit', 'token', 'kit', 'kit-visitor', 'shopper', '2026-01-01T12:00:00.000Z', 200, 'USD', 'pending', '2026-01-02T00:00:00.000Z', 'webhook', '2027-01-01T00:00:00.000Z'),
        ('client-a', 'cancelled-kit', 'token', 'kit', 'kit-visitor', 'shopper', '2026-01-01T13:00:00.000Z', 300, 'USD', 'cancelled', '2026-01-02T00:00:00.000Z', 'webhook', '2027-01-01T00:00:00.000Z'),
        ('client-a', 'refunded-unjoined', null, null, null, null, '2026-01-01T14:00:00.000Z', 400, 'USD', 'refunded', '2026-01-02T00:00:00.000Z', 'webhook', '2027-01-01T00:00:00.000Z'),
        ('client-a', 'synthetic-outcome', 'token', 'kit', 'kit-visitor', 'synthetic', '2026-01-01T15:00:00.000Z', 500, 'USD', 'matured', '2026-01-02T00:00:00.000Z', 'webhook', '2027-01-01T00:00:00.000Z'),
        ('client-a', 'simulated-outcome', 'token', 'kit', 'kit-visitor', 'simulated', '2026-01-01T16:00:00.000Z', 600, 'USD', 'matured', '2026-01-02T00:00:00.000Z', 'webhook', '2027-01-01T00:00:00.000Z'),
        ('client-b', 'other-client-outcome', null, null, null, 'shopper', '2026-01-01T15:00:00.000Z', 500, 'USD', 'matured', '2026-01-02T00:00:00.000Z', 'webhook', '2027-01-01T00:00:00.000Z')
    `;

    const rows = await loadReadRows(scratch.sql, 'client-a', 'client', '2026-01-03T00:00:00.000Z');

    expect(rows).toEqual({
      trafficCounted: ['shopper'],
      exposures: [],
      landings: [],
      reclassifications: [],
      multiDeviceVisitorHashes: [],
      visitors: [
        { unitKey: 'cold-instance-visitor', unit: 'visitor', visitorHashes: ['cold-instance-visitor'], group: 'control', groupsSeen: 1, entryAt: '2026-01-01T00:00:00.000Z', cartLinks: 0 },
        { unitKey: 'control-visitor', unit: 'visitor', visitorHashes: ['control-visitor'], group: 'control', groupsSeen: 1, entryAt: '2026-01-01T00:00:00.000Z', cartLinks: 2 },
        { unitKey: 'kit-visitor', unit: 'visitor', visitorHashes: ['kit-visitor'], group: 'kit', groupsSeen: 1, entryAt: '2026-01-01T00:00:00.000Z', cartLinks: 1 },
        { unitKey: 'mixed-visitor', unit: 'visitor', visitorHashes: ['mixed-visitor'], group: 'control', groupsSeen: 2, entryAt: '2026-01-01T00:00:00.000Z', cartLinks: 0 },
      ],
      orders: [
        { unitKey: 'control-visitor', group: 'control', placedAt: '2026-01-01T12:00:00.000Z', value: 100, currency: 'USD', status: 'matured', maturesAt: '2026-01-02T00:00:00.000Z' },
        { unitKey: 'kit-visitor', group: 'kit', placedAt: '2026-01-01T12:00:00.000Z', value: 200, currency: 'USD', status: 'pending', maturesAt: '2026-01-02T00:00:00.000Z' },
        { unitKey: 'kit-visitor', group: 'kit', placedAt: '2026-01-01T13:00:00.000Z', value: 300, currency: 'USD', status: 'cancelled', maturesAt: '2026-01-02T00:00:00.000Z' },
        { unitKey: null, group: null, placedAt: '2026-01-01T14:00:00.000Z', value: 400, currency: 'USD', status: 'refunded', maturesAt: '2026-01-02T00:00:00.000Z' },
      ],
    });

    const report = computeRead({
      ...rows,
      asOf: '2026-02-01T00:00:00.000Z',
      config: { holdoutShare: 0.5, conversionWindowDays: 1, refundWindowDays: 0, horizon: '2026-01-03' },
      currency: 'USD',
      plannedReports: 1,
    });
    expect(report.arms).toMatchObject({ control: { n: 2, converters: 1 }, kit: { n: 1, converters: 1 } });
  } finally {
    await scratch.close();
  }
});

it('counts simulated rows only when the read is for a reference store', async () => {
  const scratch = await createScratchMeasurementDatabase();
  try {
    await scratch.sql`insert into public.clients (id, name, kind) values ('reference-a', 'Reference A', 'reference')`;
    await scratch.sql`
      insert into measurement.exposures (
        client_id, session_id, request_id, visitor_hash, "group", page_type, url_class, segment,
        traffic, pointer, response_ms, cache_status, outcome, zone_tests, cache_key_hash, content_hash, at, expires_at
      ) values (
        'reference-a', 'simulated-session', 'simulated-request', 'simulated-visitor', 'kit', 'home', 'home', 'default',
        'simulated', ${scratch.sql.json({ program: 'on', snapshotId: 'reference-pointer' })}, 1, 'hit', 'ok', ${scratch.sql.json([])},
        'cache', 'content', '2026-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'
      )
    `;
    await scratch.sql`
      insert into measurement.outcomes (
        client_id, order_ref, joined_by, "group", visitor_hash, traffic, placed_at, value, currency, status, matures_at, source, expires_at
      ) values
        ('reference-a', 'simulated-outcome', 'token', 'kit', 'simulated-visitor', 'simulated', '2026-01-01T01:00:00.000Z', 100, 'USD', 'matured', '2026-01-02T00:00:00.000Z', 'webhook', '2027-01-01T00:00:00.000Z'),
        ('reference-a', 'synthetic-outcome', 'token', 'kit', 'simulated-visitor', 'synthetic', '2026-01-01T02:00:00.000Z', 200, 'USD', 'matured', '2026-01-02T00:00:00.000Z', 'webhook', '2027-01-01T00:00:00.000Z')
    `;

    const referenceRows = await loadReadRows(scratch.sql, 'reference-a', 'reference', '2026-01-03T00:00:00.000Z');
    const clientRows = await loadReadRows(scratch.sql, 'reference-a', 'client', '2026-01-03T00:00:00.000Z');

    expect(referenceRows.trafficCounted).toEqual(['shopper', 'simulated']);
    expect(referenceRows.visitors.map(({ unitKey }) => unitKey)).toEqual(['simulated-visitor']);
    expect(referenceRows.orders.map(({ value }) => value)).toEqual([100]);
    expect(clientRows.trafficCounted).toEqual(['shopper']);
    expect(clientRows.visitors).toEqual([]);
    expect(clientRows.orders).toEqual([]);
  } finally {
    await scratch.close();
  }
});

it('loads location assignment units once with every browser, cart link, and outcome attached', async () => {
  const scratch = await createScratchMeasurementDatabase();
  try {
    await scratch.sql`insert into public.clients (id, name) values ('client-units', 'Client Units')`;
    await scratch.sql`
      insert into measurement.exposures (
        client_id, session_id, request_id, visitor_hash, assignment_unit, unit_hash, "group", page_type, url_class, segment,
        traffic, pointer, response_ms, cache_status, outcome, zone_tests, cache_key_hash, content_hash, at, expires_at
      ) values
        ('client-units', 'location-session-a', 'location-request-a', 'location-browser-a', 'location', 'location-unit', 'control', 'product-detail', 'product', 'all',
          'shopper', ${scratch.sql.json({ program: 'on', snapshotId: 'snapshot' })}, 10, 'hit', 'ok', ${scratch.sql.json([])}, 'cache', 'content', '2026-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'),
        ('client-units', 'location-session-b', 'location-request-b', 'location-browser-b', 'location', 'location-unit', 'control', 'product-detail', 'product', 'all',
          'shopper', ${scratch.sql.json({ program: 'on', snapshotId: 'snapshot' })}, 10, 'hit', 'ok', ${scratch.sql.json([])}, 'cache', 'content', '2026-01-01T01:00:00.000Z', '2027-01-01T00:00:00.000Z'),
        ('client-units', 'visitor-session', 'visitor-request', 'plain-visitor', 'visitor', null, 'kit', 'product-detail', 'product', 'all',
          'shopper', ${scratch.sql.json({ program: 'on', snapshotId: 'snapshot' })}, 10, 'hit', 'ok', ${scratch.sql.json([])}, 'cache', 'content', '2026-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')
    `;
    await scratch.sql`
      insert into measurement.cart_links (
        client_id, join_token, cart_key, visitor_hash, assignment_unit, unit_hash, "group", traffic, at, delete_after, expires_at
      ) values (
        'client-units', 'location-cart', null, 'location-browser-a', 'location', 'location-unit', 'control', 'shopper',
        '2026-01-01T02:00:00.000Z', '2026-02-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'
      )
    `;
    await scratch.sql`
      insert into measurement.outcomes (
        client_id, order_ref, joined_by, "group", visitor_hash, assignment_unit, unit_hash, placed_at, value, currency, status, matures_at, source, expires_at
      ) values (
        'client-units', 'location-order', 'token', 'control', 'location-browser-b', 'location', 'location-unit',
        '2026-01-01T03:00:00.000Z', 100, 'USD', 'matured', '2026-01-02T00:00:00.000Z', 'webhook', '2027-01-01T00:00:00.000Z'
      )
    `;

    const rows = await loadReadRows(scratch.sql, 'client-units', 'client', '2026-01-03T00:00:00.000Z');

    expect(rows.visitors).toEqual([
      { unitKey: 'location-unit', unit: 'location', visitorHashes: ['location-browser-a', 'location-browser-b'], group: 'control', groupsSeen: 1, entryAt: '2026-01-01T00:00:00.000Z', cartLinks: 1 },
      { unitKey: 'plain-visitor', unit: 'visitor', visitorHashes: ['plain-visitor'], group: 'kit', groupsSeen: 1, entryAt: '2026-01-01T00:00:00.000Z', cartLinks: 0 },
    ]);
    expect(rows.orders).toEqual([
      { unitKey: 'location-unit', group: 'control', placedAt: '2026-01-01T03:00:00.000Z', value: 100, currency: 'USD', status: 'matured', maturesAt: '2026-01-02T00:00:00.000Z' },
    ]);
  } finally {
    await scratch.close();
  }
});

it('matches the independently aggregated generated traffic oracle', async () => {
  const scratch = await createScratchMeasurementDatabase();
  try {
    const clientId = readE2eFixture.rows.exposures[0]!.clientId;
    await scratch.sql`insert into public.clients (id, name) values (${clientId}, 'Read E2E Client')`;
    for (const row of readE2eFixture.rows.exposures) {
      await scratch.sql`
        insert into measurement.exposures (
          client_id, session_id, request_id, visitor_hash, "group", page_type, url_class, segment,
          traffic, pointer, response_ms, cache_status, outcome, zone_tests, cache_key_hash, content_hash, at, expires_at
        ) values (
          ${row.clientId}, ${`session-${row.visitorHash}-${row.group}`}, ${crypto.randomUUID()}, ${row.visitorHash}, ${row.group},
          'product-detail', 'product', 'all', ${row.traffic}, ${scratch.sql.json({ program: row.program, snapshotId: row.snapshotId })},
          10, 'hit', 'ok', ${scratch.sql.json([])}, 'cache', 'content', ${row.at}, ${row.expiresAt}
        )
      `;
    }
    for (const row of readE2eFixture.rows.cartLinks) {
      await scratch.sql`
        insert into measurement.cart_links (
          client_id, join_token, cart_key, visitor_hash, "group", traffic, at, delete_after, expires_at
        ) values (
          ${row.clientId}, ${row.joinToken}, ${row.cartKey}, ${row.visitorHash}, ${row.group}, ${row.traffic},
          ${row.at}, ${row.deleteAfter}, ${row.expiresAt}
        )
      `;
    }
    for (const row of readE2eFixture.rows.outcomes) {
      await scratch.sql`
        insert into measurement.outcomes (
          client_id, order_ref, joined_by, "group", visitor_hash, placed_at, value, currency, status, matures_at, source, expires_at
        ) values (
          ${row.clientId}, ${row.orderRef}, ${row.joinedBy}, ${row.group}, ${row.visitorHash}, ${row.placedAt},
          ${row.value}, ${row.currency}, ${row.status}, ${row.maturesAt}, ${row.source}, ${row.expiresAt}
        )
      `;
    }

    const rows = await loadReadRows(scratch.sql, clientId, 'client', '2026-12-31T00:00:00.000Z');
    const report = computeRead({ ...rows, ...readE2eFixture.settings });

    expectOracleReport(report, readE2eFixture.oracle);
  } finally {
    await scratch.close();
  }
});
