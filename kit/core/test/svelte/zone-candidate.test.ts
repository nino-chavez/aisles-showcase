import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';

import type { AislesContextInput } from '../../src/adapter/sveltekit/context.js';
import { createComponentRegistry, type ResolveProps } from '../../src/adapter/sveltekit/registry.js';
import { createRenderReportCollector } from '../../src/adapter/sveltekit/report.js';
import type { CopyVariant } from '../../src/contracts/copy-variant-and-approved-asset.js';
import type { PropBinding } from '../../src/contracts/page-manifest.js';
import Candidate from './fixtures/Candidate.svelte';
import ZonePage from './fixtures/ZonePage.svelte';
import EmptyZonePage from './fixtures/EmptyZonePage.svelte';
import Today from './fixtures/Today.svelte';
import Throwing from './fixtures/Throwing.svelte';
import { withoutComments } from './equivalence.js';
import { hashZoneTestDefinition } from '../../src/pointer/operations.js';

const pointer = {
  clientId: 'synthetic-client', tableVersion: 'table-1', generation: 1, program: 'on' as const, programRun: null,
  zones: { 'home.hero': 'current' as const }, zoneTests: [], updatedAt: '2026-09-27',
  updatedBy: 'synthetic-operator', snapshotId: 'synthetic-snapshot',
};

const candidateBind = {
  headline: { copySlot: 'headline' }, supporting: { copyVariant: 'copy-fixed' },
  catalogName: { commerceField: 'category.name' }, assetUrl: { approvedAsset: 'asset-1' },
  count: { value: 3 }, enabled: { value: true },
};

const manifest = {
  clientId: 'synthetic-client', manifestVersion: 'manifest-1', routeManifest: [], commerceFields: ['category.name'],
  components: {
    Hero: { id: 'Hero', component: 'ProductHero', props: {}, tags: [], accessibility: { checkedAt: '2026-09-27', result: 'pass' as const } },
  },
  candidates: {
    'hero-default': { id: 'hero-default', component: 'Hero', bind: {}, tags: [], description: 'Default hero.' },
    'hero-candidate': { id: 'hero-candidate', component: 'Hero', bind: candidateBind, tags: [], description: 'Candidate hero.' },
  },
  pageTypes: [{
    id: 'home', freedom: 'narrow' as const,
    zones: [{
      id: 'hero', freedom: 'narrow' as const, default: 'hero-default', candidates: ['hero-default', 'hero-candidate'],
      copySlots: [{ id: 'headline', default: 'copy-default' }],
    }],
  }],
  contentRecords: {}, computedCopy: {},
};

const table = {
  clientId: 'synthetic-client', tableVersion: 'table-1', contentHash: 'synthetic-hash',
  builtFrom: {
    manifestVersion: 'manifest-1', configVersion: 'config-1', catalogSnapshot: 'catalog-1',
    provider: { id: 'synthetic-provider', version: '1' }, approvedCopySet: 'copy-1',
  },
  review: { by: 'synthetic-reviewer', at: '2026-09-27' },
  rows: { home: { deciding: { zones: { hero: {
    offered: ['hero-candidate'], show: 'hero-candidate', reason: 'Synthetic choice.',
    copy: { headline: { offered: ['copy-chosen'], show: 'copy-chosen', reason: 'Synthetic copy choice.' } },
  } } } } },
  productOrder: {}, zoneTests: [],
  validation: { structural: { passedAt: '2026-09-27', reportRef: 'synthetic-report' }, rendered: null },
};

const brandConfig = {
  clientId: 'synthetic-client', configVersion: 'config-1',
  intentStates: [{ id: 'deciding', label: 'Deciding', testSentence: 'The session is deciding.' }],
  unclearBelow: 0.3, signals: [], cueSets: [],
  landing: { timeZone: 'UTC', routes: [], ownHosts: [], referrerClasses: [], utmAllow: { source: [], medium: [], campaign: [] }, searchCategories: [] },
  barredTags: { deciding: [] as string[] },
  policy: {
    agencyMaximum: { freedom: 'wide' as const, capabilities: [] },
    client: { freedom: 'wide' as const, capabilities: [] },
    pageTypes: { home: { freedom: 'narrow' as const } },
  },
  consent: { required: false, source: { kind: 'cookie' as const } },
  measurement: { holdoutShare: 0.1, saltRef: 'synthetic-salt', conversionWindowDays: 7, refundWindowDays: 30, horizon: '2026-12-01', plannedZoneTests: 0 },
  policies: [{ id: 'delivery', revision: '2', effectiveAt: '2026-09-01' }],
};

