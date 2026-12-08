import { describe, expect, it } from 'vitest';

import { BrandConfigSchema, type LandingConfig } from '../../src/contracts/brand-config.js';
import { kibbleBrandConfig } from '../../fixtures/reference/kibble/brand-config.js';
import { deriveLandingFacts, landingConfigForFacts, type LandingRequest } from '../../src/signals/landing.js';

const landing: LandingConfig = {
  timeZone: 'America/Chicago',
  ownHosts: ['shop.example.com'],
  routes: [
    { pattern: '^/products/.*$', template: '/products/[slug]', pageType: 'product' },
    { pattern: '^/products/featured$', template: '/products/featured', pageType: 'featured-product' },
    { pattern: '^/$', template: '/', pageType: 'home' },
  ],
  referrerClasses: [
    { class: 'search', hosts: ['search.example'] },
    { class: 'email', hosts: ['example.com'] },
  ],
  utmAllow: { source: ['newsletter'], medium: ['email'], campaign: ['spring'] },
  searchCategories: [
    { categoryId: 'gifts', words: ['gift'] },
    { categoryId: 'bundles', words: ['bundle'] },
  ],
};

const cueSets = [
  { id: 'gift', words: ['gift'] },
  { id: 'compare', words: ['compare'] },
] as const;

const request = (overrides: Partial<LandingRequest> = {}): LandingRequest => ({
  url: 'https://shop.example.com/',
  referrer: '',
  landedAt: new Date('2026-01-05T15:00:00Z'),
  search: '',
  deviceClass: 'desktop',
  ...overrides,
});

describe('deriveLandingFacts', () => {
  it('uses the first matching route and returns other for an unmatched path', () => {
    expect(deriveLandingFacts(request({ url: 'https://shop.example.com/products/featured' }), landing, cueSets)).toMatchObject({
      landingPageType: 'product',
      routeTemplate: '/products/[slug]',
    });
    expect(deriveLandingFacts(request({ url: 'https://shop.example.com/unmatched' }), landing, cueSets)).toMatchObject({
      landingPageType: 'other',
      routeTemplate: 'other',
    });
  });

  it('does not return query text while deriving allow-listed UTM values', () => {
    const facts = deriveLandingFacts(request({
      url: 'https://shop.example.com/?utm_source=newsletter&utm_medium=unexpected&utm_campaign=spring&private=secret-query',
    }), landing, cueSets);

    expect(facts).toMatchObject({ utmSource: 'newsletter', utmMedium: 'other', utmCampaign: 'spring' });
    expect(JSON.stringify(facts)).not.toContain('secret-query');
  });

  it('returns other for disallowed UTM values and null when a UTM is absent', () => {
    const facts = deriveLandingFacts(request({ url: 'https://shop.example.com/?utm_source=unknown&utm_medium=email' }), landing, cueSets);

    expect(facts).toMatchObject({ utmSource: 'other', utmMedium: 'email', utmCampaign: null });
  });

  it('matches referrer hosts at dot boundaries and identifies direct traffic', () => {
    expect(deriveLandingFacts(request({ referrer: 'https://mail.example.com/letter' }), landing, cueSets).referrerClass).toBe('email');
    expect(deriveLandingFacts(request({ referrer: 'https://badexample.com/' }), landing, cueSets).referrerClass).toBe('other');
    expect(deriveLandingFacts(request({ referrer: '' }), landing, cueSets).referrerClass).toBe('direct');
    expect(deriveLandingFacts(request({ referrer: 'https://shop.example.com/previous' }), landing, cueSets).referrerClass).toBe('direct');
  });

  it('uses own hosts from the brand configuration when deriving direct traffic', () => {
    const config = BrandConfigSchema.parse({
      clientId: 'synthetic-client',
      configVersion: '1',
      intentStates: [{ id: 'unclear', label: 'Unclear', testSentence: 'Synthetic unclear state.', unclearRowIsDefault: true }],
      unclearBelow: 0.3,
      signals: kibbleBrandConfig.signals,
      cueSets: [],
      landing: { ...landing, utmAllow: kibbleBrandConfig.landing.utmAllow, referrerClasses: [{ class: 'email', hosts: ['mail.example.com'] }] },
      barredTags: { unclear: [] },
      policy: {
        agencyMaximum: { freedom: 'fixed', capabilities: [] },
        client: { freedom: 'fixed', capabilities: [] },
        pageTypes: { home: { freedom: 'fixed', capabilities: [] } },
      },
      consent: { required: false, source: { kind: 'cookie' } },
      measurement: { holdoutShare: 0, saltRef: 'synthetic', conversionWindowDays: 0, refundWindowDays: 0, horizon: '2026-12-01', plannedZoneTests: 0 },
      policies: [],
    });

    expect(deriveLandingFacts(request({ referrer: 'https://shop.example.com/previous' }), landingConfigForFacts(config), cueSets).referrerClass).toBe('direct');
  });

  it('derives local hours and Sunday-first weekdays through daylight-saving and midnight boundaries', () => {
    const beforeSpringForward = deriveLandingFacts(request({ landedAt: new Date('2026-03-08T07:30:00Z') }), landing, cueSets);
    const afterSpringForward = deriveLandingFacts(request({ landedAt: new Date('2026-03-08T08:30:00Z') }), landing, cueSets);
    const beforeMidnight = deriveLandingFacts(request({ landedAt: new Date('2026-01-05T05:30:00Z') }), landing, cueSets);
    const afterMidnight = deriveLandingFacts(request({ landedAt: new Date('2026-01-05T06:30:00Z') }), landing, cueSets);

    expect(beforeSpringForward).toMatchObject({ landingHourLocal: 1, landingWeekday: 1 });
    expect(afterSpringForward).toMatchObject({ landingHourLocal: 3, landingWeekday: 1 });
    expect(beforeMidnight).toMatchObject({ landingHourLocal: 23, landingWeekday: 1 });
    expect(afterMidnight).toMatchObject({ landingHourLocal: 0, landingWeekday: 2 });
  });

  it('returns only category IDs and cue flags from case-insensitive whole-word search matches', () => {
    const facts = deriveLandingFacts(request({ search: 'GIFT bundle compare gifting private-search-text' }), landing, cueSets);

    expect(facts).toMatchObject({
      searchPresent: true,
      searchCategories: ['gifts', 'bundles'],
      cues: { gift: true, compare: true },
    });
    expect(JSON.stringify(facts)).not.toContain('private-search-text');
  });
});

describe('BrandConfigSchema landing validation', () => {
  it('rejects a route lookaround', () => {
    const config = structuredClone(kibbleBrandConfig);
    config.landing.routes[0]!.pattern = '^(?=/)$';

    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it('rejects a route backreference', () => {
    const config = structuredClone(kibbleBrandConfig);
    config.landing.routes[0]!.pattern = '^/(a)\\1$';

    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it('rejects an invalid IANA time zone', () => {
    const config = structuredClone(kibbleBrandConfig);
    config.landing.timeZone = 'Mars/Olympus_Mons';

    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it('rejects a referrer host assigned to two classes', () => {
    const config = structuredClone(kibbleBrandConfig);
    config.landing.referrerClasses = [
      { class: 'search', hosts: ['example.com'] },
      { class: 'email', hosts: ['example.com'] },
    ];

    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });
});
