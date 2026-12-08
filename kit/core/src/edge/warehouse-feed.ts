import { z } from 'zod';

import { warehouseOrderFacts, parseWarehouseOrders, type WarehouseOrderMappingSettings } from '../contracts/warehouse-orders.js';
import { queuedOrderEvent, type EventQueue } from './events.js';

export const WarehouseOrderClientSettingsSchema = z.object({
  storefrontChannel: z.string().min(1),
  currency: z.string().regex(/^[A-Z]{3}$/),
  assignmentSalt: z.string().min(1),
}).strict();
export type WarehouseOrderClientSettings = z.infer<typeof WarehouseOrderClientSettingsSchema>;

export interface WarehouseFeedDependencies {
  clients: Readonly<Record<string, WarehouseOrderClientSettings>>;
  orders: {
    get(key: string): Promise<{ text(): Promise<string> } | null>;
    put(key: string, body: string): Promise<unknown>;
    list(options: { prefix: string; cursor?: string }): Promise<{ objects: readonly { key: string }[]; truncated: boolean; cursor?: string }>;
  };
  events: EventQueue;
  log?(line: string): void;
}

export interface WarehouseFeedResult { files: number; enqueued: number; invalid: number; }

export async function pullWarehouseOrders(dependencies: WarehouseFeedDependencies): Promise<WarehouseFeedResult> {
  let files = 0;
  let enqueued = 0;
  let invalid = 0;
  for (const [clientId, settings] of Object.entries(dependencies.clients)) {
    const prefix = `clients/${clientId}/inbound/orders/`;
    let cursor: string | undefined;
    do {
      const listed = await dependencies.orders.list({ prefix, cursor });
      cursor = listed.truncated ? listed.cursor : undefined;
      for (const object of listed.objects) {
        if (!object.key.endsWith('.ndjson')) continue;
        const fileName = object.key.slice(prefix.length);
        const marker = `clients/${clientId}/inbound/processed/${fileName}`;
        if (await dependencies.orders.get(marker)) continue;
        const body = await dependencies.orders.get(object.key);
        if (!body) continue;
        const parsed = parseWarehouseOrders(await body.text());
        invalid += parsed.invalidCount;
        const messages = parsed.rows.map((row) => queuedOrderEvent(clientId, {
          orderRef: row.orderRef,
          topic: 'warehouse',
          dedupeKey: `warehouse:${row.orderRef}:${row.updatedAt}`,
          facts: warehouseOrderFacts(row, settings satisfies WarehouseOrderMappingSettings),
          updatedAt: row.updatedAt,
        }));
        for (let index = 0; index < messages.length; index += 100) {
          await dependencies.events.sendBatch(messages.slice(index, index + 100).map((body) => ({ body, contentType: 'json' })));
        }
        await dependencies.orders.put(marker, '');
        files += 1;
        enqueued += messages.length;
      }
    } while (cursor !== undefined);
  }
  dependencies.log?.(JSON.stringify({ message: 'warehouse orders pulled', files, enqueued, invalid }));
  return { files, enqueued, invalid };
}
