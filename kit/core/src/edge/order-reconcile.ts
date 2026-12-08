import type { BrandConfig } from '../contracts/brand-config.js';
import type { CommerceConnector } from '../contracts/commerce-connector.js';
import { queuedOrderEvent, type EventQueue } from './events.js';

export interface OrderReconcileDependencies {
  clientIds: readonly string[];
  shopifyConnector(clientId: string): CommerceConnector | undefined;
  activeConfig(clientId: string): BrandConfig | Promise<BrandConfig>;
  events: EventQueue;
  now(): Date;
  log?(line: string): void;
}

export interface OrderReconcileResult {
  clientId: string;
  enqueued: number;
}

function errorCode(error: unknown): string | null {
  return typeof (error as { code?: unknown } | null)?.code === 'string'
    ? (error as { code: string }).code
    : null;
}

export async function reconcileOrders(dependencies: OrderReconcileDependencies): Promise<OrderReconcileResult[]> {
  const now = dependencies.now();
  const day = now.toISOString().slice(0, 10);
  const log = dependencies.log ?? ((line: string) => console.error(line));
  const results: OrderReconcileResult[] = [];

  for (const clientId of dependencies.clientIds) {
    let enqueued = 0;
    try {
      const connector = dependencies.shopifyConnector(clientId);
      if (!connector) throw new TypeError('order connector is not configured');
      const config = await dependencies.activeConfig(clientId);
      const since = new Date(now.getTime() - (config.measurement.refundWindowDays + 2) * 86_400_000).toISOString();
      let batch: ReturnType<typeof queuedOrderEvent>[] = [];

      for await (const facts of connector.ordersSince(since)) {
        if (facts.channel !== 'storefront') continue;
        batch.push(queuedOrderEvent(clientId, {
          orderRef: facts.ref,
          topic: 'reconcile',
          dedupeKey: `reconcile:${day}:${facts.ref}`,
        }));
        if (batch.length === 100) {
          await dependencies.events.sendBatch(batch.map((body) => ({ body, contentType: 'json' })));
          enqueued += batch.length;
          batch = [];
        }
      }

      if (batch.length > 0) {
        await dependencies.events.sendBatch(batch.map((body) => ({ body, contentType: 'json' })));
        enqueued += batch.length;
      }
    } catch (error) {
      log(JSON.stringify({
        message: 'order reconciliation failed',
        clientId,
        reason: error instanceof Error ? error.name : 'unknown',
        code: errorCode(error),
      }));
    }
    results.push({ clientId, enqueued });
  }

  return results;
}
