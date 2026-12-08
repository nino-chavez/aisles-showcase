import { env, exports } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';

import { BrandConfigSchema, type BrandConfig } from '../../src/contracts/brand-config.js';
import type { CommerceConnector } from '../../src/contracts/commerce-connector.js';
import type { DecisionProvider } from '../../src/contracts/decision-provider.js';
import type { LayoutTable, Pointer } from '../../src/contracts/layout-table-and-pointer.js';
import { REPLAY_WINDOW_MS, signEdgeRequest } from '../../src/edge/auth.js';
import type { EdgeServices, SignedStatePayload } from '../../src/edge/routes.js';
import { createEdgeWorker, servicesFromEnv } from '../../src/edge/worker.js';
import { createStateSigner } from '../../src/edge/state-signer.js';
import { createSignedStateVerifier } from '../../src/adapter/signed-state.js';
import { DurableObjectReplayGuard } from '../../src/edge/workers/durable-object-replay-guard.js';
import { DurableObjectPointerStore } from '../../src/pointer/durable-object-pointer-store.js';
import { createMemoryPointerStore } from '../../src/pointer/store.js';
import { defaultInSessionSignalDefs, type PageFact } from '../../src/signals/in-session.js';
import { clonedMeasurementEvents } from '../fixtures/measurement-events.js';
import { createRequestHook } from '../../src/adapter/request-hook.js';
import { signSyntheticMark } from '../../src/adapter/synthetic-mark.js';
import { selectZone } from '../../src/adapter/sveltekit/selection.js';
import { createRenderReportCollector } from '../../src/adapter/sveltekit/report.js';
import { PageManifestSchema } from '../../src/contracts/page-manifest.js';
import { CopyVariantSchema } from '../../src/contracts/copy-variant-and-approved-asset.js';
import type { Outcome } from '../../src/contracts/events.js';
import { consumeMeasurementBatch, type CartLinkMatch, type MeasurementRow, type MeasurementTable } from '../../src/edge/event-consumer.js';
import { queuedOrderEvent } from '../../src/edge/events.js';

const KEY = { clientId: 'client-a', secret: 'synthetic-secret' };

function config(clientId = KEY.clientId, includeComparing = false): BrandConfig {
  return BrandConfigSchema.parse({
    clientId,
    configVersion: 'config-1',
    intentStates: [
      { id: 'deciding', label: 'Deciding', testSentence: 'The shopper is ready to decide.' },
      ...(includeComparing ? [{ id: 'comparing', label: 'Comparing', testSentence: 'The shopper is comparing options.' }] : []),
      { id: 'unclear', label: 'Unclear', testSentence: 'The signals do not support a named state.' },
    ],
    unclearBelow: 0.5,
    signals: [
      { id: 'landing', family: 'request', atLanding: true, values: ['home'], derivation: 'request route', meaning: 'The landing page.', owner: 'synthetic-owner', retentionDays: 7, consumer: 'intent classifier', failureMeasure: 'Synthetic signal check.' },
      { id: 'customer_status', family: 'external', atLanding: true, values: ['new', 'returning', 'lapsed'], derivation: 'CDP band', meaning: 'The customer status band.', owner: 'synthetic-owner', retentionDays: 14, consumer: 'intent classifier', failureMeasure: 'Synthetic signal check.' },
      ...defaultInSessionSignalDefs(7),
    ],
    cueSets: [],
    landing: {
      timeZone: 'UTC', routes: [], referrerClasses: [],
      utmAllow: { source: [], medium: [], campaign: [] }, searchCategories: [],
    },
    barredTags: { deciding: [], ...(includeComparing ? { comparing: [] } : {}), unclear: [] },
    policy: {
      agencyMaximum: { freedom: 'wide', capabilities: [] },
      client: { freedom: 'wide', capabilities: [] },
      pageTypes: {},
    },
    consent: { required: false, source: { kind: 'cookie' } },
    measurement: { holdoutShare: 0.1, saltRef: 'synthetic-salt', conversionWindowDays: 7, refundWindowDays: 30, horizon: '2026-12-31', plannedZoneTests: 0 },
    policies: [],
  });
}

function pointer(): Pointer {
  return {
    clientId: KEY.clientId, tableVersion: 'table-1', generation: 1, program: 'on', programRun: null, zones: {}, zoneTests: [],
    updatedAt: '2026-09-27T00:00:00.000Z', updatedBy: 'synthetic-operator', snapshotId: 'synthetic-pointer-1',
  };
}

async function seedConfiguredClient(clientId = KEY.clientId, includeComparing = false): Promise<void> {
  const configured = config(clientId, includeComparing);
  await env.EDGE_KV.put(`clients/${clientId}/config/active`, configured.configVersion);
  await env.EDGE_KV.put(
    `clients/${clientId}/configs/${configured.configVersion}.json`,
    JSON.stringify(configured),
  );
}

async function seedTable(clientId = KEY.clientId, tableVersion = 'table-1'): Promise<LayoutTable> {
  const seeded = table(clientId, tableVersion);
  await env.EDGE_KV.put(`clients/${clientId}/tables/${tableVersion}.json`, JSON.stringify(seeded));
  return seeded;
}

function table(clientId = KEY.clientId, tableVersion = 'table-1'): LayoutTable {
  return {
    clientId, tableVersion, contentHash: `synthetic-${tableVersion}`,
    builtFrom: { manifestVersion: '1', configVersion: 'config-1', catalogSnapshot: 'catalog', provider: { id: 'synthetic-provider', version: 'provider-1' }, approvedCopySet: 'copy' },
    review: { by: 'synthetic-reviewer', at: '2026-09-27T00:00:00.000Z' }, rows: {}, productOrder: {}, zoneTests: [],
    validation: {
      structural: { passedAt: '2026-09-27T00:00:00.000Z', reportRef: 'synthetic-structural' },
      rendered: { passedAt: '2026-09-27T00:00:00.000Z', renderedLayouts: 0, reportRef: 'synthetic-rendered' },
    },
  };
}

function configuredWorker() {
  const classify = vi.fn(async () => ({
    state: 'deciding',
    probabilities: { deciding: 0.92, unclear: 0.08 },
    certainty: 0.92,
  }));
  const provider = {
    id: 'synthetic-provider',
    version: 'provider-1',
    classify,
    choose: async () => [],
    score: async () => [],
  } satisfies DecisionProvider;
  const sign = vi.fn(async (state: SignedStatePayload) => (
    `signed:${state.sessionId}:${state.state}:${state.exp}`
  ));
  const pointers = createMemoryPointerStore([pointer()]);
  const services = {
    lookupKey: async (keyId) => keyId === 'key-a' ? KEY : undefined,
    activeConfig: async () => config(),
    provider,
    budget: async () => ({ reserve: async () => true }),
    sessions: env.SESSION_STATE,
    replayGuard: new DurableObjectReplayGuard(env.REPLAY_GUARD),
    signer: { sign, jwks: () => ({ keys: [] }) },
    pointers,
    layoutTable: async (clientId, tableVersion) => clientId === KEY.clientId && tableVersion === 'table-1'
      ? table() : null,
    events: { sendBatch: async () => undefined },
    traitStore: env.EDGE_KV,
  } satisfies EdgeServices;
  const worker = createEdgeWorker(() => services);
  return { worker, classify, sign, services };
}

