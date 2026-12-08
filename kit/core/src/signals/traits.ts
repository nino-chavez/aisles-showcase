import type { TraitBands } from '../contracts/brand-config.js';

export interface TraitRecord {
  orderCount?: number;
  daysSinceLastOrder?: number;
  lifetimeValue?: number;
  topCategory?: string;
  daysUntilExpectedOrder?: number;
}

export interface TraitBand {
  id: string;
  value: string;
}

function integer(value: number | undefined): value is number {
  return value !== undefined && Number.isInteger(value) && value >= 0;
}

function finite(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

/**
 * Bands raw CDP aggregates before they leave the store server. Recency upper
 * boundaries are inclusive; value boundaries are exclusive; a due date of
 * zero through dueSoonWithinDays is due soon and a negative date is overdue.
 */
export function bandTraits(record: TraitRecord, traitBands: TraitBands): TraitBand[] {
  const bands: TraitBand[] = [];
  if (integer(record.orderCount)) {
    const orderCount = record.orderCount;
    bands.push({ id: 'order_count_band', value: orderCount === 0 ? '0' : orderCount === 1 ? '1' : orderCount <= 3 ? '2-3' : '4+' });
    if (integer(record.daysSinceLastOrder)) {
      bands.push({
        id: 'customer_status',
        value: orderCount <= 1 ? 'new' : record.daysSinceLastOrder > traitBands.lapsedAfterDays ? 'lapsed' : 'returning',
      });
    }
  }
  if (integer(record.daysSinceLastOrder)) {
    const days = record.daysSinceLastOrder;
    bands.push({
      id: 'recency_band',
      value: days <= traitBands.recencyBand.recentThroughDays ? '0-30'
        : days <= traitBands.recencyBand.agingThroughDays ? '31-90' : '91+',
    });
  }
  if (finite(record.lifetimeValue)) {
    const value = record.lifetimeValue;
    bands.push({ id: 'value_tier', value: value < traitBands.valueTier.lowToMid ? 'low' : value < traitBands.valueTier.midToHigh ? 'mid' : 'high' });
  }
  if (record.topCategory !== undefined && traitBands.topCategoryValues.includes(record.topCategory)) {
    bands.push({ id: 'top_category', value: record.topCategory });
  }
  if (record.daysUntilExpectedOrder !== undefined && Number.isInteger(record.daysUntilExpectedOrder)) {
    const days = record.daysUntilExpectedOrder;
    bands.push({ id: 'next_order', value: days < 0 ? 'overdue' : days <= traitBands.nextOrder.dueSoonWithinDays ? 'due_soon' : 'not_due' });
  }
  return bands;
}
