import { expect, it } from 'vitest';

import { computeCost } from '../../src/analysis/cost.js';

it('computes recorded calls, tokens, cap refusals, and per-thousand visitor figures without currency', () => {
  expect(computeCost({
    visitors: 2,
    landings: [
      { landing: { outcome: 'ok', usage: { inputTokens: 10, outputTokens: 2 } } },
      { landing: { outcome: 'budget_refused' } },
    ],
    reclassifications: [{ usage: { inputTokens: 4, outputTokens: 1 } }],
  })).toEqual({
    notCausal: true,
    calls: { landings: 2, reclassifications: 1, total: 3, refusedByCap: 1 },
    tokens: { input: 14, output: 3, total: 17 },
    perThousandVisitors: { calls: 1500, inputTokens: 7000, outputTokens: 1500, totalTokens: 8500 },
  });
});