async function signedRequest(
  path: '/classify' | '/state' | '/events' | '/session-event' | '/traits',
  body: object,
  created = Math.floor(Date.now() / 1_000),
): Promise<Request> {
  const serialized = JSON.stringify(path === '/classify' ? {
    visitorHash: 'synthetic-visitor-hash',
    customerHash: null,
    group: 'kit',
    tableVersion: 'table-1',
    ...body,
  } : body);
  const headers = await signEdgeRequest({
    method: 'POST',
    path,
    created,
    body: serialized,
    keyId: 'key-a',
    secret: KEY.secret,
  });
  return new Request(`https://edge.test${path}`, { method: 'POST', headers, body: serialized });
}

function pageFact(overrides: Partial<PageFact> = {}): PageFact {
  return {
    pageType: 'home', productKey: null, categoryKey: null,
    searched: false, filtered: false, sorted: false, cartAction: 'none', checkoutStarted: false,
    at: '2026-09-30T12:00:00.000Z',
    ...overrides,
  };
}

async function signedGet(path: string, key = KEY): Promise<Request> {
  const headers = await signEdgeRequest({
    method: 'GET', path, created: Math.floor(Date.now() / 1_000), body: '',
    keyId: key === KEY ? 'key-a' : 'key-b', secret: key.secret,
  });
  return new Request(`https://edge.test${path}`, { headers });
}

async function fetchConfigured(
  worker: ReturnType<typeof createEdgeWorker>,
  request: Request,
): Promise<Response> {
  return worker.fetch(request, env);
}

