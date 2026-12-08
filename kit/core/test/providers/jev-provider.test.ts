import { describe, expect, it, vi } from 'vitest';

import { ask } from '../../src/compile/ask.js';
import { runUnderSpendGuard } from '../../src/compile/spend-guard.js';
import { jevProvider } from '../../src/providers/jev-provider.js';

type FetchResponder = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> | Response;

const request = {
  clientId: 'synthetic-client',
  configVersion: 'synthetic-config',
  states: [
    { id: 'deciding', testSentence: 'This shopper is ready to decide.' },
    { id: 'comparing', testSentence: 'This shopper is comparing options.' },
    { id: 'unclear', testSentence: 'The signals do not support a named state.' },
  ],
  signals: [
    { id: 'entry', value: 'direct', meaning: 'The shopper arrived directly.' },
    { id: 'page', value: 'listing', meaning: 'The landing view is a listing.' },
  ],
};

const options = { timeoutMs: 100, budget: { reserve: async () => true } };

// The live service answers with a concrete version, not the requested alias.
const SYNTHETIC_MODEL = 'jev-synthetic-1.0.0';
const SYNTHETIC_INPUT_TOKENS = 12;
const SYNTHETIC_OUTPUT_TOKENS = 8;

function answer(probabilities: Record<string, number>, choice = 'deciding'): Response {
  return new Response(JSON.stringify({
    model: SYNTHETIC_MODEL,
    answers: {
      'intent-state': { type: 'choice', choice, probabilities, confidence: 0.9 },
    },
    usage: { input_tokens: SYNTHETIC_INPUT_TOKENS, output_tokens: SYNTHETIC_OUTPUT_TOKENS },
  }));
}

function answerWithoutUsage(probabilities: Record<string, number>, choice = 'deciding'): Response {
  return new Response(JSON.stringify({
    model: SYNTHETIC_MODEL,
    answers: {
      'intent-state': { type: 'choice', choice, probabilities, confidence: 0.9 },
    },
  }));
}

function choiceBatchAnswer(answers: Record<string, { choice: string; probabilities: Record<string, number> }>): Response {
  return new Response(JSON.stringify({
    model: SYNTHETIC_MODEL,
    answers: Object.fromEntries(Object.entries(answers).map(([key, value]) => [key, {
      type: 'choice',
      choice: value.choice,
      probabilities: value.probabilities,
      confidence: 0.9,
    }])),
    usage: { input_tokens: SYNTHETIC_INPUT_TOKENS, output_tokens: SYNTHETIC_OUTPUT_TOKENS },
  }));
}

function scoreBatchAnswer(answers: Record<string, { score: number; probabilities: Record<string, number>; legend: Record<string, string> }>): Response {
  return new Response(JSON.stringify({
    model: SYNTHETIC_MODEL,
    answers: Object.fromEntries(Object.entries(answers).map(([key, value]) => [key, {
      type: 'score',
      score: value.score,
      probabilities: value.probabilities,
      legend: value.legend,
      confidence: 0.9,
    }])),
    usage: { input_tokens: SYNTHETIC_INPUT_TOKENS, output_tokens: SYNTHETIC_OUTPUT_TOKENS },
  }));
}

function fakeFetch(responder: FetchResponder) {
  const fetch = vi.fn(responder) as unknown as typeof globalThis.fetch;
  return { fetch, calls: fetch as unknown as ReturnType<typeof vi.fn> };
}

