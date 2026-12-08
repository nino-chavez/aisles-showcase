import { describe, expect, it } from 'vitest';

import { orderedProductIds, type ProductOrderInput } from '../../src/adapter/product-order.js';
import type { LayoutTable } from '../../src/contracts/layout-table-and-pointer.js';

const catalog = ['product-a', 'product-b', 'product-c'];
const available = (productId: string) => productId !== 'product-b';
const table = {
  productOrder: { category: { deciding: ['product-c', 'gone-product', 'product-b'] } },
} as Pick<LayoutTable, 'productOrder'> as LayoutTable;
const pointer = {
  clientId: 'client', tableVersion: 'table', generation: 1, program: 'on' as const,
  programRun: null,
  zones: {} as Record<string, 'off' | 'current'>, zoneTests: [], snapshotId: 'snapshot',
};
const kit = { segment: 'table.1.deciding', state: 'deciding', table, pointer };

function order(overrides: Partial<ProductOrderInput> = {}): string[] {
  return orderedProductIds({ decision: kit, zone: 'category-listing.product-grid', categoryId: 'category', catalogOrder: catalog, isInStock: available, ...overrides });
}

describe('orderedProductIds', () => {
  it('uses the table order, then unlisted catalog products, and removes unavailable products', () => {
    expect(order()).toEqual(['product-c', 'product-a']);
  });

  it.each([
    ['the adapter is off', { decision: null }],
    ['a default request, such as a control visitor who carries the table and a state', { decision: { ...kit, segment: 'default' } }],
    ['no table', { decision: { ...kit, table: null } }],
    ['no state', { decision: { ...kit, state: null } }],
    ['the unclear request uses the default segment', { decision: { ...kit, state: 'unclear', segment: 'default', table: { ...table, productOrder: { category: { unclear: ['product-c','product-a'] } } } } }],
    ['the program is off', { decision: { ...kit, pointer: { ...pointer, program: 'off' as const } } }],
    ['the listing zone is switched off', { decision: { ...kit, pointer: { ...pointer, zones: { 'category-listing.product-grid': 'off' as const } } } }],
    ['a category missing from the table', { categoryId: 'other-category' }],
  ] as const)('uses catalog order when %s', (_case, overrides) => {
    expect(order(overrides as Partial<ProductOrderInput>)).toEqual(['product-a', 'product-c']);
  });

  it('never adds a table product that is absent from the catalog', () => {
    expect(order({ isInStock: () => true })).toEqual(['product-c', 'product-b', 'product-a']);
  });
});
