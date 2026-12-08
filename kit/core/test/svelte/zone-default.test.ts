import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';

import { createComponentRegistry } from '../../src/adapter/sveltekit/registry.js';
import { createRenderReportCollector } from '../../src/adapter/sveltekit/report.js';
import type { AislesContextInput } from '../../src/adapter/sveltekit/context.js';
import ZonePage from './fixtures/ZonePage.svelte';
import Today from './fixtures/Today.svelte';
import { withoutComments } from './equivalence.js';

const pointer = {
  clientId: 'synthetic-client', tableVersion: 'table-1', generation: 1, program: 'on' as const, programRun: null,
  zones: { 'home.hero': 'current' as const }, zoneTests: [], updatedAt: '2026-09-27',
  updatedBy: 'synthetic-operator', snapshotId: 'synthetic-snapshot',
};

const manifest = {
  clientId: 'synthetic-client', manifestVersion: 'manifest-1', routeManifest: [], commerceFields: [],
  components: {
    Hero: { id: 'Hero', component: 'Hero', props: {}, tags: [], accessibility: { checkedAt: '2026-09-27', result: 'pass' as const } },
  },
  candidates: {
    'hero-default': { id: 'hero-default', component: 'Hero', bind: {}, tags: [], description: 'Default hero.' },
    'hero-candidate': { id: 'hero-candidate', component: 'Hero', bind: {}, tags: [], description: 'Candidate hero.' },
  },
  pageTypes: [{
    id: 'home', freedom: 'narrow' as const,
    zones: [{ id: 'hero', freedom: 'narrow' as const, default: 'hero-default', candidates: ['hero-default', 'hero-candidate'] }],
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
  rows: { home: { deciding: { zones: { hero: { offered: ['hero-candidate'], show: 'hero-candidate', reason: 'Synthetic choice.' } } } } },
  productOrder: {}, zoneTests: [],
  validation: { structural: { passedAt: '2026-09-27', reportRef: 'synthetic-report' }, rendered: null },
};

const brandConfig = {
  clientId: 'synthetic-client', configVersion: 'config-1',
  intentStates: [
    { id: 'deciding', label: 'Deciding', testSentence: 'The session is deciding.' },
    { id: 'unclear', label: 'Unclear', testSentence: 'The evidence is unclear.' },
  ],
  unclearBelow: 0.3, signals: [], cueSets: [],
  landing: { timeZone: 'UTC', routes: [], ownHosts: [], referrerClasses: [], utmAllow: { source: [], medium: [], campaign: [] }, searchCategories: [] },
  barredTags: { deciding: [], unclear: [] },
  policy: {
    agencyMaximum: { freedom: 'wide' as const, capabilities: [] },
    client: { freedom: 'wide' as const, capabilities: [] },
    pageTypes: { home: { freedom: 'narrow' as const } },
  },
  consent: { required: false, source: { kind: 'cookie' as const } },
  measurement: { holdoutShare: 0.1, saltRef: 'synthetic-salt', conversionWindowDays: 7, refundWindowDays: 30, horizon: '2026-12-01', plannedZoneTests: 0 },
  policies: [],
};

function context(overrides: Partial<AislesContextInput> = {}): AislesContextInput {
  return {
    decision: { sessionId: 'synthetic-session', segment: 'table-1.1.deciding', group: 'kit', state: 'deciding', pageType: 'home', arms: {}, defaultBecause: null, adapterError: null, pointer, table, setCookies: [], background: [] },
    pageType: 'home', table, pointer, manifest, brandConfig, copyVariants: [], approvedAssets: [],
    registry: createComponentRegistry(), report: createRenderReportCollector(),
    now: () => new Date('2026-09-27T12:00:00Z'),
    ...overrides,
  };
}

const today = withoutComments(render(Today).body);

describe('Zone default rendering', () => {
  it.each([
    ['no context', undefined, 'home.hero'],
    ['control group', context({ decision: { ...context().decision, group: 'control' } }), 'home.hero'],
    ['excluded group', context({ decision: { ...context().decision, group: 'excluded' } }), 'home.hero'],
    ['program off', context({ pointer: { ...pointer, program: 'off' } }), 'home.hero'],
    ['zone off', context({ pointer: { ...pointer, zones: { 'home.hero': 'off' } } }), 'home.hero'],
    ['null state', context({ decision: { ...context().decision, state: null } }), 'home.hero'],
    ['unclear-as-default', context({ decision: { ...context().decision, state: 'unclear' } }), 'home.hero'],
    ['no table', context({ table: null }), 'home.hero'],
    ['no row', context({ table: { ...table, rows: {} } }), 'home.hero'],
    ['unknown zone', context(), 'home.unknown'],
    ['row shows none', context({ table: { ...table, rows: { home: { deciding: { zones: { hero: { offered: [], show: 'none', reason: 'Nothing shown.' } } } } } } }), 'home.hero'],
    ['row shows the default', context({ table: { ...table, rows: { home: { deciding: { zones: { hero: { offered: ['hero-default'], show: 'hero-default', reason: 'Default chosen.' } } } } } } }), 'home.hero'],
  ])('renders only today\'s markup with %s', (_name, pageContext, zoneId) => {
    const output = render(ZonePage, { props: { context: pageContext, zoneId } }).body;
    expect(withoutComments(output)).toBe(today);
  });

  it('records the manifest default without a fallback reason', () => {
    const pageContext = context({ decision: { ...context().decision, group: 'control' } });
    render(ZonePage, { props: { context: pageContext } }).body;
    expect(pageContext.report.zones()).toEqual({
      hero: { shown: 'hero-default', copy: {}, isDefault: true, renderFallback: null },
    });
  });
});
