import { env } from 'cloudflare:workers';
import { kibbleBrandConfig } from '../../fixtures/reference/kibble/index.js';
import { describe, expect, it } from 'vitest';

import { createEdgeReader } from '../../src/adapter/edge-reader.js';
import { buildExposureEvent } from '../../src/adapter/events.js';
import { createPointerHolder } from '../../src/adapter/pointer-holder.js';
import { createRequestHook, type RequestHookDependencies } from '../../src/adapter/request-hook.js';
import { createTableHolder } from '../../src/adapter/table-holder.js';
import { BrandConfigSchema } from '../../src/contracts/brand-config.js';
import { LayoutTableSchema, type LayoutTable } from '../../src/contracts/layout-table-and-pointer.js';
import { DurableObjectPointerStore } from '../../src/pointer/durable-object-pointer-store.js';
import { launch, publishedTableKey, setProgram, storeCheck } from '../../src/edge/operator.js';
import { computeSampleSizeCheck } from '../../src/analysis/sample-size.js';
import { DurableObjectReplayGuard } from '../../src/edge/workers/durable-object-replay-guard.js';
import { createStateSigner } from '../../src/edge/state-signer.js';
import { type EdgeServices } from '../../src/edge/routes.js';
import { createEdgeWorker } from '../../src/edge/worker.js';
import { createMemoryPointerStore } from '../../src/pointer/store.js';
import { defaultInSessionSignalDefs } from '../../src/signals/in-session.js';
import { draftKey } from '../../src/store/draft-store.js';

const desktopUserAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36';

class FakeClock {
  private time = Date.now();
  now = (): number => this.time;
  advance(ms: number): void { this.time += ms; }
  setTimeout = setTimeout;
  clearTimeout = clearTimeout;
}

function table(clientId: string, tableVersion: string): LayoutTable {
  return {
    clientId, tableVersion, contentHash: `table-${tableVersion}`,
    builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog', provider: { id: 'baseline', version: '1' }, approvedCopySet: 'copy' },
    review: { by: 'operator', at: '2026-09-27T00:00:00.000Z' }, rows: {}, productOrder: {}, zoneTests: [],
    validation: {
      structural: { passedAt: '2026-09-27T00:00:00.000Z', reportRef: 'structural' },
      rendered: { passedAt: '2026-09-27T00:00:00.000Z', renderedLayouts: 0, reportRef: 'rendered' },
    },
  };
}

async function stateSigner() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  return createStateSigner({
    keys: [{ kid: 'switch-state-key', privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey) }],
    activeKid: 'switch-state-key',
  });
}

