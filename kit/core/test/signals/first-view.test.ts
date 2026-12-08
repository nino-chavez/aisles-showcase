import { describe, expect, it } from 'vitest';

import { SignalDefSchema, type RuleBaseline } from '../../src/contracts/brand-config.js';
import { ruleBaselineProvider } from '../../src/providers/rule-baseline-provider.js';
import { DEFAULT_INTENT_STATES } from '../../src/signals/default-states.js';
import {
  FirstViewSignalError,
  LandingFactsSchema,
  defaultFirstViewSignalDefs,
  deriveFirstViewSignals,
  type FirstViewSignalVocabulary,
  type LandingFacts,
} from '../../src/signals/first-view.js';

const vocabulary: FirstViewSignalVocabulary = {
  pageTypes: ['collection'],
  routeTemplates: ['/catalog/:category'],
  utmSources: ['bulletin'],
  utmMediums: ['message'],
  utmCampaigns: ['launch'],
  categoryIds: ['category-a', 'category-b'],
  cueSetIds: ['zeta', 'alpha'],
  retentionDays: 30,
};

const baseFacts: LandingFacts = {
  landingHourLocal: 9,
  landingWeekday: 2,
  landingPageType: 'collection',
  routeTemplate: '/catalog/:category',
  referrerClass: 'direct',
  utmSource: 'bulletin',
  utmMedium: 'message',
  utmCampaign: 'launch',
  deviceClass: 'mobile',
  searchPresent: true,
  searchCategories: ['category-a'],
  cues: { zeta: false, alpha: true },
};

const signalDefs = defaultFirstViewSignalDefs(vocabulary);

function signalValue(facts: LandingFacts, id: string): string | undefined {
  return deriveFirstViewSignals(facts, signalDefs).find((signal) => signal.id === id)?.value;
}

