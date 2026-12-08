import type { Sql, TransactionSql } from 'postgres';

import type { ReadOrder, ReadVisitor } from './read.js';
import type { CostLanding, CostReclassification } from './cost.js';
import type { DeliveryExposure } from './delivery.js';
import {
  assertReportSourceLimits,
  ReportSourceUnavailableError,
  type ReportSourceLimits,
} from './report-source-limits.js';

interface VisitorRow {
  unitKey: string;
  isLocation: boolean | null;
  visitorHashes: string[];
  group: ReadVisitor['group'];
  groupsSeen: number;
  entryAt: Date | string;
}

interface OrderRow {
  unitKey: string | null;
  group: ReadOrder['group'];
  placedAt: Date | string;
  value: number | string;
  currency: string;
  status: ReadOrder['status'];
  maturesAt: Date | string;
}

interface CartLinkRow {
  unitKey: string;
  cartLinks: number;
}

interface DeliveryExposureRow {
  visitorHash: string | null;
  group: 'kit' | 'control' | null;
  responseMs: number | string;
  cacheStatus: DeliveryExposure['cacheStatus'];
  outcome: DeliveryExposure['outcome'];
  defaultBecause: DeliveryExposure['defaultBecause'];
  at: Date | string;
}

interface LandingRow {
  landing: CostLanding['landing'];
}

interface ReclassificationRow {
  usage: CostReclassification['usage'];
}

interface MultiDeviceVisitorRow {
  visitorHash: string;
}

function isoTimestamp(value: Date | string): string {
  return new Date(value).toISOString();
}

export interface LoadedReadRows {
  visitors: ReadVisitor[];
  orders: ReadOrder[];
  trafficCounted: ('shopper' | 'simulated')[];
  exposures: DeliveryExposure[];
  landings: CostLanding[];
  reclassifications: CostReclassification[];
  /** Browser hashes only; the reporter never receives the signed-in customer hashes that connected them. */
  multiDeviceVisitorHashes: string[];
}

export interface BoundedReadSourceArguments {
  clientId: string;
  cutoff: string;
  period?: { startedAt: string; cutoff: string };
  limits: ReportSourceLimits;
}

export interface BoundedReadRows extends LoadedReadRows {
  /** Derived inside the restricted SQL transaction; never accepted from a caller. */
  kind: 'client' | 'reference';
}

type SourceBounds = {
  exposures: number;
  outcomes: number;
  cartLinks: number;
  sessionRecords: number;
  reclassifications: number;
};

type CountAndBytes = { count: string; bytes: string };

// JSON escaping expands a source byte by at most six UTF-8 bytes (for example a control character).
// The fixed allowance covers object keys, punctuation, numbers, and timestamps; this is intentionally
// conservative preflight accounting, while assertEncodedBytes is the exact returned-output gate.
const SERIALIZED_ROW_OVERHEAD_BYTES = 512;

function conservativeEncodedBytes(row: CountAndBytes): number {
  const count = Number(row.count);
  const fieldBytes = Number(row.bytes);
  return count * SERIALIZED_ROW_OVERHEAD_BYTES + fieldBytes * 6;
}

function encodedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function assertEncodedBytes(rows: LoadedReadRows, limits: ReportSourceLimits): void {
  const sources = [rows.visitors, rows.orders, rows.exposures, rows.landings, rows.reclassifications, rows.multiDeviceVisitorHashes];
  const total = encodedBytes(rows);
  if (sources.some((source) => encodedBytes(source) > limits.maxEncodedBytesPerSource)
    || total > limits.maxTotalEncodedBytes) {
    throw new ReportSourceUnavailableError('encoded_byte_ceiling_exceeded');
  }
}

