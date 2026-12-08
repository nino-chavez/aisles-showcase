import { describe, expect, it } from 'vitest';

import { RuleBaselineSchema } from '../../src/contracts/brand-config.js';
import { evaluateRuleBaseline } from '../../src/providers/rule-baseline.js';
import oracle from '../../fixtures/oracle/rule_baseline.json';

const oracleConfig = RuleBaselineSchema.parse({ clientId: 'synthetic-client', ...oracle.config });

describe('evaluateRuleBaseline', () => {
  const edgeConfig = (overrides: Record<string, unknown>) => RuleBaselineSchema.parse({
    clientId: 'synthetic-client',
    version: 'synthetic-edge',
    states: ['alpha', 'beta', 'unclear'],
    logPrior: { alpha: 0, beta: 0, unclear: 0 },
    rules: [],
    temperature: 1,
    unclearBelow: 0.2,
    ...overrides,
  });

  it('keeps certainty finite when one probability underflows to zero', () => {
    // Synthetic config: a scaled gap of 1000 underflows beta to probability 0; 0 * ln(0) counts as 0, so certainty is 1.
    const result = evaluateRuleBaseline(edgeConfig({ logPrior: { alpha: 10, beta: 0, unclear: 0 }, temperature: 0.01 }), {});
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.certainty).toBe(1);
    expect(result.state).toBe('alpha');
  });

  it('returns config errors instead of silently wrong results', () => {
    // Synthetic configs, one defect each.
    expect(evaluateRuleBaseline(edgeConfig({ logPrior: { alpha: 0, unclear: 0 } }), {})).toEqual({ ok: false, error: 'missing_log_prior', state: 'beta' });
    expect(evaluateRuleBaseline(edgeConfig({ states: ['alpha', 'unclear'], logPrior: { alpha: 0, unclear: 0 } }), {})).toEqual({ ok: false, error: 'too_few_named_states' });
    expect(evaluateRuleBaseline(edgeConfig({ states: ['alpha', 'alpha', 'unclear'] }), {})).toEqual({ ok: false, error: 'duplicate_state', state: 'alpha' });
    const emptyEq = edgeConfig({ rules: [{ id: 'r-empty', when: [{ signal: 's', op: 'eq', values: [] }], weights: { alpha: 1 }, reason: 's' }] });
    expect(evaluateRuleBaseline(emptyEq, {})).toEqual({ ok: false, error: 'missing_condition_values', ruleId: 'r-empty', conditionIndex: 0 });
    const twoEq = edgeConfig({ rules: [{ id: 'r-two', when: [{ signal: 's', op: 'eq', values: ['a', 'b'] }], weights: { alpha: 1 }, reason: 's' }] });
    expect(evaluateRuleBaseline(twoEq, { s: 'b' })).toEqual({ ok: false, error: 'eq_needs_one_value', ruleId: 'r-two', conditionIndex: 0 });
  });

  it('names a state when certainty equals unclearBelow exactly', () => {
    // Synthetic config: two named states with equal scores give p = 0.5 each, so certainty is exactly 0.
    // 04 says 'unclear' only when certainty < unclearBelow, so unclearBelow = 0 must still name a state.
    const config = RuleBaselineSchema.parse({
      clientId: 'synthetic-client',
      version: 'synthetic-boundary',
      states: ['alpha', 'beta', 'unclear'],
      logPrior: { alpha: 0, beta: 0, unclear: 0 },
      rules: [],
      temperature: 1,
      unclearBelow: 0,
    });
    const result = evaluateRuleBaseline(config, {});
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.certainty).toBe(0);
    expect(result.state).not.toBe('unclear');
  });

  it('matches every independently generated oracle case', () => {
    expect(oracle.cases.length).toBeGreaterThan(0);

    for (const testCase of oracle.cases) {
      const result = evaluateRuleBaseline(oracleConfig, testCase.signals as unknown as Record<string, string>);

      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.state).toBe(testCase.expected.state);
      expect(result.firedRuleIds).toEqual(testCase.expected.firedRules);
      expect(result.certainty).toBeCloseTo(testCase.expected.certainty, 12);
      for (const [state, probability] of Object.entries(testCase.expected.probabilities)) {
        expect(result.probabilities[state]).toBeCloseTo(probability, 12);
      }
    }
  });

  it('treats the string false as a present signal', () => {
    const result = evaluateRuleBaseline(oracleConfig, {
      landing_page_type: 'product',
      referrer_class: 'email',
      cue_gift: 'true',
      search_present: 'false',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.firedRuleIds).not.toContain('r-no-search');
  });

  it('returns a config error when eq has no values', () => {
    const config: any = structuredClone(oracleConfig);
    delete config.rules[0]!.when[0]!.values;

    expect(evaluateRuleBaseline(config, {})).toEqual({
      ok: false,
      error: 'missing_condition_values',
      ruleId: 'r-product-landing',
      conditionIndex: 0,
    });
  });

  it('has a fixture that RuleBaselineSchema rejects', () => {
    const config: any = structuredClone(oracleConfig);
    config.temperature = 0;

    expect(RuleBaselineSchema.safeParse(config).success).toBe(false);
  });
});
