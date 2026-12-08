import { disposableDatabaseUrl } from './disposable-database.js';
import { readFile } from 'node:fs/promises';

import postgres from 'postgres';
import { expect, it, vi } from 'vitest';

import { hashCartKey, hashOrderRef } from '../../src/adapter/assignment.js';
import type { BrandConfig } from '../../src/contracts/brand-config.js';
import type { CommerceConnector, OrderFacts } from '../../src/contracts/commerce-connector.js';
import {
  consumeMeasurementBatch,
  type MeasurementMessage,
} from '../../src/edge/event-consumer.js';
import { queuedEvent, queuedOrderEvent } from '../../src/edge/events.js';
import { createPostgresMeasurementDatabase } from '../../src/edge/measurement-database.js';
import { clonedMeasurementEvents } from '../fixtures/measurement-events.js';
import { consoleMigrationPaths } from './console-migrations.js';

const ROOT_URL = disposableDatabaseUrl();
const MIGRATIONS = await consoleMigrationPaths();

async function postgresIsReachable(): Promise<boolean> {
  const sql = postgres(ROOT_URL, { max: 1, connect_timeout: 1 });
  try {
    await sql`select 1`;
    return true;
  } catch {
    return false;
  } finally {
    await sql.end({ timeout: 1 });
  }
}

const reachable = await postgresIsReachable();
if (!reachable) {
  console.warn(`NOTICE: measurement Postgres integration skipped; explicit disposable database is unreachable`);
}

