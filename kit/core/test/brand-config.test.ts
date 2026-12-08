import { describe, expect, it } from 'vitest';

import { BrandConfigSchema, RuleBaselineSchema, StoredBrandConfigSchema } from '../src/contracts/brand-config.js';

const validBrandConfig = {
  clientId: 'synthetic-client',
  configVersion: '1',
  intentStates: [{ id: 'unclear', label: 'Unclear', testSentence: 'A session is unclear when evidence is weak.', unclearRowIsDefault: true }],
  unclearBelow: 0.3,
  signals: [
    { id: 'page', family: 'request', atLanding: true, values: ['home'], derivation: 'synthetic', meaning: 'Landing page', owner: 'operator', retentionDays: 7, consumer: 'classifier', failureMeasure: 'synthetic check' },
    { id: 'referrer_class', family: 'external', atLanding: true, values: ['search', 'email', 'social', 'direct', 'other'], derivation: 'synthetic', meaning: 'Referrer class', owner: 'operator', retentionDays: 7, consumer: 'classifier', failureMeasure: 'synthetic check' },
    { id: 'utm_source', family: 'external', atLanding: true, values: ['newsletter', 'none', 'other'], derivation: 'synthetic', meaning: 'UTM source', owner: 'operator', retentionDays: 7, consumer: 'classifier', failureMeasure: 'synthetic check' },
    { id: 'utm_medium', family: 'external', atLanding: true, values: ['email', 'none', 'other'], derivation: 'synthetic', meaning: 'UTM medium', owner: 'operator', retentionDays: 7, consumer: 'classifier', failureMeasure: 'synthetic check' },
    { id: 'utm_campaign', family: 'external', atLanding: true, values: ['spring', 'none', 'other'], derivation: 'synthetic', meaning: 'UTM campaign', owner: 'operator', retentionDays: 7, consumer: 'classifier', failureMeasure: 'synthetic check' },
  ],
  cueSets: [{ id: 'gift', words: ['gift'] }],
  landing: {
    timeZone: 'America/Chicago',
    ownHosts: ['shop.synthetic.example'],
    routes: [{ pattern: '^/$', template: '/', pageType: 'home' }],
    referrerClasses: [],
    utmAllow: { source: ['newsletter'], medium: ['email'], campaign: ['spring'] },
    searchCategories: [{ categoryId: 'gift', words: ['gift'] }],
  },
  barredTags: { unclear: ['reassurance'] },
  policy: {
    agencyMaximum: { freedom: 'wide', capabilities: ['choose_candidate', 'choose_copy_variant'] },
    client: { freedom: 'medium', capabilities: ['choose_candidate'] },
    pageTypes: { home: { freedom: 'narrow', capabilities: ['choose_candidate'] } },
    zones: { 'home.hero': { freedom: 'fixed', capabilities: ['choose_candidate'] } },
  },
  consent: { required: true, source: { kind: 'cookie', name: 'consent' } },
  measurement: { holdoutShare: 0.1, saltRef: 'synthetic-salt', conversionWindowDays: 14, refundWindowDays: 30, horizon: '2026-12-01', plannedZoneTests: 1 },
  policies: [{ id: 'returns', revision: '1', effectiveAt: '2026-09-26' }],
};