function variant(id: string, text: string): CopyVariant {
  return {
    id, clientId: 'synthetic-client', slot: { pageType: 'home', zoneId: 'hero', slotId: id === 'copy-chosen' ? 'headline' : 'supporting' },
    locale: 'en-US', text, tags: [] as string[], dependsOn: [] as { policy: string; revision: string }[], status: 'approved' as const,
    drafted: { by: 'synthetic-writer', at: '2026-09-01' },
    approval: { by: 'synthetic-approver', at: '2026-09-01', reviewBy: '2026-10-31' },
  };
}

function makeContext(options: {
  resolveProps?: ResolveProps;
  registered?: boolean;
  component?: typeof Candidate;
  variants?: ReturnType<typeof variant>[];
  candidateTags?: string[];
  barredTags?: string[];
  bind?: Record<string, PropBinding>;
  propsSchema?: unknown;
  contentRecords?: typeof manifest.contentRecords;
  computedCopy?: typeof manifest.computedCopy;
  copyContext?: AislesContextInput['copyContext'];
  now?: Date;
  testArm?: 'candidate' | 'default';
} = {}): AislesContextInput {
  const registry = createComponentRegistry();
  if (options.registered !== false) {
    registry.registerComponent('ProductHero', options.component ?? Candidate, options.resolveProps ?? (() => ({ catalogName: 'Catalog name' })));
  }
  const testDefinition = { testId: 'hero-test', pageType: 'home', zoneId: 'hero', treatmentByState: { deciding: 'hero-candidate' } };
  const tested = options.testArm !== undefined;
  const testedPointer = tested
    ? { ...pointer, zoneTests: [{ runId: 'run-hero', testId: testDefinition.testId, definitionHash: hashZoneTestDefinition(testDefinition) }] }
    : pointer;
  const testedTable = tested ? {
    ...table,
    rows: { home: { deciding: { zones: { hero: {
      offered: ['hero-default', 'hero-candidate'], show: 'hero-default', reason: 'Synthetic default arm.',
      copy: { headline: { offered: ['copy-default', 'copy-chosen'], show: 'copy-chosen', reason: 'Synthetic checked copy.' } },
    } } } } },
    zoneTests: [testDefinition],
  } : table;
  return {
    decision: { sessionId: 'synthetic-session', segment: 'table-1.1.deciding', group: 'kit', state: 'deciding', pageType: 'home', arms: options.testArm === undefined ? {} : { 'run-hero': options.testArm }, defaultBecause: null, adapterError: null, pointer: testedPointer, table: testedTable, setCookies: [], background: [] },
    pageType: 'home', table: testedTable, pointer: testedPointer,
    manifest: {
      ...manifest,
      contentRecords: options.contentRecords ?? manifest.contentRecords,
      computedCopy: options.computedCopy ?? manifest.computedCopy,
      components: {
        ...manifest.components,
        Hero: { ...manifest.components.Hero, props: options.propsSchema ?? manifest.components.Hero.props },
      },
      candidates: {
        ...manifest.candidates,
        'hero-candidate': {
          ...manifest.candidates['hero-candidate'],
          bind: options.bind ?? candidateBind,
          tags: options.candidateTags ?? [],
        },
      },
    },
    brandConfig: { ...brandConfig, barredTags: { deciding: options.barredTags ?? [] } },
    copyVariants: options.variants ?? [variant('copy-chosen', 'Chosen headline'), variant('copy-fixed', 'Fixed supporting text')],
    approvedAssets: [{
      id: 'asset-1', clientId: 'synthetic-client', url: 'https://assets.invalid/approved.jpg', tags: [], status: 'approved',
      approval: { by: 'synthetic-approver', at: '2026-09-01', reviewBy: '2026-10-31' },
    }],
    registry, report: createRenderReportCollector(), now: () => options.now ?? new Date('2026-09-27T12:00:00Z'),
    copyContext: options.copyContext,
  };
}

const today = withoutComments(render(Today).body);

function rendered(context: AislesContextInput): string {
  return withoutComments(render(ZonePage, { props: { context } }).body);
}

describe('Zone-test arm rendering', () => {
  it('renders the declared treatment for a candidate arm even when the ordinary table row keeps the host default', () => {
    const context = makeContext({ testArm: 'candidate' });

    const output = rendered(context);

    expect(output).toContain('<h1>Chosen headline</h1>');
    expect(output).not.toBe(today);
    expect(context.report.zones().hero).toMatchObject({ shown: 'hero-candidate', isDefault: false, renderFallback: null });
  });

  it('renders the host default for a default arm', () => {
    const context = makeContext({ testArm: 'default' });

    expect(rendered(context)).toBe(today);
    expect(context.report.zones().hero).toMatchObject({ shown: 'hero-default', isDefault: true, renderFallback: null });
  });
});