function assertBoundedReadSourceArguments(args: BoundedReadSourceArguments): void {
  if (typeof args.clientId !== 'string' || !args.clientId.trim() || typeof args.cutoff !== 'string' || !Number.isFinite(Date.parse(args.cutoff))) {
    throw new ReportSourceUnavailableError('invalid_arguments');
  }
  if (args.period !== undefined && (typeof args.period.startedAt !== 'string' || typeof args.period.cutoff !== 'string'
    || !Number.isFinite(Date.parse(args.period.startedAt)) || !Number.isFinite(Date.parse(args.period.cutoff))
    || args.period.cutoff !== args.cutoff
    || Date.parse(args.period.startedAt) >= Date.parse(args.period.cutoff))) {
    throw new ReportSourceUnavailableError('invalid_arguments');
  }
}

/**
 * Query body shared by the legacy CLI loader and the bounded protected-service prerequisite.
 * The caller owns the transaction and must already have set aisles.client_id.
 */
async function loadReadRowsInTransaction(
  transaction: TransactionSql,
  clientId: string,
  kind: 'client' | 'reference',
  cutoff: string,
  period?: { startedAt: string; cutoff: string },
): Promise<LoadedReadRows> {
  const trafficCounted: ('shopper' | 'simulated')[] = kind === 'reference' ? ['shopper', 'simulated'] : ['shopper'];
  // Hyperdrive disables type discovery. Bind a text literal, then cast explicitly,
  // rather than depending on postgres.js's discovered text-array serializer.
  const trafficFilter = kind === 'reference' ? '{shopper,simulated}' : '{shopper}';
  const [visitorRows, orderRows, cartLinkRows, exposureRows, landingRows, reclassificationRows, multiDeviceVisitorRows] = await Promise.all([
    transaction<VisitorRow[]>`
      select
        coalesce(unit_hash, visitor_hash) as "unitKey",
        bool_or(assignment_unit = 'location') as "isLocation",
        jsonb_agg(distinct visitor_hash order by visitor_hash) as "visitorHashes",
        min("group") as "group",
        count(distinct "group")::integer as "groupsSeen",
        min(at) as "entryAt"
      from measurement.exposures
      where client_id = ${clientId}
        and traffic = any(${trafficFilter}::text[])
        and visitor_hash is not null
        and (pointer->>'program' = 'on' or pointer->>'snapshotId' = '')
      group by coalesce(unit_hash, visitor_hash)
      order by coalesce(unit_hash, visitor_hash)
    `,
    transaction<OrderRow[]>`
      select case when assignment_unit = 'location' then unit_hash else visitor_hash end as "unitKey",
        "group", placed_at as "placedAt", value, currency, status, matures_at as "maturesAt"
      from measurement.outcomes where client_id = ${clientId}
        -- Null is legacy provenance: include it without relabeling it as shopper traffic.
        and (traffic = any(${trafficFilter}::text[]) or traffic is null)
      order by placed_at, order_ref
    `,
    transaction<CartLinkRow[]>`
      select coalesce(unit_hash, visitor_hash) as "unitKey", count(*)::integer as "cartLinks"
      from measurement.cart_links where client_id = ${clientId} and traffic = any(${trafficFilter}::text[])
      group by coalesce(unit_hash, visitor_hash)
    `,
    period === undefined ? Promise.resolve([] as DeliveryExposureRow[]) : transaction<DeliveryExposureRow[]>`
      select visitor_hash as "visitorHash", "group", response_ms as "responseMs", cache_status as "cacheStatus", outcome,
        default_because as "defaultBecause", at from measurement.exposures
      where client_id = ${clientId} and traffic = any(${trafficFilter}::text[])
        and at >= ${period.startedAt} and at < ${period.cutoff} order by at, request_id
    `,
    period === undefined ? Promise.resolve([] as LandingRow[]) : transaction<LandingRow[]>`
      select landing from measurement.session_records where client_id = ${clientId}
        and traffic = any(${trafficFilter}::text[]) and started_at >= ${period.startedAt} and started_at < ${period.cutoff}
      order by started_at, session_id
    `,
    period === undefined ? Promise.resolve([] as ReclassificationRow[]) : transaction<ReclassificationRow[]>`
      select jsonb_strip_nulls(jsonb_build_object('inputTokens', input_tokens, 'outputTokens', output_tokens)) as usage
      from measurement.reclassifications where client_id = ${clientId}
        and traffic = any(${trafficFilter}::text[]) and at >= ${period.startedAt} and at < ${period.cutoff}
      order by at, session_id
    `,
    transaction<MultiDeviceVisitorRow[]>`
      select visitor_hash as "visitorHash" from measurement.multi_device_visitors(${trafficFilter}::text[], ${cutoff}) order by visitor_hash
    `,
  ]);
  const cartLinksByUnit = new Map(cartLinkRows.map((row) => [row.unitKey, row.cartLinks]));
  return {
    trafficCounted,
    visitors: visitorRows.map((row) => ({ unitKey: row.unitKey, unit: row.isLocation ? 'location' as const : 'visitor' as const, visitorHashes: row.visitorHashes, group: row.group, groupsSeen: row.groupsSeen, entryAt: isoTimestamp(row.entryAt), cartLinks: cartLinksByUnit.get(row.unitKey) ?? 0 })),
    orders: orderRows.map((row) => ({ unitKey: row.unitKey, group: row.group, placedAt: isoTimestamp(row.placedAt), value: Number(row.value), currency: row.currency, status: row.status, maturesAt: isoTimestamp(row.maturesAt) })),
    exposures: exposureRows.map((row) => ({ visitorHash: row.visitorHash, group: row.group, responseMs: Number(row.responseMs), cacheStatus: row.cacheStatus, outcome: row.outcome, defaultBecause: row.defaultBecause, at: isoTimestamp(row.at) })),
    landings: landingRows.map((row) => ({ landing: row.landing })),
    reclassifications: reclassificationRows.map((row) => (row.usage === undefined || row.usage === null || row.usage.inputTokens === undefined || row.usage.outputTokens === undefined ? {} : { usage: row.usage })),
    multiDeviceVisitorHashes: multiDeviceVisitorRows.map((row) => row.visitorHash),
  };
}

