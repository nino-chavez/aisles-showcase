import type { RuleBaseline } from '../contracts/brand-config.js';
import type { DecisionProvider } from '../contracts/decision-provider.js';
import { evaluateRuleBaseline } from './rule-baseline.js';

export function ruleBaselineProvider(config: RuleBaseline): DecisionProvider {
  return {
    id: 'rule-baseline',
    version: config.version,
    async classify(request) {
      // 04-contracts.md:162 binds every RuleBaseline to its client record.
      if (request.clientId !== config.clientId) throw 'provider_failed';
      const signals = Object.fromEntries(request.signals.map(({ id, value }) => [id, value]));
      const result = evaluateRuleBaseline(config, signals);
      if (!result.ok) throw 'provider_failed';

      return {
        state: result.state,
        probabilities: result.probabilities,
        certainty: result.certainty,
      };
    },
    // QUESTION: 04 names rule-baseline as a DecisionProvider but does not say
    // which methods it serves. This baseline only classifies intent.
    async choose() {
      throw 'provider_failed';
    },
    async score() {
      throw 'provider_failed';
    },
  };
}