describe('Zone candidate rendering', () => {
  it('renders the registered candidate from approved bindings and reports the stored facts', () => {
    let receivedFields: Readonly<Record<string, string>> | undefined;
    const context = makeContext({ resolveProps: (fields) => {
      receivedFields = fields;
      return { catalogName: 'Catalog name' };
    } });

    const output = rendered(context);

    expect(output).toContain('<h1>Chosen headline</h1>');
    expect(output).toContain('<p>Fixed supporting text</p>');
    expect(output).toContain('<p>Catalog name</p>');
    expect(output).toContain('src="https://assets.invalid/approved.jpg"');
    expect(output).toContain('<strong>3</strong>');
    expect(receivedFields).toEqual({ catalogName: 'category.name' });
    expect(context.report.zones()).toEqual({
      hero: { shown: 'hero-candidate', copy: { headline: 'copy-chosen' }, isDefault: false, renderFallback: null },
    });
  });

  it.each([
    ['through the end of its UTC review-by date', new Date('2026-10-31T23:59:59.999Z'), true],
    ['at the start of the next UTC date', new Date('2026-11-01T00:00:00.000Z'), false],
  ])('applies the UTC copy-expiry boundary %s', (_case, now, eligible) => {
    const context = makeContext({ now });

    expect(rendered(context)).toBe(eligible ? rendered(makeContext()) : today);
    expect(context.report.zones().hero?.renderFallback).toBe(eligible ? null : 'variant_expired');
  });

  it.each([
    ['invalid_candidate', () => makeContext({ registered: false })],
    ['variant_not_approved', () => makeContext({ variants: [{ ...variant('copy-chosen', 'Blocked'), status: 'draft', approval: null }, variant('copy-fixed', 'Fixed supporting text')] })],
    ['variant_expired', () => makeContext({ variants: [{ ...variant('copy-chosen', 'Expired'), approval: { by: 'synthetic-approver', at: '2026-09-01', reviewBy: '2026-09-26' } }, variant('copy-fixed', 'Fixed supporting text')] })],
    ['policy_revised', () => {
      const revised = variant('copy-chosen', 'Old policy copy');
      revised.dependsOn = [{ policy: 'delivery', revision: '1' }];
      return makeContext({ variants: [revised, variant('copy-fixed', 'Fixed supporting text')] });
    }],
    ['barred_tag', () => makeContext({ candidateTags: ['urgency'], barredTags: ['urgency'] })],
    ['render_error', () => makeContext({ resolveProps: () => { throw new Error('synthetic data-layer failure'); } })],
  ] as const)('renders today\'s markup and reports %s', (reason, buildContext) => {
    const context = buildContext();
    expect(rendered(context)).toBe(today);
    expect(context.report.zones()).toEqual({
      hero: { shown: 'hero-default', copy: { headline: 'copy-default' }, isDefault: true, renderFallback: reason },
    });
  });

  it('rejects a string literal binding before it reaches the component', () => {
    const malformed = { ...candidateBind, headline: { value: 'FORBIDDEN_LITERAL' } } as unknown as Record<string, PropBinding>;
    const context = makeContext({ bind: malformed });
    const output = rendered(context);
    expect(output).toBe(today);
    expect(output).not.toContain('FORBIDDEN_LITERAL');
    expect(context.report.zones().hero?.renderFallback).toBe('invalid_candidate');
  });

  it('does not generate text when a selected copy variant is absent', () => {
    const context = makeContext({ variants: [variant('copy-fixed', 'Fixed supporting text')] });
    const output = rendered(context);
    expect(output).toBe(today);
    expect(context.report.zones().hero?.renderFallback).toBe('variant_not_approved');
  });

  // Each case binds only catalogName, so the schema check is the one thing that can fail; the first case shows the
  // same setup renders the candidate when the props are valid.
  const onlyCatalogName = { catalogName: { commerceField: 'category.name' } } as const;
  const schema = (catalogName: unknown) => ({ type: 'object', properties: { catalogName }, required: ['catalogName'], additionalProperties: false });

  it('renders the candidate when the resolved props match the schema', () => {
    const context = makeContext({ bind: onlyCatalogName, propsSchema: schema({ type: 'string' }) });
    expect(rendered(context)).not.toBe(today);
    expect(context.report.zones().hero?.renderFallback).toBeNull();
  });

  it('builds nested props from dotted bind keys and checks them against the nested schema', () => {
    const context = makeContext({
      bind: { 'copy.headline': { copySlot: 'headline' }, catalogName: { commerceField: 'category.name' } },
      propsSchema: {
        type: 'object',
        properties: {
          copy: { type: 'object', properties: { headline: { type: 'string' } }, required: ['headline'], additionalProperties: false },
          catalogName: { type: 'string', enum: ['Catalog name'] },
        },
        required: ['copy', 'catalogName'],
        additionalProperties: false,
      },
    });
    expect(rendered(context)).not.toBe(today);
    expect(context.report.zones().hero?.renderFallback).toBeNull();
  });

  it.each([
    ['a required prop resolved as undefined', () => makeContext({ bind: onlyCatalogName, propsSchema: schema({ type: 'string' }), resolveProps: () => ({ catalogName: undefined }) })],
    ['a required prop with no declared type resolved as undefined', () => makeContext({ bind: onlyCatalogName, propsSchema: schema({}), resolveProps: () => ({ catalogName: undefined }) })],
    ['an extra prop where additional properties are forbidden', () => makeContext({ bind: onlyCatalogName, propsSchema: schema({ type: 'string' }), resolveProps: () => ({ catalogName: 'Catalog name', unexpected: true }) })],
    ['a prop with the wrong type', () => makeContext({ bind: onlyCatalogName, propsSchema: schema({ type: 'number' }) })],
    ['a value outside the schema enum', () => makeContext({ bind: onlyCatalogName, propsSchema: schema({ type: 'string', enum: ['Another name'] }) })],
    ['a dotted bind key that would path through a plain prop', () => makeContext({ bind: { ...onlyCatalogName, rank: { value: 2 }, 'rank.part': { value: 1 } }, propsSchema: { type: 'object', properties: { catalogName: { type: 'string' }, rank: { type: 'object' } }, required: ['catalogName'], additionalProperties: false } })],
    ['a plain prop set where a dotted bind key already built an object', () => makeContext({ bind: { ...onlyCatalogName, 'rank.part': { value: 1 }, rank: { value: 2 } }, propsSchema: { type: 'object', properties: { catalogName: { type: 'string' }, rank: { type: 'number' } }, required: ['catalogName'], additionalProperties: false } })],
    ['an unknown schema keyword', () => makeContext({ bind: onlyCatalogName, propsSchema: { ...schema({ type: 'string' }), minProperties: 1 } })],
  ] as const)('falls back for %s', (_case, buildContext) => {
    const context = buildContext();
    expect(rendered(context)).toBe(today);
    expect(context.report.zones().hero?.renderFallback).toBe('invalid_candidate');
  });

  it('renders when the complete resolved props satisfy the component schema', () => {
    const context = makeContext({ propsSchema: {
      type: 'object',
      properties: {
        headline: { type: 'string' }, supporting: { type: 'string' }, catalogName: { type: 'string' },
        assetUrl: { type: 'string' }, count: { type: 'number' }, enabled: { type: 'boolean' },
      },
      required: ['headline', 'supporting', 'catalogName', 'assetUrl', 'count', 'enabled'],
      additionalProperties: false,
    } });
    expect(rendered(context)).not.toBe(today);
    expect(context.report.zones().hero?.renderFallback).toBeNull();
  });

  it('resolves a content record whose text leaf is an approved copy variant', () => {
    const context = makeContext({
      bind: { headline: { contentRecord: 'record' } },
      contentRecords: { record: { props: 'copy-chosen' } },
    });
    expect(rendered(context)).toContain('<h1>Chosen headline</h1>');
    expect(context.report.zones().hero?.renderFallback).toBeNull();
  });

  it('falls back when a content record contains free text', () => {
    const context = makeContext({
      bind: { headline: { contentRecord: 'record' } },
      contentRecords: { record: { props: 'unapproved free text' } },
    });
    expect(rendered(context)).toBe(today);
    expect(context.report.zones().hero?.renderFallback).toBe('variant_not_approved');
  });

  it('falls back when computed copy needs a fact that is absent at render time', () => {
    const context = makeContext({
      bind: { headline: { computedCopy: 'count' } },
      computedCopy: { count: { output: 'string', parts: [{ fact: 'result-count' }] } },
      copyContext: { declaredFacts: ['result-count'], facts: {} },
    });
    expect(rendered(context)).toBe(today);
    expect(context.report.zones().hero?.renderFallback).toBe('invalid_candidate');
  });
});

