import {
  ProviderFailureSchema,
  ChoiceAnswerSchema,
  ScoreAnswerSchema,
  type BudgetHandle,
  type ChoiceAnswer,
  type ChoiceQuestion,
  type DecisionProvider,
  type ProviderFailure,
  type ScoreAnswer,
  type ScoreQuestion,
} from '../contracts/decision-provider.js';
import { withinScoreBatchLimits, type CompileQuestions } from './questions.js';
import { runUnderSpendGuard } from './spend-guard.js';

export interface CompileAnswers {
  candidates: ChoiceAnswer[];
  copy: ChoiceAnswer[];
  scores: ScoreAnswer[];
}

export type AskResult =
  | { ok: true; answers: CompileAnswers }
  | { ok: false; reason: ProviderFailure };

export interface AskInput {
  provider: DecisionProvider;
  budget: BudgetHandle;
  questions: CompileQuestions;
  timeoutMs: number;
  signal?: AbortSignal;
  permittedAttempts?: number;
}

export type CompileProviderPhase = 'candidates' | 'copy' | 'scores';

export type AskPhaseResult =
  | { ok: true; phase: CompileProviderPhase; answers: ChoiceAnswer[] | ScoreAnswer[] }
  | { ok: false; reason: ProviderFailure };

/** Fresh and journaled answers cross the same runtime and closed-choice boundary. */
export function validatePhaseAnswers(questions: CompileQuestions, phase: CompileProviderPhase, value: unknown): boolean {
  if (phase === 'scores') {
    const parsed = ScoreAnswerSchema.array().safeParse(value);
    return parsed.success && validScoreAnswers(questions.scores, parsed.data);
  }
  const parsed = ChoiceAnswerSchema.array().safeParse(value);
  return parsed.success && validChoiceAnswers(questions[phase], parsed.data);
}

function failureReason(error: unknown): ProviderFailure {
  const direct = ProviderFailureSchema.safeParse(error);
  if (direct.success) return direct.data;
  if (typeof error === 'object' && error !== null && 'reason' in error) {
    const nested = ProviderFailureSchema.safeParse(error.reason);
    if (nested.success) return nested.data;
  }
  return 'provider_failed';
}

function validChoiceAnswers(
  questions: readonly ChoiceQuestion[],
  answers: readonly ChoiceAnswer[],
): boolean {
  if (answers.length !== questions.length) return false;
  const questionsById = new Map(questions.map((question) => [question.id, question]));
  const seen = new Set<string>();
  return answers.every((answer) => {
    const question = questionsById.get(answer.id);
    if (!question || seen.has(answer.id)) return false;
    seen.add(answer.id);
    return question.options.some((option) => option.id === answer.choice);
  });
}

function validScoreAnswers(
  questions: readonly ScoreQuestion[],
  answers: readonly ScoreAnswer[],
): boolean {
  if (answers.length !== questions.length) return false;
  const questionsById = new Map(questions.map((question) => [question.id, question]));
  const seen = new Set<string>();
  return answers.every((answer) => {
    const question = questionsById.get(answer.id);
    if (!question || seen.has(answer.id)) return false;
    seen.add(answer.id);
    return question.levels.includes(answer.level);
  });
}

export async function ask({
  provider,
  budget,
  questions,
  timeoutMs,
  signal,
  permittedAttempts = 1,
}: AskInput): Promise<AskResult> {
  if (!withinScoreBatchLimits(questions.scores)) return { ok: false, reason: 'budget_refused' };
  const answers: CompileAnswers = { candidates: [], copy: [], scores: [] };
  const options = { timeoutMs, signal, budget };

  try {
    if (questions.candidates.length > 0) {
      const result = await runUnderSpendGuard(budget, () => provider.choose(questions.candidates, options), permittedAttempts);
      if (!result.ok) return result;
      if (!validChoiceAnswers(questions.candidates, result.value)) return { ok: false, reason: 'invalid_output' };
      answers.candidates = result.value;
    }

    if (questions.copy.length > 0) {
      const result = await runUnderSpendGuard(budget, () => provider.choose(questions.copy, options), permittedAttempts);
      if (!result.ok) return result;
      if (!validChoiceAnswers(questions.copy, result.value)) return { ok: false, reason: 'invalid_output' };
      answers.copy = result.value;
    }

    if (questions.scores.length > 0) {
      const result = await runUnderSpendGuard(budget, () => provider.score(questions.scores, options), permittedAttempts);
      if (!result.ok) return result;
      if (!validScoreAnswers(questions.scores, result.value)) return { ok: false, reason: 'invalid_output' };
      answers.scores = result.value;
    }
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }

  return { ok: true, answers };
}

/**
 * Runs exactly one provider batch.  Durable callers reserve the one physical
 * call before using this helper; the ordinary compiler retains `ask` above.
 */
export async function askPhase(input: AskInput, phase: CompileProviderPhase): Promise<AskPhaseResult> {
  const { provider, budget, questions, timeoutMs, signal, permittedAttempts = 1 } = input;
  const options = { timeoutMs, signal, budget };
  try {
    if (phase === 'scores') {
      if (!withinScoreBatchLimits(questions.scores)) return { ok: false, reason: 'budget_refused' };
      if (questions.scores.length === 0) return { ok: true, phase, answers: [] };
      const result = await runUnderSpendGuard(budget, () => provider.score(questions.scores, options), permittedAttempts);
      if (!result.ok) return result;
      return validatePhaseAnswers(questions, phase, result.value)
        ? { ok: true, phase, answers: result.value }
        : { ok: false, reason: 'invalid_output' };
    }

    const batch = phase === 'candidates' ? questions.candidates : questions.copy;
    if (batch.length === 0) return { ok: true, phase, answers: [] };
    const result = await runUnderSpendGuard(budget, () => provider.choose(batch, options), permittedAttempts);
    if (!result.ok) return result;
    return validatePhaseAnswers(questions, phase, result.value)
      ? { ok: true, phase, answers: result.value }
      : { ok: false, reason: 'invalid_output' };
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
}
