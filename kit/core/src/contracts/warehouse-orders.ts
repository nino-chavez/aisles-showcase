import { z } from 'zod';

import { decimalToMinorUnits, OrderFactsSchema, type OrderFacts } from './commerce-connector.js';

const CurrencySchema = z.string().regex(/^[A-Z]{3}$/, 'currency must be an ISO 4217 code');
const DecimalSchema = z.string().regex(/^\d+(?:\.\d{1,2})?$/, 'total must be a nonnegative two-decimal amount');

export const WarehouseOrderRowSchema = z.object({
  orderRef: z.string().min(1),
  placedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  currency: CurrencySchema,
  total: DecimalSchema,
  status: z.enum(['placed', 'cancelled', 'refunded']),
  channel: z.string().min(1),
  cartToken: z.string().min(1).nullable(),
  attributes: z.array(z.object({ name: z.string().min(1), value: z.string() })),
});
export type WarehouseOrderRow = z.infer<typeof WarehouseOrderRowSchema>;

export interface InvalidWarehouseOrderLine {
  line: number;
  reason: 'invalid_json' | 'invalid_row';
}

export interface ParsedWarehouseOrders {
  rows: WarehouseOrderRow[];
  invalidCount: number;
  invalidLines: InvalidWarehouseOrderLine[];
}

// The parser intentionally reports only line positions and a category. A warehouse line can contain shopper data in
// columns that the contract drops, so neither a parse error nor its input can become a loggable return value.
export function parseWarehouseOrders(ndjson: string): ParsedWarehouseOrders {
  const rows: WarehouseOrderRow[] = [];
  const invalidLines: InvalidWarehouseOrderLine[] = [];
  const lines = ndjson.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (line.length === 0 && index === lines.length - 1) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      invalidLines.push({ line: index + 1, reason: 'invalid_json' });
      continue;
    }
    const parsed = WarehouseOrderRowSchema.safeParse(value);
    if (!parsed.success) {
      invalidLines.push({ line: index + 1, reason: 'invalid_row' });
      continue;
    }
    rows.push(parsed.data);
  }
  return { rows, invalidCount: invalidLines.length, invalidLines };
}

export interface WarehouseOrderMappingSettings {
  storefrontChannel: string;
}

export function warehouseOrderFacts(
  row: WarehouseOrderRow,
  settings: WarehouseOrderMappingSettings,
): OrderFacts {
  const value = decimalToMinorUnits(row.total);
  if (value === null) throw new TypeError('warehouse order total has unsupported precision');
  return OrderFactsSchema.parse({
    ref: row.orderRef,
    placedAt: row.placedAt,
    value,
    currency: row.currency,
    status: row.status,
    cartKey: row.cartToken,
    joinToken: row.attributes.find((attribute) => attribute.name === '__aisles_join')?.value ?? null,
    channel: row.channel === settings.storefrontChannel ? 'storefront' : 'other',
  });
}
