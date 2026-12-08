import { describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

import { createAislesHandle, signalsBeaconScript, type AislesLocals, type SvelteKitEvent } from 'aisles-core/sveltekit';
import { EventEnvelopeSchema, findForbiddenEventData, type EventEnvelope } from '../../src/contracts/events.js';
import type { RequestDecision } from '../../src/adapter/request-decision.js';
import { createComponentRegistry } from '../../src/adapter/sveltekit/registry.js';
import type { AislesContextInput } from '../../src/adapter/sveltekit/context.js';
import { hashZoneTestDefinition } from '../../src/pointer/operations.js';
import Candidate from './fixtures/Candidate.svelte';
import ZonePage from './fixtures/ZonePage.svelte';

function requestDecision(overrides: Partial<RequestDecision> = {}): RequestDecision {
  return {
    sessionId: 'synthetic-session', visitorHash: 'synthetic-visitor-hash', segment: 'table-1.1.deciding', group: 'kit', state: 'deciding',
    pageType: 'home', arms: {},
    defaultBecause: null, adapterError: null,
    pointer: { clientId: 'synthetic-client', tableVersion: 'table-1', generation: 1, program: 'on', zones: {}, zoneTests: [], snapshotId: 'snapshot-1' },
    table: null,
    setCookies: [],
    background: [],
    ...overrides,
  };
}

function requestHook(
  decision: RequestDecision,
  sendEvents: (events: readonly EventEnvelope[]) => Promise<void> = async () => undefined,
) {
  return {
    clientId: 'synthetic-client',
    handle: vi.fn(async () => decision),
    requestId: () => 'request-1',
    expiresAt: () => '2027-02-06T00:00:00.000Z',
    sendEvents,
    cartEvent: async () => null,
    sessionCartAction: async () => undefined,
    sessionPageFact: vi.fn(async () => undefined),
    handleSignals: vi.fn(async (): Promise<Response | null> => null),
    handleTraits: vi.fn(async (): Promise<Response | null> => null),
  };
}

const testedDefinition = { testId: 'hero-test', pageType: 'home', zoneId: 'hero', treatmentByState: { deciding: 'hero-candidate' } };

function testedDecision(arm: 'candidate' | 'default', mutate: (decision: RequestDecision) => void = () => undefined): RequestDecision {
  const definitionHash = hashZoneTestDefinition(testedDefinition);
  const table = {
    clientId: 'synthetic-client', tableVersion: 'table-1', contentHash: 'f'.repeat(64),
    builtFrom: { manifestVersion: 'manifest-1', configVersion: 'config-1', catalogSnapshot: 'catalog-1', provider: { id: 'synthetic', version: '1' }, approvedCopySet: 'copy-1' },
    review: { by: 'synthetic-reviewer', at: '2026-10-06' },
    rows: { home: { deciding: { zones: { hero: { offered: ['hero-default', 'hero-candidate'], show: 'hero-default', reason: 'Synthetic ordinary default.' } } } } },
    productOrder: {}, zoneTests: [testedDefinition],
    validation: { structural: { passedAt: '2026-10-06', reportRef: 'structural' }, rendered: null },
  };
  const decision = requestDecision({
    arms: { 'run-hero': arm }, table,
    pointer: { ...requestDecision().pointer, programRun: { runId: 'program-run', holdoutShare: 0.1 }, zoneTests: [{ runId: 'run-hero', testId: 'hero-test', definitionHash }] },
  });
  mutate(decision);
  return decision;
}

function renderedTestZone(decision: RequestDecision, report: AislesLocals['aislesReport']): string {
  const registry = createComponentRegistry();
  registry.registerComponent('ProductHero', Candidate, () => ({}));
  const context: AislesContextInput = {
    decision, pageType: 'home', table: decision.table, pointer: { ...decision.pointer, programRun: decision.pointer.programRun ?? null, updatedAt: '2026-10-06', updatedBy: 'synthetic-operator' },
    manifest: {
      clientId: 'synthetic-client', manifestVersion: 'manifest-1', routeManifest: [], commerceFields: [],
      components: { Hero: { id: 'Hero', component: 'ProductHero', props: {}, tags: [], accessibility: { checkedAt: '2026-10-06', result: 'pass' } } },
      candidates: {
        'hero-default': { id: 'hero-default', component: 'Hero', bind: {}, tags: [], description: 'Host default.' },
        'hero-candidate': { id: 'hero-candidate', component: 'Hero', bind: {}, tags: [], description: 'Test candidate.' },
      },
      pageTypes: [{ id: 'home', freedom: 'narrow', zones: [{ id: 'hero', freedom: 'narrow', default: 'hero-default', candidates: ['hero-default', 'hero-candidate'] }] }],
      contentRecords: {}, computedCopy: {},
    },
    brandConfig: {
      clientId: 'synthetic-client', configVersion: 'config-1', intentStates: [{ id: 'deciding', label: 'Deciding', testSentence: 'Synthetic.' }], unclearBelow: 0.3,
      signals: [], cueSets: [], landing: { timeZone: 'UTC', routes: [], ownHosts: [], referrerClasses: [], utmAllow: { source: [], medium: [], campaign: [] }, searchCategories: [] },
      barredTags: { deciding: [] }, policy: { agencyMaximum: { freedom: 'wide', capabilities: [] }, client: { freedom: 'wide', capabilities: [] }, pageTypes: { home: { freedom: 'narrow' } } },
      consent: { required: false, source: { kind: 'cookie' } }, measurement: { holdoutShare: 0.1, saltRef: 'salt', conversionWindowDays: 7, refundWindowDays: 30, horizon: '2026-12-01', plannedZoneTests: 1 }, policies: [],
    },
    copyVariants: [], approvedAssets: [], registry, report,
  };
  return render(ZonePage, { props: { context } }).body;
}

async function handledZoneExposure(decision: RequestDecision, status = 200): Promise<{ markup: string; exposure: EventEnvelope }> {
  const sent: EventEnvelope[][] = [];
  const waited: Promise<unknown>[] = [];
  const event: SvelteKitEvent = {
    request: new Request('https://store.invalid/home'), locals: {},
    platform: { context: { waitUntil: (promise) => { waited.push(promise); } } },
  };
  const response = await createAislesHandle(requestHook(decision, async (events) => { sent.push([...events]); }))({
    event,
    resolve: async (resolvedEvent) => new Response(renderedTestZone(
      decision,
      (resolvedEvent.locals as unknown as AislesLocals).aislesReport,
    ), {status}),
  });
  const markup = await response.text();
  await expect(waited[0]).resolves.toBeUndefined();
  return { markup, exposure: sent.flat().find((envelope) => envelope.kind === 'exposure')! };
}

describe('createAislesHandle', () => {
  it('answers the trait receiver before host routes', async () => {
    const hook = requestHook(requestDecision());
    const traitResponse = new Response('accepted', { status: 200 });
    hook.handleTraits.mockResolvedValue(traitResponse);
    const resolve = vi.fn(async () => new Response('host route'));

    const response = await createAislesHandle(hook)({ event: { request: new Request('https://store.invalid/_aisles/traits', { method: 'POST' }), locals: {} }, resolve });

    expect(response).toBe(traitResponse);
    expect(resolve).not.toHaveBeenCalled();
    expect(hook.handleSignals).not.toHaveBeenCalled();
  });

  it('answers the signal refresh before host routes', async () => {
    const hook = requestHook(requestDecision());
    const signalResponse = new Response(null, { status: 204, headers: { 'set-cookie': 'aisles_state=new; Path=/; HttpOnly; Secure; SameSite=Lax' } });
    hook.handleSignals.mockResolvedValue(signalResponse);
    const resolve = vi.fn(async () => new Response('host route'));
    const event: SvelteKitEvent = { request: new Request('https://store.invalid/_aisles/signals', { method: 'POST' }), locals: {} };

    const response = await createAislesHandle(hook)({ event, resolve });

    expect(response).toBe(signalResponse);
    expect(resolve).not.toHaveBeenCalled();
    expect(hook.handle).not.toHaveBeenCalled();
  });

  it('returns an empty consent-gated beacon script', () => {
    expect(signalsBeaconScript(false)).toBe('');
    const script = signalsBeaconScript(true);
    expect(script).toContain("fetch('/_aisles/signals', { method: 'POST', keepalive: true })");
    expect(script).not.toContain('body');
    expect(script).not.toContain('JSON');
  });

  it('sets locals, resolves the request, appends cookies and gives background work to waitUntil', async () => {
    const background = Promise.resolve('complete');
    const decision = requestDecision({
      pageType: '',
      setCookies: ['aisles_sid=synthetic; Path=/', 'aisles_state=synthetic; Path=/'],
      background: [background],
    });
    const request = new Request('https://store.invalid/home');
    const hook = requestHook(decision);
    const waited: Promise<unknown>[] = [];
    const event: SvelteKitEvent = {
      request,
      locals: {},
      platform: { context: { waitUntil: (promise) => { waited.push(promise); } } },
    };
    const resolve = vi.fn(async (resolvedEvent: SvelteKitEvent) => {
      expect(resolvedEvent).toBe(event);
      expect(resolvedEvent.locals.aisles).toBe(decision);
      expect((resolvedEvent.locals.aisles as RequestDecision).pointer.snapshotId).toBe('snapshot-1');
      expect((resolvedEvent.locals.aisles as RequestDecision).table).toBeNull();
      return new Response('page', { status: 201, headers: { 'set-cookie': 'host=existing; Path=/', 'x-host': 'kept' } });
    });

    const response = await createAislesHandle(hook)({ event, resolve });

    expect(hook.handle).toHaveBeenCalledWith(request);
    expect(resolve).toHaveBeenCalledOnce();
    expect(response.status).toBe(201);
    expect(response.headers.get('x-host')).toBe('kept');
    expect(response.headers.getSetCookie()).toEqual([
      'host=existing; Path=/',
      'aisles_sid=synthetic; Path=/',
      'aisles_state=synthetic; Path=/',
    ]);
    expect(await response.text()).toBe('page');
    expect(waited).toHaveLength(1);
    await expect(waited[0]).resolves.toEqual(['complete']);
  });

  it.each([
    ['simulated state', requestDecision({ traffic: 'simulated', state: 'deciding' }), 'deciding'],
    ['simulated default', requestDecision({ traffic: 'simulated', state: null }), 'default'],
    ['synthetic', requestDecision({ traffic: 'synthetic', state: 'deciding' }), null],
    ['shopper', requestDecision({ traffic: 'shopper', state: 'deciding' }), null],
  ] as const)('sets X-Aisles-Segment for %s only', async (_case, decision, expected) => {
    const response = await createAislesHandle(requestHook(decision))({
      event: { request: new Request('https://store.invalid/home'), locals: {} },
      resolve: async () => new Response('page'),
    });

    expect(response.headers.get('X-Aisles-Segment')).toBe(expected);
  });

  it('applies private no-store to a B2B decision and leaves its rendered-page cache segment unused', async () => {
    const decision = requestDecision({ cacheControl: 'private, no-store', cacheSegment: null });
    const response = await createAislesHandle(requestHook(decision))({
      event: { request: new Request('https://store.invalid/home'), locals: {} },
      resolve: async () => new Response('page', { headers: { 'cache-control': 'public, max-age=300' } }),
    });

    expect(decision.cacheSegment).toBeNull();
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it.each(['kit', 'control'] as const)('sends one %s exposure after the response', async (group) => {
    const decision = requestDecision({
      group,
      segment: group === 'control' ? 'default' : 'table-1.1.deciding',
      state: group === 'control' ? null : 'deciding',
      defaultBecause: group === 'control' ? 'control' : 'no_table',
      arms: group === 'kit' ? { 'run-1': 'candidate' } : {},
      pointer: group === 'kit' ? {
        ...requestDecision().pointer,
        zoneTests: [{ runId: 'run-1', testId: 'hero-test', definitionHash: 'definition-hash' }],
      } : requestDecision().pointer,
    });
    const sent: EventEnvelope[][] = [];
    const hook = requestHook(decision, vi.fn(async (events) => { sent.push([...events]); }));
    const waited: Promise<unknown>[] = [];
    const event: SvelteKitEvent = {
      request: new Request('https://store.invalid/home?sort=featured'),
      locals: {},
      platform: { context: { waitUntil: (promise) => { waited.push(promise); } } },
    };

    const response = await createAislesHandle(hook, { now: () => 1_800_000_000_000 })({
      event,
      resolve: async () => new Response('<html>page</html>'),
    });

    expect(await response.text()).toBe('<html>page</html>');
    expect(waited).toHaveLength(1);
    await expect(waited[0]).resolves.toBeUndefined();
    const exposures = sent.flat().filter((event) => event.kind === 'exposure');
    expect(exposures).toHaveLength(1);
    expect(hook.sessionPageFact).toHaveBeenCalledWith(event.request, decision);
    expect(exposures[0]).toMatchObject({
      kind: 'exposure',
      event: {
        clientId: 'synthetic-client',
        sessionId: 'synthetic-session',
        requestId: 'request-1',
        visitorHash: 'synthetic-visitor-hash',
        group,
        pageType: 'home',
        urlClass: 'home',
        segment: decision.segment,
        cacheStatus: 'bypass',
        defaultBecause: group === 'control' ? 'control' : 'no_table',
        // A decision arm alone is not exposure evidence: this host response did not render the tested Zone.
        zoneTests: [],
        cacheKeyHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        contentHash: '639cf5f89793ec65e282fe1de4de829b3ffe7095c04517cf64156d0d35579f56',
      },
    });
  });

  it.each([
    ['candidate', 'candidate', 'candidate'],
    ['default', 'default', 'host'],
  ] as const)('records only the %s arm that the real Zone rendered', async (_case, arm, rendered) => {
    const result = await handledZoneExposure(testedDecision(arm));

    expect(result.markup).toContain(rendered === 'candidate' ? 'class="candidate"' : '<h1>Today</h1>');
    expect(result.exposure).toMatchObject({
      kind: 'exposure',
      event: { zoneTests: [{ runId: 'run-hero', testId: 'hero-test', arm }] },
    });
  });

  it.each([
    ['global control', (decision: RequestDecision) => { decision.group = 'control'; }],
    ['program off', (decision: RequestDecision) => { decision.pointer = { ...decision.pointer, program: 'off' }; }],
    ['zone off', (decision: RequestDecision) => { decision.pointer = { ...decision.pointer, zones: { 'home.hero': 'off' } }; }],
    ['wrong page', (decision: RequestDecision) => { decision.pageType = 'product'; }],
    ['missing table source', (decision: RequestDecision) => { decision.table = null; }],
    ['stale definition hash', (decision: RequestDecision) => { decision.pointer = { ...decision.pointer, zoneTests: [{ ...decision.pointer.zoneTests[0]!, definitionHash: 'stale' }] }; }],
    ['multiple active tests', (decision: RequestDecision) => { decision.pointer = { ...decision.pointer, zoneTests: [...decision.pointer.zoneTests, { ...decision.pointer.zoneTests[0]!, runId: 'run-second' }] }; decision.arms = { ...decision.arms, 'run-second': 'candidate' }; }],
    ['candidate fallback', (decision: RequestDecision) => { decision.table = { ...decision.table!, rows: { home: { deciding: { zones: { hero: { offered: ['hero-default'], show: 'hero-default', reason: 'Treatment no longer offered.' } } } } } }; }],
  ])('does not contaminate test cohorts for %s', async (_case, mutate) => {
    const result = await handledZoneExposure(testedDecision('candidate', mutate));

    expect(result.exposure).toMatchObject({ kind: 'exposure', event: { zoneTests: [] } });
  });

  it.each([302, 404, 503])('excludes a rendered Zone when the HTTP response is %s', async status => {
    const result = await handledZoneExposure(testedDecision('candidate'), status);
    expect(result.markup).toContain('class="candidate"');
    expect(result.exposure).toMatchObject({kind:'exposure',event:{outcome:'error',zoneTests:[]}});
  });

  it('does not record a test arm when the page render errors', async () => {
    const decision = testedDecision('candidate');
    const sent: EventEnvelope[][] = [];
    const waited: Promise<unknown>[] = [];
    await expect(createAislesHandle(requestHook(decision, async (events) => { sent.push([...events]); }))({
      event: {
        request: new Request('https://store.invalid/home'), locals: {},
        platform: { context: { waitUntil: (promise) => { waited.push(promise); } } },
      },
      resolve: async () => { throw new Error('synthetic route error'); },
    })).rejects.toThrow('synthetic route error');
    await expect(waited[0]).resolves.toBeUndefined();
    expect(sent.flat()).toMatchObject([{ kind: 'exposure', event: { outcome: 'error', zoneTests: [] } }]);
  });

  it('returns the response without waiting for event delivery', async () => {
    let release!: () => void;
    const delivery = new Promise<void>((resolve) => { release = resolve; });
    const hook = requestHook(requestDecision(), vi.fn(async () => delivery));
    const waited: Promise<unknown>[] = [];
    const event: SvelteKitEvent = {
      request: new Request('https://store.invalid/home'), locals: {},
      platform: { context: { waitUntil: (promise) => { waited.push(promise); } } },
    };

    const response = await Promise.race([
      createAislesHandle(hook)({ event, resolve: async () => new Response('page') }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('response waited for event delivery')), 50)),
    ]);

    expect(await response.text()).toBe('page');
    expect(waited).toHaveLength(1);
    release();
    await expect(waited[0]).resolves.toBeUndefined();
  });

  it('keeps a failed event send out of the response path', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const hook = requestHook(requestDecision(), vi.fn(async () => { throw new Error('synthetic send failure'); }));
    const waited: Promise<unknown>[] = [];
    const event: SvelteKitEvent = {
      request: new Request('https://store.invalid/home'), locals: {},
      platform: { context: { waitUntil: (promise) => { waited.push(promise); } } },
    };

    const response = await createAislesHandle(hook)({ event, resolve: async () => new Response('page') });

    expect(await response.text()).toBe('page');
    await expect(waited[0]).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('event_send_failed'));
    error.mockRestore();
  });

  it('sends a valid render report with the SHA-256 of the rendered HTML', async () => {
    const sent: EventEnvelope[][] = [];
    const hook = requestHook(requestDecision(), vi.fn(async (events) => { sent.push([...events]); }));
    const waited: Promise<unknown>[] = [];
    const event: SvelteKitEvent = {
      request: new Request('https://store.invalid/home'), locals: {},
      platform: { context: { waitUntil: (promise) => { waited.push(promise); } } },
    };

    await createAislesHandle(hook, { now: () => 1_800_000_000_000 })({
      event,
      resolve: async (resolvedEvent) => {
        (resolvedEvent.locals as unknown as AislesLocals).aislesReport.record('hero', {
          shown: 'hero-candidate', copy: {}, isDefault: false, renderFallback: null,
        });
        return new Response('<html>page</html>');
      },
    });
    await expect(waited[0]).resolves.toBeUndefined();

    const report = sent.flat().find((envelope) => envelope.kind === 'render_report');
    expect(report).toMatchObject({
      kind: 'render_report',
      event: {
        contentHash: '639cf5f89793ec65e282fe1de4de829b3ffe7095c04517cf64156d0d35579f56',
        zones: { hero: { shown: 'hero-candidate', renderFallback: null } },
      },
    });
    for (const envelope of sent.flat()) {
      expect(EventEnvelopeSchema.safeParse(envelope).success).toBe(true);
      expect(findForbiddenEventData(envelope)).toBeNull();
    }
  });

  it('does not create exposure or render-report events for an excluded decision', async () => {
    const sent: EventEnvelope[][] = [];
    const hook = requestHook(requestDecision({ group: 'excluded', pageType: 'home', setCookies: [], background: [] }), vi.fn(async (events) => { sent.push([...events]); }));
    const waited: Promise<unknown>[] = [];

    await createAislesHandle(hook)({
      event: { request: new Request('https://store.invalid/home', { headers: { 'user-agent': 'Googlebot/2.1' } }), locals: {}, platform: { context: { waitUntil: (promise) => { waited.push(promise); } } } },
      resolve: async () => new Response('<html>page</html>'),
    });

    expect(waited).toEqual([]);
    expect(sent).toEqual([]);
    expect(hook.sessionPageFact).not.toHaveBeenCalled();
  });
});