describe('a candidate that throws while rendering', () => {
  // Svelte runs a boundary's failed snippet on the server only when render() gets transformError (5.51+). SvelteKit
  // does not pass it yet, so this proves the Zone is ready for it, and covers client-side rendering, where the
  // boundary always applies.
  it('falls back to today\'s markup and reports render_error when transformError is supplied', () => {
    const context = makeContext({ component: Throwing as unknown as typeof Candidate });
    const html = render(ZonePage, { props: { context }, transformError: () => ({ message: 'redacted' }) }).body;
    expect(withoutComments(html)).toBe(today);
    expect(context.report.zones().hero).toMatchObject({ isDefault: true, renderFallback: 'render_error' });
  });

  it('still fails the whole render without transformError, as SvelteKit does today', () => {
    const context = makeContext({ component: Throwing as unknown as typeof Candidate });
    // render() builds the HTML lazily; the error surfaces when .body is read.
    expect(() => render(ZonePage, { props: { context } }).body).toThrow('synthetic candidate render failure');
  });

  it('renders nothing for a zone with no default markup, and the candidate when the table picks one', () => {
    expect(withoutComments(render(EmptyZonePage).body).trim()).toBe('');
    const output = withoutComments(render(EmptyZonePage, { props: { context: makeContext() } }).body);
    expect(output).toContain('<h1>Chosen headline</h1>');
  });

  it('renders the default candidate with the chosen copy when the table keeps the candidate but changes its copy', () => {
    const context = makeContext();
    const withCopy: AislesContextInput = {
      ...context,
      manifest: {
        ...context.manifest,
        candidates: {
          ...context.manifest.candidates,
          'hero-default': { ...context.manifest.candidates['hero-default']!, bind: { headline: { copySlot: 'headline' } } },
        },
      },
      table: {
        ...context.table!,
        rows: { home: { deciding: { zones: { hero: {
          offered: ['hero-default', 'hero-candidate'], show: 'hero-default', reason: 'Synthetic choice.',
          copy: { headline: { offered: ['copy-default', 'copy-chosen'], show: 'copy-chosen', reason: 'Synthetic copy choice.' } },
        } } } } },
      },
    };

    const output = rendered(withCopy);

    expect(output).toContain('<h1>Chosen headline</h1>');
    expect(output).not.toBe(today);
    expect(Object.values(withCopy.report.zones()).at(-1)).toMatchObject({ shown: 'hero-default', copy: { headline: 'copy-chosen' }, isDefault: false });
  });
});


