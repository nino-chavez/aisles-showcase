import {
  EventEnvelopeSchema,
  findForbiddenEventData,
  measurementExpiresAt,
  OutcomeSchema,
  type Traffic,
  type EventEnvelope,
  type EventKind,
  type Outcome,
} from '../contracts/events.js';
import { hashCartKey, hashOrderRef } from '../adapter/assignment.js';
import { OrderFactsSchema, type CommerceConnector } from '../contracts/commerce-connector.js';
import type { BrandConfig } from '../contracts/brand-config.js';
import { QueueMessageSchema, type QueuedOrderEvent } from './events.js';

export const MEASUREMENT_TABLES = [
  'session_records',
  'exposures',
  'render_reports',
  'reclassifications',
  'cart_links',
  'outcomes',
] as const;

export type MeasurementTable = typeof MEASUREMENT_TABLES[number];
type MeasurementValue = string | number | null | object;

export type MeasurementRow = Readonly<Record<string, MeasurementValue>> & Readonly<{
  assignment_unit?: 'visitor' | 'location' | null;
  unit_hash?: string | null;
}>;

export interface CartLinkMatch {
  visitorHash: string;
  assignmentUnit: 'visitor' | 'location' | null;
  unitHash: string | null;
  group: 'kit' | 'control';
  traffic: Traffic;
}

export interface OutcomeUpdate {
  orderRef: string;
  placedAt: string;
  status: Outcome['status'];
  value: number;
  source: Outcome['source'];
  sourceUpdatedAt?: string;
}

export interface MeasurementTransaction {
  setClient(clientId: string): Promise<void>;
  insert(table: MeasurementTable, rows: readonly MeasurementRow[]): Promise<void>;
  findCartLinkByToken(joinToken: string): Promise<CartLinkMatch | null>;
  findCartLinkByKey(cartKey: string): Promise<CartLinkMatch | null>;
  insertOutcome(outcome: Outcome, sourceUpdatedAt?: string): Promise<boolean>;
  updateOutcome(update: OutcomeUpdate): Promise<void>;
}

export interface MeasurementDatabase {
  transaction(work: (transaction: MeasurementTransaction) => Promise<void>): Promise<void>;
  close?(): Promise<void>;
}

export interface MeasurementMessage {
  readonly body: unknown;
  ack(): void;
  retry(): void;
}

export type MeasurementLog = (line: string) => void;

export interface OrderEventDependencies {
  shopifyConnector(clientId: string): CommerceConnector | undefined;
  assignmentSalt(clientId: string): Uint8Array | undefined;
  activeConfig(clientId: string): BrandConfig | Promise<BrandConfig>;
}

interface MappedEvent {
  clientId: string;
  table: MeasurementTable;
  row: MeasurementRow;
}

