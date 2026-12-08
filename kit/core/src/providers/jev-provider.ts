import { z } from 'zod';

import type { DecisionProvider } from '../contracts/decision-provider.js';

const SystemOneResponseSchema = z.object({
  model: z.string(),
  answers: z.record(z.string(), z.unknown()),
  usage: z.object({ input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative() }).optional(),
});

const ChoiceAnswerSchema = z.object({
  type: z.literal('choice'),
  choice: z.string(),
  probabilities: z.record(z.string(), z.number().finite().min(0).max(1)),
  confidence: z.number(),
});

const ScoreAnswerSchema = z.object({
  type: z.literal('score'),
  score: z.number().finite(),
  probabilities: z.record(z.string(), z.number().finite().min(0).max(1)),
  legend: z.record(z.string(), z.string()),
  confidence: z.number(),
});

const CLASSIFY_QUESTION_ID = 'intent-state';

function throwForAbort(timedOut: boolean, aborted: boolean): never {
  throw timedOut ? 'timeout' : aborted ? 'aborted' : 'provider_failed';
}

export type JevProviderOptions = {
  apiKey: string;
  fetch?: typeof globalThis.fetch;
  endpoint?: string;
  model?: string;
  /**
   * Called once per parsed response with the exact model version the service ran (the request
   * names only `jev-latest`) and its token usage, so a caller can record which version produced
   * a result. It sees no key, state or answer, and a throw inside it is ignored.
   */
  onResponse?: (response: { model: string; inputTokens: number; outputTokens: number }) => void;
};

// Just above half a hundredth, so the worst rounding case survives floating-point noise.
const ROUNDING_TOLERANCE_PER_OPTION = 0.006;

function normalizedProbabilities(ids: readonly string[], reportedProbabilities: Record<string, number>): Record<string, number> {
  const probabilityIds = Object.keys(reportedProbabilities);
  if (
    probabilityIds.length !== ids.length
    || !ids.every((id) => Object.prototype.hasOwnProperty.call(reportedProbabilities, id))
  ) {
    throw 'invalid_output';
  }

  const reported = ids.map((id) => reportedProbabilities[id]!);
  const total = reported.reduce((sum, probability) => sum + probability, 0);
  // The live API returns probabilities rounded to hundredths (a 2026-09-27 call returned
  // 0.9400000000000001 and 0.06), so the sum can drift by up to half a hundredth per option.
  // Allow that drift, reject anything larger, and renormalize so certainty sees a true distribution.
  if (Math.abs(total - 1) > ROUNDING_TOLERANCE_PER_OPTION * ids.length) throw 'invalid_output';
  return Object.fromEntries(ids.map((id, index) => [id, reported[index]! / total])) as Record<string, number>;
}

/**
 * 04-contracts.md:260-261 (the owner, 2026-09-27) lists a ScoreQuestion's levels most relevant
 * first; TypeSafe's Score numbers its criteria from the lowest level up. Send them reversed so the
 * scale points the documented way, and map answers back by name. A live check on 2026-09-27 picked
 * the same level in both orders, so this corrects the scale's direction, not a known wrong answer.
 */
function sentLevels(levels: readonly string[]): string[] {
  return [...levels].reverse();
}