describe('listing prop resolution', () => {
  function listingContext() {
    const received: unknown[] = [];
    const ctx = makeContext({ resolveProps: (_fields, scope) => { received.push(scope); return { catalogName: 'Ordered catalog' }; } });
    ctx.brandConfig = structuredClone(ctx.brandConfig);
    ctx.manifest = structuredClone(ctx.manifest);
    ctx.table = structuredClone(ctx.table!);
    ctx.brandConfig.policy.agencyMaximum.capabilities = ['order_products'];
    ctx.brandConfig.policy.client.capabilities = ['order_products'];
    const zone = ctx.manifest.pageTypes[0]!.zones[0]!;
    zone.productOrder = { categoryFrom: 'route' };
    zone.default = 'hero-candidate';
    zone.copySlots![0]!.default = 'copy-chosen';
    ctx.table.productOrder = { synthetic: { deciding: ['b', 'a'] } };
    return { ctx, received };
  }
  it('resolves an active ranked listing even when its candidate and copy equal the defaults', () => {
    const { ctx, received } = listingContext();
    expect(rendered(ctx)).toContain('Ordered catalog');
    expect(received).toEqual([{ zone: 'home.hero', productOrderingAllowed: true, productOrder: { categoryFrom: 'route' } }]);
  });
  it('keeps the host default when ordering is barred and tells a non-default candidate to preserve catalog order', () => {
    const { ctx, received } = listingContext();
    ctx.brandConfig.policy.zones = { 'home.hero': { capabilities: [] } };
    expect(rendered(ctx)).toBe(today);
    expect(received).toEqual([]);
    ctx.manifest.pageTypes[0]!.zones[0]!.default = 'hero-default';
    expect(rendered(ctx)).toContain('Ordered catalog');
    expect(received).toEqual([{ zone: 'home.hero', productOrderingAllowed: false, productOrder: { categoryFrom: 'route' } }]);
  });
});
