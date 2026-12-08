import { describe, expect, it } from 'vitest';

import { RuleBaselineSchema } from '../../src/contracts/brand-config.js';
import { ruleBaselineProvider } from '../../src/providers/rule-baseline-provider.js';
import oracle from '../../fixtures/oracle/rule_baseline.json';

const config = RuleBaselineSchema.parse({ clientId: 'synthetic-client', ...oracle.config });
const options = { timeoutMs: 100, budget: { reserve: async () => true } };

describe('ruleBaselineProvider', () => {
  it('classifies request signals with the configured baseline', async () => {
    const provider = ruleBaselineProvider(config);
    const signals = oracle.cases[1]!.signals as unknown as Record<string, string>;
    const result = await provider.classify({
      clientId: 'synthetic-client',
      configVersion: 'synthetic-config',
      states: config.states.map((id) => ({ id, testSentence: `Synthetic ${id} session.` })),
      signals: Object.entries(signals).map(([id, value]) => ({ id, value, meaning: `Synthetic ${id}.` })),
    }, options);

    expect(provider.id).toBe('rule-baseline');
    expect(provider.version).toBe(config.version);
    expect(result.state).toBe(oracle.cases[1]!.expected.state);
    expect(result.certainty).toBeCloseTo(oracle.cases[1]!.expected.certainty, 12);
    for (const [state, probability] of Object.entries(oracle.cases[1]!.expected.probabilities)) {
      expect(result.probabilities[state]).toBeCloseTo(probability, 12);
    }
  });

  it('rejects choose with provider_failed', async () => {
    const provider = ruleBaselineProvider(config);

    await expect(provider.choose([], options)).rejects.toBe('provider_failed');
  });

  it('rejects score with provider_failed', async () => {
    const provider = ruleBaselineProvider(config);

    await expect(provider.score([], options)).rejects.toBe('provider_failed');
  });

  it('refuses a classify request for another synthetic client', async () => {
    const provider = ruleBaselineProvider(config);

    await expect(provider.classify({
      clientId: 'other-synthetic-client',
      configVersion: 'synthetic-config',
      states: config.states.map((id) => ({ id, testSentence: `Synthetic ${id} session.` })),
      signals: [],
    }, options)).rejects.toBe('provider_failed');
  });
});
