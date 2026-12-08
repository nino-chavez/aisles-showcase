import postgres, { type TransactionSql } from 'postgres';

import type {
  CartLinkMatch,
  MeasurementDatabase,
  MeasurementRow,
  MeasurementTable,
  MeasurementTransaction,
  OutcomeUpdate,
} from './event-consumer.js';
import type { Outcome } from '../contracts/events.js';

interface TableSpec {
  columns: readonly string[];
  jsonColumns: ReadonlySet<string>;
}

const TABLE_SPECS: Readonly<Record<MeasurementTable, TableSpec>> = {
  session_records: {
    columns: ['client_id', 'session_id', 'visitor_hash', 'assignment_unit', 'unit_hash', 'customer_hash', 'group', 'traffic', 'landing', 'table_version', 'started_at', 'expires_at'],
    jsonColumns: new Set(['landing']),
  },
  exposures: {
    columns: ['client_id', 'session_id', 'request_id', 'visitor_hash', 'assignment_unit', 'unit_hash', 'group', 'page_type', 'url_class', 'segment', 'traffic', 'pointer', 'response_ms', 'cache_status', 'outcome', 'adapter_error', 'default_because', 'zone_tests', 'cache_key_hash', 'content_hash', 'at', 'expires_at'],
    jsonColumns: new Set(['pointer', 'zone_tests']),
  },
  render_reports: {
    columns: ['client_id', 'cache_key_hash', 'content_hash', 'rendered_at', 'table_version', 'generation', 'page_type', 'state', 'zones', 'render_ms', 'expires_at'],
    jsonColumns: new Set(['zones']),
  },
  reclassifications: {
    columns: ['client_id', 'session_id', 'from', 'to', 'probabilities', 'traffic', 'input_tokens', 'output_tokens', 'at', 'expires_at'],
    jsonColumns: new Set(['probabilities']),
  },
  cart_links: {
    columns: ['client_id', 'join_token', 'cart_key', 'visitor_hash', 'assignment_unit', 'unit_hash', 'group', 'traffic', 'at', 'delete_after', 'expires_at'],
    jsonColumns: new Set(),
  },
  outcomes: {
    columns: ['client_id', 'order_ref', 'joined_by', 'group', 'visitor_hash', 'traffic', 'assignment_unit', 'unit_hash', 'placed_at', 'value', 'currency', 'status', 'matures_at', 'source', 'source_updated_at', 'expires_at'],
    jsonColumns: new Set(),
  },
};

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function insertStatement(
  table: MeasurementTable,
  rows: readonly MeasurementRow[],
  json: TransactionSql['json'],
): {
  query: string;
  parameters: (string | number | null | ReturnType<TransactionSql['json']>)[];
} {
  const spec = TABLE_SPECS[table];
  const parameters: (string | number | null | ReturnType<TransactionSql['json']>)[] = [];
  const values = rows.map((row) => `(${spec.columns.map((column) => {
    const value = row[column];
    parameters.push(spec.jsonColumns.has(column) ? json(value as Parameters<TransactionSql['json']>[0]) : value as string | number | null);
    return `$${parameters.length}`;
  }).join(', ')})`);
  return {
    query: `insert into measurement.${quoteIdentifier(table)} (${spec.columns.map(quoteIdentifier).join(', ')}) values ${values.join(', ')} on conflict do nothing`,
    parameters,
  };
}

function transactionAdapter(sql: TransactionSql): MeasurementTransaction {
  return {
    async setClient(clientId) {
      await sql`select set_config('aisles.client_id', ${clientId}, true)`;
    },
    async insert(table, rows) {
      const statement = insertStatement(table, rows, sql.json.bind(sql));
      await sql.unsafe(statement.query, statement.parameters);
    },
    async findCartLinkByToken(joinToken): Promise<CartLinkMatch | null> {
      const rows = await sql<CartLinkMatch[]>`
        select visitor_hash as "visitorHash", assignment_unit as "assignmentUnit", unit_hash as "unitHash", "group", traffic
        from measurement.cart_links
        where join_token = ${joinToken}
        order by at desc
        limit 1
      `;
      return rows[0] ?? null;
    },
    async findCartLinkByKey(cartKey): Promise<CartLinkMatch | null> {
      const rows = await sql<CartLinkMatch[]>`
        select visitor_hash as "visitorHash", assignment_unit as "assignmentUnit", unit_hash as "unitHash", "group", traffic
        from measurement.cart_links
        where cart_key = ${cartKey}
        order by at desc
        limit 1
      `;
      return rows[0] ?? null;
    },
    async insertOutcome(outcome: Outcome, sourceUpdatedAt?: string): Promise<boolean> {
      const statement = insertStatement('outcomes', [{
        client_id: outcome.clientId,
        order_ref: outcome.orderRef,
        joined_by: outcome.joinedBy,
        group: outcome.group,
        visitor_hash: outcome.visitorHash,
        traffic: outcome.traffic ?? null,
        assignment_unit: outcome.assignmentUnit ?? null,
        unit_hash: outcome.unitHash ?? null,
        placed_at: outcome.placedAt,
        value: outcome.value,
        currency: outcome.currency,
        status: outcome.status,
        matures_at: outcome.maturesAt,
        source: outcome.source,
        source_updated_at: sourceUpdatedAt ?? null,
        expires_at: outcome.expiresAt,
      }], sql.json.bind(sql));
      const result = await sql.unsafe(statement.query, statement.parameters);
      return result.count === 1;
    },
    async updateOutcome(update: OutcomeUpdate): Promise<void> {
      await sql`
        update measurement.outcomes
        set status = ${update.status}, value = ${update.value}, source = ${update.source},
          source_updated_at = coalesce(${update.sourceUpdatedAt ?? null}::timestamptz, source_updated_at)
        where client_id = current_setting('aisles.client_id', true)
          and order_ref = ${update.orderRef}
          and placed_at = ${update.placedAt}
          and (status is distinct from ${update.status} or value is distinct from ${update.value})
          and status <> 'matured'
          and (${update.sourceUpdatedAt ?? null}::timestamptz is null or source_updated_at is null or ${update.sourceUpdatedAt ?? null}::timestamptz > source_updated_at)
      `;
    },
  };
}

export function createPostgresMeasurementDatabase(connectionString: string): MeasurementDatabase {
  const sql = postgres(connectionString, {
    max: 5,
    fetch_types: false,
    prepare: true,
  });
  return {
    async transaction(work) {
      await sql.begin(async (transaction) => work(transactionAdapter(transaction)));
    },
    async close() {
      await sql.end({ timeout: 5 });
    },
  };
}

export function measurementDatabaseFromEnv(env: { HYPERDRIVE: { connectionString: string } }): MeasurementDatabase {
  return createPostgresMeasurementDatabase(env.HYPERDRIVE.connectionString);
}