describe('first-view signals', () => {
  it('uses a fixed order and maps every day-part edge plus BigQuery weekday endpoints', () => {
    expect(SignalDefSchema.array().safeParse(signalDefs).success).toBe(true);
    expect(deriveFirstViewSignals(baseFacts, signalDefs).map(({ id }) => id)).toEqual([
      'page_type',
      'route_template',
      'referrer_class',
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'device_class',
      'day_part',
      'weekday',
      'search_present',
      'search_category',
      'cue_alpha',
      'cue_zeta',
    ]);

    for (const [hour, expected] of [
      [0, 'night'],
      [5, 'night'],
      [6, 'morning'],
      [11, 'morning'],
      [12, 'afternoon'],
      [17, 'afternoon'],
      [18, 'evening'],
      [23, 'evening'],
    ] as const) {
      expect(signalValue({ ...baseFacts, landingHourLocal: hour }, 'day_part')).toBe(expected);
    }
    expect(signalValue({ ...baseFacts, landingWeekday: 1 }, 'weekday')).toBe('sunday');
    expect(signalValue({ ...baseFacts, landingWeekday: 7 }, 'weekday')).toBe('saturday');
  });

  it('maps null campaign values and zero, one, or several search categories to closed values', () => {
    const noCategory = deriveFirstViewSignals({
      ...baseFacts,
      utmSource: null,
      utmMedium: null,
      utmCampaign: null,
      searchCategories: [],
    }, signalDefs);
    expect(Object.fromEntries(noCategory.map(({ id, value }) => [id, value]))).toMatchObject({
      utm_source: 'none',
      utm_medium: 'none',
      utm_campaign: 'none',
      search_category: 'none',
    });
    expect(signalValue({ ...baseFacts, searchCategories: ['category-b'] }, 'search_category')).toBe('category-b');
    expect(signalValue({ ...baseFacts, searchCategories: ['category-a', 'category-b'] }, 'search_category')).toBe('several');
    expect(signalDefs.find(({ id }) => id === 'utm_source')?.values).toEqual(['bulletin', 'other', 'none']);
    expect(signalDefs.find(({ id }) => id === 'search_category')?.values).toEqual(['category-a', 'category-b', 'none', 'several']);
  });

  it('throws a typed, named error for unsafe values or missing definitions and skips non-landing definitions', () => {
    expect.assertions(8);
    try {
      deriveFirstViewSignals({ ...baseFacts, landingPageType: 'outside-vocabulary' }, signalDefs);
    } catch (error) {
      expect(error).toBeInstanceOf(FirstViewSignalError);
      expect(error).toMatchObject({ code: 'value_outside_signal_def', signalId: 'page_type', value: 'outside-vocabulary' });
      expect((error as Error).message).toContain('page_type');
    }

    try {
      deriveFirstViewSignals(baseFacts, signalDefs.filter(({ id }) => id !== 'route_template'));
    } catch (error) {
      expect(error).toBeInstanceOf(FirstViewSignalError);
      expect(error).toMatchObject({ code: 'missing_signal_def', signalId: 'route_template' });
      expect((error as Error).message).toContain('route_template');
    }

    const nonLanding = signalDefs.map((definition) => definition.id === 'search_present'
      ? { ...definition, atLanding: false, values: [] }
      : definition);
    const signals = deriveFirstViewSignals(baseFacts, nonLanding);
    expect(signals.some(({ id }) => id === 'search_present')).toBe(false);
    expect(signals.find(({ id }) => id === 'page_type')?.meaning).toBe('The page type on which the visit began.');
  });

  it("carries the data agreement's retention onto every shipped definition", () => {
    expect(signalDefs.length).toBe(13);
    expect(signalDefs.every((definition) => definition.retentionDays === 30)).toBe(true);
  });

  it('accepts only the landing extract shape and rejects keys, outcomes, and invalid time coordinates', () => {
    expect(LandingFactsSchema.safeParse(baseFacts).success).toBe(true);
    expect(LandingFactsSchema.safeParse({ ...baseFacts, sessionKey: 'synthetic-key' }).success).toBe(false);
    expect(LandingFactsSchema.safeParse({ ...baseFacts, addedToCart: true }).success).toBe(false);
    expect(LandingFactsSchema.safeParse({ ...baseFacts, landingHourLocal: 24 }).success).toBe(false);
    expect(LandingFactsSchema.safeParse({ ...baseFacts, landingWeekday: 0 }).success).toBe(false);
  });

  it('feeds derived signals through the rule baseline to the hand-worked state', async () => {
    const baseline: RuleBaseline = {
      clientId: 'synthetic-client',
      version: '1',
      states: ['deciding', 'exploring', 'unclear'],
      logPrior: { deciding: 0, exploring: 0 },
      rules: [
        {
          id: 'specific-page',
          when: [{ signal: 'page_type', op: 'eq', values: ['collection'] }],
          weights: { deciding: 2 },
          reason: 'Synthetic collection weight.',
        },
        {
          id: 'searching',
          when: [{ signal: 'search_present', op: 'eq', values: ['yes'] }],
          weights: { exploring: 1 },
          reason: 'Synthetic search weight.',
        },
      ],
      temperature: 1,
      unclearBelow: 0,
    };
    const provider = ruleBaselineProvider(baseline);
    const result = await provider.classify({
      clientId: 'synthetic-client',
      configVersion: '1',
      states: DEFAULT_INTENT_STATES
        .filter(({ id }) => baseline.states.includes(id))
        .map(({ id, testSentence }) => ({ id, testSentence })),
      signals: deriveFirstViewSignals(baseFacts, signalDefs),
    }, { timeoutMs: 100, budget: { reserve: async () => true } });

    expect(result.state).toBe('deciding');
    expect(result.probabilities.deciding).toBeCloseTo(Math.exp(2) / (Math.exp(2) + Math.exp(1)));
    expect(result.probabilities.exploring).toBeCloseTo(Math.exp(1) / (Math.exp(2) + Math.exp(1)));
  });
});
