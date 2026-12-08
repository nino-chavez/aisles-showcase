import { z } from 'zod';

import { decodeAssignmentSalt } from '../adapter/assignment.js';
import { ConnectorConfigSchema } from '../contracts/commerce-connector.js';
import { WarehouseOrderClientSettingsSchema } from './warehouse-feed.js';

const AssignmentSaltSchema = z.string().min(1).superRefine((value, ctx) => {
  try { decodeAssignmentSalt(value); } catch { ctx.addIssue({ code: 'custom', message: 'assignment salt must be a 32-byte base64url value' }); }
});

/** The one parser for the two edge order-source settings. An absent setting means no clients; a present one must be whole-valid. */
export const ShopifyClientConnectorsSchema = z.record(z.string().min(1), z.object({
  shop: z.string().min(1),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  storefrontPrivateToken: z.string().min(1),
  apiVersion: z.string().regex(/^\d{4}-\d{2}$/),
  config: ConnectorConfigSchema,
  assignmentSalt: AssignmentSaltSchema,
}).strict());

export const WarehouseOrderClientsSchema = z.record(z.string().min(1), WarehouseOrderClientSettingsSchema.extend({
  assignmentSalt: AssignmentSaltSchema,
}));

function parseSetting<T>(value: unknown, schema: z.ZodType<T>): T | null | undefined {
  if (value === undefined) return {} as T;
  if (typeof value !== 'string') return undefined;
  try { const parsed = schema.safeParse(JSON.parse(value)); return parsed.success ? parsed.data : undefined; } catch { return undefined; }
}

export function configuredOrderSource(settings: { SHOPIFY_CLIENT_CONNECTORS?: unknown; WAREHOUSE_ORDER_CLIENTS?: unknown }, clientId: string): 'checkout' | 'warehouse' | null {
  const checkout = parseSetting(settings.SHOPIFY_CLIENT_CONNECTORS, ShopifyClientConnectorsSchema);
  const warehouse = parseSetting(settings.WAREHOUSE_ORDER_CLIENTS, WarehouseOrderClientsSchema);
  if (checkout === undefined || checkout === null || warehouse === undefined || warehouse === null) return null;
  const hasCheckout = clientId in checkout;
  const hasWarehouse = clientId in warehouse;
  return hasCheckout === hasWarehouse ? null : hasCheckout ? 'checkout' : 'warehouse';
}
