import { describe, expect, it } from 'vitest';

import {
  ConnectorConfigSchema,
  FrozenCatalogSnapshotSchema,
  PlatformEventSchema,
  ProductFactsSchema,
  attributesFor,
  priceBandFor,
} from '../../src/contracts/commerce-connector.js';
import type { ConnectorConfig } from '../../src/contracts/commerce-connector.js';

const config: ConnectorConfig = {
  currency: 'USD',
  priceBands: { budgetBelow: 1_000, midBelow: 5_000, premiumBelow: 10_000 },
  attributes: {
    color: { from: { tagPrefix: 'color:' }, values: ['red', 'blue'] },
    type: { from: { productType: true }, values: ['outerwear'] },
    maker: { from: { vendor: true }, values: ['synthetic-maker'] },
  },
  storefrontChannel: 'online-store',
};

describe('commerce connector contracts', () => {
  it('parses closed commerce facts and rejects invalid band thresholds', () => {
    expect(ConnectorConfigSchema.safeParse(config).success).toBe(true);
    expect(ProductFactsSchema.safeParse({ id: 'gid://shopify/Product/1', categories: ['summer'], inStock: true, priceBand: 'mid', attributes: { color: 'red' } }).success).toBe(true);
    expect(PlatformEventSchema.safeParse({ platform: 'shopify', topic: 'products/update', dedupeKey: 'event-1', shop: 'synthetic-shop.example', resourceId: 'gid://shopify/Product/1', receivedAt: '2026-09-28T12:00:00.000Z' }).success).toBe(true);
    expect(ConnectorConfigSchema.safeParse({ ...config, priceBands: { budgetBelow: 5_000, midBelow: 1_000, premiumBelow: 10_000 } }).success).toBe(false);
  });

  it('refuses duplicate product IDs, duplicate categories, and empty facts in a frozen catalog', () => {
    const product = { id: 'sku./?#', categories: ['category.one'], inStock: true, priceBand: 'mid', attributes: { material: 'steel' } } as const;
    expect(FrozenCatalogSnapshotSchema.safeParse({ snapshotId: 'catalog-1', products: [product] }).success).toBe(true);
    expect(FrozenCatalogSnapshotSchema.safeParse({ snapshotId: 'catalog-1', products: [product, product] }).success).toBe(false);
    expect(FrozenCatalogSnapshotSchema.safeParse({ snapshotId: 'catalog-1', products: [{ ...product, categories: ['category.one', 'category.one'] }] }).success).toBe(false);
    expect(ProductFactsSchema.safeParse({ ...product, id: '' }).success).toBe(false);
  });

  it('uses the lowest variant price for a closed price band', () => {
    expect(priceBandFor(999, config)).toBe('budget');
    expect(priceBandFor(1_000, config)).toBe('mid');
    expect(priceBandFor(5_000, config)).toBe('premium');
    expect(priceBandFor(10_000, config)).toBe('luxury');
  });

  it('keeps only configured attribute values', () => {
    expect(attributesFor({ tags: ['color:blue', 'color:green'], productType: 'outerwear', vendor: 'unknown-maker' }, config)).toEqual({ color: 'blue', type: 'outerwear' });
  });
});