/** Loads the raw measurement rows that computeRead evaluates. */
export async function loadReadRows(sql: Sql, clientId: string, kind: 'client' | 'reference', cutoff: string, period?: { startedAt: string; cutoff: string }): Promise<LoadedReadRows> {
  return sql.begin('read only', async (transaction) => {
    await transaction`select set_config('aisles.client_id', ${clientId}, true)`;
    return loadReadRowsInTransaction(transaction, clientId, kind, cutoff, period);
  });
}

/**
 * Loads report inputs in one repeatable-read, read-only transaction. It proves the restricted reporter
 * session, derives kind from the RLS-bound store row, preflights every scanned source, then loads all rows.
 * It deliberately does not create a report, admit a run, or settle a report action.
 */
export async function loadBoundedReadRows(sql: Sql, args: BoundedReadSourceArguments): Promise<BoundedReadRows> {
  assertBoundedReadSourceArguments(args);
  assertReportSourceLimits(args.limits);
  return sql.begin('isolation level repeatable read read only', async (transaction) => {
    await transaction`select set_config('statement_timeout', ${`${args.limits.statementTimeoutMs}ms`}, true)`;
    await transaction`select set_config('lock_timeout', ${`${args.limits.lockTimeoutMs}ms`}, true)`;
    await transaction`select set_config('transaction_timeout', ${`${args.limits.transactionTimeoutMs}ms`}, true)`;
    const identity = await transaction<{ sessionUser: string; currentUser: string; reporterMember: boolean; superuser: boolean; bypassrls: boolean; canSelect: boolean }[]>`
      select session_user as "sessionUser", current_user as "currentUser",
        pg_has_role(current_user, 'aisles_reporter', 'member') as "reporterMember",
        (select rolsuper from pg_roles where rolname = current_user) as "superuser",
        (select rolbypassrls from pg_roles where rolname = current_user) as "bypassrls",
        has_table_privilege(current_user, 'measurement.outcomes', 'select') as "canSelect"
    `;
    const reporter = identity[0];
    if (!reporter || reporter.sessionUser !== reporter.currentUser || !reporter.reporterMember || reporter.superuser || reporter.bypassrls || !reporter.canSelect) {
      throw new Error('reporter identity is not a restricted RLS reader');
    }
    await transaction`select set_config('aisles.client_id', ${args.clientId}, true)`;
    const stores = await transaction<{ kind: 'client' | 'reference' }[]>`
      select kind from public.clients where id = ${args.clientId}
    `;
    const kind = stores[0]?.kind;
    if (kind !== 'client' && kind !== 'reference') throw new ReportSourceUnavailableError('store_not_found');
    // Hyperdrive disables type discovery. Bind a text literal, then cast explicitly,
    // rather than depending on postgres.js's discovered text-array serializer.
    const trafficFilter = kind === 'reference' ? '{shopper,simulated}' : '{shopper}';
    const [exposures, outcomes, cartLinks, sessionRecords, reclassifications] = await Promise.all([
      transaction<CountAndBytes[]>`select count(*)::text as count, coalesce(sum(octet_length(coalesce(visitor_hash, '')) + coalesce(octet_length(unit_hash), 0)), 0)::text as bytes from measurement.exposures where client_id = ${args.clientId} and traffic = any(${trafficFilter}::text[])`,
      transaction<CountAndBytes[]>`select count(*)::text as count, coalesce(sum(octet_length(coalesce(case when assignment_unit = 'location' then unit_hash else visitor_hash end, '')) + octet_length(coalesce("group", '')) + octet_length(currency) + octet_length(status) + octet_length(value::text)), 0)::text as bytes from measurement.outcomes where client_id = ${args.clientId} and (traffic = any(${trafficFilter}::text[]) or traffic is null)`,
      transaction<CountAndBytes[]>`select count(*)::text as count, coalesce(sum(octet_length(coalesce(visitor_hash, '')) + coalesce(octet_length(unit_hash), 0)), 0)::text as bytes from measurement.cart_links where client_id = ${args.clientId} and traffic = any(${trafficFilter}::text[])`,
      transaction<CountAndBytes[]>`select count(*)::text as count, coalesce(sum(octet_length(landing::text)), 0)::text as bytes from measurement.session_records where client_id = ${args.clientId} and traffic = any(${trafficFilter}::text[]) and started_at < ${args.cutoff}`,
      args.period === undefined ? Promise.resolve([{ count: '0', bytes: '0' }]) : transaction<CountAndBytes[]>`select count(*)::text as count, coalesce(sum(octet_length(coalesce(input_tokens::text, '')) + octet_length(coalesce(output_tokens::text, ''))), 0)::text as bytes from measurement.reclassifications where client_id = ${args.clientId} and traffic = any(${trafficFilter}::text[]) and at >= ${args.period.startedAt} and at < ${args.period.cutoff}`,
    ]);
    const counts: SourceBounds = {
      exposures: Number(exposures[0]?.count ?? 0), outcomes: Number(outcomes[0]?.count ?? 0), cartLinks: Number(cartLinks[0]?.count ?? 0),
      sessionRecords: Number(sessionRecords[0]?.count ?? 0), reclassifications: Number(reclassifications[0]?.count ?? 0),
    };
    if (Object.values(counts).some((count) => !Number.isSafeInteger(count) || count > args.limits.maxRowsPerSource)) {
      throw new ReportSourceUnavailableError('row_ceiling_exceeded');
    }
    const preflightBytes = [exposures[0], outcomes[0], cartLinks[0], sessionRecords[0], reclassifications[0]].map((row) => conservativeEncodedBytes(row ?? { count: '0', bytes: '0' }));
    // Exposures feed both visitors and delivery rows; sessions feed landings and multi-device visitor hashes.
    if (preflightBytes.some((bytes) => !Number.isSafeInteger(bytes) || bytes > args.limits.maxEncodedBytesPerSource)
      || preflightBytes.reduce((total, bytes) => total + bytes, 0) + preflightBytes[0]! + preflightBytes[3]! > args.limits.maxTotalEncodedBytes) {
      throw new ReportSourceUnavailableError('encoded_byte_ceiling_exceeded');
    }
    // The reporter may read browser hashes only through the privacy-preserving function.
    // Preflight its returned bytes without granting session_records.visitor_hash or customer_hash.
    const [multiDevice] = await transaction<CountAndBytes[]>`select count(*)::text as count, coalesce(sum(octet_length(visitor_hash)), 0)::text as bytes from measurement.multi_device_visitors(${trafficFilter}::text[], ${args.cutoff})`;
    const multiDeviceBytes = conservativeEncodedBytes(multiDevice ?? { count: '0', bytes: '0' });
    if (Number(multiDevice?.count ?? 0) > args.limits.maxRowsPerSource) throw new ReportSourceUnavailableError('row_ceiling_exceeded');
    if (!Number.isSafeInteger(multiDeviceBytes) || multiDeviceBytes > args.limits.maxEncodedBytesPerSource
      || preflightBytes.reduce((total, bytes) => total + bytes, 0) + preflightBytes[0]! + multiDeviceBytes > args.limits.maxTotalEncodedBytes) {
      throw new ReportSourceUnavailableError('encoded_byte_ceiling_exceeded');
    }
    const rows = await loadReadRowsInTransaction(transaction, args.clientId, kind, args.cutoff, args.period);
    assertEncodedBytes(rows, args.limits);
    return { kind, ...rows };
  });
}

