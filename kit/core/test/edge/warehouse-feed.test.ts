import { describe, expect, it, vi } from 'vitest';

import { pullWarehouseOrders } from '../../src/edge/warehouse-feed.js';

const settings = { storefrontChannel: 'headless', currency: 'USD', assignmentSalt: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
const row = {
  orderRef: 'warehouse-42', placedAt: '2026-09-30T10:00:00.000Z', updatedAt: '2026-09-30T11:00:00.000Z',
  currency: 'USD', total: '36.00', status: 'placed', channel: 'headless', cartToken: 'cart-42', attributes: [{ name: '__aisles_join', value: 'join-42' }],
};

describe('warehouse order pull', () => {
  it('reads each unmarked R2 file, queues facts, then marks it after delivery', async () => {
    const objects = new Map([[`clients/client-a/inbound/orders/first.ndjson`, JSON.stringify(row)]]);
    const events = { sendBatch: vi.fn(async () => undefined) };
    const orders = {
      get: async (key: string) => objects.has(key) ? { text: async () => objects.get(key)! } : null,
      put: async (key: string, value: string) => { objects.set(key, value); },
      list: async ({ prefix }: { prefix: string }) => ({ objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })), truncated: false }),
    };

    await expect(pullWarehouseOrders({ clients: { 'client-a': settings }, orders, events })).resolves.toEqual({ files: 1, enqueued: 1, invalid: 0 });
    expect(events.sendBatch).toHaveBeenCalledWith([expect.objectContaining({
      body: expect.objectContaining({ topic: 'warehouse', dedupeKey: 'warehouse:warehouse-42:2026-09-30T11:00:00.000Z', updatedAt: row.updatedAt }),
    })]);
    await expect(pullWarehouseOrders({ clients: { 'client-a': settings }, orders, events })).resolves.toEqual({ files: 0, enqueued: 0, invalid: 0 });
  });
});