function mapEvent(envelope: EventEnvelope): MappedEvent {
  switch (envelope.kind) {
    case 'session_record': {
      const { event } = envelope;
      return {
      clientId: event.clientId,
      table: 'session_records',
      row: {
        client_id: event.clientId,
        session_id: event.sessionId,
        visitor_hash: event.visitorHash,
        assignment_unit: event.assignmentUnit ?? null,
        unit_hash: event.unitHash ?? null,
        customer_hash: event.customerHash,
        group: event.group,
        traffic: event.traffic,
        landing: event.landing,
        table_version: event.tableVersion,
        started_at: event.startedAt,
        expires_at: event.expiresAt,
      },
      };
    }
    case 'exposure': {
      const { event } = envelope;
      return {
      clientId: event.clientId,
      table: 'exposures',
      row: {
        client_id: event.clientId,
        session_id: event.sessionId,
        request_id: event.requestId,
        visitor_hash: event.visitorHash ?? null,
        assignment_unit: event.assignmentUnit ?? null,
        unit_hash: event.unitHash ?? null,
        group: event.group ?? null,
        page_type: event.pageType,
        url_class: event.urlClass,
        segment: event.segment,
        traffic: event.traffic,
        pointer: event.pointer,
        response_ms: event.responseMs,
        cache_status: event.cacheStatus,
        outcome: event.outcome,
        adapter_error: event.adapterError,
        default_because: event.defaultBecause,
        zone_tests: event.zoneTests,
        cache_key_hash: event.cacheKeyHash,
        content_hash: event.contentHash,
        at: event.at,
        expires_at: event.expiresAt,
      },
      };
    }
    case 'render_report': {
      const { event } = envelope;
      return {
      clientId: event.clientId,
      table: 'render_reports',
      row: {
        client_id: event.clientId,
        cache_key_hash: event.cacheKeyHash,
        content_hash: event.contentHash,
        rendered_at: event.renderedAt,
        table_version: event.tableVersion,
        generation: event.generation,
        page_type: event.pageType,
        state: event.state,
        zones: event.zones,
        render_ms: event.renderMs,
        expires_at: event.expiresAt,
      },
      };
    }
    case 'reclassification': {
      const { event } = envelope;
      return {
      clientId: event.clientId,
      table: 'reclassifications',
      row: {
        client_id: event.clientId,
        session_id: event.sessionId,
        from: event.from,
        to: event.to,
        probabilities: event.probabilities,
        traffic: event.traffic ?? 'shopper',
        input_tokens: event.usage?.inputTokens ?? null,
        output_tokens: event.usage?.outputTokens ?? null,
        at: event.at,
        expires_at: event.expiresAt,
      },
      };
    }
    case 'cart_link': {
      const { event } = envelope;
      return {
      clientId: event.clientId,
      table: 'cart_links',
      row: {
        client_id: event.clientId,
        join_token: event.joinToken,
        cart_key: event.cartKey,
        visitor_hash: event.visitorHash,
        assignment_unit: event.assignmentUnit ?? null,
        unit_hash: event.unitHash ?? null,
        group: event.group,
        traffic: event.traffic,
        at: event.at,
        delete_after: event.deleteAfter,
        expires_at: event.expiresAt,
      },
      };
    }
    case 'outcome': {
      const { event } = envelope;
      return {
      clientId: event.clientId,
      table: 'outcomes',
      row: {
        client_id: event.clientId,
        order_ref: event.orderRef,
        joined_by: event.joinedBy,
        group: event.group,
        visitor_hash: event.visitorHash,
        traffic: event.traffic ?? null,
        assignment_unit: event.assignmentUnit ?? null,
        unit_hash: event.unitHash ?? null,
        placed_at: event.placedAt,
        value: event.value,
        currency: event.currency,
        status: event.status,
        matures_at: event.maturesAt,
        source: event.source,
        source_updated_at: null,
        expires_at: event.expiresAt,
      },
      };
    }
  }
}

const EVENT_KINDS = new Set<EventKind>([
  'session_record', 'exposure', 'render_report', 'reclassification', 'cart_link', 'outcome',
]);

function safeKind(value: unknown): EventKind | 'order_event' | 'unknown' {
  if (typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'order_event') return 'order_event';
  if (typeof value !== 'object' || value === null || !('envelope' in value)) return 'unknown';
  const envelope = value.envelope;
  if (typeof envelope !== 'object' || envelope === null || !('kind' in envelope)) return 'unknown';
  return typeof envelope.kind === 'string' && EVENT_KINDS.has(envelope.kind as EventKind)
    ? envelope.kind as EventKind
    : 'unknown';
}

function invalidReason(value: unknown): 'forbidden_event_data' | 'invalid_event' {
  return findForbiddenEventData(value) ? 'forbidden_event_data' : 'invalid_event';
}

interface ClientBatch {
  messages: MeasurementMessage[];
  tables: Map<MeasurementTable, MeasurementRow[]>;
  orderEvents: QueuedOrderEvent[];
}

function orderStatus(status: 'placed' | 'cancelled' | 'refunded'): Outcome['status'] {
  return status === 'placed' ? 'pending' : status;
}

function maturesAt(placedAt: string, refundWindowDays: number): string {
  return new Date(Date.parse(placedAt) + refundWindowDays * 24 * 60 * 60 * 1_000).toISOString();
}

