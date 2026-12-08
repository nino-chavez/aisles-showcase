import { describe, expect, it, vi } from 'vitest';

import { runUnderSpendGuard } from '../../src/compile/spend-guard.js';

describe('runUnderSpendGuard', () => {
  it('returns budget_refused without making the provider call', async () => {
    const providerCall = vi.fn(async () => 'unreachable');
    const reserve = vi.fn(async () => false);

    const result = await runUnderSpendGuard(
      { reserve },
      providerCall,
      3,
    );

    expect(result).toEqual({ ok: false, reason: 'budget_refused' });
    expect(reserve).toHaveBeenCalledOnce();
    expect(reserve).toHaveBeenCalledWith(3);
    expect(providerCall).not.toHaveBeenCalled();
  });

  it('reserves one permitted attempt by default', async () => {
    const reserve = vi.fn(async () => true);

    await runUnderSpendGuard({ reserve }, async () => 'synthetic-result');

    expect(reserve).toHaveBeenCalledWith(1);
  });
});