describe('BrandConfigSchema', () => {
  it('parses a valid synthetic brand configuration', () => {
    expect(BrandConfigSchema.safeParse(validBrandConfig).success).toBe(true);
    expect(RuleBaselineSchema.safeParse({ clientId: 'synthetic-client', version: '1', states: ['unclear'], logPrior: { unclear: 0 }, rules: [{ id: 'synthetic-rule', when: [{ signal: 'page', op: 'eq', values: ['home'] }], weights: { unclear: 1 }, reason: 'synthetic reason' }], temperature: 1, unclearBelow: 0.3 }).success).toBe(true);
  });

  it('rejects an empty optional intent-state meaning', () => {
    const config: any = structuredClone(validBrandConfig);
    config.intentStates[0].meaning = '';
    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it.each(['id', 'family', 'atLanding', 'values', 'derivation', 'meaning', 'owner', 'retentionDays', 'consumer', 'failureMeasure'])('rejects a signal missing required fact %s', (fact) => {
    const config: any = structuredClone(validBrandConfig);
    delete config.signals[0]![fact];
    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it('rejects synthetic intent-state IDs outside the shared grammar and duplicates at parse time', () => {
    const malformed: any = structuredClone(validBrandConfig);
    malformed.intentStates[0].id = 'unclear.state';
    expect(BrandConfigSchema.safeParse(malformed).success).toBe(false);

    const duplicate: any = structuredClone(validBrandConfig);
    duplicate.intentStates.push(structuredClone(duplicate.intentStates[0]));
    expect(BrandConfigSchema.safeParse(duplicate).success).toBe(false);
  });

  it('rejects a client freedom above its agency maximum', () => {
    const config: any = structuredClone(validBrandConfig);
    config.policy.agencyMaximum.freedom = 'narrow';
    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it('rejects page capabilities that widen the client policy', () => {
    const config: any = structuredClone(validBrandConfig);
    config.policy.pageTypes.home!.capabilities.push('choose_copy_variant');
    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it('rejects a zone policy that widens its page policy', () => {
    const config: any = structuredClone(validBrandConfig);
    config.policy.zones['home.hero']!.freedom = 'wide';
    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it('rejects a dotted-page zone policy that widens its page policy', () => {
    const config: any = structuredClone(validBrandConfig);
    config.policy.pageTypes = {
      'catalog.v2': { freedom: 'narrow', capabilities: ['choose_candidate'] },
    };
    config.policy.zones = {
      'catalog.v2.hero': { freedom: 'wide', capabilities: ['choose_candidate'] },
    };

    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it.each(['zones', 'byState'] as const)('defers an ambiguous dotted %s key to the manifest-aware compiler', (layer) => {
    const config: any = structuredClone(validBrandConfig);
    config.policy.pageTypes = {
      catalog: { freedom: 'medium' },
      'catalog.v2': { freedom: 'medium' },
    };
    config.policy.zones = {};
    config.policy.byState = {};
    config.policy[layer]['catalog.v2.hero'] = layer === 'zones' ? {} : { unclear: {} };

    expect(BrandConfigSchema.safeParse(config).success).toBe(true);
  });

  it('rejects zone capabilities above the client when page capabilities are omitted', () => {
    const config: any = structuredClone(validBrandConfig);
    delete config.policy.pageTypes.home!.capabilities;
    config.policy.zones['home.hero']!.capabilities = ['choose_candidate', 'choose_copy_variant'];
    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it('rejects a rule baseline with a non-positive temperature', () => {
    expect(RuleBaselineSchema.safeParse({ clientId: 'synthetic-client', version: '1', states: ['unclear'], logPrior: { unclear: 0 }, rules: [], temperature: 0, unclearBelow: 0.3 }).success).toBe(false);
  });

  it('rejects a synthetic rule baseline without its client ID', () => {
    expect(RuleBaselineSchema.safeParse({ version: '1', states: ['unclear'], logPrior: { unclear: 0 }, rules: [], temperature: 1, unclearBelow: 0.3 }).success).toBe(false);
  });

  it('rejects a measurement horizon that is not an ISO date', () => {
    const config: any = structuredClone(validBrandConfig);
    config.measurement.horizon = '2026/12/01';
    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it.each([
    ['scheme', 'https://shop.synthetic.example'],
    ['path', 'shop.synthetic.example/catalog'],
  ])('rejects an own host with a %s', (_kind, ownHost) => {
    const config: any = structuredClone(validBrandConfig);
    config.landing.ownHosts = [ownHost];

    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it('rejects duplicate own hosts', () => {
    const config: any = structuredClone(validBrandConfig);
    config.landing.ownHosts = ['shop.synthetic.example', 'shop.synthetic.example'];

    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it('rejects an own host shared with a referrer class', () => {
    const config: any = structuredClone(validBrandConfig);
    config.landing.referrerClasses = [{ class: 'email', hosts: ['shop.synthetic.example'] }];

    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
  });

  it('rejects landing campaign allowances that drift from their signal vocabulary', () => {
    const config: any = structuredClone(validBrandConfig);
    config.landing.utmAllow.source = [];
    const result = BrandConfigSchema.safeParse(config);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map(({ message }) => message)).toContain(
      'Brand synthetic-client landing utmAllow.source is missing declared value newsletter',
    );
  });

  it('rejects a landing campaign allowance outside its signal vocabulary', () => {
    const config: any = structuredClone(validBrandConfig);
    config.landing.utmAllow.source.push('untracked');

    const result = BrandConfigSchema.safeParse(config);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map(({ message }) => message)).toContain(
      'Brand synthetic-client landing utmAllow.source value untracked is not declared by utm_source',
    );
  });

  it('rejects a landing referrer class outside its signal vocabulary', () => {
    const config: any = structuredClone(validBrandConfig);
    config.landing.referrerClasses = [{ class: 'email', hosts: ['mail.synthetic.example'] }];
    config.signals.find((signal: { id: string }) => signal.id === 'referrer_class').values = ['search', 'direct', 'other'];

    const result = BrandConfigSchema.safeParse(config);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map(({ message }) => message)).toContain(
      'Brand synthetic-client landing referrerClasses value email is not declared by referrer_class',
    );
  });
});

describe('StoredBrandConfigSchema', () => {
  it('reads a stored configuration that a later coherence rule rejects', () => {
    const config: any = structuredClone(validBrandConfig);
    config.landing.utmAllow.source = [];
    expect(BrandConfigSchema.safeParse(config).success).toBe(false);
    expect(StoredBrandConfigSchema.parse(config).configVersion).toBe(validBrandConfig.configVersion);
  });

  it('still rejects a configuration of the wrong shape', () => {
    const config: any = structuredClone(validBrandConfig);
    config.unclearBelow = 2;
    delete config.intentStates;
    expect(StoredBrandConfigSchema.safeParse(config).success).toBe(false);
  });
});
