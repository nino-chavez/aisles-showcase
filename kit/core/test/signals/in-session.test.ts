import { describe, expect, it } from 'vitest';

import { SignalDefSchema } from '../../src/contracts/brand-config.js';
import {
  PageFactSchema,
  defaultInSessionSignalDefs,
  sessionBands,
  type PageFact,
} from '../../src/signals/in-session.js';

const at = '2026-09-30T12:00:00.000Z';

function fact(overrides: Partial<PageFact> = {}): PageFact {
  return {
    pageType: 'category',
    productKey: null,
    categoryKey: 'kitchen',
    searched: false,
    filtered: false,
    sorted: false,
    cartAction: 'none',
    checkoutStarted: false,
    at,
    ...overrides,
  };
}

function bands(facts: readonly PageFact[]): Record<string, string> {
  return Object.fromEntries(sessionBands(facts).map(({ id, value }) => [id, value]));
}

describe('in-session signals', () => {
  it('accepts only the page-fact extract and excludes raw storefront data', () => {
    expect(PageFactSchema.safeParse(fact()).success).toBe(true);
    expect(PageFactSchema.safeParse({ ...fact(), searchText: 'private search' }).success).toBe(false);
    expect(PageFactSchema.safeParse({ ...fact(), query: 'sort=price' }).success).toBe(false);
    expect(PageFactSchema.safeParse({ ...fact(), productKey: 'item-a', categoryKey: 'kitchen' }).success).toBe(false);
    expect(PageFactSchema.safeParse({ ...fact(), productKey: null, categoryKey: null, pageType: 'home' }).success).toBe(true);
  });

  it('maps every lower and upper band boundary', () => {
    expect(bands([])).toEqual({
      product_views: '0', distinct_products: '0', category_revisits: 'none', search_use: 'none',
      filter_sort_use: 'none', cart_state: 'empty', checkout_started: 'no', pages_in_session: '1', return_to_product: 'no', policy_pages: 'none',
    });
    expect(bands([fact({ productKey: 'a', categoryKey: null })]).product_views).toBe('1');
    expect(bands([fact({ productKey: 'a', categoryKey: null }), fact({ productKey: 'b', categoryKey: null })]).product_views).toBe('2-3');
    expect(bands(['a', 'b', 'c', 'd'].map((productKey) => fact({ productKey, categoryKey: null }))).product_views).toBe('4+');
    expect(bands(['a', 'b', 'c'].map((productKey) => fact({ productKey, categoryKey: null }))).distinct_products).toBe('2-3');
    expect(bands(['a', 'b', 'c', 'd'].map((productKey) => fact({ productKey, categoryKey: null }))).distinct_products).toBe('4+');
    expect(bands([fact(), fact()]).category_revisits).toBe('2');
    expect(bands([fact(), fact(), fact()]).category_revisits).toBe('3+');
    expect(bands([fact({ searched: true })]).search_use).toBe('searched');
    expect(bands([fact({ searched: true }), fact({ searched: true })]).search_use).toBe('refined');
    expect(bands([fact({ filtered: true })]).filter_sort_use).toBe('filtered');
    expect(bands([fact({ sorted: true })]).filter_sort_use).toBe('sorted');
    expect(bands([fact({ cartAction: 'add' })]).cart_state).toBe('has_items');
    expect(bands([fact({ cartAction: 'add' }), fact({ cartAction: 'remove' })]).cart_state).toBe('item_removed');
    expect(bands([fact({ cartAction: 'remove' }), fact({ cartAction: 'add' })]).cart_state).toBe('has_items');
    expect(bands([fact({ checkoutStarted: true })]).checkout_started).toBe('yes');
    expect(bands([fact(), fact()]).pages_in_session).toBe('2-3');
    expect(bands([fact(), fact(), fact(), fact()]).pages_in_session).toBe('4-7');
    expect(bands(Array.from({ length: 8 }, () => fact())).pages_in_session).toBe('8+');
  });

  it('recognizes a product only after the shopper leaves and returns to it', () => {
    expect(bands([fact({ productKey: 'a', categoryKey: null }), fact({ productKey: 'a', categoryKey: null })]).return_to_product).toBe('no');
    expect(bands([fact({ productKey: 'a', categoryKey: null }), fact(), fact({ productKey: 'a', categoryKey: null })]).return_to_product).toBe('yes');
  });

  it('bands delivery and returns visits without treating unrelated or older facts as policy visits', () => {
    expect(bands([fact()]).policy_pages).toBe('none');
    expect(bands([fact({ policyPage: 'none' })]).policy_pages).toBe('none');
    expect(bands([fact({ policyPage: 'delivery' })]).policy_pages).toBe('delivery');
    expect(bands([fact({ policyPage: 'returns' }), fact({ policyPage: 'returns' })]).policy_pages).toBe('returns');
    expect(bands([fact({ policyPage: 'delivery' }), fact({ policyPage: 'returns' })]).policy_pages).toBe('both');
    expect(PageFactSchema.safeParse({ ...fact(), policyPage: '/policies/returns?private=value' }).success).toBe(false);
    expect(PageFactSchema.safeParse({ ...fact(), policyPage: 'privacy' }).success).toBe(false);
  });

  it('ships the ten non-landing definitions with closed values', () => {
    const definitions = defaultInSessionSignalDefs(30);
    expect(SignalDefSchema.array().safeParse(definitions).success).toBe(true);
    expect(definitions.map(({ id }) => id)).toEqual([
      'product_views', 'distinct_products', 'category_revisits', 'search_use', 'filter_sort_use',
      'cart_state', 'checkout_started', 'pages_in_session', 'return_to_product', 'policy_pages',
    ]);
    expect(definitions.every(({ atLanding, retentionDays }) => !atLanding && retentionDays === 30)).toBe(true);
  });
});