/**
 * The join paths that have produced at least one outcome: launch's proof that the store's order join works (04 §5).
 * Runs in its own read-only transaction, because the reporter's row policies read the store from a transaction-local
 * setting; set outside a transaction, it is gone by the next statement.
 */
export async function readJoinProof(sql: Sql, clientId: string): Promise<{ token: boolean; cartKey: boolean }> {
  return sql.begin('read only', async (transaction) => {
    // The read binding is deliberately a restricted reporter. Checking the live session blocks an
    // accidentally provisioned admin/service role or SET ROLE escalation before any evidence query.
    await transaction.unsafe("set local statement_timeout = '5s'; set local lock_timeout = '5s'");
    const identity = await transaction<{ sessionUser: string; currentUser: string; reporterMember: boolean; superuser: boolean; bypassrls: boolean; canSelect: boolean }[]>`
      select session_user as "sessionUser", current_user as "currentUser",
        pg_has_role(current_user, 'aisles_reporter', 'member') as "reporterMember",
        (select rolsuper from pg_roles where rolname = current_user) as "superuser",
        (select rolbypassrls from pg_roles where rolname = current_user) as "bypassrls",
        has_table_privilege(current_user, 'measurement.outcomes', 'select') as "canSelect"
    `;
    const reporter = identity[0];
    if (!reporter || reporter.sessionUser !== reporter.currentUser || !reporter.reporterMember || reporter.superuser || reporter.bypassrls || !reporter.canSelect) {
      throw new Error('reporter identity is not a restricted RLS reader');
    }
    await transaction`select set_config('aisles.client_id', ${clientId}, true)`;
    const rows = await transaction<{ joinedBy: 'token' | 'cartKey' }[]>`
      select distinct joined_by as "joinedBy" from measurement.outcomes
      where client_id = ${clientId} and joined_by in ('token', 'cartKey')
    `;
    return {
      token: rows.some((row) => row.joinedBy === 'token'),
      cartKey: rows.some((row) => row.joinedBy === 'cartKey'),
    };
  });
}
