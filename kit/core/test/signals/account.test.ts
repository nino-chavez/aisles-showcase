import { describe, expect, it } from 'vitest';

import { bandAccount } from '../../src/signals/account.js';

describe('bandAccount', () => {
  it('classifies anonymous visitors as prospects and omits every location-derived band', () => {
    expect(bandAccount({ signedIn: false, hasCompanyLocation: false, completedOrders: 21, hasContractPricing: true, paymentTerms: 'net', daysSinceLastOrder: 40, usualIntervalDays: 30 })).toEqual([
      { id: 'account_state', value: 'prospect' },
    ]);
  });

  it('omits all bands for a signed-in buyer without a selected company location', () => {
    expect(bandAccount({ signedIn: true, hasCompanyLocation: false })).toEqual([]);
  });

  it.each([
    [0, '0'], [1, '1-5'], [5, '1-5'], [6, '6-20'], [20, '6-20'], [21, '21+'],
  ] as const)('bands %i completed location orders as %s', (completedOrders, value) => {
    expect(bandAccount({ signedIn: true, hasCompanyLocation: true, completedOrders })).toEqual([
      { id: 'account_state', value: completedOrders === 0 ? 'new_account' : 'buyer' },
      { id: 'order_history_band', value },
    ]);
  });

  it('preserves contract-pricing and payment-term values and omits missing inputs', () => {
    expect(bandAccount({ signedIn: true, hasCompanyLocation: true, hasContractPricing: false, paymentTerms: 'prepaid' })).toEqual([
      { id: 'account_state', value: 'buyer' },
      { id: 'contract_pricing', value: 'no' },
      { id: 'payment_terms', value: 'prepaid' },
    ]);
    expect(bandAccount({ signedIn: true, hasCompanyLocation: true, hasContractPricing: true, paymentTerms: 'net' })).toEqual(expect.arrayContaining([
      { id: 'contract_pricing', value: 'yes' }, { id: 'payment_terms', value: 'net' },
    ]));
    expect(bandAccount({ signedIn: true, hasCompanyLocation: true })).toEqual([{ id: 'account_state', value: 'buyer' }]);
  });

  it('uses the usual interval boundary for reorder status and omits an unknown or invalid interval', () => {
    expect(bandAccount({ signedIn: true, hasCompanyLocation: true, daysSinceLastOrder: 29, usualIntervalDays: 30 })).toEqual(expect.arrayContaining([{ id: 'reorder_due', value: 'not_due' }]));
    expect(bandAccount({ signedIn: true, hasCompanyLocation: true, daysSinceLastOrder: 30, usualIntervalDays: 30 })).toEqual(expect.arrayContaining([{ id: 'reorder_due', value: 'due_soon' }]));
    expect(bandAccount({ signedIn: true, hasCompanyLocation: true, daysSinceLastOrder: 31, usualIntervalDays: 30 })).toEqual(expect.arrayContaining([{ id: 'reorder_due', value: 'overdue' }]));
    expect(bandAccount({ signedIn: true, hasCompanyLocation: true, daysSinceLastOrder: 30 })).toEqual([{ id: 'account_state', value: 'buyer' }]);
    expect(bandAccount({ signedIn: true, hasCompanyLocation: true, daysSinceLastOrder: 30, usualIntervalDays: 0 })).toEqual([{ id: 'account_state', value: 'buyer' }]);
  });
});
