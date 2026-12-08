import { disposableDatabaseUrl } from './disposable-database.js';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import postgres from 'postgres';

import { computeCost } from '../../src/analysis/cost.js';
import { computeDelivery } from '../../src/analysis/delivery.js';
import { computeRead } from '../../src/analysis/read.js';
import { loadBoundedReadRows, loadReadRows, readJoinProof } from '../../src/analysis/read-source.js';
import { computeTrust } from '../../src/analysis/trust.js';
import { expect, it } from 'vitest';

import { kibbleBrandConfig } from '../../fixtures/reference/kibble/brand-config.js';
import { consoleMigrationPaths } from './console-migrations.js';

const ROOT_URL = disposableDatabaseUrl();
const MIGRATIONS = await consoleMigrationPaths();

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

async function applyMigrations(sql: ReturnType<typeof postgres>): Promise<void> {
  for (const migrationPath of MIGRATIONS) {
    const migration = await readFile(migrationPath, 'utf8');
    await sql.unsafe(migration.replace(/^create extension if not exists pg_cron;[\s\S]*$/m, ''));
  }
}

async function runStoredRead(argv: readonly string[], environment: NodeJS.ProcessEnv) {
  const { runRead } = await import(new URL('../../scripts/read.mts', import.meta.url).href);
  return runRead(argv, environment);
}

