import type { RuleBaseline } from '../contracts/brand-config.js';

export type RuleBaselineConfigError =
  | { ok: false; error: 'missing_condition_values'; ruleId: string; conditionIndex: number }
  // QUESTION: 04 does not say how many values eq takes; it compares with one, so more is a config error.
  | { ok: false; error: 'eq_needs_one_value'; ruleId: string; conditionIndex: number }
  // Certainty divides by ln(k), which is 0 for one named state, so the evaluator needs at least two.
  | { ok: false; error: 'too_few_named_states' }
  | { ok: false; error: 'duplicate_state'; state: string }
  | { ok: false; error: 'missing_log_prior'; state: string };

export type RuleBaselineEvaluation = {
  ok: true;
  state: string;
  probabilities: Record<string, number>;
  certainty: number;
  firedRuleIds: string[];
  firedReasons: string[];
  // QUESTION: 04 defines no tie result. This reports whether config order chose
  // between equal maxima while retaining the first configured state.
  argmaxTied: boolean;
};

export type EvaluateRuleBaselineResult = RuleBaselineEvaluation | RuleBaselineConfigError;

function conditionHolds(
  condition: RuleBaseline['rules'][number]['when'][number],
  signals: Readonly<Record<string, string>>,
  ruleId: string,
  conditionIndex: number,
): boolean | RuleBaselineConfigError {
  const present = Object.prototype.hasOwnProperty.call(signals, condition.signal);

  if (condition.op === 'present') return present;
  if (condition.op === 'absent') return !present;

  // QUESTION: 04 does not define eq or in without values. Treating this as a
  // returned configuration error keeps a malformed rule from becoming a match.
  if (!condition.values || condition.values.length === 0) {
    return { ok: false, error: 'missing_condition_values', ruleId, conditionIndex };
  }
  if (condition.op === 'eq' && condition.values.length !== 1) {
    return { ok: false, error: 'eq_needs_one_value', ruleId, conditionIndex };
  }

  const value = signals[condition.signal];
  return condition.op === 'eq'
    ? value === condition.values[0]
    : condition.values.includes(value!);
}

export function evaluateRuleBaseline(
  config: RuleBaseline,
  signals: Readonly<Record<string, string>>,
): EvaluateRuleBaselineResult {
  for (const rule of config.rules) {
    for (let conditionIndex = 0; conditionIndex < rule.when.length; conditionIndex += 1) {
      const condition = rule.when[conditionIndex]!;
      if (condition.op === 'eq' || condition.op === 'in') {
        const checked = conditionHolds(condition, {}, rule.id, conditionIndex);
        if (typeof checked !== 'boolean') return checked;
      }
    }
  }

  const namedStates = config.states.filter((state) => state !== 'unclear');
  const seenStates = new Set<string>();
  for (const state of config.states) {
    if (seenStates.has(state)) return { ok: false, error: 'duplicate_state', state };
    seenStates.add(state);
  }
  if (namedStates.length < 2) return { ok: false, error: 'too_few_named_states' };
  for (const state of namedStates) {
    if (typeof config.logPrior[state] !== 'number') return { ok: false, error: 'missing_log_prior', state };
  }
  const scores = Object.fromEntries(namedStates.map((state) => [state, config.logPrior[state]])) as Record<string, number>;
  const firedRuleIds: string[] = [];
  const firedReasons: string[] = [];

  for (const rule of config.rules) {
    let fires = true;
    for (let conditionIndex = 0; conditionIndex < rule.when.length; conditionIndex += 1) {
      const condition = rule.when[conditionIndex]!;
      const holds = conditionHolds(condition, signals, rule.id, conditionIndex);
      if (typeof holds !== 'boolean') return holds;
      if (!holds) fires = false;
    }
    if (fires) {
      firedRuleIds.push(rule.id);
      firedReasons.push(rule.reason);
      for (const state of namedStates) {
        scores[state]! += rule.weights[state] ?? 0;
      }
    }
  }

  const scaledScores = namedStates.map((state) => scores[state]! / config.temperature);
  const maxScore = Math.max(...scaledScores);
  const exponentials = scaledScores.map((score) => Math.exp(score - maxScore));
  const total = exponentials.reduce((sum, value) => sum + value, 0);
  const probabilities = Object.fromEntries(namedStates.map((state, index) => [state, exponentials[index]! / total]));
  const entropy = namedStates.reduce((sum, state) => {
    const probability = probabilities[state]!;
    // 0 * ln(0) is taken as 0, the standard convention; without it an underflowed probability makes certainty NaN.
    return probability === 0 ? sum : sum - probability * Math.log(probability);
  }, 0);
  const certainty = 1 - entropy / Math.log(namedStates.length);
  const maximumProbability = Math.max(...Object.values(probabilities));
  const argmaxTied = Object.values(probabilities).filter((probability) => probability === maximumProbability).length > 1;
  const argmaxState = namedStates.find((state) => probabilities[state] === maximumProbability)!;

  return {
    ok: true,
    state: certainty < config.unclearBelow ? 'unclear' : argmaxState,
    probabilities,
    certainty,
    firedRuleIds,
    firedReasons,
    argmaxTied,
  };
}