async function consumeOrderEvent(
  event: QueuedOrderEvent,
  transaction: MeasurementTransaction,
  dependencies: OrderEventDependencies,
): Promise<void> {
  const assignmentSalt = dependencies.assignmentSalt(event.clientId);
  if (!assignmentSalt) throw new TypeError('order assignment salt is not configured');
  const facts = event.topic === 'warehouse'
    ? OrderFactsSchema.parse(event.facts)
    : await (async () => {
      const connector = dependencies.shopifyConnector(event.clientId);
      if (!connector) throw new TypeError('order connector is not configured');
      return OrderFactsSchema.parse(await connector.order(event.orderRef));
    })();
  if (facts.channel !== 'storefront') return;

  let joinedBy: Outcome['joinedBy'] = null;
  let link: CartLinkMatch | null = null;
  if (facts.joinToken !== null) {
    link = await transaction.findCartLinkByToken(facts.joinToken);
    if (link) joinedBy = 'token';
  }
  if (!link && facts.cartKey !== null) {
    link = await transaction.findCartLinkByKey(await hashCartKey(assignmentSalt, facts.cartKey));
    if (link) joinedBy = 'cartKey';
  }

  const config = await dependencies.activeConfig(event.clientId);
  const outcome = OutcomeSchema.parse({
    clientId: event.clientId,
    orderRef: await hashOrderRef(assignmentSalt, facts.ref),
    joinedBy,
    group: link?.group ?? null,
    visitorHash: link?.visitorHash ?? null,
    traffic: link?.traffic ?? null,
    ...(link?.assignmentUnit === null || link === null ? {} : { assignmentUnit: link.assignmentUnit }),
    ...(link?.unitHash === null || link === null ? {} : { unitHash: link.unitHash }),
    placedAt: facts.placedAt,
    value: facts.value,
    currency: facts.currency,
    status: orderStatus(facts.status),
    maturesAt: maturesAt(facts.placedAt, config.measurement.refundWindowDays),
    source: event.topic === 'warehouse' ? 'warehouse' : event.topic === 'reconcile' ? 'reconcile' : 'webhook',
    expiresAt: measurementExpiresAt(config.measurement, facts.placedAt),
  });
  const sourceUpdatedAt = event.topic === 'warehouse' ? event.updatedAt : undefined;
  const inserted = await transaction.insertOutcome(outcome, sourceUpdatedAt);
  if (!inserted) {
    await transaction.updateOutcome({
      orderRef: outcome.orderRef,
      placedAt: outcome.placedAt,
      status: outcome.status,
      value: outcome.value,
      source: outcome.source,
      sourceUpdatedAt,
    });
  }
}

export async function consumeMeasurementBatch(
  messages: readonly MeasurementMessage[],
  database: MeasurementDatabase,
  log: MeasurementLog = (line) => console.log(line),
  orderDependencies: OrderEventDependencies | undefined = undefined,
): Promise<void> {
  const clients = new Map<string, ClientBatch>();

  for (const message of messages) {
    const parsed = QueueMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      log(JSON.stringify({
        message: 'measurement event discarded',
        kind: safeKind(message.body),
        reason: invalidReason(message.body),
        count: 1,
      }));
      message.ack();
      continue;
    }

    let client = clients.get(parsed.data.clientId);
    if (!client) {
      client = { messages: [], tables: new Map(), orderEvents: [] };
      clients.set(parsed.data.clientId, client);
    }
    client.messages.push(message);
    if ('kind' in parsed.data) {
      client.orderEvents.push(parsed.data);
      continue;
    }
    const mapped = mapEvent(EventEnvelopeSchema.parse(parsed.data.envelope));
    const rows = client.tables.get(mapped.table) ?? [];
    rows.push(mapped.row);
    client.tables.set(mapped.table, rows);
  }

  for (const [clientId, client] of clients) {
    try {
      await database.transaction(async (transaction) => {
        await transaction.setClient(clientId);
        for (const table of MEASUREMENT_TABLES) {
          const rows = client.tables.get(table);
          if (rows && rows.length > 0) await transaction.insert(table, rows);
        }
        for (const orderEvent of client.orderEvents) {
          if (!orderDependencies) throw new TypeError('order event dependencies are unavailable');
          await consumeOrderEvent(orderEvent, transaction, orderDependencies);
        }
      });
      for (const message of client.messages) message.ack();
    } catch (error) {
      log(JSON.stringify({
        message: 'measurement transaction failed',
        clientId,
        count: client.messages.length,
        // The error's class and code only: a message can echo event data, and a log line never carries it.
        reason: error instanceof Error ? error.name : 'unknown',
        code: typeof (error as { code?: unknown } | null)?.code === 'string' ? (error as { code: string }).code : null,
      }));
      for (const message of client.messages) message.retry();
    }
  }
}