describe('adapter table switch', () => {
  it('refreshes a reclassified signed state after three adapter page facts without changing the exposure group', async () => {
    const clock = new FakeClock();
    const clientId = `signals-${crypto.randomUUID()}`;
    const edgeKey = { keyId: 'signals-key', secret: 'signals-secret' };
    const signer = await stateSigner();
    const config = BrandConfigSchema.parse({
      clientId, configVersion: '1',
      intentStates: [
        { id: 'deciding', label: 'Deciding', testSentence: 'The shopper is deciding.' },
        { id: 'comparing', label: 'Comparing', testSentence: 'The shopper is comparing.' },
        { id: 'unclear', label: 'Unclear', testSentence: 'The signals are unclear.' },
      ],
      unclearBelow: 0.5,
      signals: [
        { id: 'landing', family: 'request', atLanding: true, values: ['home'], derivation: 'route', meaning: 'landing', owner: 'test', retentionDays: 7, consumer: 'test', failureMeasure: 'test' },
        ...defaultInSessionSignalDefs(7),
      ],
      cueSets: [], landing: { timeZone: 'UTC', routes: [], referrerClasses: [], utmAllow: { source: [], medium: [], campaign: [] }, searchCategories: [] },
      barredTags: { deciding: [], comparing: [], unclear: [] },
      policy: { agencyMaximum: { freedom: 'wide', capabilities: [] }, client: { freedom: 'wide', capabilities: [] }, pageTypes: {} },
      consent: { required: false, source: { kind: 'cookie' } },
      measurement: { holdoutShare: 0, saltRef: 'signals-salt', conversionWindowDays: 7, refundWindowDays: 30, horizon: '2026-12-31', plannedZoneTests: 0 }, policies: [],
    });
    const classify = async (_input: unknown) => ({
      state: classifyCalls++ === 0 ? 'deciding' : 'comparing',
      probabilities: { deciding: 0.1, comparing: 0.85, unclear: 0.05 }, certainty: 0.85,
    });
    let classifyCalls = 0;
    const pointer = { clientId, tableVersion: 'table', generation: 1, program: 'on' as const, programRun: null, zones: {}, zoneTests: [], snapshotId: 'snapshot' };
    const services: EdgeServices = {
      lookupKey: (keyId) => keyId === edgeKey.keyId ? { clientId, secret: edgeKey.secret } : undefined,
      activeConfig: async () => config,
      provider: { id: 'signals-provider', version: '1', classify, choose: async () => [], score: async () => [] },
      budget: async () => ({ reserve: async () => true }),
      sessions: env.SESSION_STATE,
      replayGuard: new DurableObjectReplayGuard(env.REPLAY_GUARD),
      signer,
      pointers: createMemoryPointerStore(),
      layoutTable: async () => null,
      events: { sendBatch: async () => undefined },
    };
    const edge = createEdgeWorker(() => services);
    let randomByte = 0;
    const hook = createRequestHook({
      clientId, kitEdgeUrl: 'https://edge.test', credential: { keyId: edgeKey.keyId, secretRef: 'edge-secret' },
      assignmentSaltRef: 'salt', stateKeys: { jwksUrl: 'https://edge.test/.well-known/jwks.json', refreshMs: 1_000 },
      consent: () => 'granted', pageTypeOf: () => 'product',
      describePage: (request) => ({ productKey: new URL(request.url).pathname.slice(1), categoryKey: null, searched: false, filtered: false, sorted: false, checkoutStarted: false }),
      deriveSignals: () => [{ id: 'landing', value: 'home' }], holdoutShare: 0,
      // This checks state continuity, not the latency limit. Leave room for
      // Worker startup under the full parallel suite; timeout behavior has its own tests.
      measurement: { horizon: '2026-12-31', conversionWindowDays: 7, refundWindowDays: 30 }, classifyTimeoutMs: 2_000, pointerWaitMs: 0,
      breaker: { failures: 1, windowMs: 100, cooldownMs: 100 },
    }, {
      clock, randomBytes: (length) => new Uint8Array(length).map(() => randomByte++), resolveSigningSecret: async () => edgeKey.secret,
      resolveAssignmentSalt: async () => new TextEncoder().encode('signals-salt'), fetchJwks: async () => signer.jwks(),
      edgeFetch: (request) => edge.fetch(request, env),
      pointer: { current: () => ({ ready: true, pointer }), refreshIfDue: () => null },
      tableHolder: { tableFor: () => null, load: async () => undefined },
    });
    const initialRequest = new Request('https://store.invalid/one', { headers: { 'user-agent': desktopUserAgent } });
    const decision = await hook.handle(initialRequest);
    expect(decision.setCookies.some((cookie) => cookie.startsWith('aisles_state='))).toBe(true);
    const oldState = decision.setCookies.find((cookie) => cookie.startsWith('aisles_state='))!.split(';', 1)[0]!.slice('aisles_state='.length);

    for (const product of ['one', 'two', 'three']) await hook.sessionPageFact(new Request(`https://store.invalid/${product}`, { headers: { 'user-agent': desktopUserAgent } }), decision);
    const signals = await hook.handleSignals(new Request('https://store.invalid/_aisles/signals', {
      method: 'POST', headers: { 'user-agent': desktopUserAgent, cookie: `aisles_sid=${decision.sessionId}; aisles_state=${oldState}` },
    }));
    const refreshedState = signals!.headers.get('set-cookie')!.split(';', 1)[0]!.slice('aisles_state='.length);
    const refreshed = await hook.handle(new Request('https://store.invalid/four', {
      headers: { 'user-agent': desktopUserAgent, cookie: `aisles_vid=v1.AAECAwQFBgcICQoLDA0ODw.${Math.floor(clock.now() / 1_000)}; aisles_sid=${decision.sessionId}; aisles_state=${refreshedState}` },
    }));
    const exposureAt = new Date(clock.now());
    const exposure = await buildExposureEvent({ clientId, requestId: 'signals-exposure-01', decision, url: new URL('https://store.invalid/one'), responseMs: 1, outcome: 'ok', contentHash: null, at: exposureAt.toISOString(), expiresAt: hook.expiresAt(exposureAt) });

    expect(signals).toMatchObject({ status: 204 });
    expect(refreshed).toMatchObject({ state: 'comparing', group: 'kit' });
    expect(exposure).toMatchObject({ event: { group: 'kit' } });
  });

  // This is an in-process pointer/table switch rehearsal, not the deployed release-suite kill-switch drill.
  it('moves from default to a loaded kit table, then back to default', async () => {
    const clock = new FakeClock();
    const clientId = `switch-${crypto.randomUUID()}`;
    const tableVersion = `table-${crypto.randomUUID()}`;
    const edgeKey = { keyId: 'switch-key', secret: 'switch-secret' };
    const signer = await stateSigner();
    const published = table(clientId, tableVersion);
    await env.EDGE_R2.put(draftKey({ clientId }, tableVersion), JSON.stringify(published));

    const services: EdgeServices = {
      lookupKey: (keyId) => keyId === edgeKey.keyId ? { clientId, secret: edgeKey.secret } : undefined,
      activeConfig: async () => { throw new Error('the switch test supplies signed state and never classifies'); },
      provider: {
        id: 'baseline', version: '1',
        classify: async () => { throw new Error('the switch test must not call a model'); },
        choose: async () => [], score: async () => [],
      },
      budget: async () => ({ reserve: async () => true }),
      sessions: env.SESSION_STATE,
      replayGuard: new DurableObjectReplayGuard(env.REPLAY_GUARD),
      signer,
      pointers: new DurableObjectPointerStore(env.POINTER),
      layoutTable: async (requestedClientId, requestedVersion) => {
        const body = await env.EDGE_KV.get(publishedTableKey(requestedClientId, requestedVersion));
        if (body === null) return null;
        return LayoutTableSchema.parse(JSON.parse(body));
      },
      events: { sendBatch: async () => undefined },
    };
    const edge = createEdgeWorker(() => services);
    const reader = createEdgeReader({
      kitEdgeUrl: 'https://edge.test', credential: { keyId: edgeKey.keyId, secretRef: 'edge-secret' }, clock,
      resolveSigningSecret: async () => edgeKey.secret,
      edgeFetch: (request) => edge.fetch(request, env),
    });
    const pointer = createPointerHolder({
      clock, pointerTtlMs: 55_000, pointerRefreshTimeoutMs: 5_000, fetchPointer: (signal) => reader.fetchPointer(signal),
    });
    const tables = createTableHolder({
      clock, pointerTtlMs: 55_000, loadTimeoutMs: 5_000, fetchTable: async (_clientId, version, signal) => reader.fetchTable(version, signal),
    });
    const dependencies: RequestHookDependencies = {
      clock, randomBytes: () => new Uint8Array(16).fill(1), resolveSigningSecret: async () => edgeKey.secret,
      resolveAssignmentSalt: async () => new TextEncoder().encode('switch-salt'), fetchJwks: async () => signer.jwks(),
      edgeFetch: async () => { throw new Error('the switch test must use its supplied signed state'); },
      pointer, tableHolder: tables,
    };
    const hook = createRequestHook({
      clientId, kitEdgeUrl: 'https://edge.test', credential: { keyId: edgeKey.keyId, secretRef: 'edge-secret' },
      assignmentSaltRef: 'salt', stateKeys: { jwksUrl: 'https://edge.test/.well-known/jwks.json', refreshMs: 1_000 },
      consent: () => 'granted', pageTypeOf: () => 'home', deriveSignals: () => [], holdoutShare: 0,
      measurement: { horizon: '2026-12-31', conversionWindowDays: 7, refundWindowDays: 30 },
      classifyTimeoutMs: 20, pointerWaitMs: 0, breaker: { failures: 1, windowMs: 100, cooldownMs: 100 },
    }, dependencies);
    const sessionId = 'ABCDEFGHIJKLMNOPQRSTUV';
    const signedState = await signer.sign({
      clientId, sessionId, state: 'deciding', p: 1, configVersion: '1', providerVersion: 'baseline-1', traffic: 'shopper',
      iat: Math.floor(clock.now() / 1_000), exp: Math.floor(clock.now() / 1_000) + 1_000,
    });
    const request = () => new Request('https://store.invalid/', {
      headers: { 'user-agent': desktopUserAgent, cookie: `aisles_vid=v1.ZYXWVUTSRQPONMLKJIHGFE.${Math.floor(clock.now() / 1_000)}; aisles_sid=${sessionId}; aisles_state=${signedState}` },
    });

    const publishedBody = JSON.stringify(published);
    await env.EDGE_R2.put(publishedTableKey(clientId, tableVersion), publishedBody);
    await env.EDGE_KV.put(publishedTableKey(clientId, tableVersion), publishedBody);
    await env.POINTER.getByName(clientId).compareAndSet(null, {
      clientId, tableVersion, generation: 1, program: 'off', programRun: null, zones: {}, zoneTests: [],
      updatedAt: '2026-10-06T00:00:00.000Z', updatedBy: 'legacy-fixture', snapshotId: crypto.randomUUID(),
    });
    const initial = await hook.handle(request());
    expect(initial.segment).toBe('default');
    await Promise.all(initial.background);

    await expect(setProgram(env, clientId, 'on', 'operator')).resolves.toMatchObject({ ok: false, reason: 'program_run_not_running' });
    const check = computeSampleSizeCheck({
      checkId: `check-${crypto.randomUUID()}`,
      clientId,
      computedAt: '2026-09-30T00:00:00.000Z',
      computedBy: 'operator',
      baselineRate: 0.02,
      dailyEligibleVisitors: 100_000,
      minimumDetectableLift: 0.04,
      maxDays: 365,
    });
    expect(check.chosen).not.toBeNull();
    await expect(storeCheck(env, clientId, check)).resolves.toMatchObject({ ok: true });
    await env.EDGE_KV.put(`clients/${clientId}/config/active`, '1');
    await env.EDGE_KV.put(`clients/${clientId}/configs/1.json`, JSON.stringify({ ...kibbleBrandConfig, clientId, configVersion: '1', landing: { ...kibbleBrandConfig.landing, timeZone: 'UTC' } }));
    await expect(launch(env, clientId, {
      checkId: check.checkId,
      runId: `run-${crypto.randomUUID()}`,
      conversionWindowDays: 7,
      refundWindowDays: 30,
      actor: 'operator',
      joins: { token: true, cartKey: false },
      orderSource: 'checkout',
    })).resolves.toMatchObject({ ok: true, pointer: { program: 'on', programRun: { holdoutShare: check.chosen!.holdoutShare } } });
    clock.advance(55_000);
    const refreshing = await hook.handle(request());
    expect(refreshing).toMatchObject({ segment: 'default', table: null });
    expect(refreshing.background).toHaveLength(1);
    await Promise.all(refreshing.background);

    const loading = await hook.handle(request());
    expect(loading).toMatchObject({ segment: 'default', table: null });
    expect(loading.background).toHaveLength(1);
    await Promise.all(loading.background);

    const enabled = await hook.handle(request());
    expect(enabled).toMatchObject({ segment: expect.stringMatching(new RegExp(`^${tableVersion}\\.`)), table: { tableVersion } });

    const current = await env.POINTER.getByName(clientId).readControlState();
    await expect(env.POINTER.getByName(clientId).control(
      { clientId, userId: 'synthetic-merchant', sessionId: 'synthetic-session', role: 'merchant' },
      { action: 'programOff', requestId: 'merchant-off', expectedSnapshotId: current.pointer!.snapshotId },
    )).resolves.toMatchObject({ ok: true, state: { pointer: { program: 'off' } } });
    // Actual DO control and signed edge reads; synthetic clock covers the accepted
    // host bound, not elapsed time or a hosted CDN observation.
    clock.advance(60_000);
    const disabled = await hook.handle(request());
    expect(disabled).toMatchObject({ segment: 'default', table: null });
    await Promise.all(disabled.background);
    expect(await hook.handle(request())).toMatchObject({ segment: 'default', table: null, pointer: { program: 'off' } });
  });
});
