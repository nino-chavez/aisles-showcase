import { z } from 'zod';

export const PriceBandSchema = z.enum(['budget', 'mid', 'premium', 'luxury']);
export type PriceBand = z.infer<typeof PriceBandSchema>;

const PriceBandsSchema = z.object({
  budgetBelow: z.number().int().nonnegative(),
  midBelow: z.number().int().nonnegative(),
  premiumBelow: z.number().int().nonnegative(),
}).superRefine((bands, ctx) => {
  if (bands.budgetBelow >= bands.midBelow || bands.midBelow >= bands.premiumBelow) {
    ctx.addIssue({ code: 'custom', message: 'price bands must increase from budget through premium' });
  }
});

const AttributeSourceSchema = z.union([
  z.object({ tagPrefix: z.string().min(1) }),
  z.object({ productType: z.literal(true) }),
  z.object({ vendor: z.literal(true) }),
]);

export const ConnectorConfigSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/, 'currency must be an ISO 4217 code'),
  priceBands: PriceBandsSchema,
  attributes: z.record(z.string(), z.object({ from: AttributeSourceSchema, values: z.array(z.string()) })),
  storefrontChannel: z.string().min(1),
});
export type ConnectorConfig = z.infer<typeof ConnectorConfigSchema>;

export const ProductFactsSchema = z.object({
  id: z.string().min(1),
  categories: z.array(z.string().min(1)),
  inStock: z.boolean(),
  priceBand: PriceBandSchema,
  attributes: z.record(z.string(), z.string()),
}).strict().superRefine((product, ctx) => {
  if (new Set(product.categories).size !== product.categories.length) {
    ctx.addIssue({ code: 'custom', path: ['categories'], message: 'product categories must be unique' });
  }
});
export type ProductFacts = z.infer<typeof ProductFactsSchema>;

/** The exact catalog material frozen into one compile source. Array order is catalog order. */
export const FrozenCatalogSnapshotSchema = z.object({
  snapshotId: z.string().min(1).max(256),
  products: z.array(ProductFactsSchema).min(1),
}).strict().superRefine((catalog, ctx) => {
  const seen = new Set<string>();
  for (const [index, product] of catalog.products.entries()) {
    if (seen.has(product.id)) {
      ctx.addIssue({ code: 'custom', path: ['products', index, 'id'], message: 'product IDs must be unique within a catalog snapshot' });
    }
    seen.add(product.id);
  }
});
export type FrozenCatalogSnapshot = z.infer<typeof FrozenCatalogSnapshotSchema>;

export const OrderFactsSchema = z.object({
  ref: z.string(),
  placedAt: z.iso.datetime(),
  value: z.number().int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/, 'currency must be an ISO 4217 code'),
  status: z.enum(['placed', 'cancelled', 'refunded']),
  cartKey: z.string().nullable(),
  joinToken: z.string().nullable(),
  channel: z.enum(['storefront', 'manual', 'draft', 'pos', 'other']),
});
export type OrderFacts = z.infer<typeof OrderFactsSchema>;

// Order sources supply decimal strings, and the kit stores values in minor units. The contract currently has no
// currency-exponent field, so every source uses the same two-decimal representation and refuses finer precision.
export function decimalToMinorUnits(amount: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

export const PlatformEventSchema = z.object({
  platform: z.string(),
  topic: z.string(),
  dedupeKey: z.string(),
  shop: z.string(),
  resourceId: z.string(),
  receivedAt: z.iso.datetime(),
});
export type PlatformEvent = z.infer<typeof PlatformEventSchema>;

export interface CommerceConnector {
  platform: string;
  version: string;
  catalogSnapshot(clientId: string): AsyncIterable<ProductFacts>;
  verifyWebhook(req: Request): Promise<PlatformEvent | null>;
  catalogChange(event: PlatformEvent): { kind: 'product' | 'category' | 'sku'; id: string } | null;
  cart(cartKey: string): Promise<{ key: string; joinToken: string | null }>;
  attachJoinToken(cartKey: string, token: string): Promise<void>;
  order(ref: string): Promise<OrderFacts>;
  ordersSince(since: string): AsyncIterable<OrderFacts>;
}

export interface ProductAttributeSource {
  tags: readonly string[];
  productType: string;
  vendor: string;
}

export function priceBandFor(minorUnits: number, config: ConnectorConfig): PriceBand {
  if (minorUnits < config.priceBands.budgetBelow) return 'budget';
  if (minorUnits < config.priceBands.midBelow) return 'mid';
  if (minorUnits < config.priceBands.premiumBelow) return 'premium';
  return 'luxury';
}

export function attributesFor(product: ProductAttributeSource, config: ConnectorConfig): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const [id, definition] of Object.entries(config.attributes)) {
    const source = definition.from;
    const candidates = 'tagPrefix' in source
      ? product.tags.filter((tag) => tag.startsWith(source.tagPrefix)).map((tag) => tag.slice(source.tagPrefix.length))
      : 'productType' in source ? [product.productType] : [product.vendor];
    const value = candidates.find((candidate) => definition.values.includes(candidate));
    if (value !== undefined) attributes[id] = value;
  }
  return attributes;
}
