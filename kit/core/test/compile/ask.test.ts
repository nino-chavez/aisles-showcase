import { describe, expect, it, vi } from 'vitest';

import { ask, askPhase } from '../../src/compile/ask.js';
import type { DecisionProvider } from '../../src/contracts/decision-provider.js';

function candidateQuestions() {
  return {
    candidates: [{
      id: 'home.hero.focused',
      kind: 'candidate' as const,
      context: { pageType: 'home', state: 'focused', stateSentence: 'A synthetic focused visit.' },
      options: [
        { id: 'hero-a', description: 'Synthetic hero A' },
        { id: 'hero-b', description: 'Synthetic hero B' },
      ],
    }],
    copy: [],
    scores: [],
  };
}

function fakeProvider(choose: DecisionProvider['choose']): DecisionProvider {
  return {
    id: 'synthetic-provider',
    version: '1',
    classify: async () => ({ state: 'focused', probabilities: { focused: 1 }, certainty: 1 }),
    choose,
    score: async () => [],
  };
}

describe('ask', () => {
  it('runs one named phase only, so a Workflow cannot accidentally repeat another provider batch', async () => {
    const choose = vi.fn(async (questions) => questions.map((question: any) => ({
      id: question.id, choice: question.options[0].id, probabilities: { [question.options[0].id]: 1 },
    })));
    const score = vi.fn(async () => []);
    const result = await askPhase({
      provider: { ...fakeProvider(choose), score }, budget: { reserve: async () => true }, timeoutMs: 100,
      questions: { ...candidateQuestions(), scores: [{ id: 'score', subject: 'x', levels: ['0'], context: {} }] },
    }, 'candidates');
    expect(result).toMatchObject({ ok: true, phase: 'candidates' });
    expect(choose).toHaveBeenCalledOnce();
    expect(score).not.toHaveBeenCalled();
  });
  it('rejects a choice outside the question options', async () => {
    const provider = fakeProvider(async () => [{
      id: 'home.hero.focused',
      choice: 'hero-outside-policy',
      probabilities: { 'hero-outside-policy': 1 },
    }]);

    const result = await ask({
      provider,
      budget: { reserve: async () => true },
      questions: candidateQuestions(),
      timeoutMs: 100,
    });

    expect(result).toEqual({ ok: false, reason: 'invalid_output' });
  });

  it('stops on a provider failure and preserves its reason', async () => {
    const score = vi.fn(async () => []);
    const provider = {
      ...fakeProvider(async () => { throw 'timeout'; }),
      score,
    };

    const result = await ask({
      provider,
      budget: { reserve: async () => true },
      questions: { ...candidateQuestions(), scores: [{ id: 'home.hero.focused', subject: 'hero', levels: ['0', '1'], context: {} }] },
      timeoutMs: 100,
    });

    expect(result).toEqual({ ok: false, reason: 'timeout' });
    expect(score).not.toHaveBeenCalled();
  });

  it('rejects a score answer outside its question levels', async () => {
    // Synthetic answer: level '2' is not in ['0', '1'], so the whole build must stop with invalid_output.
    const choose = vi.fn(async (questions) => questions.map((question: any) => ({
      id: question.id,
      choice: question.options[0].id,
      probabilities: { [question.options[0].id]: 1 },
    })));
    const score = vi.fn(async (questions) => questions.map((question: any) => ({ id: question.id, level: '2', probabilities: { '2': 1 } })));
    const result = await ask({
      provider: { ...fakeProvider(choose), score },
      budget: { reserve: async () => true },
      questions: { ...candidateQuestions(), scores: [{ id: 'home.hero.focused', subject: 'hero', levels: ['0', '1'], context: {} }] },
      timeoutMs: 100,
    });

    expect(score).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: false, reason: 'invalid_output' });
  });

  it('reserves the permitted attempts before every non-empty provider batch', async () => {
    const choose = vi.fn(async (questions) => questions.map((question: any) => ({
      id: question.id,
      choice: question.options[0].id,
      probabilities: { [question.options[0].id]: 1 },
    })));
    const score = vi.fn(async (questions) => questions.map((question: any) => ({
      id: question.id,
      level: question.levels[0],
      probabilities: { [question.levels[0]]: 1 },
    })));
    const reserve = vi.fn(async () => true);
    const provider = { ...fakeProvider(choose), score };
    const questions = {
      ...candidateQuestions(),
      copy: [{
        id: 'home.hero.headline.focused',
        kind: 'copy' as const,
        slot: 'headline',
        context: { pageType: 'home', state: 'focused', stateSentence: 'A synthetic focused visit.' },
        options: [
          { id: 'copy-a', description: 'Synthetic copy A' },
          { id: 'copy-b', description: 'Synthetic copy B' },
        ],
      }],
      scores: [{ id: 'home.hero.focused', subject: 'hero', levels: ['0', '1'], context: {} }],
    };

    const result = await ask({
      provider,
      budget: { reserve },
      questions,
      timeoutMs: 100,
      permittedAttempts: 2,
    });

    expect(result.ok).toBe(true);
    expect(reserve.mock.calls).toEqual([[2], [2], [2]]);
    expect(choose).toHaveBeenCalledTimes(2);
    expect(score).toHaveBeenCalledOnce();
  });
});
