import { describe, expect, it } from 'vitest';

import { BrandConfigSchema, type TraitBands } from '../../src/contracts/brand-config.js';
import { kibbleBrandConfig } from '../../fixtures/reference/kibble/brand-config.js';
import { bandTraits } from '../../src/signals/traits.js';

const traitBands: TraitBands = {
  recencyBand: { recentThroughDays: 30, agingThroughDays: 90 },
  valueTier: { lowToMid: 100, midToHigh: 500 },
  nextOrder: { dueSoonWithinDays: 7 },
  lapsedAfterDays: 120,
  topCategoryValues: ['food', 'treats'],
};

describe('bandTraits', () => {
  it('pins inclusive recency, exclusive value, and next-order boundaries', () => {
    expect(bandTraits({ daysSinceLastOrder: 30, lifetimeValue: 99.99, daysUntilExpectedOrder: 0 }, traitBands)).toEqual([
      { id: 'recency_band', value: '0-30' }, { id: 'value_tier', value: 'low' }, { id: 'next_order', value: 'due_soon' },
    ]);
    expect(bandTraits({ daysSinceLastOrder: 31, lifetimeValue: 100, daysUntilExpectedOrder: 7 }, traitBands)).toEqual([
      { id: 'recency_band', value: '31-90' }, { id: 'value_tier', value: 'mid' }, { id: 'next_order', value: 'due_soon' },
    ]);
    expect(bandTraits({ daysSinceLastOrder: 90, lifetimeValue: 499.99, daysUntilExpectedOrder: 8 }, traitBands)).toEqual([
      { id: 'recency_band', value: '31-90' }, { id: 'value_tier', value: 'mid' }, { id: 'next_order', value: 'not_due' },
    ]);
    expect(bandTraits({ daysSinceLastOrder: 91, lifetimeValue: 500, daysUntilExpectedOrder: -1 }, traitBands)).toEqual([
      { id: 'recency_band', value: '91+' }, { id: 'value_tier', value: 'high' }, { id: 'next_order', value: 'overdue' },
    ]);
  });

  it('uses the configured order-count and customer-status rules', () => {
    expect(bandTraits({ orderCount: 0, daysSinceLastOrder: 999 }, traitBands)).toEqual([
      { id: 'order_count_band', value: '0' }, { id: 'customer_status', value: 'new' }, { id: 'recency_band', value: '91+' },
    ]);
    expect(bandTraits({ orderCount: 1, daysSinceLastOrder: 121 }, traitBands)).toEqual(expect.arrayContaining([{ id: 'customer_status', value: 'new' }]));
    expect(bandTraits({ orderCount: 2, daysSinceLastOrder: 120 }, traitBands)).toEqual(expect.arrayContaining([
      { id: 'order_count_band', value: '2-3' }, { id: 'customer_status', value: 'returning' },
    ]));
    expect(bandTraits({ orderCount: 4, daysSinceLastOrder: 121 }, traitBands)).toEqual(expect.arrayContaining([
      { id: 'order_count_band', value: '4+' }, { id: 'customer_status', value: 'lapsed' },
    ]));
  });

  it('drops an unknown category and omits absent or malformed fields', () => {
    expect(bandTraits({ topCategory: 'unknown', orderCount: -1, daysSinceLastOrder: 1.5 }, traitBands)).toEqual([]);
    expect(bandTraits({ topCategory: 'food' }, traitBands)).toEqual([{ id: 'top_category', value: 'food' }]);
  });
});

describe('BrandConfigSchema trait-band validation', () => {
  const base = {
    clientId: 'client', configVersion: '1', intentStates: [{ id: 'unclear', label: 'Unclear', testSentence: 'Default.' }], unclearBelow: 0.5,
    signals: [], cueSets: [], landing: { timeZone: 'UTC', routes: [], referrerClasses: [], utmAllow: { source: [], medium: [], campaign: [] }, searchCategories: [] },
    barredTags: { unclear: [] }, policy: { agencyMaximum: { freedom: 'fixed', capabilities: [] }, client: { freedom: 'fixed', capabilities: [] }, pageTypes: {} },
    consent: { required: false, source: { kind: 'cookie' } }, measurement: { holdoutShare: 0, saltRef: 'salt', conversionWindowDays: 0, refundWindowDays: 0, horizon: '2026-12-31', plannedZoneTests: 0 }, policies: [],
  };

  it('refuses trait bands without every closed external landing signal', () => {
    expect(BrandConfigSchema.safeParse({ ...base, traitBands }).success).toBe(false);
  });

  it('refuses a top-category vocabulary that differs from the configured categories', () => {
    const config = structuredClone(kibbleBrandConfig);
    config.traitBands!.topCategoryValues = ['not-a-kibble-category'];
    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });
});
