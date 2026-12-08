import { describe, expect, it } from 'vitest';

import { ConditionalRegionSchema, PageManifestSchema, selectRegionBranch } from '../src/contracts/page-manifest.js';

const validManifest = {
  clientId: 'synthetic-client',
  manifestVersion: '1',
  routeManifest: [],
  pageTypes: [
    {
      id: 'home',
      freedom: 'wide',
      zones: [
        {
          id: 'hero',
          freedom: 'medium',
          default: 'hero-default',
          candidates: ['hero-default'],
        },
      ],
    },
    { id: 'checkout', freedom: 'fixed', zones: [] },
  ],
  components: {
    hero: {
      id: 'hero',
      component: 'Hero',
      props: {},
      tags: [],
      accessibility: { checkedAt: '2026-09-26T00:00:00Z', result: 'pass' },
    },
  },
  candidates: {
    'hero-default': {
      id: 'hero-default',
      component: 'hero',
      bind: { image: { commerceField: 'image' } },
      tags: [],
      description: 'Synthetic hero for a synthetic shopper.',
    },
  },
  commerceFields: ['image'],
};

describe('PageManifestSchema', () => {
  const resultsRegion = ConditionalRegionSchema.parse({
    id: 'results-or-empty',
    fact: 'search-result-count',
    branches: [
      { when: { op: 'gt', value: 0 }, region: { component: 'hero', bind: {}, defaultMarkup: 'host' } },
      { when: { op: 'eq', value: 0 }, region: { component: 'hero', bind: {}, defaultMarkup: 'host' } },
    ],
  });

  it('parses a valid synthetic manifest', () => {
    expect(PageManifestSchema.safeParse(validManifest).success).toBe(true);
  });

  it.each([
    ['page type', (manifest: any) => { manifest.pageTypes[0].label = ''; }],
    ['zone', (manifest: any) => { manifest.pageTypes[0].zones[0].label = ''; }],
    ['candidate', (manifest: any) => { manifest.candidates['hero-default'].label = ''; }],
  ])('rejects an empty optional %s label', (_kind, invalidate) => {
    const manifest: any = structuredClone(validManifest);
    invalidate(manifest);
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it.each([
    ['a positive finite number', 1, 'gt'],
    ['zero', 0, 'eq'],
    ['a negative number', -1, 'eq'],
    ['NaN', Number.NaN, 'eq'],
    ['a non-number', '1', 'eq'],
    ['null', null, 'eq'],
    ['undefined', undefined, 'eq'],
  ])('selects the zero-result branch for %s unless the count is positive', (_case, factValue, operation) => {
    expect(selectRegionBranch(resultsRegion, factValue).when.op).toBe(operation);
  });

  it('rejects a zone default that is not one of its candidates', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.pageTypes[0]!.zones[0]!.default = 'unknown';
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('rejects a checkout page that is not fixed', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.pageTypes[1]!.freedom = 'wide';
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('rejects zone freedom above its page ceiling', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.pageTypes[0]!.freedom = 'fixed';
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('rejects duplicate zone IDs within a page type', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.pageTypes[0]!.zones.push(structuredClone(manifest.pageTypes[0]!.zones[0]!));
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it.each([
    ['page type', (manifest: any) => { manifest.pageTypes[0].id = 'home.page'; }],
    ['zone', (manifest: any) => { manifest.pageTypes[0].zones[0].id = 'hero_zone'; }],
    ['copy slot', (manifest: any) => { manifest.pageTypes[0].zones[0].copySlots = [{ id: 'headline.copy', default: 'copy-a' }]; }],
  ])('rejects a synthetic %s ID outside the shared grammar', (_kind, invalidate) => {
    const manifest: any = structuredClone(validManifest);
    invalidate(manifest);
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('rejects duplicate page type IDs at parse time', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.pageTypes.push(structuredClone(manifest.pageTypes[0]));
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('rejects unknown zone candidates', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.pageTypes[0]!.zones[0]!.candidates = ['missing'];
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('rejects a required zone that is absent from its page type', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.pageTypes[0]!.requiredZones = ['missing-zone'];
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it.each([
    ['requires', [['hero-default', 'missing-candidate']]],
    ['excludes', [['hero-default', 'missing-candidate']]],
  ])('rejects an unknown candidate ID in %s', (rule, candidates) => {
    const manifest: any = structuredClone(validManifest);
    manifest.pageTypes[0]![rule] = candidates;
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('rejects catalog keys that disagree with component or candidate IDs', () => {
    const componentKeyMismatch: any = structuredClone(validManifest);
    componentKeyMismatch.components.hero.id = 'other-component';
    expect(PageManifestSchema.safeParse(componentKeyMismatch).success).toBe(false);

    const candidateKeyMismatch: any = structuredClone(validManifest);
    candidateKeyMismatch.candidates['hero-default'].id = 'other-candidate';
    expect(PageManifestSchema.safeParse(candidateKeyMismatch).success).toBe(false);
  });

  it('rejects a candidate whose component is not registered', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.candidates['hero-default']!.component = 'missing';
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('rejects a candidate whose component has no passing accessibility check', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.components.hero!.accessibility = null;
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('rejects a candidate that omits a component tag', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.components.hero!.tags = ['urgency'];
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('rejects a commerce field outside the manifest allow-list', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.candidates['hero-default']!.bind.image = { commerceField: 'not-allowed' };
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('rejects a free string prop binding', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.candidates['hero-default']!.bind.headline = { value: 'not-approved' };
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('rejects a prop binding with an extra key', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.candidates['hero-default']!.bind.headline = { copyVariant: 'copy-a', value: 'raw text' };
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('rejects duplicate copy slot IDs within a zone', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.pageTypes[0]!.zones[0]!.copySlots = [
      { id: 'headline', default: 'copy-a' },
      { id: 'headline', default: 'copy-b' },
    ];
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('parses the four fixed manifest extensions', () => {
    const manifest: any = structuredClone(validManifest);
    manifest.contentRecords = {
      proof: { props: [{ title: 'copy-a', body: 'copy-b' }] },
    };
    manifest.computedCopy = {
      heading: { output: 'string', parts: [{ approved: 'copy-a' }, { catalog: 'category-title' }] },
    };
    manifest.fixedChrome = {
      header: { component: 'hero', bind: { modelCallCount: { value: 0 } }, defaultMarkup: 'host' },
      footer: { component: 'hero', bind: { modelCallCount: { value: 0 } }, defaultMarkup: 'host' },
    };
    manifest.pageTypes[0].fixedScaffold = {
      component: 'hero', bind: { headline: { computedCopy: 'heading' } }, interaction: 'host-owned', defaultMarkup: 'host',
    };
    manifest.pageTypes[0].conditionalRegions = [{
      id: 'results-or-empty',
      fact: 'search-result-count',
      branches: [
        { when: { op: 'gt', value: 0 }, region: { component: 'hero', bind: {}, defaultMarkup: 'host' } },
        { when: { op: 'eq', value: 0 }, region: { component: 'hero', bind: {}, defaultMarkup: 'host' } },
      ],
    }];
    expect(PageManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it.each([
    ['a free computed-copy part', (manifest: any) => { manifest.computedCopy.heading.parts = [{ arbitrary: 'copy-a' }]; }],
    ['a checkout scaffold', (manifest: any) => { manifest.pageTypes[1].fixedScaffold = { component: 'hero', bind: {}, interaction: 'host-owned', defaultMarkup: 'host' }; }],
    ['a conditional region without its zero branch', (manifest: any) => { manifest.pageTypes[0].conditionalRegions = [{ id: 'results-or-empty', fact: 'search-result-count', branches: [{ when: { op: 'gt', value: 0 }, region: { component: 'hero', bind: {}, defaultMarkup: 'host' } }] }]; }],
  ])('rejects %s', (_name, invalidate) => {
    const manifest: any = structuredClone(validManifest);
    manifest.computedCopy = { heading: { output: 'string', parts: [{ approved: 'copy-a' }] } };
    invalidate(manifest);
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it.each([
    ['commerce field', { commerceField: 'image' }],
    ['copy slot', { copySlot: 'headline' }],
    ['fact-backed computed copy', { computedCopy: 'fact-heading' }],
  ])('rejects a fixed-chrome %s binding that is not root-layout data', (_name, binding) => {
    const manifest: any = structuredClone(validManifest);
    manifest.computedCopy = { 'fact-heading': { output: 'string', parts: [{ fact: 'result-count' }] } };
    manifest.fixedChrome = {
      header: { component: 'hero', bind: { headline: binding }, defaultMarkup: 'host' },
      footer: { component: 'hero', bind: {}, defaultMarkup: 'host' },
    };
    expect(PageManifestSchema.safeParse(manifest).success).toBe(false);
  });
});