export function jevProvider({
  apiKey,
  fetch = globalThis.fetch,
  endpoint = 'https://api.typesafe.ai/v1/systemone',
  model = 'jev-latest',
  onResponse,
}: JevProviderOptions): DecisionProvider {
  async function requestSystemOne(body: object, options: { timeoutMs: number; signal?: AbortSignal }) {
    if (options.signal?.aborted) throw 'aborted';
    const controller = new AbortController();
    let timedOut = false;
    let aborted = options.signal?.aborted ?? false;
    const onAbort = () => {
      aborted = true;
      controller.abort();
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs);

    try {
      const response = await new Promise<Response>((resolve, reject) => {
        const onRequestAbort = () => reject(timedOut ? 'timeout' : 'aborted');
        controller.signal.addEventListener('abort', onRequestAbort, { once: true });
        Promise.resolve(fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ...body, model }),
          signal: controller.signal,
        })).then(resolve, reject).finally(() => controller.signal.removeEventListener('abort', onRequestAbort));
      });

      if (!response.ok) throw 'provider_failed';

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw 'invalid_output';
      }
      const parsed = SystemOneResponseSchema.safeParse(payload);
      if (!parsed.success) throw 'invalid_output';
      if (parsed.data.usage) {
        try {
          onResponse?.({ model: parsed.data.model, inputTokens: parsed.data.usage.input_tokens, outputTokens: parsed.data.usage.output_tokens });
        } catch {
          // Recording is the caller's concern; it never changes the decision.
        }
      }
      return parsed.data;
    } catch (error) {
      if (error === 'timeout' || error === 'aborted' || error === 'invalid_output' || error === 'provider_failed') throw error;
      throwForAbort(timedOut, aborted || options.signal?.aborted === true);
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  return {
    id: 'jev',
    version: model,
    async classify(request, options) {
      const offeredStates = request.states.filter((state) => state.id !== 'unclear');
      const criteria = Object.fromEntries(offeredStates.map((state) => [state.id, state.testSentence]));
      const parsed = await requestSystemOne({
        state: {
          signals: request.signals.map(({ id, value, meaning }) => ({ id, value, meaning })),
        },
        questions: {
          [CLASSIFY_QUESTION_ID]: {
            type: 'choice',
            instructions: 'Which state describes the shopper visit as of its landing view?',
            criteria,
          },
        },
      }, options);

      const answer = ChoiceAnswerSchema.safeParse(parsed.answers[CLASSIFY_QUESTION_ID]);
      if (!answer.success) throw 'invalid_output';
      const offeredIds = offeredStates.map((state) => state.id);
      if (!offeredIds.includes(answer.data.choice)) throw 'invalid_output';
      const probabilities = normalizedProbabilities(offeredIds, answer.data.probabilities);

      const maximumProbability = Math.max(...Object.values(probabilities));
      const state = offeredIds.find((id) => probabilities[id] === maximumProbability);
      if (!state) throw 'invalid_output';
      const entropy = offeredIds.reduce((sum, id) => {
        const probability = probabilities[id]!;
        return probability === 0 ? sum : sum - probability * Math.log(probability);
      }, 0);
      // 04-contracts.md:177-179: use the RuleBaseline's 1 - H(p) / ln(k),
      // so the caller's one unclear cut means the same thing for both providers.
      const certainty = 1 - entropy / Math.log(offeredIds.length);

      return {
        state,
        probabilities,
        certainty,
        ...(parsed.usage ? { usage: { inputTokens: parsed.usage.input_tokens, outputTokens: parsed.usage.output_tokens } } : {}),
      };
    },
    async choose(questions, options) {
      const state = Object.fromEntries(questions.map((question, index) => [`q${index}`, question.context]));
      const requestQuestions = Object.fromEntries(questions.map((question, index) => [
        `q${index}`,
        {
          type: 'choice',
          instructions: `For the shopper context at \`q${index}\`, which option best fits that shopper's intent state on that page type?`,
          criteria: Object.fromEntries(question.options.map((option) => [option.id, option.description])),
        },
      ]));
      const parsed = await requestSystemOne({ state, questions: requestQuestions }, options);

      return questions.map((question, index) => {
        const answer = ChoiceAnswerSchema.safeParse(parsed.answers[`q${index}`]);
        if (!answer.success || !question.options.some((option) => option.id === answer.data.choice)) throw 'invalid_output';
        const optionIds = question.options.map((option) => option.id);
        return {
          id: question.id,
          choice: answer.data.choice,
          probabilities: normalizedProbabilities(optionIds, answer.data.probabilities),
        };
      });
    },
    async score(questions, options) {
      if (questions.some((question) => question.levels.length < 2 || question.levels.length > 10)) {
        throw 'provider_failed';
      }
      const state = Object.fromEntries(questions.map((question, index) => [`q${index}`, question.context]));
      const requestQuestions = Object.fromEntries(questions.map((question, index) => [
        `q${index}`,
        {
          type: 'score',
          instructions: `For the subject "${question.subject}" with shopper context at \`q${index}\`, which relevance level best fits that shopper's intent state on that page type?`,
          criteria: sentLevels(question.levels),
        },
      ]));
      const parsed = await requestSystemOne({ state, questions: requestQuestions }, options);

      return questions.map((question, index) => {
        const answer = ScoreAnswerSchema.safeParse(parsed.answers[`q${index}`]);
        if (!answer.success) throw 'invalid_output';
        const sent = sentLevels(question.levels);
        const levelNumbers = sent.map((_, levelIndex) => String(levelIndex));
        if (!levelNumbers.every((number, levelIndex) => answer.data.legend[number] === sent[levelIndex])) {
          throw 'invalid_output';
        }
        const levelProbabilities = normalizedProbabilities(levelNumbers, answer.data.probabilities);
        const probabilities = Object.fromEntries(sent.map((level, levelIndex) => [level, levelProbabilities[String(levelIndex)]!])) as Record<string, number>;
        const maximumProbability = Math.max(...Object.values(probabilities));
        const level = question.levels.find((candidate) => probabilities[candidate] === maximumProbability);
        if (!level) throw 'invalid_output';
        return { id: question.id, level, probabilities };
      });
    },
  };
}
