import { describe, expect, it, vi } from 'vitest';

import { BrandConfigSchema, type BrandConfig } from '../../src/contracts/brand-config.js';
import type { DecisionProvider } from '../../src/contracts/decision-provider.js';
import {
  MAX_FUTURE_SKEW_MS,
  REPLAY_WINDOW_MS,
  SIGNATURE_HEADER,
  SIGNATURE_INPUT_HEADER,
  signEdgeRequest,
} from '../../src/edge/auth.js';
import { handleClassify, TRAIT_LOOKUP_TIMEOUT_MS, type HandleClassifyDependencies } from '../../src/edge/classify.js';
import { InMemoryReplayGuard, type ReplayGuard } from '../../src/edge/replay.js';

const NOW = 1_800_000_000_000;
const KEY_A = { clientId: 'client-a', secret: 'synthetic-a-secret' };
const KEY_B = { clientId: 'client-b', secret: 'synthetic-b-secret' };

function config(clientId = 'client-a'): BrandConfig {
  return BrandConfigSchema.parse({
    clientId,
    configVersion: `${clientId}-config-1`,
    intentStates: [
      { id: 'deciding', label: 'Deciding', testSentence: 'The shopper is ready to decide.' },
      { id: 'comparing', label: 'Comparing', testSentence: 'The shopper is comparing choices.' },
      { id: 'unclear', label: 'Unclear', testSentence: 'The signals do not support a named state.' },
    ],
    unclearBelow: 0.8,
    signals: [
      { id: 'landing', family: 'request', atLanding: true, values: ['home', 'listing'], derivation: 'request route', meaning: 'The visitor landing page.', owner: 'synthetic-owner', retentionDays: 7, consumer: 'intent classifier', failureMeasure: 'Synthetic signal check.' },
      { id: 'source', family: 'request', atLanding: true, values: ['direct', 'campaign'], derivation: 'request header', meaning: 'The visitor acquisition source.', owner: 'synthetic-owner', retentionDays: 7, consumer: 'intent classifier', failureMeasure: 'Synthetic signal check.' },
    ],
    cueSets: [],
    landing: {
      timeZone: 'UTC', routes: [], referrerClasses: [],
      utmAllow: { source: [], medium: [], campaign: [] }, searchCategories: [],
    },
    barredTags: { deciding: [], comparing: [], unclear: [] },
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

function provider(
  classify: DecisionProvider['classify'] = async () => ({
    state: 'deciding',
    probabilities: { deciding: 0.55, comparing: 0.45 },
    certainty: 0.2,
  }),
) {
  const classifySpy = vi.fn(classify);
  return {
    provider: {
      id: 'synthetic-provider',
      version: 'synthetic-1',
      classify: classifySpy,
      choose: async () => [],
      score: async () => [],
    } satisfies DecisionProvider,
    classifySpy,
  };
}

function dependencies({
  activeConfig = async () => config(),
  decisionProvider = provider().provider,
  reserve = async () => true,
  replayGuard = new InMemoryReplayGuard(() => NOW),
  now = NOW,
}: {
  activeConfig?: HandleClassifyDependencies['activeConfig'];
  decisionProvider?: DecisionProvider;
  reserve?: (units: number) => Promise<boolean>;
  replayGuard?: ReplayGuard;
  now?: HandleClassifyDependencies['now'];
} = {}): HandleClassifyDependencies {
  return {
    lookupKey: async (keyId) => ({ 'key-a': KEY_A, 'key-b': KEY_B })[keyId],
    replayGuard,
    activeConfig,
    provider: async () => decisionProvider,
    budget: async () => ({ reserve }),
    now,
    timeoutMs: 20,
    recordSession: async () => undefined,
  };
}

async function signedRequest(
  body: object = {},
  {
    keyId = 'key-a',
    secret = KEY_A.secret,
    created = Math.floor(NOW / 1_000),
    signedPath = '/classify',
    requestPath = '/classify',
    bodyForSignature,
    signedMethod = 'POST',
    requestMethod = 'POST',
  }: {
    keyId?: string;
    secret?: string;
    created?: number;
    signedPath?: string;
    requestPath?: string;
    bodyForSignature?: string;
    signedMethod?: string;
    requestMethod?: string;
  } = {},
): Promise<Request> {
  const serialized = JSON.stringify({
    requestId: 'request-id-000000',
    sessionId: 'session-1',
    signals: [{ id: 'landing', value: 'home' }],
    visitorHash: 'synthetic-visitor-hash',
    customerHash: null,
    group: 'kit',
    tableVersion: 'table-1',
    ...body,
  });
  const headers = await signEdgeRequest({
    method: signedMethod,
    path: signedPath,
    created,
    body: bodyForSignature ?? serialized,
    keyId,
    secret,
  });
  return new Request(`https://kit.example${requestPath}`, { method: requestMethod, headers, body: serialized });
}

async function responseBody(response: Response): Promise<Record<string, unknown>> {
  return response.json() as Promise<Record<string, unknown>>;
}

describe('handleClassify', () => {
  it('adds stored external landing bands for a signed-in customer only', async () => {
    const fake = provider();
    const withTrait = structuredClone(config());
    withTrait.signals.push({ id: 'customer_status', family: 'external', atLanding: true, values: ['new', 'returning', 'lapsed'], derivation: 'CDP band', meaning: 'The customer status band.', owner: 'test', retentionDays: 7, consumer: 'test', failureMeasure: 'test' });
    const response = await handleClassify(await signedRequest({ customerHash: 'customer-hash', requestId: 'stored-traits-0001' }), {
      ...dependencies({ activeConfig: async () => withTrait, decisionProvider: fake.provider }),
      traitStore: { get: async () => JSON.stringify([{ id: 'customer_status', value: 'returning' }]), put: async () => undefined },
    });

    expect(response.status).toBe(200);
    expect(fake.classifySpy).toHaveBeenCalledWith(expect.objectContaining({
      signals: expect.arrayContaining([expect.objectContaining({ id: 'customer_status', value: 'returning' })]),
    }), expect.anything());

    const anonymous = provider();
    await handleClassify(await signedRequest({ customerHash: null, requestId: 'anonymous-traits-01' }), {
      ...dependencies({ activeConfig: async () => withTrait, decisionProvider: anonymous.provider }),
      traitStore: { get: async () => { throw new Error('anonymous must not read'); }, put: async () => undefined },
    });
    expect(anonymous.classifySpy).toHaveBeenCalledWith(expect.objectContaining({
      signals: expect.not.arrayContaining([expect.objectContaining({ id: 'customer_status' })]),
    }), expect.anything());
  });

  it('continues without traits when the trait KV read fails', async () => {
    const fake = provider();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await handleClassify(await signedRequest({ customerHash: 'customer-hash', requestId: 'trait-kv-failure-01' }), {
      ...dependencies({ decisionProvider: fake.provider }),
      traitStore: { get: async () => { throw new Error('synthetic KV failure'); }, put: async () => undefined },
    });

    expect(response.status).toBe(200);
    expect(fake.classifySpy).toHaveBeenCalledWith(expect.objectContaining({ signals: expect.not.arrayContaining([expect.objectContaining({ id: 'customer_status' })]) }), expect.anything());
    expect(logged).toHaveBeenCalledWith(JSON.stringify({ message: 'aisles trait lookup skipped', reasonCode: 'kv_error' }));
    logged.mockRestore();
  });

  it('classifies without traits when the trait read outlasts its own short bound', async () => {
    const fake = provider();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const started = Date.now();
    const response = await handleClassify(await signedRequest({ customerHash: 'customer-hash', requestId: 'trait-kv-slow-read-01' }), {
      ...dependencies({ decisionProvider: fake.provider }),
      // A long classify deadline, so only the trait read's own bound can keep this fast.
      timeoutMs: 1_000,
      traitStore: { get: () => new Promise<string | null>(() => undefined), put: async () => undefined },
    });

    expect(response.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(TRAIT_LOOKUP_TIMEOUT_MS + 150);
    expect(fake.classifySpy).toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith(JSON.stringify({ message: 'aisles trait lookup skipped', reasonCode: 'timeout' }));
    logged.mockRestore();
  });

  it('drops a stored band no longer defined by the active configuration', async () => {
    const fake = provider();
    await handleClassify(await signedRequest({ customerHash: 'customer-hash', requestId: 'removed-trait-band-01' }), {
      ...dependencies({ decisionProvider: fake.provider }),
      traitStore: { get: async () => JSON.stringify([{ id: 'removed_trait', value: 'retired' }]), put: async () => undefined },
    });

    expect(fake.classifySpy).toHaveBeenCalledWith(expect.objectContaining({
      signals: expect.not.arrayContaining([expect.objectContaining({ id: 'removed_trait' })]),
    }), expect.anything());
  });

  it('classifies a signed request and applies unclearBelow', async () => {
    const fake = provider();
    const recordSession = vi.fn(async () => undefined);
    const response = await handleClassify(await signedRequest(), { ...dependencies({ decisionProvider: fake.provider }), recordSession });

    expect(response.status).toBe(200);
    expect(await responseBody(response)).toMatchObject({ state: 'unclear', certainty: 0.2, configVersion: 'client-a-config-1' });
    expect(fake.classifySpy).toHaveBeenCalledOnce();
    expect(recordSession).toHaveBeenCalledWith(expect.objectContaining({
      clientId: 'client-a',
      sessionId: 'session-1',
      landing: expect.objectContaining({ state: 'unclear', configVersion: 'client-a-config-1' }),
    }));
  });

  it('records provider usage on the landing and omits it when the provider did not report usage', async () => {
    const recordSession = vi.fn(async () => undefined);
    const usage = { inputTokens: 12, outputTokens: 8 };
    const recordedUsage = vi.fn(async () => undefined);
    const withUsage = provider(async () => ({
      state: 'deciding', probabilities: { deciding: 0.9, comparing: 0.1 }, certainty: 0.9, usage,
    }));

    await handleClassify(await signedRequest({ sessionId: 'usage-present' }), {
      ...dependencies({ decisionProvider: withUsage.provider }),
      budget: async () => ({ reserve: async () => true, recordUsage: recordedUsage }),
      recordSession,
    });
    expect(recordedUsage).toHaveBeenCalledWith(usage);
    expect(recordSession).toHaveBeenLastCalledWith(expect.objectContaining({ landing: expect.objectContaining({ usage }) }));

    const withoutUsage = provider();
    await handleClassify(await signedRequest({ sessionId: 'usage-missing', requestId: 'usage-missing-001' }), {
      ...dependencies({ decisionProvider: withoutUsage.provider }), recordSession,
    });
    expect(recordSession).toHaveBeenLastCalledWith(expect.objectContaining({ landing: expect.not.objectContaining({ usage: expect.anything() }) }));
  });

  it('records synthetic traffic when the signed adapter request carries it', async () => {
    const recordSession = vi.fn(async () => undefined);
    const response = await handleClassify(await signedRequest({ traffic: 'synthetic' }), { ...dependencies(), recordSession });

    expect(await responseBody(response)).toMatchObject({ traffic: 'synthetic' });
    expect(recordSession).toHaveBeenCalledWith(expect.objectContaining({ traffic: 'synthetic' }));
  });

  it('still classifies a request from an adapter older than the session fields, and records no session', async () => {
    const fake = provider();
    const recordSession = vi.fn(async () => undefined);
    // JSON drops undefined keys, so this is the body an older adapter sends.
    const older = { visitorHash: undefined, customerHash: undefined, group: undefined, tableVersion: undefined };
    const response = await handleClassify(await signedRequest(older), { ...dependencies({ decisionProvider: fake.provider }), recordSession });

    expect(response.status).toBe(200);
    expect(await responseBody(response)).toMatchObject({ configVersion: 'client-a-config-1' });
    expect(recordSession).not.toHaveBeenCalled();
  });

  it('refuses a tampered request body before calling the provider', async () => {
    const fake = provider();
    const response = await handleClassify(
      await signedRequest({ sessionId: 'session-1', signals: [{ id: 'landing', value: 'listing' }] }, { bodyForSignature: JSON.stringify({ sessionId: 'session-1', signals: [{ id: 'landing', value: 'home' }] }) }),
      dependencies({ decisionProvider: fake.provider }),
    );

    expect(response.status).toBe(401);
    expect(await responseBody(response)).toEqual({ error: 'bad_content_digest' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
  });

  it('refuses a tampered request path before calling the provider', async () => {
    const fake = provider();
    const response = await handleClassify(await signedRequest({}, { requestPath: '/other' }), dependencies({ decisionProvider: fake.provider }));

    expect(response.status).toBe(401);
    expect(await responseBody(response)).toEqual({ error: 'bad_signature' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
  });

  it('refuses a tampered request method before calling the provider', async () => {
    const fake = provider();
    const response = await handleClassify(
      await signedRequest({}, { requestMethod: 'PUT' }),
      dependencies({ decisionProvider: fake.provider }),
    );

    expect(response.status).toBe(401);
    expect(await responseBody(response)).toEqual({ error: 'bad_signature' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
  });

  it('refuses a request with a query string added after signing', async () => {
    const fake = provider();
    const response = await handleClassify(await signedRequest({}, { requestPath: '/classify?state=deciding' }), dependencies({ decisionProvider: fake.provider }));

    expect(response.status).toBe(401);
    expect(await responseBody(response)).toEqual({ error: 'bad_signature' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
  });

  it('refuses an unknown key before calling the provider', async () => {
    const fake = provider();
    const response = await handleClassify(await signedRequest({}, { keyId: 'unknown-key' }), dependencies({ decisionProvider: fake.provider }));

    expect(response.status).toBe(401);
    expect(await responseBody(response)).toEqual({ error: 'unknown_key' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
  });

  it('refuses a stale timestamp before calling the provider', async () => {
    const fake = provider();
    const response = await handleClassify(await signedRequest({}, { created: Math.floor((NOW - REPLAY_WINDOW_MS - 1) / 1_000) }), dependencies({ decisionProvider: fake.provider }));

    expect(response.status).toBe(401);
    expect(await responseBody(response)).toEqual({ error: 'stale_timestamp' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
  });

  it('refuses a future timestamp before calling the provider', async () => {
    const fake = provider();
    const response = await handleClassify(await signedRequest({}, { created: Math.ceil((NOW + MAX_FUTURE_SKEW_MS + 1) / 1_000) }), dependencies({ decisionProvider: fake.provider }));

    expect(response.status).toBe(401);
    expect(await responseBody(response)).toEqual({ error: 'future_timestamp' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
  });

  it('refuses a request with a missing signature header before calling the provider', async () => {
    const fake = provider();
    const request = await signedRequest();
    request.headers.delete(SIGNATURE_HEADER);
    const response = await handleClassify(request, dependencies({ decisionProvider: fake.provider }));

    expect(response.status).toBe(401);
    expect(await responseBody(response)).toEqual({ error: 'missing_header' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
  });

  it.each([
    ['drops', 'aisles=("@method" "@path" "@query");created=1800000000;keyid="key-a"'],
    ['adds', 'aisles=("@method" "@path" "@query" "content-digest" "date");created=1800000000;keyid="key-a"'],
  ])('refuses a covered-component list that %s a component', async (_change, signatureInput) => {
    const fake = provider();
    const request = await signedRequest();
    request.headers.set(SIGNATURE_INPUT_HEADER, signatureInput);
    const response = await handleClassify(request, dependencies({ decisionProvider: fake.provider }));

    expect(response.status).toBe(401);
    expect(await responseBody(response)).toEqual({ error: 'bad_signature_input' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
  });

  it.each([
    ['created', 'aisles=("@method" "@path" "@query" "content-digest");keyid="key-a"'],
    ['keyid', 'aisles=("@method" "@path" "@query" "content-digest");created=1800000000'],
  ])('refuses a Signature-Input missing %s', async (_parameter, signatureInput) => {
    const fake = provider();
    const request = await signedRequest();
    request.headers.set(SIGNATURE_INPUT_HEADER, signatureInput);
    const response = await handleClassify(request, dependencies({ decisionProvider: fake.provider }));

    expect(response.status).toBe(401);
    expect(await responseBody(response)).toEqual({ error: 'bad_signature_input' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
  });

  it('refuses a missing, mismatched, or non-SHA-256 Content-Digest before calling the provider', async () => {
    const fake = provider();
    const missing = await signedRequest();
    missing.headers.delete('content-digest');
    const wrong = await signedRequest();
    wrong.headers.set('content-digest', 'sha-256=:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=:');
    const noSha256 = await signedRequest();
    noSha256.headers.set('content-digest', 'sha-512=:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=:');

    const missingResponse = await handleClassify(missing, dependencies({ decisionProvider: fake.provider }));
    const wrongResponse = await handleClassify(wrong, dependencies({ decisionProvider: fake.provider }));
    const noSha256Response = await handleClassify(noSha256, dependencies({ decisionProvider: fake.provider }));

    expect(missingResponse.status).toBe(401);
    expect(await responseBody(missingResponse)).toEqual({ error: 'missing_header' });
    expect(wrongResponse.status).toBe(401);
    expect(await responseBody(wrongResponse)).toEqual({ error: 'bad_content_digest' });
    expect(noSha256Response.status).toBe(401);
    expect(await responseBody(noSha256Response)).toEqual({ error: 'bad_content_digest' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
  });

  it('rejects an unknown signal ID without exposing its value', async () => {
    const fake = provider();
    const recordSession = vi.fn(async () => undefined);
    const response = await handleClassify(
      await signedRequest({ sessionId: 'session-1', signals: [{ id: 'unknown-signal', value: 'secret-value-must-not-echo' }] }),
      { ...dependencies({ decisionProvider: fake.provider }), recordSession },
    );
    const responseText = await response.clone().text();

    expect(response.status).toBe(400);
    expect(await responseBody(response)).toEqual({ error: 'invalid_signals', ids: ['unknown-signal'] });
    expect(responseText).not.toContain('secret-value-must-not-echo');
    expect(fake.classifySpy).not.toHaveBeenCalled();
    expect(recordSession).not.toHaveBeenCalled();
  });

  it('rejects an out-of-vocabulary value without exposing it', async () => {
    const fake = provider();
    const response = await handleClassify(
      await signedRequest({ sessionId: 'session-1', signals: [{ id: 'landing', value: 'secret-value-must-not-echo' }] }),
      dependencies({ decisionProvider: fake.provider }),
    );
    const responseText = await response.clone().text();

    expect(response.status).toBe(400);
    expect(await responseBody(response)).toEqual({ error: 'invalid_signals', ids: ['landing'] });
    expect(responseText).not.toContain('secret-value-must-not-echo');
    expect(fake.classifySpy).not.toHaveBeenCalled();
  });

  it('takes signal meaning and configVersion only from the active config', async () => {
    const fake = provider(async () => ({ state: 'deciding', probabilities: { deciding: 0.9, comparing: 0.1 }, certainty: 0.9 }));
    const response = await handleClassify(
      await signedRequest({
        sessionId: 'session-1',
        configVersion: 'adapter-forged-version',
        signals: [{ id: 'landing', value: 'home', meaning: 'adapter-forged-meaning' }],
      }),
      dependencies({ decisionProvider: fake.provider }),
    );

    expect(response.status).toBe(200);
    expect(await responseBody(response)).toMatchObject({ configVersion: 'client-a-config-1' });
    expect(fake.classifySpy).toHaveBeenCalledWith(expect.objectContaining({
      configVersion: 'client-a-config-1',
      signals: [{ id: 'landing', value: 'home', meaning: 'The visitor landing page.' }],
    }), expect.anything());
  });

  it.each([
    ['timeout', provider(async (): Promise<never> => { throw 'timeout'; }).provider, async (): Promise<boolean> => true, 'timeout'],
    ['aborted', provider(async (): Promise<never> => { throw 'aborted'; }).provider, async (): Promise<boolean> => true, 'timeout'],
    ['budget refusal', provider().provider, async (): Promise<boolean> => false, 'budget_refused'],
    ['provider failure', provider(async (): Promise<never> => { throw 'provider_failed'; }).provider, async (): Promise<boolean> => true, 'error'],
    ['invalid output', provider(async (): Promise<{ state: string; probabilities: Record<string, number>; certainty: number }> => ({ state: 'deciding', probabilities: { deciding: 1 }, certainty: 2 })).provider, async (): Promise<boolean> => true, 'error'],
  ] as const)('records a %s landing without a state', async (_failure, decisionProvider, reserve, outcome) => {
    const recordSession = vi.fn(async () => undefined);
    const response = await handleClassify(await signedRequest(), {
      ...dependencies({ decisionProvider, reserve }),
      recordSession,
    });

    expect(await responseBody(response)).toMatchObject({ state: null });
    expect(recordSession).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'session-1',
      landing: expect.objectContaining({
        state: null,
        probabilities: null,
        certainty: null,
        outcome,
      }),
    }));
  });

  it('returns the same provider fallback when the session recorder fails', async () => {
    // The send is awaited (a promise left floating can be cut off when a Worker request ends), so the guarantee is
    // that a failing recorder never changes the response, not that the response skips the send.
    const recordSession = vi.fn(async () => { throw new Error('queue unavailable'); });
    const fake = provider(async () => { throw 'provider_failed'; });

    const response = await handleClassify(await signedRequest(), { ...dependencies({ decisionProvider: fake.provider }), recordSession });

    expect(await responseBody(response)).toEqual({ state: null, fallback: 'provider_failed' });
    expect(recordSession).toHaveBeenCalledOnce();
  });

  it('falls back after the deadline with one provider attempt', async () => {
    const fake = provider(async () => new Promise((resolve) => setTimeout(() => resolve({ state: 'deciding', probabilities: { deciding: 1 }, certainty: 1 }), 50)));
    const response = await handleClassify(await signedRequest(), { ...dependencies({ decisionProvider: fake.provider }), timeoutMs: 5 });

    expect(await responseBody(response)).toEqual({ state: null, fallback: 'timeout' });
    expect(fake.classifySpy).toHaveBeenCalledOnce();
  });

  it('falls back on a budget refusal without calling the provider', async () => {
    const fake = provider();
    const response = await handleClassify(await signedRequest(), dependencies({ decisionProvider: fake.provider, reserve: async () => false }));

    expect(await responseBody(response)).toEqual({ state: null, fallback: 'budget_refused' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
  });

  it('never uses client B configuration for a request authenticated as client A', async () => {
    const fake = provider();
    const recordSession = vi.fn(async () => undefined);
    const response = await handleClassify(
      await signedRequest(),
      { ...dependencies({ activeConfig: async () => config('client-b'), decisionProvider: fake.provider }), recordSession },
    );

    expect(await responseBody(response)).toEqual({ state: null, fallback: 'configuration_mismatch' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
    expect(recordSession).not.toHaveBeenCalled();
  });

  it('rejects a replayed signed request without provider or budget use', async () => {
    const fake = provider();
    const reserve = vi.fn(async () => true);
    const recordSession = vi.fn(async () => undefined);
    const replayGuard = { claim: vi.fn(async () => replayGuard.claim.mock.calls.length === 1) };
    const deps = { ...dependencies({ decisionProvider: fake.provider, reserve, replayGuard }), recordSession };
    const body = { requestId: 'replay-request-id', sessionId: 'session-1', signals: [{ id: 'landing', value: 'home' }] };

    const first = await handleClassify(await signedRequest(body), deps);
    const second = await handleClassify(await signedRequest(body), deps);

    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(await responseBody(second)).toEqual({ error: 'replayed_request' });
    expect(fake.classifySpy).toHaveBeenCalledOnce();
    expect(reserve).toHaveBeenCalledOnce();
    expect(recordSession).toHaveBeenCalledOnce();
    expect(replayGuard.claim).toHaveBeenCalledTimes(2);
  });

  it('returns stale_timestamp before replay detection after the replay window', async () => {
    let now = NOW;
    const fake = provider();
    const replayGuard = new InMemoryReplayGuard(() => now);
    const deps = dependencies({ decisionProvider: fake.provider, replayGuard, now: () => now });
    const body = { requestId: 'expired-request-id', sessionId: 'session-1', signals: [{ id: 'landing', value: 'home' }] };
    const created = Math.floor((NOW - REPLAY_WINDOW_MS) / 1_000);

    const first = await handleClassify(await signedRequest(body, { created }), deps);
    now += 1;
    const second = await handleClassify(await signedRequest(body, { created }), deps);

    expect(first.status).toBe(200);
    expect(second.status).toBe(401);
    expect(await responseBody(second)).toEqual({ error: 'stale_timestamp' });
    expect(fake.classifySpy).toHaveBeenCalledOnce();
  });

  it('allows separate clients to use the same request ID', async () => {
    const fake = provider();
    const replayGuard = new InMemoryReplayGuard(() => NOW);
    const deps = dependencies({
      activeConfig: async (clientId) => config(clientId),
      decisionProvider: fake.provider,
      replayGuard,
    });
    const body = { requestId: 'shared-request-id', sessionId: 'session-1', signals: [{ id: 'landing', value: 'home' }] };

    const clientA = await handleClassify(await signedRequest(body), deps);
    const clientB = await handleClassify(await signedRequest(body, { keyId: 'key-b', secret: KEY_B.secret }), deps);

    expect(clientA.status).toBe(200);
    expect(clientB.status).toBe(200);
    expect(fake.classifySpy).toHaveBeenCalledTimes(2);
  });

  it('does not claim an ID from an invalid signature', async () => {
    const fake = provider();
    const replayGuard = new InMemoryReplayGuard(() => NOW);
    const deps = dependencies({ decisionProvider: fake.provider, replayGuard });
    const body = { requestId: 'signature-request-id', sessionId: 'session-1', signals: [{ id: 'landing', value: 'home' }] };

    const unsigned = await handleClassify(await signedRequest(body, { secret: 'wrong-secret' }), deps);
    const signed = await handleClassify(await signedRequest(body), deps);

    expect(unsigned.status).toBe(401);
    expect(await responseBody(unsigned)).toEqual({ error: 'bad_signature' });
    expect(signed.status).toBe(200);
    expect(fake.classifySpy).toHaveBeenCalledOnce();
  });

  it('rejects missing or malformed requestId values', async () => {
    const fake = provider();
    const recordSession = vi.fn(async () => undefined);
    const deps = { ...dependencies({ decisionProvider: fake.provider }), recordSession };
    const missing = await handleClassify(await signedRequest({ requestId: undefined }), deps);
    const malformed = await handleClassify(await signedRequest({ requestId: 'invalid request ID' }), deps);

    expect(missing.status).toBe(400);
    expect(await responseBody(missing)).toEqual({ error: 'invalid_request' });
    expect(malformed.status).toBe(400);
    expect(await responseBody(malformed)).toEqual({ error: 'invalid_request' });
    expect(fake.classifySpy).not.toHaveBeenCalled();
    expect(recordSession).not.toHaveBeenCalled();
  });

  it('refuses a second landing claim before calling the provider', async () => {
    const fake = provider();
    const claimLanding = vi.fn(async () => false);
    const recordSession = vi.fn(async () => undefined);
    const response = await handleClassify(await signedRequest(), {
      ...dependencies({ decisionProvider: fake.provider }),
      claimLanding,
      recordSession,
    });

    expect(response.status).toBe(409);
    expect(await responseBody(response)).toEqual({ error: 'landing_already_classified' });
    expect(claimLanding).toHaveBeenCalledWith('client-a', 'session-1');
    expect(fake.classifySpy).not.toHaveBeenCalled();
    expect(recordSession).not.toHaveBeenCalled();
  });
});