describe('jevProvider', () => {
  it('sends the TypeSafe SystemOne classify request with derived signals only', async () => {
    const fake = fakeFetch(() => answer({ deciding: 0.7, comparing: 0.3 }));
    const provider = jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch });

    await provider.classify(request, options);

    expect(fake.calls).toHaveBeenCalledOnce();
    const [url, init] = fake.calls.mock.calls[0]!;
    expect(url).toBe('https://api.typesafe.ai/v1/systemone');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { Authorization: 'Bearer synthetic-key', 'Content-Type': 'application/json' },
    });
    expect(JSON.parse(init!.body as string)).toEqual({
      state: { signals: request.signals },
      model: 'jev-latest',
      questions: {
        'intent-state': {
          type: 'choice',
          instructions: 'Which state describes the shopper visit as of its landing view?',
          criteria: {
            deciding: 'This shopper is ready to decide.',
            comparing: 'This shopper is comparing options.',
          },
        },
      },
    });
  });

  it('keeps the API key out of thrown errors', async () => {
    const fake = fakeFetch(() => new Response('{}', { status: 401 }));
    const provider = jevProvider({ apiKey: 'secret-that-must-not-leak', fetch: fake.fetch });

    await expect(provider.classify(request, options)).rejects.toBe('provider_failed');
  });

  it('returns the argmax and zero certainty for a uniform answer', async () => {
    const fake = fakeFetch(() => answer({ deciding: 0.5, comparing: 0.5 }));
    const result = await jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch }).classify(request, options);

    expect(result.state).toBe('deciding');
    expect(result.probabilities).toEqual({ deciding: 0.5, comparing: 0.5 });
    expect(result.certainty).toBeCloseTo(0, 12);
  });

  it('returns the argmax and hand-worked entropy certainty for a near-certain answer', async () => {
    const fake = fakeFetch(() => answer({ deciding: 0.9, comparing: 0.1 }));
    const result = await jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch }).classify(request, options);
    const expected = 1 - (-(0.9 * Math.log(0.9) + 0.1 * Math.log(0.1))) / Math.log(2);

    expect(result.state).toBe('deciding');
    expect(result.certainty).toBeCloseTo(expected, 12);
  });

  it('reports the model version and token usage the service returned', async () => {
    const seen: unknown[] = [];
    const fake = fakeFetch(() => answer({ deciding: 0.9, comparing: 0.1 }));
    await jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch, onResponse: (response) => seen.push(response) }).classify(request, options);
    expect(seen).toEqual([{ model: SYNTHETIC_MODEL, inputTokens: SYNTHETIC_INPUT_TOKENS, outputTokens: SYNTHETIC_OUTPUT_TOKENS }]);

    const throwing = jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch, onResponse: () => { throw new Error('recorder broke'); } });
    expect((await throwing.classify(request, options)).state).toBe('deciding');
  });

  it('returns classification without usage when the service omits it', async () => {
    const seen: unknown[] = [];
    const fake = fakeFetch(() => answerWithoutUsage({ deciding: 0.9, comparing: 0.1 }));
    const result = await jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch, onResponse: (response) => seen.push(response) }).classify(request, options);

    expect(result).toMatchObject({ state: 'deciding', probabilities: { deciding: 0.9, comparing: 0.1 } });
    expect(result).not.toHaveProperty('usage');
    expect(seen).toEqual([]);
  });

  it('accepts probabilities rounded to hundredths and renormalizes them', async () => {
    // Four options each rounded down by up to half a hundredth: the live API rounds this way.
    const fake = fakeFetch(() => answer({ deciding: 0.49, comparing: 0.5 }));
    const result = await jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch }).classify(request, options);

    expect(result.state).toBe('comparing');
    expect(result.probabilities.deciding! + result.probabilities.comparing!).toBeCloseTo(1, 12);
    expect(result.probabilities.comparing).toBeCloseTo(0.5 / 0.99, 12);
  });

  it.each([
    ['a missing offered option', { deciding: 1 }],
    ['an extra option', { deciding: 0.5, comparing: 0.4, exploring: 0.1 }],
    ['probabilities that do not sum to one', { deciding: 0.6, comparing: 0.3 }],
  ])('rejects %s as invalid output', async (_label, probabilities) => {
    const fake = fakeFetch(() => answer(probabilities));
    const provider = jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch });

    await expect(provider.classify(request, options)).rejects.toBe('invalid_output');
  });

  it('rejects malformed JSON as invalid output', async () => {
    const fake = fakeFetch(() => new Response('{not-json'));
    const provider = jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch });

    await expect(provider.classify(request, options)).rejects.toBe('invalid_output');
  });

  it.each([401, 422, 429, 529, 500])('maps HTTP %s to provider_failed', async (status) => {
    const fake = fakeFetch(() => new Response(JSON.stringify({ error: 'synthetic' }), { status }));
    const provider = jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch });

    await expect(provider.classify(request, options)).rejects.toBe('provider_failed');
  });

  it('times out a slow fetch', async () => {
    const fake = fakeFetch(async () => new Promise((resolve) => {
      setTimeout(() => resolve(answer({ deciding: 0.7, comparing: 0.3 })), 30);
    }));
    const provider = jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch });

    await expect(provider.classify(request, { ...options, timeoutMs: 5 })).rejects.toBe('timeout');
  });

  it('stops an externally aborted call', async () => {
    const fake = fakeFetch(async () => new Promise((resolve) => {
      setTimeout(() => resolve(answer({ deciding: 0.7, comparing: 0.3 })), 30);
    }));
    const provider = jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch });
    const controller = new AbortController();
    const call = provider.classify(request, { ...options, signal: controller.signal });
    controller.abort();

    await expect(call).rejects.toBe('aborted');
  });

  it('uses one spend-guard unit for one classify call', async () => {
    const fake = fakeFetch(() => answer({ deciding: 0.7, comparing: 0.3 }));
    const reserve = vi.fn(async () => true);
    const provider = jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch });

    const result = await runUnderSpendGuard(
      { reserve },
      () => provider.classify(request, { ...options, budget: { reserve } }),
    );

    expect(result.ok).toBe(true);
    expect(reserve).toHaveBeenCalledOnce();
    expect(reserve).toHaveBeenCalledWith(1);
    expect(fake.calls).toHaveBeenCalledOnce();
  });

  it('batches choice questions with safe state keys and maps answers back to question IDs', async () => {
    const questions = [
      {
        id: 'home.hero.deciding',
        context: { pageType: 'home', state: 'deciding', stateSentence: 'Ready to decide.' },
        options: [{ id: 'hero-a', description: 'A hero.' }, { id: 'hero-b', description: 'B hero.' }],
      },
      {
        id: 'listing.banner.comparing',
        context: { pageType: 'listing', state: 'comparing', stateSentence: 'Comparing options.' },
        options: [{ id: 'banner-a', description: 'A banner.' }, { id: 'banner-b', description: 'B banner.' }],
      },
    ];
    const fake = fakeFetch(() => choiceBatchAnswer({
      q0: { choice: 'hero-b', probabilities: { 'hero-a': 0.25, 'hero-b': 0.75 } },
      q1: { choice: 'banner-a', probabilities: { 'banner-a': 0.8, 'banner-b': 0.2 } },
    }));

    const result = await jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch }).choose(questions, options);

    expect(result).toEqual([
      { id: 'home.hero.deciding', choice: 'hero-b', probabilities: { 'hero-a': 0.25, 'hero-b': 0.75 } },
      { id: 'listing.banner.comparing', choice: 'banner-a', probabilities: { 'banner-a': 0.8, 'banner-b': 0.2 } },
    ]);
    expect(JSON.parse(fake.calls.mock.calls[0]![1]!.body as string)).toEqual({
      state: { q0: questions[0]!.context, q1: questions[1]!.context },
      model: 'jev-latest',
      questions: {
        q0: {
          type: 'choice',
          instructions: 'For the shopper context at `q0`, which option best fits that shopper\'s intent state on that page type?',
          criteria: { 'hero-a': 'A hero.', 'hero-b': 'B hero.' },
        },
        q1: {
          type: 'choice',
          instructions: 'For the shopper context at `q1`, which option best fits that shopper\'s intent state on that page type?',
          criteria: { 'banner-a': 'A banner.', 'banner-b': 'B banner.' },
        },
      },
    });
  });

  it('renormalizes rounded choice probabilities over exactly the offered options', async () => {
    const fake = fakeFetch(() => choiceBatchAnswer({
      q0: { choice: 'hero-b', probabilities: { 'hero-a': 0.49, 'hero-b': 0.5 } },
    }));
    const result = await jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch }).choose([{
      id: 'home.hero.deciding',
      context: { pageType: 'home', state: 'deciding', stateSentence: 'Ready to decide.' },
      options: [{ id: 'hero-a', description: 'A hero.' }, { id: 'hero-b', description: 'B hero.' }],
    }], options);

    expect(result[0]!.probabilities).toEqual({ 'hero-a': 0.49 / 0.99, 'hero-b': 0.5 / 0.99 });
  });

  it.each([
    ['a missing answer', {}],
    ['an answer outside its offered options', { q0: { choice: 'hero-outside', probabilities: { 'hero-a': 0.5, 'hero-outside': 0.5 } } }],
  ])('rejects choice batch with %s', async (_label, answers) => {
    const fake = fakeFetch(() => choiceBatchAnswer(answers));
    const provider = jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch });
    const questions = [{
      id: 'home.hero.deciding',
      context: { pageType: 'home', state: 'deciding', stateSentence: 'Ready to decide.' },
      options: [{ id: 'hero-a', description: 'A hero.' }, { id: 'hero-b', description: 'B hero.' }],
    }];

    await expect(provider.choose(questions, options)).rejects.toBe('invalid_output');
  });

  it('keeps choice HTTP, timeout, abort, and response reporting behavior on the shared path', async () => {
    const questions = [{
      id: 'home.hero.deciding',
      context: { pageType: 'home', state: 'deciding', stateSentence: 'Ready to decide.' },
      options: [{ id: 'hero-a', description: 'A hero.' }, { id: 'hero-b', description: 'B hero.' }],
    }];
    const failing = jevProvider({ apiKey: 'synthetic-key', fetch: fakeFetch(() => new Response('{}', { status: 500 })).fetch });
    await expect(failing.choose(questions, options)).rejects.toBe('provider_failed');

    const slowFetch = fakeFetch(async () => new Promise<Response>((resolve) => setTimeout(() => resolve(choiceBatchAnswer({ q0: { choice: 'hero-a', probabilities: { 'hero-a': 1, 'hero-b': 0 } } })), 30)));
    const slow = jevProvider({ apiKey: 'synthetic-key', fetch: slowFetch.fetch });
    await expect(slow.choose(questions, { ...options, timeoutMs: 5 })).rejects.toBe('timeout');

    const controller = new AbortController();
    const aborted = slow.choose(questions, { ...options, signal: controller.signal });
    controller.abort();
    await expect(aborted).rejects.toBe('aborted');

    const seen: unknown[] = [];
    const reporting = jevProvider({
      apiKey: 'synthetic-key',
      fetch: fakeFetch(() => choiceBatchAnswer({ q0: { choice: 'hero-a', probabilities: { 'hero-a': 1, 'hero-b': 0 } } })).fetch,
      onResponse: (response) => seen.push(response),
    });
    await reporting.choose(questions, options);
    expect(seen).toEqual([{ model: SYNTHETIC_MODEL, inputTokens: SYNTHETIC_INPUT_TOKENS, outputTokens: SYNTHETIC_OUTPUT_TOKENS }]);
  });

  it('sends score levels lowest first and maps numeric probabilities back to level names', async () => {
    const questions = [
      { id: 'home.hero.deciding.order', subject: 'hero', levels: ['most-relevant', 'relevant', 'least-relevant'], context: { pageType: 'home', state: 'deciding' } },
      { id: 'listing.banner.comparing.order', subject: 'banner', levels: ['high', 'low'], context: { pageType: 'listing', state: 'comparing' } },
    ];
    const fake = fakeFetch(() => scoreBatchAnswer({
      // Levels go out lowest first, so position 0 is the question's last level.
      q0: { score: 1.6, probabilities: { 0: 0.1, 1: 0.2, 2: 0.7 }, legend: { 0: 'least-relevant', 1: 'relevant', 2: 'most-relevant' } },
      q1: { score: 0.2, probabilities: { 0: 0.8, 1: 0.2 }, legend: { 0: 'low', 1: 'high' } },
    }));

    const result = await jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch }).score(questions, options);

    expect(result.map(({ id, level }) => ({ id, level }))).toEqual([
      { id: 'home.hero.deciding.order', level: 'most-relevant' },
      { id: 'listing.banner.comparing.order', level: 'low' },
    ]);
    expect(result[0]!.probabilities).toMatchObject({ 'most-relevant': expect.closeTo(0.7), relevant: expect.closeTo(0.2), 'least-relevant': expect.closeTo(0.1) });
    expect(result[1]!.probabilities).toEqual({ high: 0.2, low: 0.8 });
    expect(JSON.parse(fake.calls.mock.calls[0]![1]!.body as string)).toEqual({
      state: { q0: questions[0]!.context, q1: questions[1]!.context },
      model: 'jev-latest',
      questions: {
        q0: {
          type: 'score',
          instructions: 'For the subject "hero" with shopper context at `q0`, which relevance level best fits that shopper\'s intent state on that page type?',
          criteria: ['least-relevant', 'relevant', 'most-relevant'],
        },
        q1: {
          type: 'score',
          instructions: 'For the subject "banner" with shopper context at `q1`, which relevance level best fits that shopper\'s intent state on that page type?',
          criteria: ['low', 'high'],
        },
      },
    });
  });

  it('renormalizes rounded score probabilities and chooses the most probable level', async () => {
    const fake = fakeFetch(() => scoreBatchAnswer({
      q0: { score: 0.49, probabilities: { 0: 0.5, 1: 0.49 }, legend: { 0: 'low', 1: 'high' } },
    }));
    const result = await jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch }).score([{
      id: 'home.hero.deciding.order', subject: 'hero', levels: ['high', 'low'], context: { pageType: 'home', state: 'deciding' },
    }], options);

    expect(result).toEqual([{
      id: 'home.hero.deciding.order',
      level: 'low',
      probabilities: { high: 0.49 / 0.99, low: 0.5 / 0.99 },
    }]);
  });

  it.each([
    ['a missing answer', {}],
    ['an unknown level', { q0: { score: 1, probabilities: { 0: 0.5, 1: 0.5 }, legend: { 0: 'high', 1: 'outside' } } }],
    ['a wrong legend', { q0: { score: 1, probabilities: { 0: 0.5, 1: 0.5 }, legend: { 0: 'high', 1: 'wrong' } } }],
  ])('rejects score batch with %s', async (_label, answers) => {
    const fake = fakeFetch(() => scoreBatchAnswer(answers));
    const provider = jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch });
    const questions = [{ id: 'home.hero.deciding.order', subject: 'hero', levels: ['high', 'low'], context: { pageType: 'home', state: 'deciding' } }];

    await expect(provider.score(questions, options)).rejects.toBe('invalid_output');
  });

  it('rejects invalid score level counts before fetching', async () => {
    const fake = fakeFetch(() => scoreBatchAnswer({}));
    const provider = jevProvider({ apiKey: 'synthetic-key', fetch: fake.fetch });

    await expect(provider.score([{ id: 'bad-low', subject: 'hero', levels: ['only'], context: {} }], options)).rejects.toBe('provider_failed');
    await expect(provider.score([{ id: 'bad-high', subject: 'hero', levels: Array.from({ length: 11 }, (_, index) => `level-${index}`), context: {} }], options)).rejects.toBe('provider_failed');
    expect(fake.calls).not.toHaveBeenCalled();
  });

  it('supplies compiler-valid candidate, copy, and score batches through ask', async () => {
    const responses = [
      choiceBatchAnswer({ q0: { choice: 'candidate-b', probabilities: { 'candidate-a': 0.1, 'candidate-b': 0.9 } } }),
      choiceBatchAnswer({ q0: { choice: 'copy-a', probabilities: { 'copy-a': 0.6, 'copy-b': 0.4 } } }),
      scoreBatchAnswer({ q0: { score: 0.8, probabilities: { 0: 0.2, 1: 0.8 }, legend: { 0: 'low', 1: 'high' } } }),
    ];
    const fake = fakeFetch(() => responses.shift()!);
    const observedResponses: unknown[] = [];
    const result = await ask({
      provider: jevProvider({
        apiKey: 'synthetic-key',
        fetch: fake.fetch,
        onResponse: (response) => observedResponses.push(response),
      }),
      budget: { reserve: async () => true },
      timeoutMs: 100,
      questions: {
        candidates: [{
          id: 'home.hero.deciding', kind: 'candidate',
          context: { pageType: 'home', state: 'deciding', stateSentence: 'Ready to decide.' },
          options: [{ id: 'candidate-a', description: 'Candidate A.' }, { id: 'candidate-b', description: 'Candidate B.' }],
        }],
        copy: [{
          id: 'home.hero.headline.deciding', kind: 'copy', slot: 'headline',
          context: { pageType: 'home', state: 'deciding', stateSentence: 'Ready to decide.' },
          options: [{ id: 'copy-a', description: 'Copy A.' }, { id: 'copy-b', description: 'Copy B.' }],
        }],
        scores: [{
          id: 'home.hero.deciding.order', subject: 'hero', levels: ['high', 'low'], context: { pageType: 'home', state: 'deciding' },
        }],
      },
    });

    expect(result).toEqual({
      ok: true,
      answers: {
        candidates: [{ id: 'home.hero.deciding', choice: 'candidate-b', probabilities: { 'candidate-a': 0.1, 'candidate-b': 0.9 } }],
        copy: [{ id: 'home.hero.headline.deciding', choice: 'copy-a', probabilities: { 'copy-a': 0.6, 'copy-b': 0.4 } }],
        scores: [{ id: 'home.hero.deciding.order', level: 'high', probabilities: { high: 0.8, low: 0.2 } }],
      },
    });
    expect(fake.calls).toHaveBeenCalledTimes(3);
    expect(observedResponses).toEqual(Array.from({ length: 3 }, () => ({
      model: SYNTHETIC_MODEL,
      inputTokens: SYNTHETIC_INPUT_TOKENS,
      outputTokens: SYNTHETIC_OUTPUT_TOKENS,
    })));
  });
});
