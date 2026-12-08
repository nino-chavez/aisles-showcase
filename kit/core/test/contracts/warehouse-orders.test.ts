import { describe, expect, it } from 'vitest';

import {
  parseWarehouseOrders,
  warehouseOrderFacts,
} from '../../src/contracts/warehouse-orders.js';
import type { WarehouseOrderRow } from '../../src/contracts/warehouse-orders.js';

const row = {
  orderRef: 'warehouse-order-42',
  placedAt: '2026-09-30T10:00:00.000Z',
  updatedAt: '2026-09-30T11:00:00.000Z',
  currency: 'USD',
  total: '36.00',
  status: 'placed',
  channel: 'headless',
  cartToken: 'cart-token-42',
  attributes: [{ name: '__aisles_join', value: 'join-token-42' }],
} satisfies WarehouseOrderRow;

describe('warehouse order files', () => {
  it('keeps valid rows, reports invalid line categories, and never returns line content', () => {
    const result = parseWarehouseOrders([
      JSON.stringify({ ...row, warehouse_only: 'dropped' }),
      '{not-json',
      JSON.stringify({ ...row, orderRef: '', personal_note: 'private shopper note' }),
    ].join('\n'));

    expect(result.rows).toEqual([row]);
    expect(result.invalidCount).toBe(2);
    expect(result.invalidLines).toEqual([
      { line: 2, reason: 'invalid_json' },
      { line: 3, reason: 'invalid_row' },
    ]);
    expect(JSON.stringify(result)).not.toContain('private shopper note');
    expect(JSON.stringify(result)).not.toContain('{not-json');
  });

  it('maps join, cart, decimal, and storefront facts from a warehouse row', () => {
    expect(warehouseOrderFacts(row, { storefrontChannel: 'headless' })).toEqual({
      ref: 'warehouse-order-42',
      placedAt: '2026-09-30T10:00:00.000Z',
      value: 3_600,
      currency: 'USD',
      status: 'placed',
      cartKey: 'cart-token-42',
      joinToken: 'join-token-42',
      channel: 'storefront',
    });
    expect(warehouseOrderFacts({ ...row, channel: 'retail' }, { storefrontChannel: 'headless' }).channel).toBe('other');
  });
});