function databaseUrl(database: string, username?: string, password?: string): string {
  const url = new URL(ROOT_URL);
  url.pathname = `/${database}`;
  if (username !== undefined) url.username = username;
  if (password !== undefined) url.password = password;
  return url.toString();
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function message(body: unknown) {
  return {
    body,
    ack: vi.fn(),
    retry: vi.fn(),
  } satisfies MeasurementMessage;
}

(reachable ? it : it.skip)('writes all six event kinds through aisles_ingest and enforces client RLS', async () => {
  const scratchDatabase = `aisles_measurement_${crypto.randomUUID().replaceAll('-', '')}`;
  const ingestPassword = `scratch-${crypto.randomUUID()}`;
  const root = postgres(ROOT_URL, { max: 1 });
  let scratch: ReturnType<typeof postgres> | undefined;
  let measurement: ReturnType<typeof createPostgresMeasurementDatabase> | undefined;

  try {
    await root.unsafe(`create database ${quoteIdentifier(scratchDatabase)} template template0`);
    scratch = postgres(databaseUrl(scratchDatabase), { max: 1 });
    await scratch.unsafe(`
      create schema auth;
      create table auth.users (id uuid primary key);
      create table auth.sessions (id uuid primary key, user_id uuid not null references auth.users, not_after timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    `);

    for (const migrationPath of MIGRATIONS) {
      const migration = await readFile(migrationPath, 'utf8');
      await scratch.unsafe(migration.replace(/^create extension if not exists pg_cron;[\s\S]*$/m, ''));
    }
    await scratch.unsafe(`alter role aisles_ingest password ${quoteLiteral(ingestPassword)}`);
    await scratch`insert into public.clients (id, name) values ('client-a', 'Client A'), ('client-b', 'Client B')`;

    measurement = createPostgresMeasurementDatabase(databaseUrl(scratchDatabase, 'aisles_ingest', ingestPassword));
    const firstEvents = clonedMeasurementEvents();
    const firstCartLink = firstEvents.find((envelope) => envelope.kind === 'cart_link')!;
    firstCartLink.event.assignmentUnit = 'location';
    firstCartLink.event.unitHash = 'first-location-hash';
    const firstDelivery = firstEvents.map((envelope) => message(queuedEvent('client-a', envelope)));
    await consumeMeasurementBatch(firstDelivery, measurement, vi.fn());

    expect(firstDelivery.every(({ ack }) => ack.mock.calls.length === 1)).toBe(true);
    expect(firstDelivery.every(({ retry }) => retry.mock.calls.length === 0)).toBe(true);
    for (const table of ['session_records', 'exposures', 'render_reports', 'reclassifications', 'cart_links', 'outcomes']) {
      const rows = await scratch.unsafe<{ count: number }[]>(
        `select count(*)::integer as count from measurement.${quoteIdentifier(table)}`,
      );
      expect(rows[0]?.count, table).toBe(1);
    }
    const firstCartLinkUnit = await scratch<{ assignment_unit: string; unit_hash: string }[]>`
      select assignment_unit, unit_hash from measurement.cart_links where join_token = ${firstCartLink.event.joinToken}
    `;
    expect(firstCartLinkUnit).toEqual([{ assignment_unit: 'location', unit_hash: 'first-location-hash' }]);
    const jsonColumns = await scratch<{
      landing: string;
      landingState: string;
      pointer: string;
      zoneTests: string;
      zones: string;
      probabilities: string;
      traffic: string;
      inputTokens: number | null;
      outputTokens: number | null;
      visitorHash: string;
      group: string;
    }[]>`
      select
        (select jsonb_typeof(landing) from measurement.session_records) as landing,
        (select landing->>'state' from measurement.session_records) as "landingState",
        (select jsonb_typeof(pointer) from measurement.exposures) as pointer,
        (select jsonb_typeof(zone_tests) from measurement.exposures) as "zoneTests",
        (select jsonb_typeof(zones) from measurement.render_reports) as zones,
        (select jsonb_typeof(probabilities) from measurement.reclassifications) as probabilities,
        (select traffic from measurement.reclassifications) as traffic,
        (select input_tokens from measurement.reclassifications) as "inputTokens",
        (select output_tokens from measurement.reclassifications) as "outputTokens",
        (select visitor_hash from measurement.exposures) as "visitorHash",
        (select "group" from measurement.exposures) as "group"
    `;
    expect(jsonColumns).toEqual([{
      landing: 'object',
      landingState: 'deciding',
      pointer: 'object',
      zoneTests: 'array',
      zones: 'object',
      probabilities: 'object',
      traffic: 'shopper',
      inputTokens: 21,
      outputTokens: 13,
      visitorHash: 'visitor-hash-1',
      group: 'kit',
    }]);

    const redelivery = clonedMeasurementEvents().map((envelope) => message(queuedEvent('client-a', envelope)));
    await consumeMeasurementBatch(redelivery, measurement, vi.fn());
    expect(redelivery.every(({ ack }) => ack.mock.calls.length === 1)).toBe(true);
    for (const table of ['session_records', 'exposures', 'render_reports', 'reclassifications', 'cart_links', 'outcomes']) {
      const rows = await scratch.unsafe<{ count: number }[]>(
        `select count(*)::integer as count from measurement.${quoteIdentifier(table)}`,
      );
      expect(rows[0]?.count, table).toBe(1);
    }

    const crossClientEnvelope = structuredClone(clonedMeasurementEvents()[0]!);
    crossClientEnvelope.event.clientId = 'client-b';
    const crossClient = message(queuedEvent('client-a', crossClientEnvelope));
    await consumeMeasurementBatch([crossClient], measurement, vi.fn());

    expect(crossClient.retry).toHaveBeenCalledOnce();
    expect(crossClient.ack).not.toHaveBeenCalled();
    const crossClientRows = await scratch<{ count: number }[]>`
      select count(*)::integer as count
      from measurement.session_records
      where client_id = 'client-b'
    `;
    expect(crossClientRows[0]?.count).toBe(0);

    const assignmentSalt = new Uint8Array(32).fill(2);
    const placedAt = '2026-09-29T16:00:00.000Z';
    const link = message(queuedEvent('client-a', {
      kind: 'cart_link',
      event: {
        clientId: 'client-a',
        joinToken: 'order-join-token',
        cartKey: await hashCartKey(assignmentSalt, 'cart-token-1'),
        visitorHash: 'joined-visitor',
        assignmentUnit: 'location',
        unitHash: 'joined-location',
        group: 'kit',
        traffic: 'shopper',
        at: placedAt,
        deleteAfter: '2026-10-29T16:00:00.000Z',
        expiresAt: '2026-11-29T16:00:00.000Z',
      },
    }));
    await consumeMeasurementBatch([link], measurement, vi.fn());
    expect(link.ack).toHaveBeenCalledOnce();

    let facts: OrderFacts = {
      ref: 'gid://shopify/Order/42', placedAt, value: 1_299, currency: 'USD', status: 'placed',
      cartKey: 'cart-token-1', joinToken: 'order-join-token', channel: 'storefront',
    };
    const connector = {
      platform: 'shopify', version: 'synthetic',
      async *catalogSnapshot() {},
      verifyWebhook: async () => null,
      catalogChange: () => null,
      cart: async () => ({ key: 'not-used', joinToken: null }),
      attachJoinToken: async () => undefined,
      order: async () => facts,
      async *ordersSince() {},
    } satisfies CommerceConnector;
    const orderDependencies = {
      shopifyConnector: () => connector,
      assignmentSalt: () => assignmentSalt,
      activeConfig: async () => ({
        measurement: { conversionWindowDays: 7, refundWindowDays: 30, horizon: '2026-12-31' },
      } as BrandConfig),
    };
    const firstOrder = message(queuedOrderEvent('client-a', {
      orderRef: facts.ref, topic: 'orders/create', dedupeKey: 'order-delivery-1',
    }));
    await consumeMeasurementBatch([firstOrder], measurement, vi.fn(), orderDependencies);
    expect(firstOrder.ack).toHaveBeenCalledOnce();
    const outcomeRef = await hashOrderRef(assignmentSalt, facts.ref);
    const joinedOutcome = await scratch<{ joined_by: string; group: string; visitor_hash: string; assignment_unit: string; unit_hash: string; status: string }[]>`
      select joined_by, "group", visitor_hash, assignment_unit, unit_hash, status
      from measurement.outcomes
      where client_id = 'client-a' and order_ref = ${outcomeRef} and placed_at = ${placedAt}
    `;
    expect(joinedOutcome).toEqual([{ joined_by: 'token', group: 'kit', visitor_hash: 'joined-visitor', assignment_unit: 'location', unit_hash: 'joined-location', status: 'pending' }]);

    facts = { ...facts, status: 'cancelled' };
    const laterOrder = message(queuedOrderEvent('client-a', {
      orderRef: facts.ref, topic: 'orders/updated', dedupeKey: 'order-delivery-2',
    }));
    await consumeMeasurementBatch([laterOrder], measurement, vi.fn(), orderDependencies);
    expect(laterOrder.ack).toHaveBeenCalledOnce();
    const cancelled = await scratch<{ status: string; source: string }[]>`
      select status, source from measurement.outcomes
      where client_id = 'client-a' and order_ref = ${outcomeRef} and placed_at = ${placedAt}
    `;
    expect(cancelled).toEqual([{ status: 'cancelled', source: 'webhook' }]);

    const unchangedReconcile = message(queuedOrderEvent('client-a', {
      orderRef: facts.ref, topic: 'reconcile', dedupeKey: 'reconcile:2026-09-29:order-42',
    }));
    await consumeMeasurementBatch([unchangedReconcile], measurement, vi.fn(), orderDependencies);
    const unchanged = await scratch<{ status: string; source: string }[]>`
      select status, source from measurement.outcomes
      where client_id = 'client-a' and order_ref = ${outcomeRef} and placed_at = ${placedAt}
    `;
    expect(unchanged).toEqual([{ status: 'cancelled', source: 'webhook' }]);

    facts = { ...facts, status: 'refunded' };
    const refundReconcile = message(queuedOrderEvent('client-a', {
      orderRef: facts.ref, topic: 'reconcile', dedupeKey: 'reconcile:2026-09-30:order-42',
    }));
    await consumeMeasurementBatch([refundReconcile], measurement, vi.fn(), orderDependencies);
    const refunded = await scratch<{ status: string; source: string }[]>`
      select status, source from measurement.outcomes
      where client_id = 'client-a' and order_ref = ${outcomeRef} and placed_at = ${placedAt}
    `;
    expect(refunded).toEqual([{ status: 'refunded', source: 'reconcile' }]);

    await scratch`
      update measurement.outcomes set status = 'matured', source = 'webhook', value = 1299
      where client_id = 'client-a' and order_ref = ${outcomeRef} and placed_at = ${placedAt}
    `;
    facts = { ...facts, status: 'placed', value: 1_299 };
    const maturePlaced = message(queuedOrderEvent('client-a', {
      orderRef: facts.ref, topic: 'orders/updated', dedupeKey: 'order-delivery-matured-placed',
    }));
    await consumeMeasurementBatch([maturePlaced], measurement, vi.fn(), orderDependencies);
    facts = { ...facts, status: 'refunded', value: 999 };
    const matureRefund = message(queuedOrderEvent('client-a', {
      orderRef: facts.ref, topic: 'reconcile', dedupeKey: 'reconcile:2026-10-01:order-42',
    }));
    await consumeMeasurementBatch([matureRefund], measurement, vi.fn(), orderDependencies);
    const matured = await scratch<{ status: string; source: string; value: string }[]>`
      select status, source, value from measurement.outcomes
      where client_id = 'client-a' and order_ref = ${outcomeRef} and placed_at = ${placedAt}
    `;
    expect(matured).toEqual([{ status: 'matured', source: 'webhook', value: '1299' }]);

    const visitorLink = message(queuedEvent('client-a', {
      kind: 'cart_link',
      event: {
        clientId: 'client-a', joinToken: 'visitor-join-token', cartKey: null, visitorHash: 'visitor-unit', assignmentUnit: 'visitor', group: 'control', traffic: 'shopper',
        at: placedAt, deleteAfter: '2026-10-29T16:00:00.000Z', expiresAt: '2026-11-29T16:00:00.000Z',
      },
    }));
    await consumeMeasurementBatch([visitorLink], measurement, vi.fn());
    facts = { ...facts, ref: 'gid://shopify/Order/visitor', joinToken: 'visitor-join-token', cartKey: null, status: 'placed' };
    const visitorOrder = message(queuedOrderEvent('client-a', {
      orderRef: facts.ref, topic: 'orders/create', dedupeKey: 'visitor-order-delivery',
    }));
    await consumeMeasurementBatch([visitorOrder], measurement, vi.fn(), orderDependencies);
    const visitorOutcome = await scratch<{ assignment_unit: string; unit_hash: string | null }[]>`
      select assignment_unit, unit_hash
      from measurement.outcomes
      where client_id = 'client-a' and order_ref = ${await hashOrderRef(assignmentSalt, facts.ref)} and placed_at = ${placedAt}
    `;
    expect(visitorOutcome).toEqual([{ assignment_unit: 'visitor', unit_hash: null }]);

    const foreignLink = message(queuedEvent('client-b', {
      kind: 'cart_link',
      event: {
        clientId: 'client-b', joinToken: 'foreign-join-token', cartKey: null, visitorHash: 'foreign-visitor', group: 'control', traffic: 'shopper',
        at: placedAt, deleteAfter: '2026-10-29T16:00:00.000Z', expiresAt: '2026-11-29T16:00:00.000Z',
      },
    }));
    await consumeMeasurementBatch([foreignLink], measurement, vi.fn());
    facts = { ...facts, ref: 'gid://shopify/Order/43', joinToken: 'foreign-join-token', cartKey: null, status: 'placed' };
    const foreignOrder = message(queuedOrderEvent('client-a', {
      orderRef: facts.ref, topic: 'orders/create', dedupeKey: 'order-delivery-3',
    }));
    await consumeMeasurementBatch([foreignOrder], measurement, vi.fn(), orderDependencies);
    const unjoined = await scratch<{ joined_by: string | null; group: string | null; visitor_hash: string | null; assignment_unit: string | null; unit_hash: string | null }[]>`
      select joined_by, "group", visitor_hash, assignment_unit, unit_hash
      from measurement.outcomes
      where client_id = 'client-a' and order_ref = ${await hashOrderRef(assignmentSalt, facts.ref)} and placed_at = ${placedAt}
    `;
    expect(unjoined).toEqual([{ joined_by: null, group: null, visitor_hash: null, assignment_unit: null, unit_hash: null }]);

    const warehouseFacts: OrderFacts = {
      ref: 'warehouse-order-42', placedAt, value: 3_600, currency: 'USD', status: 'placed',
      cartKey: 'cart-token-1', joinToken: 'order-join-token', channel: 'storefront',
    };
    const warehouseFirst = message(queuedOrderEvent('client-a', {
      orderRef: warehouseFacts.ref, topic: 'warehouse', dedupeKey: 'warehouse:warehouse-order-42:2026-09-30T11:00:00.000Z',
      facts: warehouseFacts, updatedAt: '2026-09-30T11:00:00.000Z',
    }));
    await consumeMeasurementBatch([warehouseFirst], measurement, vi.fn(), orderDependencies);
    const warehouseRef = await hashOrderRef(assignmentSalt, warehouseFacts.ref);
    const warehouseInserted = await scratch<{ status: string; value: string; source: string; source_updated_at: string }[]>`
      select status, value, source, source_updated_at::text from measurement.outcomes
      where client_id = 'client-a' and order_ref = ${warehouseRef} and placed_at = ${placedAt}
    `;
    expect(warehouseInserted).toEqual([{ status: 'pending', value: '3600', source: 'warehouse', source_updated_at: '2026-09-30 11:00:00+00' }]);

    const olderWarehouse = message(queuedOrderEvent('client-a', {
      orderRef: warehouseFacts.ref, topic: 'warehouse', dedupeKey: 'warehouse:warehouse-order-42:2026-09-30T10:00:00.000Z',
      facts: { ...warehouseFacts, status: 'refunded', value: 1 }, updatedAt: '2026-09-30T10:00:00.000Z',
    }));
    await consumeMeasurementBatch([olderWarehouse], measurement, vi.fn(), orderDependencies);
    const newerWarehouse = message(queuedOrderEvent('client-a', {
      orderRef: warehouseFacts.ref, topic: 'warehouse', dedupeKey: 'warehouse:warehouse-order-42:2026-09-30T12:00:00.000Z',
      facts: { ...warehouseFacts, status: 'refunded', value: 1_200 }, updatedAt: '2026-09-30T12:00:00.000Z',
    }));
    await consumeMeasurementBatch([newerWarehouse], measurement, vi.fn(), orderDependencies);
    await scratch`
      update measurement.outcomes set status = 'matured'
      where client_id = 'client-a' and order_ref = ${warehouseRef} and placed_at = ${placedAt}
    `;
    const matureWarehouse = message(queuedOrderEvent('client-a', {
      orderRef: warehouseFacts.ref, topic: 'warehouse', dedupeKey: 'warehouse:warehouse-order-42:2026-09-30T13:00:00.000Z',
      facts: { ...warehouseFacts, status: 'cancelled', value: 0 }, updatedAt: '2026-09-30T13:00:00.000Z',
    }));
    await consumeMeasurementBatch([matureWarehouse], measurement, vi.fn(), orderDependencies);
    const warehouseFinal = await scratch<{ status: string; value: string; source: string; source_updated_at: string }[]>`
      select status, value, source, source_updated_at::text from measurement.outcomes
      where client_id = 'client-a' and order_ref = ${warehouseRef} and placed_at = ${placedAt}
    `;
    expect(warehouseFinal).toEqual([{ status: 'matured', value: '1200', source: 'warehouse', source_updated_at: '2026-09-30 12:00:00+00' }]);
  } finally {
    await measurement?.close?.();
    await scratch?.end({ timeout: 2 });
    await root`
      select pg_terminate_backend(pid)
      from pg_stat_activity
      where datname = ${scratchDatabase} and pid <> pg_backend_pid()
    `;
    await root.unsafe(`drop database if exists ${quoteIdentifier(scratchDatabase)}`);
    await root.end({ timeout: 2 });
  }
}, 30_000);
