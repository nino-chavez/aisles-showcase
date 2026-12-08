import { describe, expect, it, vi } from 'vitest';

import type { BrandConfig } from '../../src/contracts/brand-config.js';
import type { CommerceConnector, OrderFacts } from '../../src/contracts/commerce-connector.js';
import { QueueMessageSchema } from '../../src/edge/events.js';
import { reconcileOrders } from '../../src/edge/order-reconcile.js';

const NOW = new Date('2026-09-29T04:07:00.000Z');

function order(ref: string, channel: OrderFacts['channel'] = 'storefront'): OrderFacts {
  return {
    ref,
    placedAt: '2026-09-01T00:00:00.000Z',
    value: 1_299,
    currency: 'USD',
    status: 'placed',
    cartKey: null,
    joinToken: null,
    channel,
  };
}

function connector(orders: readonly OrderFacts[], since = vi.fn()): CommerceConnector {
  return {
    platform: 'shopify',
    version: 'synthetic',
    async *catalogSnapshot() {},
    verifyWebhook: async () => null,
    catalogChange: () => null,
    cart: async () => ({ key: 'not-used', joinToken: null }),
    attachJoinToken: async () => undefined,
    order: async () => { throw new Error('the reconcile consumer re-fetches queued orders'); },
    async *ordersSince(receivedSince) {
      since(receivedSince);
      yield* orders;
    },
  };
}

function config(refundWindowDays = 30): BrandConfig {
  return { measurement: { refundWindowDays } } as BrandConfig;
}

describe('daily order reconciliation', () => {
  it('queues storefront orders in batches of at most 100 with a bounded refund lookback', async () => {
    const since = vi.fn();
    const remainingStorefrontOrders = Array.from({ length: 250 }, (_, index) => order(`gid://shopify/Order/${index + 2}`));
    const sent: { body: unknown; contentType: 'json' }[][] = [];
    const sendBatch = vi.fn(async (messages: Iterable<{ body: unknown; contentType: 'json' }>) => { sent.push([...messages]); });

    const result = await reconcileOrders({
      clientIds: ['client-a'],
      shopifyConnector: () => connector([
        order('gid://shopify/Order/1'), order('gid://shopify/Order/pos', 'pos'), ...remainingStorefrontOrders,
      ], since),
      activeConfig: async () => config(),
      events: { sendBatch },
      now: () => NOW,
    });

    expect(result).toEqual([{ clientId: 'client-a', enqueued: 251 }]);
    expect(since).toHaveBeenCalledWith('2026-08-28T04:07:00.000Z');
    expect(sendBatch).toHaveBeenCalledTimes(3);
    expect(sent.every((batch) => batch.length <= 100)).toBe(true);
    const queued = sent.flat();
    expect(queued).toHaveLength(251);
    for (const message of queued) {
      expect(QueueMessageSchema.safeParse(message.body).success).toBe(true);
    }
    expect(queued[0]).toEqual({
      body: {
        kind: 'order_event',
        clientId: 'client-a',
        orderRef: 'gid://shopify/Order/1',
        topic: 'reconcile',
        dedupeKey: 'reconcile:2026-09-29:gid://shopify/Order/1',
      },
      contentType: 'json',
    });
  });

  it('logs only a failed client error class and code, then continues with the next client', async () => {
    const error = Object.assign(new Error('sensitive connector response'), { code: 'SHOPIFY_DOWN' });
    const log = vi.fn();
    const sendBatch = vi.fn(async () => undefined);
    const failed = {
      ...connector([]),
      async *ordersSince() { throw error; },
    } satisfies CommerceConnector;

    const result = await reconcileOrders({
      clientIds: ['client-a', 'client-b'],
      shopifyConnector: (clientId) => clientId === 'client-a' ? failed : connector([order('gid://shopify/Order/2')]),
      activeConfig: async () => config(),
      events: { sendBatch },
      now: () => NOW,
      log,
    });

    expect(result).toEqual([{ clientId: 'client-a', enqueued: 0 }, { clientId: 'client-b', enqueued: 1 }]);
    expect(sendBatch).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(JSON.stringify({
      message: 'order reconciliation failed', clientId: 'client-a', reason: 'Error', code: 'SHOPIFY_DOWN',
    }));
    expect(log.mock.calls[0]![0]).not.toContain('sensitive connector response');
  });
});
