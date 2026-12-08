import { describe, expect, it } from 'vitest';

import {
  CandidateQuestionSchema,
  CallOptionsSchema,
  ClassifyRequestSchema,
  ClassifyResultSchema,
  ChoiceAnswerSchema,
  CopyQuestionSchema,
  DecisionProviderSchema,
  ScoreAnswerSchema,
  ScoreQuestionSchema,
} from '../src/contracts/decision-provider.js';

describe('decision provider schemas', () => {
  it('parse valid synthetic provider contracts', () => {
    expect(ClassifyRequestSchema.safeParse({ clientId: 'synthetic-client', configVersion: '1', states: [{ id: 'unclear', testSentence: 'Evidence is weak.' }], signals: [{ id: 'page', value: 'home', meaning: 'Landing page' }] }).success).toBe(true);
    expect(ClassifyResultSchema.safeParse({ state: 'unclear', probabilities: { unclear: 1 }, certainty: 0.2 }).success).toBe(true);
    expect(CandidateQuestionSchema.safeParse({ id: 'home.hero.unclear', kind: 'candidate', context: { pageType: 'home', state: 'unclear', stateSentence: 'Evidence is weak.' }, options: [{ id: 'hero-a', description: 'Synthetic hero.' }, { id: 'hero-b', description: 'Alternative synthetic hero.' }] }).success).toBe(true);
    expect(CopyQuestionSchema.safeParse({ id: 'home.hero.headline.unclear', kind: 'copy', slot: 'headline', context: { pageType: 'home', state: 'unclear', stateSentence: 'Evidence is weak.' }, options: [{ id: 'copy-a', description: 'Synthetic copy.' }, { id: 'copy-b', description: 'Alternative synthetic copy.' }] }).success).toBe(true);
    expect(ScoreQuestionSchema.safeParse({ id: 'synthetic-score', subject: 'synthetic', levels: ['low'], context: { source: 'fixture' } }).success).toBe(true);
    expect(ScoreAnswerSchema.safeParse({ id: 'synthetic-score', level: 'low', probabilities: { low: 1 } }).success).toBe(true);
    expect(ChoiceAnswerSchema.safeParse({ id: 'home.hero.unclear', choice: 'hero-a', probabilities: { 'hero-a': 1 } }).success).toBe(true);
    expect(CallOptionsSchema.safeParse({ timeoutMs: 50, budget: { reserve: async () => true } }).success).toBe(true);
    expect(CallOptionsSchema.safeParse({ timeoutMs: 50, budget: {} }).success).toBe(false);
    expect(DecisionProviderSchema.safeParse({
      id: 'synthetic-provider',
      version: '1',
      classify: async () => ({ state: 'unclear', probabilities: { unclear: 1 }, certainty: 0.2 }),
      choose: async () => [{ id: 'home.hero.unclear', choice: 'hero-a', probabilities: { 'hero-a': 1 } }],
      score: async () => [{ id: 'synthetic-score', level: 'low', probabilities: { low: 1 } }],
    }).success).toBe(true);
  });

  it('rejects certainty outside normalized entropy bounds', () => {
    expect(ClassifyResultSchema.safeParse({ state: 'unclear', probabilities: { unclear: 1 }, certainty: 1.1 }).success).toBe(false);
  });

  it('rejects a choice question with one option', () => {
    expect(CandidateQuestionSchema.safeParse({ id: 'home.hero.unclear', kind: 'candidate', context: { pageType: 'home', state: 'unclear', stateSentence: 'Evidence is weak.' }, options: [{ id: 'hero-a', description: 'Synthetic hero.' }] }).success).toBe(false);
  });
});