it('reads bounded diagnostic inputs through the restricted Worker configuration and refuses legacy writes', async () => {
  const database = `aisles_read_store_${crypto.randomUUID().replaceAll('-', '')}`;
  const password = `scratch-${crypto.randomUUID()}`;
  const directory = await mkdtemp(join(tmpdir(), 'aisles-read-store-'));
  const configPath = join(directory, 'brand.json');
  const root = postgres(ROOT_URL, { max: 1 });
  let scratch: ReturnType<typeof postgres> | undefined;

  try {
    await root.unsafe(`create database ${quoteIdentifier(database)} template template0`);
    scratch = postgres(databaseUrl(database), { max: 1 });
    await scratch.unsafe(`
      create schema auth;
      create table auth.users (id uuid primary key);
      create table auth.sessions (id uuid primary key, user_id uuid not null references auth.users, not_after timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    `);
    await applyMigrations(scratch);
    await scratch.unsafe(`alter role aisles_reporter password ${quoteLiteral(password)}`);
    await scratch.unsafe('grant select (id, kind) on public.clients to aisles_reporter');
    await scratch.unsafe(`
      create policy clients_select_reporter_client on public.clients
      for select to aisles_reporter
      using (id = current_setting('aisles.client_id', true))
    `);
    await scratch`insert into public.clients (id, name) values ('client-a', 'Client A'), ('client-b', 'Client B')`;
    await scratch.unsafe(`
      insert into measurement.exposures (
        client_id, session_id, request_id, visitor_hash, "group", page_type, url_class, segment, traffic,
        pointer, response_ms, cache_status, outcome, zone_tests, cache_key_hash, content_hash, at, expires_at
      )
      select
        'client-a', 'session-' || visitor, 'request-' || visitor, 'visitor-' || visitor,
        case when visitor <= 10 then 'control' else 'kit' end,
        'product-detail', 'product', 'all', 'shopper',
        '{"program":"on","snapshotId":"snapshot"}'::jsonb, 10, 'hit', 'ok', '[]'::jsonb,
        'cache-' || visitor, 'content-' || visitor, '2026-12-01T00:00:00.000Z', '2027-12-01T00:00:00.000Z'
      from generate_series(1, 100) as visitor;
      insert into measurement.exposures (
        client_id, session_id, request_id, visitor_hash, "group", page_type, url_class, segment, traffic,
        pointer, response_ms, cache_status, outcome, zone_tests, cache_key_hash, content_hash, at, expires_at
      ) values (
        'client-b', 'session-b', 'request-b', 'visitor-b', 'kit', 'product-detail', 'product', 'all', 'shopper',
        '{"program":"on","snapshotId":"snapshot"}'::jsonb, 10, 'hit', 'ok', '[]'::jsonb,
        'cache-b', 'content-b', '2026-12-01T00:00:00.000Z', '2027-12-01T00:00:00.000Z'
      );
      insert into measurement.cart_links (
        client_id, join_token, cart_key, visitor_hash, "group", traffic, at, delete_after, expires_at
      ) values (
        'client-a', 'join-a', 'cart-a', 'visitor-1', 'control', 'shopper',
        '2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z', '2027-12-01T00:00:00.000Z'
      );
      insert into measurement.outcomes (
        client_id, order_ref, joined_by, "group", visitor_hash, placed_at, value, currency, status, matures_at, source, expires_at
      ) values (
        'client-a', 'order-a', 'token', 'control', 'visitor-1', '2026-12-02T00:00:00.000Z', 25, 'USD', 'matured',
        '2026-12-03T00:00:00.000Z', 'webhook', '2027-12-01T00:00:00.000Z'
      ), (
        'client-b', 'order-b', 'cartKey', 'kit', 'visitor-b', '2026-12-02T00:00:00.000Z', 25, 'USD', 'matured',
        '2026-12-03T00:00:00.000Z', 'reconcile', '2027-12-01T00:00:00.000Z'
      );
      insert into measurement.session_records (
        client_id, session_id, visitor_hash, customer_hash, "group", traffic, landing, table_version, started_at, expires_at
      ) values
      (
        'client-a', 'landing-control', 'visitor-1', 'customer-shared', 'control', 'shopper',
        '{"state":"deciding","probabilities":{"deciding":1},"certainty":1,"signals":[],"configVersion":"config-a","provider":{"id":"provider","version":"1"},"outcome":"ok","latencyMs":4}'::jsonb,
        'table-a', '2026-12-02T00:00:00.000Z', '2027-12-01T00:00:00.000Z'
      ),
      (
        'client-a', 'landing-kit', 'visitor-11', 'customer-shared', 'kit', 'shopper',
        '{"state":"deciding","probabilities":{"deciding":1},"certainty":1,"signals":[],"configVersion":"config-a","provider":{"id":"provider","version":"1"},"outcome":"ok","latencyMs":4}'::jsonb,
        'table-a', '2026-12-02T00:00:00.000Z', '2027-12-01T00:00:00.000Z'
      ),
      (
        'client-a', 'landing-single', 'visitor-12', 'customer-single', 'kit', 'shopper',
        '{"state":"deciding","probabilities":{"deciding":1},"certainty":1,"signals":[],"configVersion":"config-a","provider":{"id":"provider","version":"1"},"outcome":"ok","latencyMs":4,"usage":{"inputTokens":12,"outputTokens":3}}'::jsonb,
        'table-a', '2026-12-02T00:00:00.000Z', '2027-12-01T00:00:00.000Z'
      );
      insert into measurement.reclassifications (
        client_id, session_id, "from", "to", probabilities, traffic, input_tokens, output_tokens, at, expires_at
      ) values (
        'client-a', 'landing-a', 'deciding', 'comparing', '{"comparing":1}'::jsonb, 'shopper', 4, 1,
        '2026-12-03T00:00:00.000Z', '2027-12-01T00:00:00.000Z'
      );
    `);
    await writeFile(configPath, JSON.stringify(kibbleBrandConfig));

    await expect(loadBoundedReadRows(scratch, {
      clientId: 'client-a', cutoff: '2027-01-01T00:00:00.000Z',
      limits: { maxRowsPerSource: 1_000, maxEncodedBytesPerSource: 1_000_000, maxTotalEncodedBytes: 2_000_000, statementTimeoutMs: 5_000, lockTimeoutMs: 5_000, transactionTimeoutMs: 10_000 },
    })).rejects.toThrow('reporter identity is not a restricted RLS reader');

    const args = [
      '--client', 'client-a', '--config', configPath, '--currency', 'USD', '--planned-reports', '2',
      '--as-of', '2027-02-01T00:00:00.000Z', '--store', '--actor', 'integration-test',
    ];
    const reporterUrl = databaseUrl(database, 'aisles_reporter', password);
    // Launch's join proof, as the reporter login: the store-bound policy must hide client-b's cart-key-joined order
    // while reading client-a. Before readJoinProof, the script set the binding outside a transaction and saw nothing.
    const reporterSql = postgres(reporterUrl, { max: 1, fetch_types: false, prepare: true });
    try {
      expect(await readJoinProof(reporterSql, 'client-a')).toEqual({ token: true, cartKey: false });
      expect(await readJoinProof(reporterSql, 'client-b')).toEqual({ token: false, cartKey: true });
      const rows = await loadReadRows(reporterSql, 'client-a', 'client', '2027-01-01T00:00:00.000Z', {
        startedAt: '2026-12-01T00:00:00.000Z', cutoff: '2027-01-01T00:00:00.000Z',
      });
      const bounded = await loadBoundedReadRows(reporterSql, {
        clientId: 'client-a', cutoff: '2027-01-01T00:00:00.000Z',
        period: { startedAt: '2026-12-01T00:00:00.000Z', cutoff: '2027-01-01T00:00:00.000Z' },
        limits: {
          maxRowsPerSource: 1_000, maxEncodedBytesPerSource: 1_000_000, maxTotalEncodedBytes: 2_000_000,
          statementTimeoutMs: 5_000, lockTimeoutMs: 5_000, transactionTimeoutMs: 10_000,
        },
      });
      expect(bounded.kind).toBe('client');
      expect({ ...bounded, kind: undefined }).toEqual({ ...rows, kind: undefined });
      let injected = false;
      const racingReader = new Proxy(reporterSql, {
        get(target, property, receiver) {
          if (property !== 'begin') return Reflect.get(target, property, receiver);
          return (options: string, callback: (transaction: unknown) => Promise<unknown>) => target.begin(options, transaction => callback(new Proxy(transaction, {
            async apply(query, thisArg, args) {
              const statement = Array.isArray(args[0]) ? args[0].join('') : '';
              if (!injected && statement.includes('bool_or(assignment_unit')) {
                injected = true;
                await scratch!.unsafe(`insert into measurement.exposures
                  (client_id,session_id,request_id,visitor_hash,"group",page_type,url_class,segment,traffic,pointer,response_ms,cache_status,outcome,zone_tests,cache_key_hash,content_hash,at,expires_at)
                  select client_id,session_id,'snapshot-late',visitor_hash,"group",page_type,url_class,segment,traffic,pointer,response_ms,cache_status,outcome,zone_tests,cache_key_hash,content_hash,'2026-11-01T00:00:00Z',expires_at
                  from measurement.exposures where client_id='client-a' and request_id='request-1'`);
              }
              return Reflect.apply(query, thisArg, args);
            },
          })));
        },
      });
      try {
        const consistent = await loadBoundedReadRows(racingReader, {
          clientId: 'client-a', cutoff: '2027-01-01T00:00:00.000Z',
          limits: { maxRowsPerSource: 1_000, maxEncodedBytesPerSource: 1_000_000, maxTotalEncodedBytes: 2_000_000, statementTimeoutMs: 5_000, lockTimeoutMs: 5_000, transactionTimeoutMs: 10_000 },
        });
        expect(injected).toBe(true);
        expect(consistent.visitors.find(visitor => visitor.unitKey === 'visitor-1')?.entryAt).toBe('2026-12-01T00:00:00.000Z');
        expect((await scratch!`select min(at) as first from measurement.exposures where client_id='client-a' and visitor_hash='visitor-1'`)[0]!.first.toISOString()).toBe('2026-11-01T00:00:00.000Z');
      } finally { await scratch!`delete from measurement.exposures where client_id='client-a' and request_id='snapshot-late'`; }

      await expect(loadBoundedReadRows(reporterSql, {
        clientId: 'client-a', cutoff: '2027-01-01T00:00:00.000Z',
        limits: { maxRowsPerSource: 99, maxEncodedBytesPerSource: 1_000_000, maxTotalEncodedBytes: 2_000_000, statementTimeoutMs: 5_000, lockTimeoutMs: 5_000, transactionTimeoutMs: 10_000 },
      })).rejects.toThrow('row_ceiling_exceeded');
      await expect(loadBoundedReadRows(reporterSql, {
        clientId: 'client-a', cutoff: '2027-01-01T00:00:00.000Z',
        limits: { maxRowsPerSource: 1_000, maxEncodedBytesPerSource: 1, maxTotalEncodedBytes: 2, statementTimeoutMs: 5_000, lockTimeoutMs: 5_000, transactionTimeoutMs: 10_000 },
      })).rejects.toThrow('encoded_byte_ceiling_exceeded');
      await scratch.begin(async (lock) => {
        await lock.unsafe('lock table measurement.exposures in access exclusive mode');
        await expect(loadBoundedReadRows(reporterSql, {
          clientId: 'client-a', cutoff: '2027-01-01T00:00:00.000Z',
          limits: { maxRowsPerSource: 1_000, maxEncodedBytesPerSource: 1_000_000, maxTotalEncodedBytes: 2_000_000, statementTimeoutMs: 5_000, lockTimeoutMs: 1, transactionTimeoutMs: 10_000 },
        })).rejects.toMatchObject({ code: '55P03' });
      });
      const delivery = computeDelivery({
        exposures: rows.exposures,
        history: [],
        period: { startedAt: '2026-12-01T00:00:00.000Z', cutoff: '2027-01-01T00:00:00.000Z' },
      });
      const cost = computeCost({ landings: rows.landings, reclassifications: rows.reclassifications, visitors: 100 });
      const trust = computeTrust({
        startedAt: '2026-12-01T00:00:00.000Z', cutoff: '2027-01-01T00:00:00.000Z',
        history: [{ seq: 1, clientId: 'client-a', at: '2026-12-02T00:00:00.000Z', actor: 'principal', action: 'launch', args: { runId: 'run-a' }, fromSnapshotId: null, toSnapshotId: 'snapshot', outcome: 'applied' }],
      });
      expect(delivery.groups.kit.pageViews).toBe(90);
      expect(cost.tokens.total).toBe(20);
      expect(trust.events).toEqual([expect.objectContaining({ action: 'launch', runId: 'run-a' })]);

      const multiDeviceReport = computeRead({
        ...rows,
        asOf: '2027-01-15T00:00:00.000Z',
        config: kibbleBrandConfig.measurement,
        currency: 'USD',
        plannedReports: 2,
        multiDeviceVisitorHashes: rows.multiDeviceVisitorHashes,
      });
      expect(rows.multiDeviceVisitorHashes).toEqual(['visitor-1', 'visitor-11']);
      expect(multiDeviceReport.multiDevice?.visitorsExcluded).toEqual({ control: 1, kit: 1, total: 2 });
      expect(multiDeviceReport.multiDevice?.conversion.expected).toBe(0);
      expect(JSON.stringify({ rows, multiDeviceReport })).not.toContain('customer-shared');
      expect(JSON.stringify({ rows, multiDeviceReport })).not.toContain('customer-single');
    } finally {
      await reporterSql.end({ timeout: 1 });
    }
    // The former CLI writer must not bypass final-report admission or terminal serialization.
    await expect(runStoredRead(args, { DATABASE_URL: reporterUrl })).rejects.toThrow('stored reports require the protected Console report service');
    const diagnosticArgs = args.filter((value, index) => value !== '--store' && value !== '--actor' && args[index - 1] !== '--actor');
    const diagnostic = await runStoredRead(diagnosticArgs, { DATABASE_URL: reporterUrl });
    expect(diagnostic.storedId).toBeUndefined();
    expect(diagnostic.report.multiDevice?.visitorsExcluded).toEqual({ control: 1, kit: 1, total: 2 });
    const inventoryCount = await scratch<{ count: number }[]>`select count(*)::int as count from public.read_reports`;
    expect(inventoryCount[0]!.count).toBe(0);

    const reporter = postgres(reporterUrl, { max: 1 });
    try {
      const otherClientRows = await reporter.begin(async (transaction) => {
        await transaction`select set_config('aisles.client_id', 'client-a', true)`;
        return transaction`select visitor_hash from measurement.exposures where client_id = 'client-b'`;
      });
      expect(otherClientRows).toEqual([]);
    } finally {
      await reporter.end({ timeout: 5 });
    }
  } finally {
    await scratch?.end({ timeout: 5 });
    await root`select pg_terminate_backend(pid) from pg_stat_activity where datname = ${database} and pid <> pg_backend_pid()`;
    await root.unsafe(`drop database if exists ${quoteIdentifier(database)}`);
    await root.end({ timeout: 5 });
    await rm(directory, { recursive: true, force: true });
  }
});