describe('edge Worker routes', () => {
  it('stores valid trait bands through fetch and rejects only invalid records', async () => {
    const { worker } = configuredWorker();
    const customerHash = `customer-${crypto.randomUUID()}`;
    const response = await fetchConfigured(worker, await signedRequest('/traits', {
      requestId: 'traits-request-0001', traffic: 'shopper', records: [
        { customerHash, bands: [{ id: 'customer_status', value: 'returning' }] },
        { customerHash: 'invalid-customer', bands: [{ id: 'customer_status', value: 'unknown' }] },
      ],
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ results: [{ index: 0, ok: true }, { index: 1, ok: false, error: 'invalid_band' }] });
    expect(await env.EDGE_KV.get(`traits:${KEY.clientId}:${customerHash}`)).toBe(JSON.stringify([{ id: 'customer_status', value: 'returning' }]));
  });

  it('refuses simulated trait storage for client stores and accepts it for reference stores', async () => {
    const { services } = configuredWorker();
    const client = createEdgeWorker(() => ({ ...services, clientKind: () => 'client' }));
    const reference = createEdgeWorker(() => ({ ...services, clientKind: () => 'reference' }));
    const body = { requestId: 'traits-simulated-01', traffic: 'simulated', records: [{ customerHash: 'simulated-customer', bands: [{ id: 'customer_status', value: 'new' }] }] };

    expect((await fetchConfigured(client, await signedRequest('/traits', body))).status).toBe(400);
    expect((await fetchConfigured(reference, await signedRequest('/traits', { ...body, requestId: 'traits-simulated-02' }))).status).toBe(200);
  });
  it('returns a signed client pointer and 404 when no pointer exists', async () => {
    const { worker, services } = configuredWorker();
    const found = await fetchConfigured(worker, await signedGet('/tables/pointer'));
    const missingWorker = createEdgeWorker(() => ({
      ...services,
      pointers: createMemoryPointerStore(),
    }));
    const missing = await fetchConfigured(missingWorker, await signedGet('/tables/pointer'));

    expect(found.status).toBe(200);
    expect(await found.json()).toEqual(pointer());
    expect(missing.status).toBe(404);
  });

  it('returns a signed immutable layout table', async () => {
    const { worker } = configuredWorker();
    const response = await fetchConfigured(worker, await signedGet('/tables/table-1'));

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(await response.json()).toEqual(table());
  });

  it('returns public signing keys without authentication', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const signer = createStateSigner({
      keys: [{ kid: 'edge-key-1', privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey) }], activeKid: 'edge-key-1',
    });
    const { services } = configuredWorker();
    const worker = createEdgeWorker(() => ({ ...services, signer }));

    const response = await fetchConfigured(worker, new Request('https://edge.test/.well-known/jwks.json'));
    const body = await response.json() as { keys: JsonWebKey[] };

    expect(response.status).toBe(200);
    expect(body.keys).toHaveLength(1);
    expect(body.keys[0]).not.toHaveProperty('d');
  });

  it('/classify returns the state and a signed state', async () => {
    const { worker, classify, sign } = configuredWorker();
    const request = await signedRequest('/classify', {
      requestId: 'classify-request-01',
      sessionId: 'classify-session',
      signals: [{ id: 'landing', value: 'home' }],
    });

    const response = await fetchConfigured(worker, request);
    const body = await response.json() as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body.state).toBe('deciding');
    expect(body.certainty).toBe(0.92);
    expect(body.signedState).toMatch(/^signed:classify-session:deciding:/);
    expect(classify).toHaveBeenCalledOnce();
    expect(sign).toHaveBeenCalledOnce();
  });

  it('/classify falls back and records budget_refused after the daily cap', async () => {
    const { services } = configuredWorker();
    const sendBatch = vi.fn(async () => undefined);
    const counter = env.SPEND_COUNTER.getByName(`client-a:classify-cap:${crypto.randomUUID()}`);
    const worker = createEdgeWorker(() => ({
      ...services,
      budget: () => ({ reserve: (units) => counter.reserve(units, 1) }),
      events: { sendBatch },
    }));

    expect((await fetchConfigured(worker, await signedRequest('/classify', {
      requestId: 'classify-cap-first', sessionId: 'classify-cap-first', signals: [{ id: 'landing', value: 'home' }],
    }))).status).toBe(200);
    const refused = await fetchConfigured(worker, await signedRequest('/classify', {
      requestId: 'classify-cap-second', sessionId: 'classify-cap-second', signals: [{ id: 'landing', value: 'home' }],
    }));

    expect(await refused.json()).toEqual({ state: null, fallback: 'budget_refused' });
    expect(sendBatch).toHaveBeenLastCalledWith([expect.objectContaining({
      body: expect.objectContaining({ envelope: expect.objectContaining({
        kind: 'session_record', event: expect.objectContaining({ landing: expect.objectContaining({ outcome: 'budget_refused' }) }),
      }) }),
    })]);
  });

  it('does not run a reclassification once the daily cap is spent', async () => {
    const { services, classify } = configuredWorker();
    const sendBatch = vi.fn(async () => undefined);
    const counter = env.SPEND_COUNTER.getByName(`client-a:reclassification-cap:${crypto.randomUUID()}`);
    const worker = createEdgeWorker(() => ({
      ...services,
      budget: () => ({ reserve: (units) => counter.reserve(units, 1) }),
      events: { sendBatch },
    }));
    const sessionId = 'reclassification-budget-refused';

    expect((await fetchConfigured(worker, await signedRequest('/classify', {
      requestId: 'reclassification-cap-landing', sessionId, signals: [{ id: 'landing', value: 'home' }],
    }))).status).toBe(200);
    await fetchConfigured(worker, await signedRequest('/session-event', {
      requestId: 'reclassification-cap-event-01', sessionId, fact: pageFact(), visitorHash: 'visitor-hash', group: 'kit', traffic: 'shopper', tableVersion: 'table-1',
    }));
    const response = await fetchConfigured(worker, await signedRequest('/session-event', {
      requestId: 'reclassification-cap-event-02', sessionId, fact: pageFact({ productKey: 'a' }), visitorHash: 'visitor-hash', group: 'kit', traffic: 'shopper', tableVersion: 'table-1',
    }));

    expect(await response.json()).toEqual({ reclassified: false });
    expect(classify).toHaveBeenCalledOnce();
    expect(sendBatch).toHaveBeenCalledOnce();
  });

  it('reclassifies on changed bands, records the move with traffic, and leaves landing and group intact', async () => {
    const { services } = configuredWorker();
    const classify = vi.fn()
      .mockResolvedValueOnce({ state: 'deciding', probabilities: { deciding: 0.92, unclear: 0.08 }, certainty: 0.92 })
      .mockResolvedValue({ state: 'comparing', probabilities: { deciding: 0.15, comparing: 0.8, unclear: 0.05 }, certainty: 0.8, usage: { inputTokens: 21, outputTokens: 13 } });
    const sendBatch = vi.fn(async () => undefined);
    const worker = createEdgeWorker(() => ({
      ...services,
      provider: { ...services.provider, classify },
      activeConfig: async () => config(KEY.clientId, true),
      events: { sendBatch },
    }));
    const sessionId = 'reclassification-session';

    expect((await fetchConfigured(worker, await signedRequest('/classify', {
      requestId: 'reclassify-landing-001', sessionId, signals: [{ id: 'landing', value: 'home' }], group: 'control', traffic: 'synthetic',
    }))).status).toBe(200);
    expect(await (await fetchConfigured(worker, await signedRequest('/session-event', {
      requestId: 'reclassify-event-001', sessionId, fact: pageFact({ productKey: 'a' }), visitorHash: 'visitor-hash', group: 'control', traffic: 'synthetic', tableVersion: 'table-1',
    }))).json()).toEqual({ reclassified: false });
    expect(await (await fetchConfigured(worker, await signedRequest('/session-event', {
      requestId: 'reclassify-event-002', sessionId, fact: pageFact({ productKey: 'b' }), visitorHash: 'visitor-hash', group: 'control', traffic: 'synthetic', tableVersion: 'table-1',
    }))).json()).toEqual({ reclassified: true });
    expect(await (await fetchConfigured(worker, await signedRequest('/session-event', {
      requestId: 'reclassify-event-003', sessionId, fact: pageFact({ productKey: 'c' }), visitorHash: 'visitor-hash', group: 'control', traffic: 'synthetic', tableVersion: 'table-1',
    }))).json()).toEqual({ reclassified: false });
    expect(await (await fetchConfigured(worker, await signedRequest('/session-event', {
      requestId: 'reclassify-event-004', sessionId, fact: pageFact({ productKey: 'd' }), visitorHash: 'visitor-hash', group: 'control', traffic: 'synthetic', tableVersion: 'table-1',
    }))).json()).toEqual({ reclassified: true });

    expect(classify).toHaveBeenCalledTimes(3);
    expect(sendBatch).toHaveBeenLastCalledWith([expect.objectContaining({
      body: expect.objectContaining({ envelope: expect.objectContaining({
        kind: 'reclassification', event: expect.objectContaining({ from: 'comparing', to: 'comparing', traffic: 'synthetic', usage: { inputTokens: 21, outputTokens: 13 }, probabilities: expect.any(Object), at: expect.any(String) }),
      }) }),
    })]);
    const state = await fetchConfigured(worker, await signedRequest('/state', { requestId: 'reclassify-state-001', sessionId }));
    expect(await state.json()).toMatchObject({ signedState: expect.stringContaining(':comparing:') });
    const snapshot = await services.sessions.getByName(`client-a:${sessionId}`).readSnapshot();
    expect(snapshot).toMatchObject({ group: 'control', reclassificationCount: 2, landing: expect.objectContaining({ state: 'deciding' }), current: expect.objectContaining({ state: 'comparing' }) });
  });

  it('caps provider runs at three even when later bands change', async () => {
    const { services } = configuredWorker();
    const classify = vi.fn(async () => ({ state: 'deciding', probabilities: { deciding: 1 }, certainty: 1 }));
    const worker = createEdgeWorker(() => ({ ...services, provider: { ...services.provider, classify } }));
    const sessionId = 'reclassification-cap';
    await fetchConfigured(worker, await signedRequest('/classify', { requestId: 'reclassify-cap-landing', sessionId, signals: [{ id: 'landing', value: 'home' }] }));
    const facts = ['a', 'b', 'c', 'd', 'e', 'f'].map((productKey, index) => pageFact({
      productKey,
      ...(index === 5 ? { cartAction: 'add' as const } : {}),
    }));
    const responses = [];
    for (const [index, fact] of facts.entries()) {
      responses.push(await (await fetchConfigured(worker, await signedRequest('/session-event', {
        requestId: `reclassify-cap-event-${String(index).padStart(2, '0')}`, sessionId, fact, visitorHash: 'visitor-hash', group: 'kit', traffic: 'shopper', tableVersion: 'table-1',
      }))).json());
    }

    expect(responses).toEqual([{ reclassified: false }, { reclassified: true }, { reclassified: false }, { reclassified: true }, { reclassified: false }, { reclassified: true }]);
    expect(classify).toHaveBeenCalledTimes(4);
  });

  it('calls the provider at most three times for five concurrent session events', async () => {
    const { services } = configuredWorker();
    const classify = vi.fn(async () => ({ state: 'deciding', probabilities: { deciding: 1 }, certainty: 1 }));
    const worker = createEdgeWorker(() => ({ ...services, provider: { ...services.provider, classify } }));
    const sessionId = 'concurrent-reclassification-events';
    await fetchConfigured(worker, await signedRequest('/classify', {
      requestId: 'concurrent-reclass-landing', sessionId, signals: [{ id: 'landing', value: 'home' }],
    }));
    classify.mockClear();

    await Promise.all(['a', 'b', 'c', 'd', 'e'].map(async (productKey, index) => (
      fetchConfigured(worker, await signedRequest('/session-event', {
        requestId: `concurrent-reclass-event-${String(index).padStart(2, '0')}`,
        sessionId,
        fact: pageFact({ productKey }),
        visitorHash: 'visitor-hash',
        group: 'kit',
        traffic: 'shopper',
        tableVersion: 'table-1',
      }))
    )));

    expect(classify.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('refuses unknown in-session signals without calling the provider', async () => {
    const { services, classify } = configuredWorker();
    const onlyOneBand = config();
    onlyOneBand.signals = [onlyOneBand.signals[0]!, defaultInSessionSignalDefs(7)[0]!];
    const worker = createEdgeWorker(() => ({ ...services, activeConfig: async () => onlyOneBand }));
    const sessionId = 'reclassification-vocabulary';
    await fetchConfigured(worker, await signedRequest('/classify', { requestId: 'reclassify-vocab-landing', sessionId, signals: [{ id: 'landing', value: 'home' }] }));
    const response = await fetchConfigured(worker, await signedRequest('/session-event', {
      requestId: 'reclassify-vocab-event', sessionId, fact: pageFact(), visitorHash: 'visitor-hash', group: 'kit', traffic: 'shopper', tableVersion: 'table-1',
    }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'invalid_signals' });
    expect(classify).toHaveBeenCalledOnce();
  });

  it('keeps policy-page facts inert under an older configuration and still reclassifies its existing bands', async () => {
    const { services, classify } = configuredWorker();
    const olderConfig = config();
    olderConfig.signals = olderConfig.signals.filter(({ id }) => id !== 'policy_pages');
    const worker = createEdgeWorker(() => ({ ...services, activeConfig: async () => olderConfig }));
    const sessionId = 'policy-page-older-config';
    await fetchConfigured(worker, await signedRequest('/classify', { requestId: 'policy-older-landing', sessionId, signals: [{ id: 'landing', value: 'home' }] }));
    for (const [index, fact] of [pageFact(), pageFact({ policyPage: 'returns' })].entries()) {
      const response = await fetchConfigured(worker, await signedRequest('/session-event', {
        requestId: `policy-older-event-${index}`, sessionId, fact, visitorHash: 'visitor-hash', group: 'kit', traffic: 'shopper', tableVersion: 'table-1',
      }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ reclassified: index === 1 });
    }
    expect(classify).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(classify.mock.calls[1])).not.toContain('policy_pages');
  });

  it('returns no change and keeps the current state when the reclassification provider fails', async () => {
    const { services } = configuredWorker();
    const classify = vi.fn()
      .mockResolvedValueOnce({ state: 'deciding', probabilities: { deciding: 1 }, certainty: 1 })
      .mockRejectedValue('provider_failed');
    const sendBatch = vi.fn(async () => undefined);
    const worker = createEdgeWorker(() => ({ ...services, provider: { ...services.provider, classify }, events: { sendBatch } }));
    const sessionId = 'reclassification-failure';
    await fetchConfigured(worker, await signedRequest('/classify', { requestId: 'reclassify-failure-landing', sessionId, signals: [{ id: 'landing', value: 'home' }] }));
    await fetchConfigured(worker, await signedRequest('/session-event', {
      requestId: 'reclassify-failure-event-01', sessionId, fact: pageFact(), visitorHash: 'visitor-hash', group: 'kit', traffic: 'shopper', tableVersion: 'table-1',
    }));
    const response = await fetchConfigured(worker, await signedRequest('/session-event', {
      requestId: 'reclassify-failure-event', sessionId, fact: pageFact(), visitorHash: 'visitor-hash', group: 'kit', traffic: 'shopper', tableVersion: 'table-1',
    }));

    expect(await response.json()).toEqual({ reclassified: false });
    expect(sendBatch).toHaveBeenCalledOnce();
    expect(await services.sessions.getByName(`client-a:${sessionId}`).readSnapshot()).toMatchObject({
      current: expect.objectContaining({ state: 'deciding' }), reclassificationCount: 1, lastBands: expect.any(Array),
    });
  });

  it('routes /session-event through services instead of falling through to 404', async () => {
    const worker = createEdgeWorker(() => undefined);
    const response = await worker.fetch(new Request('https://edge.test/session-event', { method: 'POST' }), env);
    expect(response.status).toBe(503);
  });

  it('enqueues one complete session record for the first classify and none for the second', async () => {
    const { services } = configuredWorker();
    const sendBatch = vi.fn(async (_messages: unknown) => undefined);
    const worker = createEdgeWorker(() => ({ ...services, events: { sendBatch } }));
    const sessionId = 'session-record-once';
    const classifyBody = {
      sessionId,
      signals: [{ id: 'landing', value: 'home' }],
      visitorHash: 'visitor-hash-42',
      customerHash: 'customer-hash-42',
      group: 'control',
      tableVersion: 'table-1',
    } as const;

    const first = await fetchConfigured(worker, await signedRequest('/classify', {
      ...classifyBody,
      requestId: 'session-record-first',
    }));
    const second = await fetchConfigured(worker, await signedRequest('/classify', {
      ...classifyBody,
      requestId: 'session-record-second',
    }));

    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(sendBatch).toHaveBeenCalledOnce();
    expect(sendBatch.mock.calls[0]![0]).toEqual([{
      body: {
        clientId: 'client-a',
        envelope: {
          kind: 'session_record',
          event: expect.objectContaining({
            clientId: 'client-a',
            sessionId,
            visitorHash: 'visitor-hash-42',
            customerHash: 'customer-hash-42',
            group: 'control',
            tableVersion: 'table-1',
            expiresAt: '2027-02-06T00:00:00.000Z',
            landing: expect.objectContaining({
              state: 'deciding',
              outcome: 'ok',
              provider: { id: 'synthetic-provider', version: 'provider-1' },
            }),
          }),
        },
      },
      contentType: 'json',
    }]);
  });

  it('returns the classification when the session-record queue send fails', async () => {
    const { services } = configuredWorker();
    const worker = createEdgeWorker(() => ({
      ...services,
      events: { sendBatch: async () => { throw new Error('synthetic queue outage'); } },
    }));

    const response = await fetchConfigured(worker, await signedRequest('/classify', {
      requestId: 'session-record-queue-failure',
      sessionId: 'session-record-queue-failure',
      signals: [{ id: 'landing', value: 'home' }],
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ state: 'deciding', signedState: expect.any(String) });
  });

  it('/events routes a signed event batch to the queue binding', async () => {
    const { services } = configuredWorker();
    const sendBatch = vi.fn(async () => undefined);
    const worker = createEdgeWorker(() => ({ ...services, events: { sendBatch } }));
    const events = clonedMeasurementEvents();

    const response = await fetchConfigured(worker, await signedRequest('/events', { events }));

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ accepted: events.length });
    expect(sendBatch).toHaveBeenCalledOnce();
  });

  it('break-check: a client store refuses simulated traffic on every ingest route while a reference store accepts it', async () => {
    const { services } = configuredWorker();
    const simulatedEvent = structuredClone(clonedMeasurementEvents().find((event) => event.kind === 'exposure')!);
    simulatedEvent.event.traffic = 'simulated';
    const classifyBody = {
      requestId: 'simulated-classify-001',
      sessionId: 'simulated-classify-session',
      signals: [{ id: 'landing', value: 'home' }],
      traffic: 'simulated',
    } as const;
    const sessionBody = {
      requestId: 'simulated-session-001',
      sessionId: 'simulated-session',
      fact: pageFact(),
      visitorHash: 'visitor-hash',
      group: 'kit',
      traffic: 'simulated',
      tableVersion: 'table-1',
    } as const;
    const client = createEdgeWorker(() => ({ ...services, clientKind: () => 'client' }));
    const reference = createEdgeWorker(() => ({ ...services, clientKind: () => 'reference' }));

    for (const request of [
      await signedRequest('/classify', classifyBody),
      await signedRequest('/session-event', sessionBody),
      await signedRequest('/events', { events: [simulatedEvent] }),
    ]) {
      const response = await fetchConfigured(client, request);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'simulated_traffic_not_allowed' });
    }

    expect((await fetchConfigured(reference, await signedRequest('/classify', {
      ...classifyBody,
      requestId: 'simulated-classify-002',
      sessionId: 'simulated-reference-classify',
    }))).status).toBe(200);
    expect((await fetchConfigured(reference, await signedRequest('/session-event', {
      ...sessionBody,
      requestId: 'simulated-session-002',
    }))).status).toBe(200);
    expect((await fetchConfigured(reference, await signedRequest('/events', { events: [simulatedEvent] }))).status).toBe(202);
  });

  it('routes a Shopify order webhook through the Worker to its handler, not to 404', async () => {
    const { services } = configuredWorker();
    const sendBatch = vi.fn(async () => undefined);
    const verified = { platform: 'shopify', topic: 'orders/create', dedupeKey: 'webhook-1', shop: 'synthetic-shop.example', resourceId: 'gid://shopify/Order/1', receivedAt: new Date().toISOString() };
    const connector = (event: typeof verified | null) => ({ verifyWebhook: vi.fn(async () => event) });
    const post = () => new Request('https://edge.example/webhooks/shopify/client-a', { method: 'POST', body: '{"id":1}' });

    const refused = createEdgeWorker(() => ({ ...services, events: { sendBatch }, shopifyConnector: () => connector(null) as never }));
    expect((await fetchConfigured(refused, post())).status).toBe(401);

    const accepted = createEdgeWorker(() => ({ ...services, events: { sendBatch }, shopifyConnector: () => connector(verified) as never }));
    expect((await fetchConfigured(accepted, post())).status).toBe(200);
    expect(sendBatch).toHaveBeenCalledOnce();
  });

  it('/state returns the stored classification after /classify', async () => {
    const { worker, sign } = configuredWorker();
    const sessionId = 'state-after-classify';
    const classified = await fetchConfigured(worker, await signedRequest('/classify', {
      requestId: 'classify-request-02',
      sessionId,
      signals: [{ id: 'landing', value: 'home' }],
    }));
    expect(classified.status).toBe(200);

    const response = await fetchConfigured(worker, await signedRequest('/state', {
      requestId: 'state-request-0002',
      sessionId,
    }));
    const body = await response.json() as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body.signedState).toMatch(/^signed:state-after-classify:deciding:/);
    expect(sign).toHaveBeenCalledTimes(2);
    expect(sign.mock.calls[1]![0]).toMatchObject({
      state: 'deciding',
      p: 0.92,
      configVersion: 'config-1',
      providerVersion: 'provider-1',
    });
  });

  it('/state returns only classification_failed after the provider fails', async () => {
    const { services } = configuredWorker();
    const worker = createEdgeWorker(() => ({
      ...services,
      provider: {
        ...services.provider,
        classify: async () => { throw new Error('synthetic provider detail'); },
      },
    }));
    const sessionId = 'failed-classification';

    const classified = await fetchConfigured(worker, await signedRequest('/classify', {
      requestId: 'classify-request-failed',
      sessionId,
      signals: [{ id: 'landing', value: 'home' }],
    }));
    const response = await fetchConfigured(worker, await signedRequest('/state', {
      requestId: 'state-request-failed',
      sessionId,
    }));

    expect(classified.status).toBe(200);
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({ error: 'classification_failed' });
  });

  it('/state stays missing after a vocabulary-refused classification', async () => {
    const { worker, classify, sign } = configuredWorker();
    const sessionId = 'refused-classification';

    const refused = await fetchConfigured(worker, await signedRequest('/classify', {
      requestId: 'classify-request-refused',
      sessionId,
      signals: [{ id: 'landing', value: 'not-in-vocabulary' }],
    }));
    const response = await fetchConfigured(worker, await signedRequest('/state', {
      requestId: 'state-request-refused',
      sessionId,
    }));

    expect(refused.status).toBe(400);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'state_not_found' });
    expect(classify).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
  });

  it('keeps a /classify call alive past the caller with waitUntil, and nothing else', async () => {
    // Live, 2026-09-28: the storefront's 250 ms deadline cancelled every /classify, and the late result was lost.
    const { worker } = configuredWorker();
    const kept: Promise<unknown>[] = [];
    const ctx = { waitUntil: (promise: Promise<unknown>) => { kept.push(promise); } };
    const classified = await worker.fetch(await signedRequest('/classify', {
      requestId: 'classify-request-wait',
      sessionId: 'classify-wait-session',
      signals: [{ id: 'landing', value: 'home' }],
    }), env, ctx);
    expect(classified.status).toBe(200);
    expect(kept).toHaveLength(1);
    await expect(kept[0]).resolves.toBeUndefined();

    await worker.fetch(await signedRequest('/state', { requestId: 'state-request-wait', sessionId: 'classify-wait-session' }), env, ctx);
    await worker.fetch(await signedGet('/tables/pointer'), env, ctx);
    expect(kept).toHaveLength(1);
  });

  it('/state returns 404 before a classification is stored', async () => {
    const { worker, sign } = configuredWorker();
    const response = await fetchConfigured(worker, await signedRequest('/state', {
      requestId: 'state-request-0003',
      sessionId: 'state-before-classify',
    }));

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'state_not_found' });
    expect(sign).not.toHaveBeenCalled();
  });

  it('refuses a second /classify for the same session', async () => {
    const { worker, classify } = configuredWorker();
    const first = await fetchConfigured(worker, await signedRequest('/classify', {
      requestId: 'classify-request-04a',
      sessionId: 'one-landing-session',
      signals: [{ id: 'landing', value: 'home' }],
    }));
    const second = await fetchConfigured(worker, await signedRequest('/classify', {
      requestId: 'classify-request-04b',
      sessionId: 'one-landing-session',
      signals: [{ id: 'landing', value: 'home' }],
    }));

    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'landing_already_classified' });
    expect(classify).toHaveBeenCalledOnce();
  });

  it('refuses unsigned, stale, and replayed requests', async () => {
    const { worker, classify } = configuredWorker();
    const unsigned = await fetchConfigured(worker, new Request('https://edge.test/classify', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'unsigned-request-01', sessionId: 'unsigned-session', signals: [] }),
    }));
    const stale = await fetchConfigured(worker, await signedRequest('/classify', {
      requestId: 'stale-request-0001',
      sessionId: 'stale-session',
      signals: [{ id: 'landing', value: 'home' }],
    }, Math.floor((Date.now() - REPLAY_WINDOW_MS - 1_000) / 1_000)));
    const replayBody = { requestId: 'replay-request-001', sessionId: 'replay-session' };
    const replayFirst = await fetchConfigured(worker, await signedRequest('/state', replayBody));
    const replaySecond = await fetchConfigured(worker, await signedRequest('/state', replayBody));

    expect(unsigned.status).toBe(401);
    expect(await unsigned.json()).toEqual({ error: 'missing_header' });
    expect(stale.status).toBe(401);
    expect(await stale.json()).toEqual({ error: 'stale_timestamp' });
    expect(replayFirst.status).toBe(404);
    expect(replaySecond.status).toBe(409);
    expect(await replaySecond.json()).toEqual({ error: 'replayed_request' });
    expect(classify).not.toHaveBeenCalled();
  });

  it('builds a Shopify connector whose fetch runs inside workerd (no Illegal invocation)', async () => {
    const services = servicesFromEnv(env as unknown as Cloudflare.Env)!;
    const connector = services.shopifyConnector!('client-a')!;
    // The synthetic shop cannot answer, so the order fetch fails either way; what matters is how. An unbound
    // global fetch fails with 'Illegal invocation' before any request is made (live, 2026-09-29).
    const failure = await connector.order('gid://shopify/Order/1').then(() => null, (error: unknown) => error as Error);
    expect(failure?.message ?? '').not.toMatch(/Illegal invocation/i);
  });

  it('runs the scheduled reconcile with its Worker services and keeps it alive through waitUntil', async () => {
    const { services } = configuredWorker();
    const sendBatch = vi.fn(async () => undefined);
    const connector = {
      platform: 'shopify',
      version: 'synthetic',
      async *catalogSnapshot() {},
      verifyWebhook: async () => null,
      catalogChange: () => null,
      cart: async () => ({ key: 'not-used', joinToken: null }),
      attachJoinToken: async () => undefined,
      order: async () => { throw new Error('the queued consumer re-fetches the order'); },
      async *ordersSince() {
        yield {
          ref: 'gid://shopify/Order/scheduled-1', placedAt: '2026-09-01T00:00:00.000Z', value: 1_299,
          currency: 'USD', status: 'placed', cartKey: null, joinToken: null, channel: 'storefront',
        };
      },
    } satisfies CommerceConnector;
    const worker = createEdgeWorker(() => ({
      ...services,
      events: { sendBatch },
      shopifyClientIds: () => ['client-a'],
      shopifyConnector: () => connector,
    }));
    const kept: Promise<unknown>[] = [];

    await worker.scheduled({ scheduledTime: Date.parse('2026-09-29T04:07:00.000Z') } as ScheduledController, env, {
      waitUntil: (promise) => { kept.push(promise); },
    });
    await Promise.all(kept);

    expect(kept).toHaveLength(1);
    expect(sendBatch).toHaveBeenCalledWith([{
      body: {
        kind: 'order_event', clientId: 'client-a', orderRef: 'gid://shopify/Order/scheduled-1', topic: 'reconcile',
        dedupeKey: 'reconcile:2026-09-29:gid://shopify/Order/scheduled-1',
      },
      contentType: 'json',
    }]);
  });

  it('returns 503 when a Worker secret is malformed', async () => {
    const shopifyClients = JSON.parse(env.SHOPIFY_CLIENT_CONNECTORS) as Record<string, { assignmentSalt: string }>;
    shopifyClients['client-a']!.assignmentSalt = 'AAAA';
    const worker = createEdgeWorker((configuredEnv) => servicesFromEnv({
      ...configuredEnv,
      SHOPIFY_CLIENT_CONNECTORS: JSON.stringify(shopifyClients),
    } as unknown as Cloudflare.Env));
    const response = await worker.fetch(new Request('https://edge.test/classify', { method: 'POST' }), env);

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'edge_not_configured' });
  });

  it('serves classification and event ingestion without Shopify connectors', async () => {
    await seedConfiguredClient(KEY.clientId, true);
    const providerFetch = vi.fn(async () => new Response(JSON.stringify({
      model: 'jev-synthetic-1.0.0',
      answers: { 'intent-state': { type: 'choice', choice: 'deciding', probabilities: { deciding: 0.9, comparing: 0.1 }, confidence: 0.9 } },
      usage: { input_tokens: 12, output_tokens: 8 },
    }))) as unknown as typeof globalThis.fetch;
    const sendBatch = vi.fn(async () => undefined);
    vi.stubGlobal('fetch', providerFetch);
    try {
      const worker = createEdgeWorker((configuredEnv) => {
        const services = servicesFromEnv({
          ...configuredEnv,
          SHOPIFY_CLIENT_CONNECTORS: undefined,
        } as unknown as Cloudflare.Env)!;
        return { ...services, events: { sendBatch } };
      });

      const classified = await worker.fetch(await signedRequest('/classify', {
        requestId: 'no-shopify-classify-01', sessionId: 'no-shopify-classify', signals: [{ id: 'landing', value: 'home' }],
      }), env);
      const events = await worker.fetch(await signedRequest('/events', { events: clonedMeasurementEvents() }), env);

      expect(classified.status).toBe(200);
      expect(events.status).toBe(202);
      expect(providerFetch).toHaveBeenCalledOnce();
      expect(sendBatch).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('treats an absent Shopify connector as an unknown webhook client and skips scheduled reconciliation', async () => {
    const sendBatch = vi.fn(async () => undefined);
    const worker = createEdgeWorker((configuredEnv) => {
      const services = servicesFromEnv({
        ...configuredEnv,
        SHOPIFY_CLIENT_CONNECTORS: undefined,
      } as unknown as Cloudflare.Env)!;
      return { ...services, events: { sendBatch } };
    });
    const webhook = await worker.fetch(new Request('https://edge.test/webhooks/shopify/client-a', {
      method: 'POST', body: '{"id":1}',
    }), env);
    const kept: Promise<unknown>[] = [];
    await worker.scheduled({ scheduledTime: Date.parse('2026-09-29T04:07:00.000Z') } as ScheduledController, env, {
      waitUntil: (promise) => { kept.push(promise); },
    });
    await Promise.all(kept);

    expect(webhook.status).toBe(401);
    expect(kept).toHaveLength(1);
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it('serves signed pointer and table reads from configured bindings', async () => {
    const pointers = new DurableObjectPointerStore(env.POINTER);
    const expectedPointer = pointer();
    const current = await pointers.read(KEY.clientId);
    await expect(pointers.compareAndSet(KEY.clientId, current?.snapshotId ?? null, expectedPointer))
      .resolves.toMatchObject({ ok: true });
    const expectedTable = await seedTable();

    const pointerResponse = await exports.default.fetch(await signedGet('/tables/pointer'));
    const tableResponse = await exports.default.fetch(await signedGet('/tables/table-1'));

    expect(pointerResponse.status).toBe(200);
    expect(await pointerResponse.json()).toEqual(expectedPointer);
    expect(tableResponse.status).toBe(200);
    expect(tableResponse.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(await tableResponse.json()).toEqual(expectedTable);
  });

  it('keeps tables client-scoped and refuses unsigned reads', async () => {
    await seedTable(KEY.clientId, 'client-a-only');
    await env.EDGE_KV.delete('clients/client-b/tables/client-a-only.json');

    const otherClient = await exports.default.fetch(await signedGet(
      '/tables/client-a-only',
      { clientId: 'client-b', secret: 'other-synthetic-secret' },
    ));
    const unsigned = await exports.default.fetch(new Request('https://edge.test/tables/client-a-only'));

    expect(otherClient.status).toBe(404);
    expect(unsigned.status).toBe(401);
    expect(await unsigned.json()).toEqual({ error: 'missing_header' });
  });

  it('returns public JWKS from configured bindings without a private field', async () => {
    const response = await exports.default.fetch(new Request('https://edge.test/.well-known/jwks.json'));
    const body = await response.json() as { keys: JsonWebKey[] };

    expect(response.status).toBe(200);
    expect(body.keys).toHaveLength(1);
    expect(body.keys[0]).not.toHaveProperty('d');
  });

  it('returns 503 when a required Worker secret is missing', async () => {
    const worker = createEdgeWorker((configuredEnv) => servicesFromEnv({
      ...configuredEnv,
      TYPESAFE_API_KEY: undefined,
    } as unknown as Cloudflare.Env));
    const response = await worker.fetch(new Request('https://edge.test/tables/pointer'), env);

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'edge_not_configured' });
  });

  it('classifies through servicesFromEnv with a stubbed provider request', async () => {
    await seedConfiguredClient(KEY.clientId, true);
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      model: 'jev-synthetic-1.0.0',
      answers: {
        'intent-state': {
          type: 'choice', choice: 'deciding', probabilities: { deciding: 0.9, comparing: 0.1 }, confidence: 0.9,
        },
      },
      usage: { input_tokens: 12, output_tokens: 8 },
    }))) as unknown as typeof globalThis.fetch;
    vi.stubGlobal('fetch', fetch);
    try {
      const response = await exports.default.fetch(await signedRequest('/classify', {
        requestId: 'configured-classify-01', sessionId: 'configured-classify-session', signals: [{ id: 'landing', value: 'home' }],
      }));
      const body = await response.json() as { state: string; signedState: string };

      expect(response.status).toBe(200);
      expect(body.state).toBe('deciding');
      expect(body.signedState.split('.')).toHaveLength(3);
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('edge model address', () => {
  it('sends classification to TYPESAFE_ENDPOINT when set, and refuses an address that is not https', async () => {
    await seedConfiguredClient(KEY.clientId, true);
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      model: 'jev-synthetic-1.0.0',
      answers: { 'intent-state': { type: 'choice', choice: 'deciding', probabilities: { deciding: 0.9, comparing: 0.1 }, confidence: 0.9 } },
      usage: { input_tokens: 12, output_tokens: 8 },
    }))) as unknown as typeof globalThis.fetch;
    vi.stubGlobal('fetch', fetch);
    try {
      const worker = createEdgeWorker((configuredEnv) => servicesFromEnv({ ...configuredEnv, TYPESAFE_ENDPOINT: 'https://model.test/v1/systemone' } as Cloudflare.Env));
      const response = await worker.fetch(await signedRequest('/classify', {
        requestId: 'endpoint-classify-01', sessionId: 'endpoint-classify-session', signals: [{ id: 'landing', value: 'home' }],
      }), env);
      expect(response.status).toBe(200);
      expect(String((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0])).toBe('https://model.test/v1/systemone');

      const refused = createEdgeWorker((configuredEnv) => servicesFromEnv({ ...configuredEnv, TYPESAFE_ENDPOINT: 'http://model.test/v1' } as Cloudflare.Env));
      const refusedResponse = await refused.fetch(await signedRequest('/classify', {
        requestId: 'endpoint-classify-02', sessionId: 'endpoint-classify-refused', signals: [{ id: 'landing', value: 'home' }],
      }), env);
      expect(refusedResponse.status).toBe(503);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('policy signal, approved response, and confirmed order', () => {
  it.each(['kit', 'control'] as const)('keeps the %s group through policy reclassification, the next page, and the cart join', async (group) => {
    // Every identity, policy, classification and order below is synthetic. The provider is scripted;
    // this proves the wiring, not predictive accuracy, rendered appearance, or conversion lift.
    const { services } = configuredWorker();
    const active = config();
    active.intentStates.push({ id: 'hesitating', label: 'Hesitating', testSentence: 'The shopper is weighing returns or delivery before buying.' });
    active.barredTags.hesitating = [];
    const classify = vi.fn<DecisionProvider['classify']>(async ({ signals }) => {
      const state = signals.some(({ id, value }) => id === 'policy_pages' && value === 'returns') ? 'hesitating' : 'deciding';
      return { state, probabilities: { deciding: state === 'deciding' ? 1 : 0, hesitating: state === 'hesitating' ? 1 : 0, unclear: 0 }, certainty: 1 };
    });
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const signer = createStateSigner({ keys: [{ kid: 'policy-key', privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey) }], activeKid: 'policy-key' });
    const messages: { body: unknown; ack(): void; retry(): void }[] = [];
    const worker = createEdgeWorker(() => ({
      ...services, activeConfig: async () => active, provider: { ...services.provider, classify }, signer,
      events: { sendBatch: async (batch) => { messages.push(...Array.from(batch, ({ body }) => ({ body, ack: vi.fn(), retry: vi.fn() }))); } },
    }));
    const layout = table();
    layout.rows.home = { hesitating: { zones: { reassurance: {
      offered: ['returns-help'], show: 'returns-help', reason: 'Approved returns help for the hesitating state.', copy: {},
    } } } };
    const now = Date.now();
    const mark = await signSyntheticMark({ clientId: KEY.clientId, keyId: 'synthetic', secret: 'synthetic-mark-secret', now });
    const salt = new Uint8Array(32).fill(1);
    const hook = createRequestHook({
      clientId: KEY.clientId, kitEdgeUrl: 'https://edge.test', credential: { keyId: 'key-a', secretRef: 'edge-secret' },
      assignmentSaltRef: 'salt', stateKeys: { jwksUrl: 'https://edge.test/.well-known/jwks.json', refreshMs: 60_000 },
      synthetic: { keys: { synthetic: 'synthetic-mark-secret' } }, consent: () => 'granted', isBot: () => false,
      pageTypeOf: (url) => url.pathname.startsWith('/policies/') ? 'policy' : 'home',
      describePage: (request) => ({ productKey: null, categoryKey: null, searched: false, filtered: false, sorted: false, checkoutStarted: false,
        policyPage: new URL(request.url).pathname === '/policies/returns' ? 'returns' : 'none' }),
      deriveSignals: () => [{ id: 'landing', value: 'home' }], holdoutShare: group === 'control' ? 1 : 0,
      measurement: active.measurement, classifyTimeoutMs: 1_000, pointerWaitMs: 0,
      breaker: { failures: 3, windowMs: 1_000, cooldownMs: 1_000 },
    }, {
      clock: { now: Date.now, setTimeout, clearTimeout }, randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
      resolveSigningSecret: async () => KEY.secret, resolveAssignmentSalt: async () => salt,
      fetchJwks: async () => signer.jwks(), edgeFetch: (request) => worker.fetch(request, env),
      pointer: { current: () => ({ ready: true, pointer: pointer() }), refreshIfDue: () => null },
      tableHolder: { tableFor: () => layout, load: async () => undefined },
    });
    const cookies = new Map<string, string>();
    const keepCookie = (cookie: string) => { const pair = cookie.split(';')[0]!; const at = pair.indexOf('='); cookies.set(pair.slice(0, at), pair.slice(at + 1)); };
    const request = (path: string, method = 'GET') => new Request(`https://store.synthetic${path}`, {
      method, headers: { cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '), 'X-Aisles-Synthetic': mark },
    });
    const landingRequest = request('/');
    const landing = await hook.handle(landingRequest);
    landing.setCookies.forEach(keepCookie);
    await Promise.all(landing.background);
    await hook.sessionPageFact(landingRequest, landing);
    const policyRequest = request('/policies/returns?private=unretained');
    const policy = await hook.handle(policyRequest);
    policy.setCookies.forEach(keepCookie);
    await hook.sessionPageFact(policyRequest, policy);
    expect(classify.mock.calls[1]![0].signals).toContainEqual(expect.objectContaining({ id: 'policy_pages', value: 'returns' }));
    expect(JSON.stringify(classify.mock.calls)).not.toContain('unretained');
    const refreshed = await hook.handleSignals(request('/_aisles/signals', 'POST'));
    expect(refreshed?.headers.get('set-cookie')).toBeTruthy();
    keepCookie(refreshed!.headers.get('set-cookie')!);
    const nextRequest = request('/');
    const next = await hook.handle(nextRequest);
    expect(next).toMatchObject({ state: 'hesitating', group, traffic: 'synthetic', segment: group === 'kit' ? 'table-1.1.hesitating' : 'default' });
    const manifest = PageManifestSchema.parse({
      clientId: KEY.clientId, manifestVersion: 'synthetic-policy-1', routeManifest: [], commerceFields: [],
      pageTypes: [{ id: 'home', freedom: 'narrow', zones: [{ id: 'reassurance', freedom: 'narrow', default: 'none', candidates: ['returns-help'], copySlots: [] }] }],
      components: { Help: { id: 'Help', component: 'SyntheticHelp', props: { type: 'object' }, tags: [], accessibility: { checkedAt: '2026-10-14', result: 'pass' } } },
      candidates: { 'returns-help': { id: 'returns-help', component: 'Help', bind: { text: { copyVariant: 'approved-returns-help' } }, tags: ['reassurance'], description: 'Synthetic approved reassurance.' } },
    });
    const approvedCopy = CopyVariantSchema.parse({
      id: 'approved-returns-help', clientId: KEY.clientId, slot: { pageType: 'home', zoneId: 'reassurance', slotId: 'text' }, locale: 'en',
      text: 'Synthetic approved returns help.', tags: ['reassurance'], dependsOn: [], status: 'approved',
      drafted: { by: 'synthetic-writer', at: '2026-10-14' }, approval: { by: 'synthetic-merchant', at: '2026-10-14', reviewBy: '2099-01-01' },
    });
    const context = {
      decision: next, pageType: 'home', table: layout, pointer: pointer(), manifest, brandConfig: active,
      copyVariants: [approvedCopy], approvedAssets: [], report: createRenderReportCollector(), copyContext: { declaredFacts: [], facts: {} }, now: () => new Date(now),
      registry: { registerComponent: () => undefined, get: () => ({ component: vi.fn() as never, resolveProps: () => ({}) }) },
    };
    expect(selectZone(context, 'home.reassurance').kind).toBe(group === 'kit' ? 'candidate' : 'default');
    if (group === 'kit') {
      expect(selectZone(context, 'home.reassurance')).toMatchObject({ props: { text: approvedCopy.text }, fact: { shown: 'returns-help' } });
      expect(selectZone({ ...context, copyVariants: [{ ...approvedCopy, status: 'draft' }] }, 'home.reassurance')).toMatchObject({ kind: 'default', fact: { renderFallback: 'variant_not_approved' } });
    }
    const stored = await services.sessions.getByName(`${KEY.clientId}:${next.sessionId}`).readSnapshot();
    expect(stored).toMatchObject({ group, traffic: 'synthetic', landing: { state: 'deciding' }, current: { state: 'hesitating' } });
    const cart = await hook.cartEvent(nextRequest, 'synthetic-cart');
    expect(cart).not.toBeNull();
    await cart!.background;
    const links = new Map<string, CartLinkMatch>();
    const rows = new Map<MeasurementTable, MeasurementRow[]>();
    let confirmed: Outcome | null = null;
    const retry = vi.fn();
    await consumeMeasurementBatch(messages, { transaction: async (work) => work({
      setClient: async () => undefined,
      insert: async (name, values) => {
        rows.set(name, [...(rows.get(name) ?? []), ...values]);
        if (name === 'cart_links') for (const row of values) links.set(String(row.join_token), {
          visitorHash: String(row.visitor_hash), group: row.group as 'kit' | 'control', traffic: 'synthetic', assignmentUnit: 'visitor', unitHash: null,
        });
      },
      findCartLinkByToken: async (token) => links.get(token) ?? null, findCartLinkByKey: async () => null,
      insertOutcome: async (outcome) => { confirmed = outcome; return true; }, updateOutcome: async () => undefined,
    }) });
    await consumeMeasurementBatch([{ body: queuedOrderEvent(KEY.clientId, { orderRef: 'synthetic-order', topic: 'orders/create', dedupeKey: `synthetic-order-${group}` }), ack: vi.fn(), retry }],
      { transaction: async (work) => work({ setClient: async () => undefined, insert: async () => undefined,
        findCartLinkByToken: async (token) => links.get(token) ?? null, findCartLinkByKey: async () => null,
        insertOutcome: async (outcome) => { confirmed = outcome; return true; }, updateOutcome: async () => undefined }) }, undefined,
      { assignmentSalt: () => salt, activeConfig: async () => active, shopifyConnector: () => ({
        platform: 'shopify', version: 'synthetic', async *catalogSnapshot() {}, verifyWebhook: async () => null, catalogChange: () => null,
        cart: async () => ({ key: 'synthetic-cart', joinToken: cart!.joinToken }), attachJoinToken: async () => undefined, async *ordersSince() {},
        order: async () => ({ ref: 'synthetic-order', placedAt: new Date(now).toISOString(), value: 100, currency: 'USD', status: 'placed', cartKey: 'synthetic-cart', joinToken: cart!.joinToken, channel: 'storefront' }),
      }) });
    expect(retry).not.toHaveBeenCalled();
    expect(confirmed).toMatchObject({ joinedBy: 'token', group, visitorHash: next.visitorHash, traffic: 'synthetic', status: 'pending' });
    expect(Date.parse((confirmed as Outcome | null)!.maturesAt)).toBeGreaterThan(now);
    expect(rows.get('session_records')?.[0]?.landing).toMatchObject({ state: 'deciding' });
  });
});

describe('edge and adapter agree on the signed state', () => {
  it('a state the edge issues from /classify and /state passes the adapter verifier', async () => {
    // The real ES256 signer on the edge side and the real verifier on the adapter side: the two halves were built
    // separately, so this is the test that they read the same contract (04, "Signed state format").
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const signer = createStateSigner({
      keys: [{ kid: 'edge-key-1', privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey) }],
      activeKid: 'edge-key-1',
    });
    const { services } = configuredWorker();
    const real = createEdgeWorker(() => ({ ...services, signer }));
    const verifier = createSignedStateVerifier({
      jwksUrl: 'https://edge.test/.well-known/jwks.json', refreshMs: 60_000, now: () => Date.now(),
      fetchJwks: async () => signer.jwks(),
    });
    const sessionId = 'interop-session';

    const classified = await real.fetch(await signedRequest('/classify', {
      requestId: 'interop-classify-01', sessionId, signals: [{ id: 'landing', value: 'home' }],
    }), env);
    const classifyBody = await classified.json() as { signedState: string };
    expect(classified.status).toBe(200);
    expect(await verifier.verify(classifyBody.signedState, KEY.clientId, sessionId)).toMatchObject({ state: 'deciding' });
    expect(await verifier.verify(classifyBody.signedState, KEY.clientId, 'another-session')).toBeNull();

    const looked = await real.fetch(await signedRequest('/state', { requestId: 'interop-state-0001', sessionId }), env);
    const stateBody = await looked.json() as { signedState: string };
    expect(looked.status).toBe(200);
    expect(await verifier.verify(stateBody.signedState, KEY.clientId, sessionId)).toMatchObject({ state: 'deciding' });
  });
});
