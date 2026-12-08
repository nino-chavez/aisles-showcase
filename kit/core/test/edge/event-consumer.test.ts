import { describe, expect, it, vi } from 'vitest';

import type { EventEnvelope } from '../../src/contracts/events.js';
import type { BrandConfig } from '../../src/contracts/brand-config.js';
import type { CommerceConnector, OrderFacts } from '../../src/contracts/commerce-connector.js';
import { hashCartKey } from '../../src/adapter/assignment.js';
import {
  consumeMeasurementBatch,
  type CartLinkMatch,
  type MeasurementDatabase,
  type MeasurementMessage,
  type MeasurementRow,
  type MeasurementTable,
  type OutcomeUpdate,
} from '../../src/edge/event-consumer.js';
import { queuedEvent, queuedOrderEvent } from '../../src/edge/events.js';
import { clonedMeasurementEvents } from '../fixtures/measurement-events.js';

type Operation =
  | { type: 'set_client'; clientId: string }
  | { type: 'insert'; table: MeasurementTable; rows: readonly MeasurementRow[] }
  | { type: 'find_token'; joinToken: string }
  | { type: 'find_key'; cartKey: string }
  | { type: 'insert_outcome'; orderRef: string }
  | { type: 'update_outcome'; update: OutcomeUpdate };

class FakeDatabase implements MeasurementDatabase {
  readonly transactions: Operation[][] = [];
  readonly linksByToken = new Map<string, CartLinkMatch>();
  readonly linksByKey = new Map<string, CartLinkMatch>();
  readonly outcomes = new Map<string, Record<string, unknown>>();

  constructor(private readonly failedClients = new Set<string>()) {}

  async transaction(work: Parameters<MeasurementDatabase['transaction']>[0]): Promise<void> {
    const operations: Operation[] = [];
    this.transactions.push(operations);
    let clientId = '';
    await work({
      setClient: async (nextClientId) => {
        clientId = nextClientId;
        operations.push({ type: 'set_client', clientId });
      },
      insert: async (table, rows) => {
        operations.push({ type: 'insert', table, rows });
        if (this.failedClients.has(clientId)) throw new Error('synthetic transaction failure');
      },
      findCartLinkByToken: async (joinToken) => {
        operations.push({ type: 'find_token', joinToken });
        return this.linksByToken.get(joinToken) ?? null;
      },
      findCartLinkByKey: async (cartKey) => {
        operations.push({ type: 'find_key', cartKey });
        return this.linksByKey.get(cartKey) ?? null;
      },
      insertOutcome: async (outcome) => {
        operations.push({ type: 'insert_outcome', orderRef: outcome.orderRef });
        const key = `${outcome.orderRef}:${outcome.placedAt}`;
        if (this.outcomes.has(key)) return false;
        this.outcomes.set(key, outcome);
        return true;
      },
      updateOutcome: async (update) => {
        operations.push({ type: 'update_outcome', update });
        const key = `${update.orderRef}:${update.placedAt}`;
        const outcome = this.outcomes.get(key)!;
        if (outcome.status !== 'matured' && (outcome.status !== update.status || outcome.value !== update.value)) {
          this.outcomes.set(key, { ...outcome, ...update });
        }
      },
    });
  }
}

function message(body: unknown) {
  return {
    body,
    ack: vi.fn(),
    retry: vi.fn(),
  } satisfies MeasurementMessage;
}

const assignmentSalt = new Uint8Array(32).fill(1);
const baseOrder: OrderFacts = {
  ref: 'gid://shopify/Order/42',
  placedAt: '2026-09-29T16:00:00.000Z',
  value: 1_299,
  currency: 'USD',
  status: 'placed',
  cartKey: 'cart-token-1',
  joinToken: 'join-token-1',
  channel: 'storefront',
};

