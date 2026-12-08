import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';

import type { BrandConfig } from '../../src/contracts/brand-config.js';
import type { EdgeServices } from '../../src/edge/routes.js';
import { createEdgeWorker, servicesFromEnv } from '../../src/edge/worker.js';

const settings = { storefrontChannel: 'headless', currency: 'USD', assignmentSalt: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
const row = {
  orderRef: 'warehouse-42', placedAt: '2026-09-30T10:00:00.000Z', updatedAt: '2026-09-30T11:00:00.000Z',
  currency: 'USD', total: '36.00', status: 'placed', channel: 'headless', cartToken: null, attributes: [],
};

describe('warehouse feed Worker', () => {
  it('reads and marks an R2 file, then processes a duplicate dropped under a new name', async () => {
    const suffix = crypto.randomUUID();
    const first = `clients/client-a/inbound/orders/${suffix}-first.ndjson`;
    const second = `clients/client-a/inbound/orders/${suffix}-second.ndjson`;
    await env.EDGE_R2.put(first, JSON.stringify(row));
    const events = { sendBatch: vi.fn(async () => undefined) };
    const services = {
      events,
      warehouseClientSettings: () => ({ 'client-a': settings }),
      shopifyClientIds: () => [],
      shopifyConnector: () => undefined,
      assignmentSalt: () => new Uint8Array(32),
      activeConfig: async () => ({ measurement: { refundWindowDays: 30, conversionWindowDays: 7, horizon: '2026-12-31' } } as BrandConfig),
    } as Pick<EdgeServices, 'events' | 'warehouseClientSettings' | 'shopifyClientIds' | 'shopifyConnector' | 'assignmentSalt' | 'activeConfig'>;
    const worker = createEdgeWorker(() => services as EdgeServices);
    const kept: Promise<unknown>[] = [];
    const scheduled = async () => {
      await worker.scheduled({ cron: '23 * * * *', scheduledTime: Date.now(), type: 'scheduled', noRetry: () => undefined } as ScheduledController, env, { waitUntil: (promise) => kept.push(promise) });
      await Promise.all(kept.splice(0));
    };

    await scheduled();
    expect(events.sendBatch).toHaveBeenCalledTimes(1);
    await expect(env.EDGE_R2.get(`clients/client-a/inbound/processed/${suffix}-first.ndjson`)).resolves.not.toBeNull();
    await scheduled();
    expect(events.sendBatch).toHaveBeenCalledTimes(1);
    await env.EDGE_R2.put(second, JSON.stringify(row));
    await scheduled();
    expect(events.sendBatch).toHaveBeenCalledTimes(2);
  });

  it('refuses both source configurations for a client', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const services = servicesFromEnv({
        ...env,
        WAREHOUSE_ORDER_CLIENTS: JSON.stringify({ 'client-a': settings }),
      } as unknown as Cloudflare.Env)!;
      expect(services.shopifyClientIds!()).not.toContain('client-a');
      expect(services.warehouseClientSettings!()).not.toHaveProperty('client-a');
      expect(services.shopifyConnector!('client-a')).toBeUndefined();
      expect(services.assignmentSalt!('client-a')).toBeUndefined();
      expect(log).toHaveBeenCalledWith(JSON.stringify({ message: 'multiple order sources configured', clientId: 'client-a' }));
    } finally {
      log.mockRestore();
    }
  });
});
