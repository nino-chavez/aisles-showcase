export interface AccountContextInput {
  signedIn: boolean;
  hasCompanyLocation: boolean;
  completedOrders?: number;
  hasContractPricing?: boolean;
  paymentTerms?: 'prepaid' | 'net';
  daysSinceLastOrder?: number;
  usualIntervalDays?: number;
}

export interface AccountBand {
  id: 'account_state' | 'order_history_band' | 'contract_pricing' | 'payment_terms' | 'reorder_due';
  value: string;
}

function nonnegativeInteger(value: number | undefined): value is number {
  return value !== undefined && Number.isInteger(value) && value >= 0;
}

/**
 * Converts server-derived B2B account facts into the closed landing vocabulary.
 * Reorder status uses the location's due day: before is not due, the due day is
 * due soon, and a later day is overdue.
 */
export function bandAccount(input: AccountContextInput): AccountBand[] {
  if (!input.signedIn) return [{ id: 'account_state', value: 'prospect' }];
  if (!input.hasCompanyLocation) return [];

  const bands: AccountBand[] = [{
    id: 'account_state',
    value: input.completedOrders === 0 ? 'new_account' : 'buyer',
  }];

  if (nonnegativeInteger(input.completedOrders)) {
    bands.push({
      id: 'order_history_band',
      value: input.completedOrders === 0 ? '0'
        : input.completedOrders <= 5 ? '1-5'
          : input.completedOrders <= 20 ? '6-20' : '21+',
    });
  }
  if (input.hasContractPricing !== undefined) {
    bands.push({ id: 'contract_pricing', value: input.hasContractPricing ? 'yes' : 'no' });
  }
  if (input.paymentTerms !== undefined) bands.push({ id: 'payment_terms', value: input.paymentTerms });
  if (nonnegativeInteger(input.daysSinceLastOrder) && nonnegativeInteger(input.usualIntervalDays) && input.usualIntervalDays > 0) {
    bands.push({
      id: 'reorder_due',
      value: input.daysSinceLastOrder < input.usualIntervalDays ? 'not_due'
        : input.daysSinceLastOrder === input.usualIntervalDays ? 'due_soon' : 'overdue',
    });
  }
  return bands;
}