function orderDependencies(order: OrderFacts | (() => Promise<OrderFacts>)) {
  const connector = {
    platform: 'shopify',
    version: 'synthetic',
    async *catalogSnapshot() {},
    verifyWebhook: async () => null,
    catalogChange: () => null,
    cart: async () => ({ key: 'not-used', joinToken: null }),
    attachJoinToken: async () => undefined,
    order: typeof order === 'function' ? order : async () => order,
    async *ordersSince() {},
  } satisfies CommerceConnector;
  return {
    shopifyConnector: () => connector,
    assignmentSalt: () => assignmentSalt,
    activeConfig: async () => ({
      measurement: { conversionWindowDays: 7, refundWindowDays: 30, horizon: '2026-12-31' },
    } as BrandConfig),
  };
}

describe('measurement queue consumer', () => {
  it('groups rows by trusted client and table, with one transaction per client and the setting first', async () => {
    const database = new FakeDatabase();
    const session = clonedMeasurementEvents()[0]!;
    const exposure = clonedMeasurementEvents()[1]! as Extract<EventEnvelope, { kind: 'exposure' }>;
    const rest = clonedMeasurementEvents().slice(2);
    const secondExposure = structuredClone(exposure);
    secondExposure.event.requestId = 'request-2';
    const otherClient = structuredClone(rest[0]!);
    otherClient.event.clientId = 'client-b';
    const messages = [
      message(queuedEvent('client-a', session!)),
      message(queuedEvent('client-a', exposure!)),
      message(queuedEvent('client-a', secondExposure)),
      message(queuedEvent('client-b', otherClient)),
    ];

    await consumeMeasurementBatch(messages, database);

    expect(database.transactions).toHaveLength(2);
    expect(database.transactions[0]![0]).toEqual({ type: 'set_client', clientId: 'client-a' });
    expect(database.transactions[1]![0]).toEqual({ type: 'set_client', clientId: 'client-b' });
    expect(database.transactions[0]).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'insert', table: 'session_records' }),
      expect.objectContaining({ type: 'insert', table: 'exposures', rows: expect.arrayContaining([
        expect.objectContaining({ request_id: 'request-1', visitor_hash: 'visitor-hash-1', group: 'kit' }),
        expect.objectContaining({ request_id: 'request-2' }),
      ]) }),
    ]));
    expect(database.transactions[0]!.filter((operation) => operation.type === 'insert' && operation.table === 'exposures'))
      .toHaveLength(1);
  });

  it('writes null visitor attribution for an exposure from an older adapter', async () => {
    const database = new FakeDatabase();
    const exposure = structuredClone(clonedMeasurementEvents()[1]!) as { event: Record<string, unknown> };
    delete exposure.event.visitorHash;
    delete exposure.event.group;

    await consumeMeasurementBatch([message(queuedEvent('client-a', exposure as EventEnvelope))], database);

    const operation = database.transactions[0]!.find((item) => item.type === 'insert' && item.table === 'exposures');
    expect(operation).toMatchObject({
      type: 'insert',
      table: 'exposures',
      rows: [expect.objectContaining({ visitor_hash: null, group: null })],
    });
  });

  it('persists direct outcome traffic without defaulting a legacy event', async () => {
    const database = new FakeDatabase();
    const known = structuredClone(clonedMeasurementEvents().find((event) => event.kind === 'outcome')!);
    known.event.traffic = 'synthetic';
    const legacy = structuredClone(known);
    delete legacy.event.traffic;

    await consumeMeasurementBatch([
      message(queuedEvent('client-a', known)),
      message(queuedEvent('client-a', { ...legacy, event: { ...legacy.event, orderRef: 'legacy-order-hash' } })),
    ], database);

    const operation = database.transactions[0]!.find((item) => item.type === 'insert' && item.table === 'outcomes');
    expect(operation).toMatchObject({
      rows: expect.arrayContaining([
        expect.objectContaining({ order_ref: 'order-hash-1', traffic: 'synthetic' }),
        expect.objectContaining({ order_ref: 'legacy-order-hash', traffic: null }),
      ]),
    });
  });

  it.each(['session_record', 'exposure', 'cart_link', 'outcome'] as const)('break-check: persists %s location assignment hashes', async (kind) => {
    const database = new FakeDatabase();
    const assignments: readonly {
      assignmentUnit?: 'visitor' | 'location';
      unitHash?: string;
      expected: { assignment_unit: 'visitor' | 'location' | null; unit_hash: string | null };
    }[] = [
      { assignmentUnit: 'location', unitHash: 'location-hash', expected: { assignment_unit: 'location', unit_hash: 'location-hash' } },
      { assignmentUnit: 'visitor', expected: { assignment_unit: 'visitor', unit_hash: null } },
      { expected: { assignment_unit: null, unit_hash: null } },
    ];
    const messages = assignments.map((assignment) => {
      const envelope = clonedMeasurementEvents().find((event) => event.kind === kind)!;
      Object.assign(envelope.event as Record<string, unknown>, {
        ...(assignment.assignmentUnit === undefined ? {} : { assignmentUnit: assignment.assignmentUnit }),
        ...(assignment.unitHash === undefined ? {} : { unitHash: assignment.unitHash }),
      });
      return message(queuedEvent('client-a', envelope));
    });

    await consumeMeasurementBatch(messages, database);

    const tableByKind = {
      session_record: 'session_records',
      exposure: 'exposures',
      cart_link: 'cart_links',
      outcome: 'outcomes',
    } as const;
    const operation = database.transactions[0]!.find((item) => item.type === 'insert' && item.table === tableByKind[kind]);
    expect(operation).toMatchObject({
      type: 'insert',
      rows: assignments.map(({ expected }) => expect.objectContaining(expected)),
    });
  });

  it('discards assignment-unit pairs that violate the database invariant before insert', async () => {
    const database = new FakeDatabase();
    const log = vi.fn();
    const messages = (['session_record', 'exposure'] as const).flatMap((kind) => [
      { assignmentUnit: 'location' },
      { assignmentUnit: 'visitor', unitHash: 'location-hash' },
    ].map((assignment) => {
      const envelope = clonedMeasurementEvents().find((event) => event.kind === kind)!;
      Object.assign(envelope.event as Record<string, unknown>, assignment);
      return message({ clientId: 'client-a', envelope });
    }));

    await consumeMeasurementBatch(messages, database, log);

    expect(database.transactions).toHaveLength(0);
    for (const invalid of messages) {
      expect(invalid.ack).toHaveBeenCalledOnce();
      expect(invalid.retry).not.toHaveBeenCalled();
    }
    expect(log).toHaveBeenCalledTimes(4);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"reason":"invalid_event"'));
  });

  it('acks committed clients and retries every message in a failed client transaction', async () => {
    const database = new FakeDatabase(new Set(['client-b']));
    const first = clonedMeasurementEvents()[0]!;
    const second = structuredClone(clonedMeasurementEvents()[1]!);
    second.event.clientId = 'client-b';
    const committed = message(queuedEvent('client-a', first));
    const failed = message(queuedEvent('client-b', second));

    await consumeMeasurementBatch([committed, failed], database, vi.fn());

    expect(committed.ack).toHaveBeenCalledOnce();
    expect(committed.retry).not.toHaveBeenCalled();
    expect(failed.retry).toHaveBeenCalledOnce();
    expect(failed.ack).not.toHaveBeenCalled();
  });

  it('acks an invalid message and logs only its kind, reason, and count', async () => {
    const database = new FakeDatabase();
    const invalid = structuredClone(queuedEvent('client-a', clonedMeasurementEvents()[0]!)) as unknown as {
      clientId: string;
      envelope: { kind: string; event: Record<string, unknown> };
    };
    invalid.envelope.event.orderNotes = 'sensitive-content-must-not-appear';
    const discarded = message(invalid);
    const log = vi.fn();

    await consumeMeasurementBatch([discarded], database, log);

    expect(discarded.ack).toHaveBeenCalledOnce();
    expect(discarded.retry).not.toHaveBeenCalled();
    expect(database.transactions).toHaveLength(0);
    expect(log).toHaveBeenCalledWith(JSON.stringify({
      message: 'measurement event discarded',
      kind: 'session_record',
      reason: 'forbidden_event_data',
      count: 1,
    }));
    expect(log.mock.calls.flat().join(' ')).not.toContain('sensitive-content-must-not-appear');
  });

  it('joins Shopify orders by token, then cart key, and records an unjoined order when neither matches', async () => {
    const database = new FakeDatabase();
    database.linksByToken.set('join-token-1', { visitorHash: 'visitor-token', assignmentUnit: 'location', unitHash: 'location-hash', group: 'kit', traffic: 'synthetic' });
    database.linksByKey.set(await hashCartKey(assignmentSalt, 'cart-token-2'), { visitorHash: 'visitor-key', assignmentUnit: 'visitor', unitHash: null, group: 'control', traffic: 'shopper' });
    const byToken = message(queuedOrderEvent('client-a', { orderRef: 'event-1', topic: 'orders/create', dedupeKey: 'delivery-1' }));
    const byKey = message(queuedOrderEvent('client-a', { orderRef: 'event-2', topic: 'orders/create', dedupeKey: 'delivery-2' }));
    const unjoined = message(queuedOrderEvent('client-a', { orderRef: 'event-3', topic: 'orders/create', dedupeKey: 'delivery-3' }));
    const orders = [
      baseOrder,
      { ...baseOrder, ref: 'gid://shopify/Order/43', joinToken: null, cartKey: 'cart-token-2' },
      { ...baseOrder, ref: 'gid://shopify/Order/44', joinToken: null, cartKey: null },
    ];
    let next = 0;

    await consumeMeasurementBatch([byToken, byKey, unjoined], database, undefined, orderDependencies(async () => orders[next++]!));

    expect([...database.outcomes.values()]).toEqual(expect.arrayContaining([
      expect.objectContaining({ joinedBy: 'token', group: 'kit', visitorHash: 'visitor-token', assignmentUnit: 'location', unitHash: 'location-hash', traffic: 'synthetic' }),
      expect.objectContaining({ joinedBy: 'cartKey', group: 'control', visitorHash: 'visitor-key', assignmentUnit: 'visitor', traffic: 'shopper' }),
      expect.objectContaining({ joinedBy: null, group: null, visitorHash: null, traffic: null }),
    ]));
    const outcomes = [...database.outcomes.values()];
    expect(outcomes[1]).not.toHaveProperty('unitHash');
    expect(outcomes[2]).not.toHaveProperty('assignmentUnit');
    expect(outcomes[2]).not.toHaveProperty('unitHash');
    expect([byToken, byKey, unjoined].every(({ ack }) => ack.mock.calls.length === 1)).toBe(true);
  });

  it('acks non-storefront orders without an outcome', async () => {
    const database = new FakeDatabase();
    const order = message(queuedOrderEvent('client-a', { orderRef: 'event-1', topic: 'orders/create', dedupeKey: 'delivery-1' }));

    await consumeMeasurementBatch([order], database, undefined, orderDependencies({ ...baseOrder, channel: 'manual' }));

    expect(database.outcomes).toHaveLength(0);
    expect(order.ack).toHaveBeenCalledOnce();
  });

  it('updates only mutable outcome facts on a later order event', async () => {
    const database = new FakeDatabase();
    database.linksByToken.set('join-token-1', { visitorHash: 'visitor-token', assignmentUnit: 'visitor', unitHash: null, group: 'kit', traffic: 'synthetic' });
    const first = message(queuedOrderEvent('client-a', { orderRef: 'event-1', topic: 'orders/create', dedupeKey: 'delivery-1' }));
    const later = message(queuedOrderEvent('client-a', { orderRef: 'event-1', topic: 'orders/updated', dedupeKey: 'delivery-2' }));

    await consumeMeasurementBatch([first], database, undefined, orderDependencies(baseOrder));
    database.linksByToken.clear();
    await consumeMeasurementBatch([later], database, undefined, orderDependencies({ ...baseOrder, status: 'cancelled', value: 999 }));

    expect([...database.outcomes.values()][0]).toEqual(expect.objectContaining({ status: 'cancelled', value: 999, source: 'webhook', traffic: 'synthetic' }));
    expect(database.transactions[1]).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'update_outcome' }),
    ]));
  });

  it('records a reconcile as the source when it creates an outcome with the normal join', async () => {
    const database = new FakeDatabase();
    database.linksByToken.set('join-token-1', { visitorHash: 'visitor-token', assignmentUnit: 'visitor', unitHash: null, group: 'kit', traffic: 'shopper' });
    const reconcile = message(queuedOrderEvent('client-a', {
      orderRef: 'event-1', topic: 'reconcile', dedupeKey: 'reconcile:2026-09-29:event-1',
    }));

    await consumeMeasurementBatch([reconcile], database, undefined, orderDependencies(baseOrder));

    expect([...database.outcomes.values()][0]).toEqual(expect.objectContaining({
      joinedBy: 'token', group: 'kit', visitorHash: 'visitor-token', source: 'reconcile',
    }));
  });

  it('does not replace a webhook source when an unchanged reconcile sees the same order', async () => {
    const database = new FakeDatabase();
    const webhook = message(queuedOrderEvent('client-a', { orderRef: 'event-1', topic: 'orders/create', dedupeKey: 'delivery-1' }));
    const reconcile = message(queuedOrderEvent('client-a', { orderRef: 'event-1', topic: 'reconcile', dedupeKey: 'reconcile:2026-09-29:event-1' }));

    await consumeMeasurementBatch([webhook], database, undefined, orderDependencies(baseOrder));
    await consumeMeasurementBatch([reconcile], database, undefined, orderDependencies(baseOrder));

    expect([...database.outcomes.values()][0]).toEqual(expect.objectContaining({ source: 'webhook', status: 'pending', value: 1_299 }));
  });

  it('updates a refunded order from reconciliation and leaves a matured outcome final', async () => {
    const database = new FakeDatabase();
    const webhook = message(queuedOrderEvent('client-a', { orderRef: 'event-1', topic: 'orders/create', dedupeKey: 'delivery-1' }));
    const refund = message(queuedOrderEvent('client-a', { orderRef: 'event-1', topic: 'reconcile', dedupeKey: 'reconcile:2026-09-29:event-1' }));

    await consumeMeasurementBatch([webhook], database, undefined, orderDependencies(baseOrder));
    await consumeMeasurementBatch([refund], database, undefined, orderDependencies({ ...baseOrder, status: 'refunded' }));
    expect([...database.outcomes.values()][0]).toEqual(expect.objectContaining({ status: 'refunded', source: 'reconcile' }));

    const key = [...database.outcomes.keys()][0]!;
    database.outcomes.set(key, { ...database.outcomes.get(key), status: 'matured', source: 'webhook', value: 1_299 });
    const placed = message(queuedOrderEvent('client-a', { orderRef: 'event-1', topic: 'orders/create', dedupeKey: 'delivery-2' }));
    const laterRefund = message(queuedOrderEvent('client-a', { orderRef: 'event-1', topic: 'reconcile', dedupeKey: 'reconcile:2026-09-30:event-1' }));
    await consumeMeasurementBatch([placed], database, undefined, orderDependencies(baseOrder));
    await consumeMeasurementBatch([laterRefund], database, undefined, orderDependencies({ ...baseOrder, status: 'refunded', value: 999 }));

    expect([...database.outcomes.values()][0]).toEqual(expect.objectContaining({ status: 'matured', source: 'webhook', value: 1_299 }));
  });

  it('retries an order event when its connector fails', async () => {
    const database = new FakeDatabase();
    const order = message(queuedOrderEvent('client-a', { orderRef: 'event-1', topic: 'orders/create', dedupeKey: 'delivery-1' }));

    await consumeMeasurementBatch([order], database, undefined, orderDependencies(async () => { throw new Error('synthetic connector failure'); }));

    expect(order.retry).toHaveBeenCalledOnce();
    expect(order.ack).not.toHaveBeenCalled();
  });
});
