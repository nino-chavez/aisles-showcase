import { describe, expect, it, vi } from 'vitest';
import { createCircuitBreaker } from '../../src/adapter/circuit-breaker.js';
import type { AdapterPointer, PointerHolder, PointerRead } from '../../src/adapter/pointer-holder.js';
import { createRequestHook, createStateMemo, parseSimulatedB2BAccount, type AislesRuntimeOptions, type RequestHookDependencies } from '../../src/adapter/request-hook.js';
import { createSignedStateVerifier, type JsonWebKeySet } from '../../src/adapter/signed-state.js';
import { hashZoneTestDefinition, type StoredPointerTable } from '../../src/pointer/operations.js';
import type { LayoutTable } from '../../src/contracts/layout-table-and-pointer.js';
import { createTableHolder } from '../../src/adapter/table-holder.js';
import { createPointerHolder } from '../../src/adapter/pointer-holder.js';
import { clonedMeasurementEvents } from '../fixtures/measurement-events.js';
import { EventEnvelopeSchema, findForbiddenEventData, type EventEnvelope } from '../../src/contracts/events.js';
import { buildExposureEvent } from '../../src/adapter/events.js';
import { signSyntheticMark } from '../../src/adapter/synthetic-mark.js';
import { assignVisitor, createAssignment } from '../../src/adapter/assignment.js';
import type { TraitBands } from '../../src/contracts/brand-config.js';

const encoder = new TextEncoder();
const now = 1_790_000_000_000;
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
async function token(payload: Record<string, unknown>, privateKey: CryptoKey, header: Record<string, unknown> = { alg: 'ES256', kid: 'key-1' }) {
  const h = b64(encoder.encode(JSON.stringify(header))); const p = b64(encoder.encode(JSON.stringify(payload)));
  return `${h}.${p}.${b64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, encoder.encode(`${h}.${p}`))))}`;
}
async function material() { const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair; const key = { ...await crypto.subtle.exportKey('jwk', pair.publicKey), kid: 'key-1' }; return { privateKey: pair.privateKey, jwks: { keys: [key] } }; }
const payload = (sessionId: string, extra: Record<string, unknown> = {}) => ({ clientId: 'client', sessionId, state: 'deciding', p: 0.9, configVersion: '1', providerVersion: '1', iat: 1, exp: 1_790_001_000, ...extra });
const readyPointer: AdapterPointer = { clientId: 'client', tableVersion: 'table', generation: 1, program: 'on', programRun: null, zones: {}, zoneTests: [], snapshotId: 'snapshot-1' };
const zoneDefinition = { testId: 'zone-test', pageType: 'home', zoneId: 'hero', treatmentByState: { deciding: 'candidate' } };
const zoneDefinitionHash = hashZoneTestDefinition(zoneDefinition);
const traitBands: TraitBands = { recencyBand: { recentThroughDays: 30, agingThroughDays: 90 }, valueTier: { lowToMid: 100, midToHigh: 500 }, nextOrder: { dueSoonWithinDays: 7 }, lapsedAfterDays: 120, topCategoryValues: ['food'] };
const zoneTable: StoredPointerTable = { table: { clientId: 'client', tableVersion: 'table', contentHash: 'table', builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog', provider: { id: 'provider', version: '1' }, approvedCopySet: 'copy' }, review: { by: 'reviewer', at: '2026-09-27' }, rows: {}, productOrder: {}, zoneTests: [zoneDefinition], validation: { structural: { passedAt: '2026-09-27', reportRef: 'structural' }, rendered: { passedAt: '2026-09-27', renderedLayouts: 1, reportRef: 'rendered' } } }, renderedZoneTests: [{ testId: 'zone-test', definitionHash: zoneDefinitionHash, armHashes: { deciding: { candidate: 'candidate', default: 'default' } } }] };

interface HarnessOptions {
  options?: Partial<AislesRuntimeOptions>;
  clock?: RequestHookDependencies['clock'];
  pointer?: PointerHolder;
  pointerRead?: PointerRead;
  pointerRefresh?: () => Promise<void> | null;
  table?: LayoutTable | null;
  tableLoad?: () => Promise<void>;
  tableHolder?: RequestHookDependencies['tableHolder'];
  edgeFetch?: (request: Request, keys: Awaited<ReturnType<typeof material>>) => Promise<Response>;
  fetchJwks?: () => Promise<JsonWebKeySet>;
}

async function harness(overrides: HarnessOptions = {}) {
  const keys = await material();
  const calls: Request[] = [];
  const pointerRead = overrides.pointerRead ?? { ready: true, pointer: readyPointer };
  const options: AislesRuntimeOptions = {
    clientId: 'client', kitEdgeUrl: 'https://edge.invalid', credential: { keyId: 'key', secretRef: 'secret' },
    assignmentSaltRef: 'salt', stateKeys: { jwksUrl: 'jwks', refreshMs: 60_000 }, consent: () => 'granted',
    // Most request-hook tests focus on a different concern and use bare Request fixtures. The production default
    // treats a missing User-Agent as a bot, so this harness explicitly models a host that already identified them
    // as browser requests. Bot-rule tests below unset this override to exercise the adapter default.
    pageTypeOf: () => 'home', deriveSignals: () => [], isBot: () => false, holdoutShare: 0,
    measurement: { horizon: '2026-12-31', conversionWindowDays: 7, refundWindowDays: 30 },
    classifyTimeoutMs: 20, pointerWaitMs: 0,
    breaker: { failures: 2, windowMs: 100, cooldownMs: 100 }, ...overrides.options,
  };
  const deps: RequestHookDependencies = {
    clock: overrides.clock ?? { now: () => now, setTimeout, clearTimeout }, randomBytes: () => new Uint8Array(16).fill(1),
    resolveSigningSecret: async () => 'secret', resolveAssignmentSalt: async () => encoder.encode('salt'),
    fetchJwks: overrides.fetchJwks ?? (async () => keys.jwks),
    edgeFetch: async (request) => { calls.push(request); return overrides.edgeFetch?.(request, keys) ?? new Response(null, { status: 404 }); },
    pointer: overrides.pointer ?? { current: () => pointerRead, refreshIfDue: overrides.pointerRefresh ?? (() => null) },
    tableHolder: overrides.tableHolder ?? {
      tableFor: () => overrides.table === undefined ? zoneTable.table : overrides.table,
      load: () => overrides.tableLoad?.() ?? Promise.resolve(),
    },
  };
  return { hook: createRequestHook(options, deps), calls, keys };
}

const sessionId = 'ABCDEFGHIJKLMNOPQRSTUV';
const visitorCookie = 'aisles_vid=v1.AAECAwQFBgcICQoLDA0ODw.1790000000';
const laterRequest = (state?: string, lookupSessionId?: string) => new Request('https://store.invalid/', {
  headers: {
    cookie: `${visitorCookie}; aisles_sid=${sessionId}${state ? `; aisles_state=${state}` : ''}${lookupSessionId ? `; aisles_lookup=${lookupSessionId}` : ''}`,
  },
});

function expectDecision(decision: Awaited<ReturnType<ReturnType<typeof createRequestHook>['handle']>>, expected: { segment: string; group: 'kit' | 'control' | 'excluded'; state: string | null }) {
  expect(decision).toMatchObject(expected);
}

function fakeClock() {
  let at = now;
  let id = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const clock: RequestHookDependencies['clock'] = {
    now: () => at,
    setTimeout: (callback, delayMs) => { const handle = ++id; timers.set(handle, { at: at + delayMs, callback }); return handle; },
    clearTimeout: (handle) => { timers.delete(handle as number); },
  };
  return { clock, advance(ms: number) { at += ms; for (const [handle, timer] of [...timers]) if (timer.at <= at) { timers.delete(handle); timer.callback(); } } };
}

// Changes the signature's first character to a different one; always writing 'A' left the token valid whenever the
// signature already began with 'A' (1 in 64 runs), which made this test fail intermittently.
function tamperSignature(token: string): string {
  const at = token.lastIndexOf('.') + 1;
  return `${token.slice(0, at)}${token[at] === 'A' ? 'B' : 'A'}${token.slice(at + 1)}`;
}

function unitCookieOf(setCookies: readonly string[]): string {
  return setCookies.find((cookie) => cookie.startsWith('aisles_unit='))!.split(';')[0]!;
}

function tamperUnitPart(cookie: string, part: number): string {
  const [name, value] = cookie.split('=') as [string, string];
  const parts = value.split('.');
  const original = parts[part]!;
  parts[part] = original === 'kit' ? 'control' : original === 'control' ? 'kit' : `${original[0] === 'A' ? 'B' : 'A'}${original.slice(1)}`;
  return `${name}=${parts.join('.')}`;
}

async function v2UnitCookie(unit: 'visitor' | 'location', group: 'kit' | 'control'): Promise<string> {
  const assignment = await createAssignment(encoder.encode('salt'));
  const signature = await assignment.hash(`aisles-unit:v2:AAECAwQFBgcICQoLDA0ODw:none:${unit}:${group}`);
  return `aisles_unit=v2.${unit}.${group}.${signature}`;
}

describe('signed state', () => {
  it('accepts a contract payload without kid and rejects every specified refusal case', async () => {
    const keys = await material(); const verifier = createSignedStateVerifier({ jwksUrl: 'jwks', refreshMs: 60_000, now: () => now, fetchJwks: async () => keys.jwks });
    const valid = await token(payload('session'), keys.privateKey);
    const failures = [await token(payload('session'), keys.privateKey, { alg: 'ES256' }), await token(payload('session'), keys.privateKey, { alg: 'none', kid: 'key-1' }), tamperSignature(valid), await token(payload('session', { clientId: 'other' }), keys.privateKey), await token(payload('other'), keys.privateKey), await token(payload('session', { exp: 1 }), keys.privateKey)];
    expect(await verifier.verify(valid, 'client', 'session')).toMatchObject({ state: 'deciding' });
    for (const invalid of failures) expect(await verifier.verify(invalid, 'client', 'session')).toBeNull();
  });
});

describe('request hook', () => {
  it('parses only complete simulated B2B account headers', () => {
    expect(parseSimulatedB2BAccount('company-location-42;6;-;net')).toEqual({
      signedIn: true,
      hasCompanyLocation: true,
      companyLocationId: 'company-location-42',
      completedOrders: 6,
      paymentTerms: 'net',
    });
    expect(parseSimulatedB2BAccount('company-location-42;6;30;prepaid')).toMatchObject({ daysSinceLastOrder: 30 });

    for (const header of [
      null,
      '',
      ';6;30;net',
      `${'x'.repeat(201)};6;30;net`,
      'company-location-42;-1;30;net',
      'company-location-42;1.5;30;net',
      `company-location-42;${'9'.repeat(400)};30;net`,
      'company-location-42;6;-1;net',
      'company-location-42;6;30;invoice',
      'company-location-42;6;30;net;extra',
    ]) expect(parseSimulatedB2BAccount(header)).toBeNull();
  });

  it('keeps only the most recently used signed states within the memo bound', () => {
    let at = now;
    const memo = createStateMemo('client', () => at, 2);
    memo.remember('first', 'first-token', { exp: Math.floor(at / 1_000) + 60 });
    memo.remember('second', 'second-token', { exp: Math.floor(at / 1_000) + 60 });
    expect(memo.take('first')).toBe('first-token');
    memo.remember('third', 'third-token', { exp: Math.floor(at / 1_000) + 60 });

    expect(memo.take('second')).toBeNull();
    expect(memo.take('first')).toBe('first-token');
    expect(memo.take('third')).toBe('third-token');
    at += 61_000;
    expect(memo.take('first')).toBeNull();
  });

  it('authenticates, bands, hashes, and forwards one CDP batch without raw values', async () => {
    const setup = await harness({
      options: { traitsToken: 'cdp-secret', traitBands },
      edgeFetch: async () => new Response(JSON.stringify({ results: [{ index: 0, ok: true }] })),
    });
    const rawCustomerId = 'customer-42';
    const response = await setup.hook.handleTraits(new Request('https://store.invalid/_aisles/traits', {
      method: 'POST', headers: { authorization: 'Bearer cdp-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ records: [{ customerId: rawCustomerId, orderCount: 2, daysSinceLastOrder: 12, lifetimeValue: 99, topCategory: 'food', daysUntilExpectedOrder: 3 }] }),
    }));

    expect(await response!.json()).toEqual({ results: [{ index: 0, ok: true }] });
    expect(new URL(setup.calls[0]!.url).pathname).toBe('/traits');
    const serialized = await setup.calls[0]!.clone().text();
    expect(serialized).not.toContain(rawCustomerId);
    expect(serialized).not.toContain('99');
    expect(JSON.parse(serialized)).toMatchObject({ traffic: 'shopper', records: [{ customerHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), bands: expect.arrayContaining([{ id: 'customer_status', value: 'returning' }]) }] });
  });

  it('rejects an unauthenticated trait push and isolates malformed records', async () => {
    const setup = await harness({ options: { traitsToken: 'cdp-secret', traitBands } });
    const unauthorized = await setup.hook.handleTraits(new Request('https://store.invalid/_aisles/traits', { method: 'POST' }));
    expect(unauthorized!.status).toBe(401);

    const response = await setup.hook.handleTraits(new Request('https://store.invalid/_aisles/traits', {
      method: 'POST', headers: { authorization: 'Bearer cdp-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ records: [{ customerId: 'ok' }, { customerId: 42 }] }),
    }));
    expect(await response!.json()).toEqual({ results: [{ index: 0, ok: false }, { index: 1, ok: false }] });
    expect(setup.calls).toHaveLength(1);
  });

  it('uses the simulated customer header only for verified simulated page traffic', async () => {
    const mark = await signSyntheticMark({ clientId: 'client', keyId: 'simulated', secret: 'simulated-secret', now });
    const edgeResponse = async (request: Request, keys: Awaited<ReturnType<typeof material>>) => new Response(JSON.stringify({ signedState: await token(payload('simulated-session', { traffic: (await request.clone().json() as { traffic: string }).traffic }), keys.privateKey) }));
    const simulated = await harness({ options: { simulated: { keys: { simulated: 'simulated-secret' } }, holdoutShare: 1 }, edgeFetch: edgeResponse });
    const unmarked = await harness({ options: { simulated: { keys: { simulated: 'simulated-secret' } }, holdoutShare: 1 }, edgeFetch: edgeResponse });
    const syntheticMark = await signSyntheticMark({ clientId: 'client', keyId: 'synthetic', secret: 'synthetic-secret', now });
    const synthetic = await harness({ options: { synthetic: { keys: { synthetic: 'synthetic-secret' } }, holdoutShare: 1 }, edgeFetch: edgeResponse });

    const signedIn = await simulated.hook.handle(new Request('https://store.invalid/', { headers: { 'X-Aisles-Synthetic': mark, 'X-Aisles-Simulated-Customer': 'simulated-customer' } }));
    await Promise.all(signedIn.background);
    const unmarkedDecision = await unmarked.hook.handle(new Request('https://store.invalid/', { headers: { 'X-Aisles-Simulated-Customer': 'simulated-customer' } }));
    await Promise.all(unmarkedDecision.background);
    const markedSynthetic = await synthetic.hook.handle(new Request('https://store.invalid/', { headers: { 'X-Aisles-Synthetic': syntheticMark, 'X-Aisles-Simulated-Customer': 'simulated-customer' } }));
    await Promise.all(markedSynthetic.background);
    expect(await simulated.calls[0]!.clone().json()).toMatchObject({ traffic: 'simulated', customerHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect(await unmarked.calls[0]!.clone().json()).toMatchObject({ traffic: 'shopper', customerHash: null });
    expect(await synthetic.calls[0]!.clone().json()).toMatchObject({ traffic: 'synthetic', customerHash: null });
  });

  it('honours a simulated B2B account only for verified simulated traffic', async () => {
    const mark = await signSyntheticMark({ clientId: 'client', keyId: 'simulated', secret: 'simulated-secret', now });
    const syntheticMark = await signSyntheticMark({ clientId: 'client', keyId: 'synthetic', secret: 'synthetic-secret', now });
    const account = 'company-location-42;6;30;net';
    const headers = { 'X-Aisles-Synthetic': mark, 'X-Aisles-Simulated-Account': account };
    const simulated = await harness({
      options: { simulated: { keys: { simulated: 'simulated-secret' } }, holdoutShare: 0 },
      edgeFetch: async () => new Response(JSON.stringify({ accepted: 1 }), { status: 202 }),
    });

    const decision = await simulated.hook.handle(new Request('https://store.invalid/', { headers }));
    const cart = await simulated.hook.cartEvent(new Request('https://store.invalid/', {
      headers: { ...headers, cookie: `${visitorCookie}; aisles_sid=${sessionId}` },
    }), 'simulated-b2b-cart');
    await cart!.background;
    const cartBody = await simulated.calls.at(-1)!.clone().json() as { events: EventEnvelope[] };

    expect(decision).toMatchObject({ assignmentUnit: 'location', unitHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect(cartBody.events[0]).toMatchObject({
      kind: 'cart_link',
      event: { assignmentUnit: 'location', unitHash: decision.unitHash },
    });

    for (const [name, options, requestHeaders] of [
      ['unmarked', { simulated: { keys: { simulated: 'simulated-secret' } } }, { 'X-Aisles-Simulated-Account': account }],
      ['shopper', { simulated: { keys: { simulated: 'simulated-secret' } } }, { ...headers, 'X-Aisles-Synthetic': 'forged' }],
      ['synthetic', { synthetic: { keys: { synthetic: 'synthetic-secret' } } }, { 'X-Aisles-Synthetic': syntheticMark, 'X-Aisles-Simulated-Account': account }],
      ['malformed', { simulated: { keys: { simulated: 'simulated-secret' } } }, { ...headers, 'X-Aisles-Simulated-Account': 'company-location-42;not-a-count;30;net' }],
    ] as const) {
      const setup = await harness({ options: { ...options, holdoutShare: 0 } });
      const ignored = await setup.hook.handle(new Request('https://store.invalid/', { headers: requestHeaders }));
      expect(ignored.assignmentUnit, name).toBe('visitor');
      expect(ignored.unitHash, name).toBeUndefined();
    }
  });

  it('prefers the host B2B context over a simulated account header', async () => {
    const mark = await signSyntheticMark({ clientId: 'client', keyId: 'simulated', secret: 'simulated-secret', now });
    const setup = await harness({
      options: {
        simulated: { keys: { simulated: 'simulated-secret' } },
        holdoutShare: 0,
        b2bContext: () => ({ companyLocationId: 'host-company-location', signedIn: true, hasCompanyLocation: true, completedOrders: 1, paymentTerms: 'prepaid' }),
      },
    });

    const decision = await setup.hook.handle(new Request('https://store.invalid/', {
      headers: { 'X-Aisles-Synthetic': mark, 'X-Aisles-Simulated-Account': 'header-company-location;6;30;net' },
    }));
    const hostAssignment = await createAssignment(encoder.encode('salt'));

    expect(decision).toMatchObject({
      assignmentUnit: 'location',
      unitHash: await hostAssignment.hash('host-company-location'),
    });
  });

  it('marks a verified release request without changing its assigned or rendered decision', async () => {
    const generatedSessionId = b64(new Uint8Array(16).fill(1));
    const header = await signSyntheticMark({ clientId: 'client', keyId: 'release', secret: 'release-secret', now });
    const response = async (request: Request, keys: Awaited<ReturnType<typeof material>>) => {
      const body = await request.clone().json() as { traffic: 'shopper' | 'synthetic' | 'simulated' };
      return new Response(JSON.stringify({ signedState: await token(payload(generatedSessionId, { traffic: body.traffic }), keys.privateKey) }));
    };
    const marked = await harness({ options: { synthetic: { keys: { release: 'release-secret' } } }, edgeFetch: response });
    const shopper = await harness({ options: { synthetic: { keys: { release: 'release-secret' } } }, edgeFetch: response });

    const markedDecision = await marked.hook.handle(new Request('https://store.invalid/', { headers: { 'X-Aisles-Synthetic': header } }));
    const shopperDecision = await shopper.hook.handle(new Request('https://store.invalid/'));
    const exposure = await buildExposureEvent({ clientId: 'client', requestId: 'request', decision: markedDecision, url: new URL('https://store.invalid/'), responseMs: 1, outcome: 'ok', contentHash: null, at: new Date(now).toISOString(), expiresAt: marked.hook.expiresAt(new Date(now)) });

    expect(markedDecision).toMatchObject({ traffic: 'synthetic' });
    expect(exposure).toMatchObject({ event: { traffic: 'synthetic' } });
    expect(await marked.calls[0]!.clone().json()).toMatchObject({ traffic: 'synthetic' });
    expect(markedDecision).toMatchObject({ group: shopperDecision.group, state: shopperDecision.state, segment: shopperDecision.segment, arms: shopperDecision.arms });
  });

  it('ignores an unverified synthetic header', async () => {
    const setup = await harness({ options: { synthetic: { keys: { release: 'release-secret' } } }, edgeFetch: async (_request, keys) => new Response(JSON.stringify({ signedState: await token(payload(b64(new Uint8Array(16).fill(1))), keys.privateKey) })) });
    const decision = await setup.hook.handle(new Request('https://store.invalid/', { headers: { 'X-Aisles-Synthetic': 'release.1790000000.bad' } }));

    expect(decision.traffic).toBe('shopper');
    expect(await setup.calls[0]!.clone().json()).toMatchObject({ traffic: 'shopper' });
  });

  it('marks a simulated-signed request simulated and a synthetic-signed request synthetic', async () => {
    const simulatedHeader = await signSyntheticMark({ clientId: 'client', keyId: 'simulated', secret: 'simulated-secret', now });
    const syntheticHeader = await signSyntheticMark({ clientId: 'client', keyId: 'synthetic', secret: 'synthetic-secret', now });
    const response = async (request: Request, keys: Awaited<ReturnType<typeof material>>) => {
      const body = await request.clone().json() as { traffic: 'shopper' | 'synthetic' | 'simulated' };
      const generatedSessionId = b64(new Uint8Array(16).fill(1));
      return new Response(JSON.stringify({ signedState: await token(payload(generatedSessionId, { traffic: body.traffic }), keys.privateKey) }));
    };
    const setup = await harness({
      options: { simulated: { keys: { simulated: 'simulated-secret' } }, synthetic: { keys: { synthetic: 'synthetic-secret' } } },
      edgeFetch: response,
    });

    expect((await setup.hook.handle(new Request('https://store.invalid/', { headers: { 'X-Aisles-Synthetic': simulatedHeader } }))).traffic).toBe('simulated');
    expect((await setup.hook.handle(new Request('https://store.invalid/', { headers: { 'X-Aisles-Synthetic': syntheticHeader } }))).traffic).toBe('synthetic');
  });

  it('retains a verified mark when the pointer is unavailable on the first request', async () => {
    const header = await signSyntheticMark({ clientId: 'client', keyId: 'release', secret: 'release-secret', now });
    const setup = await harness({
      options: { synthetic: { keys: { release: 'release-secret' } } },
      pointerRead: { ready: false, pointer: readyPointer, reason: 'cold_start' },
    });

    expect((await setup.hook.handle(new Request('https://store.invalid/', { headers: { 'X-Aisles-Synthetic': header } }))).traffic).toBe('synthetic');
  });

  it('keeps a synthetic mark from the signed session state on later requests and cart links', async () => {
    const setup = await harness();
    const syntheticState = await token(payload(sessionId, { traffic: 'synthetic' }), setup.keys.privateKey);
    const decision = await setup.hook.handle(laterRequest(syntheticState));
    const cart = await setup.hook.cartEvent(laterRequest(syntheticState), 'cart');

    expect(decision.traffic).toBe('synthetic');
    await cart!.background;
    expect(await setup.calls[0]!.clone().json()).toMatchObject({ events: [{ event: { traffic: 'synthetic' } }] });
  });

  it('excludes a visitor who denied consent without cookies or edge calls', async () => {
    const { hook, calls } = await harness({ options: { consent: () => 'denied' } });
    const decision = await hook.handle(new Request('https://store.invalid/'));
    expectDecision(decision, { segment: 'default', group: 'excluded', state: null });
    expect(decision.setCookies).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['Googlebot', 'Mozilla/5.0 (compatible; Googlebot/2.1; +https://www.google.com/bot.html)'],
    ['curl', 'curl/8.7.1'],
    ['empty user agent', ''],
    ['missing user agent', undefined],
  ])('excludes %s without cookies, edge calls, or queued events', async (_name, userAgent) => {
    const { hook, calls } = await harness({ options: { isBot: undefined } });
    const headers: Record<string, string> = userAgent === undefined ? {} : { 'user-agent': userAgent };

    const decision = await hook.handle(new Request('https://store.invalid/', { headers }));

    expectDecision(decision, { segment: 'default', group: 'excluded', state: null });
    expect(decision.setCookies).toEqual([]);
    expect(decision.background).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('assigns a desktop browser request after the bot check', async () => {
    const { hook } = await harness({ options: { isBot: undefined } });

    const decision = await hook.handle(new Request('https://store.invalid/', {
      headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.6 Safari/605.1.15' },
    }));

    expect(decision).toMatchObject({ group: 'kit', traffic: 'shopper' });
  });

  it.each([
    ['synthetic', 'synthetic', 'synthetic-secret', 'synthetic'],
    ['simulated', 'simulated', 'simulated-secret', 'simulated'],
  ] as const)('assigns undici with a valid %s mark instead of excluding it as a bot', async (_name, keyId, secret, traffic) => {
    const header = await signSyntheticMark({ clientId: 'client', keyId, secret, now });
    const setup = await harness({
      options: {
        isBot: () => true,
        synthetic: { keys: { synthetic: 'synthetic-secret' } },
        simulated: { keys: { simulated: 'simulated-secret' } },
      },
    });

    const decision = await setup.hook.handle(new Request('https://store.invalid/', {
      headers: { 'user-agent': 'undici', 'X-Aisles-Synthetic': header },
    }));

    expect(decision).toMatchObject({ group: 'kit', traffic });
    expect(setup.calls).not.toHaveLength(0);
  });

  it.each(['forged', 'expired'] as const)('excludes undici with a %s synthetic mark', async (kind) => {
    const header = kind === 'forged'
      ? 'synthetic.1790000000.bad'
      : await signSyntheticMark({ clientId: 'client', keyId: 'synthetic', secret: 'synthetic-secret', now: now - 301_000 });
    const { hook, calls } = await harness({ options: { isBot: undefined, synthetic: { keys: { synthetic: 'synthetic-secret' } } } });

    const decision = await hook.handle(new Request('https://store.invalid/', {
      headers: { 'user-agent': 'undici', 'X-Aisles-Synthetic': header },
    }));

    expectDecision(decision, { segment: 'default', group: 'excluded', state: null });
    expect(decision.setCookies).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('allows hosts to override the bot detector', async () => {
    const crawler = await harness({ options: { isBot: () => false } });
    const browser = await harness({ options: { isBot: () => true } });

    expect((await crawler.hook.handle(new Request('https://store.invalid/', { headers: { 'user-agent': 'Googlebot/2.1' } }))).group).toBe('kit');
    const excluded = await browser.hook.handle(new Request('https://store.invalid/', { headers: { 'user-agent': 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36' } }));
    expect(excluded).toMatchObject({ group: 'excluded', setCookies: [], background: [] });
    expect(browser.calls).toHaveLength(0);
  });

  it('defaults a control visitor first view and classifies once in the background', async () => {
    const { hook, calls } = await harness({ options: { holdoutShare: 1 } });
    const decision = await hook.handle(new Request('https://store.invalid/'));
    expectDecision(decision, { segment: 'default', group: 'control', state: null });
    expect(decision.pageType).toBe('home');
    expect(decision.background).toHaveLength(1);
    await Promise.all(decision.background);
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/classify']);
    expect(await calls[0]!.clone().json()).toMatchObject({ customerHash: null });
  });

  it('sends the keyed visitor and optional customer hashes, group, and pointer version without raw IDs', async () => {
    const rawCustomerId = 'platform-customer-42';
    const { hook, calls } = await harness({
      options: { customerId: () => rawCustomerId, holdoutShare: 1 },
    });

    const decision = await hook.handle(new Request('https://store.invalid/'));
    await Promise.all(decision.background);

    const serialized = await calls[0]!.clone().text();
    const body = JSON.parse(serialized) as Record<string, unknown>;
    expect(body).toMatchObject({
      visitorHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      customerHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      group: 'control',
      tableVersion: 'table',
    });
    expect(body.visitorHash).not.toBe('AQEBAQEBAQEBAQEBAQEBAQ');
    expect(body.customerHash).not.toBe(rawCustomerId);
    expect(serialized).not.toContain(rawCustomerId);
    expect(serialized).not.toContain('visitorId');
  });

  it('assigns an anonymous visitor by browser and signs the retained unit cookie', async () => {
    const { hook } = await harness({ options: { holdoutShare: 1 } });

    const decision = await hook.handle(new Request('https://store.invalid/', { headers: { cookie: visitorCookie } }));

    expect(decision).toMatchObject({ group: 'control', assignmentUnit: 'visitor' });
    expect(decision.cacheControl).toBeUndefined();
    expect(decision.unitHash).toBeUndefined();
    expect(decision.setCookies).toEqual(expect.arrayContaining([
      expect.stringMatching(/^aisles_unit=v3\.visitor\.control\.[A-Za-z0-9_-]{43}; Max-Age=34560000; Path=\/; HttpOnly; Secure; SameSite=Lax$/),
    ]));
  });

  it('refuses a remembered group copied from another visitor or kept from an earlier run', async () => {
    // Visitor A is remembered in the kit group (holdout share 0).
    const a = await harness({ options: { holdoutShare: 0 } });
    const aDecision = await a.hook.handle(new Request('https://store.invalid/', { headers: { cookie: visitorCookie } }));
    expect(aDecision.group).toBe('kit');
    const aUnit = unitCookieOf(aDecision.setCookies);

    // Visitor B presents A's cookie where every visitor should be held out: it is refused and B is assigned afresh.
    const otherVisitor = 'aisles_vid=v1.EBESExQVFhcYGRobHB0eHw.1790000000';
    const b = await harness({ options: { holdoutShare: 1 } });
    const bDecision = await b.hook.handle(new Request('https://store.invalid/', { headers: { cookie: `${otherVisitor}; ${aUnit}` } }));
    expect(bDecision.group).toBe('control');
    expect(bDecision.setCookies.some((cookie) => cookie.startsWith('aisles_unit='))).toBe(true);

    // A's own cookie from before a new run is refused too, so the new run's share applies.
    const later = await harness({ options: { holdoutShare: 1 }, pointerRead: { ready: true, pointer: { ...readyPointer, programRun: { runId: 'run-2', holdoutShare: 1 } } } });
    const laterDecision = await later.hook.handle(new Request('https://store.invalid/', { headers: { cookie: `${visitorCookie}; ${aUnit}` } }));
    expect(laterDecision.group).toBe('control');
  });

  it('assigns first-view B2B buyers by company location without sending its raw ID to the edge', async () => {
    const rawLocationId = 'gid://company-location/42';
    const b2bContext = () => ({
      companyLocationId: rawLocationId,
      signedIn: true,
      hasCompanyLocation: true,
      completedOrders: 6,
      hasContractPricing: true,
      paymentTerms: 'net' as const,
      daysSinceLastOrder: 30,
      usualIntervalDays: 30,
    });
    const firstBrowser = await harness({ options: { b2bContext, holdoutShare: 0 } });
    const secondBrowser = await harness({ options: { b2bContext, holdoutShare: 0 } });

    const [first, second] = await Promise.all([
      firstBrowser.hook.handle(new Request('https://store.invalid/')),
      secondBrowser.hook.handle(new Request('https://store.invalid/')),
    ]);

    expect(first).toMatchObject({ assignmentUnit: 'location', cacheControl: 'private, no-store', cacheSegment: null });
    expect(first.unitHash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.group).toBe(first.group);
    expect(second.unitHash).toBe(first.unitHash);
    expect(first.setCookies).toEqual(expect.arrayContaining([
      expect.stringMatching(/^aisles_unit=v3\.location\.(kit|control)\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}; .*HttpOnly/),
    ]));

    for (const call of [...firstBrowser.calls, ...secondBrowser.calls]) {
      const serialized = await call.clone().text();
      expect(serialized).not.toContain(rawLocationId);
      expect(JSON.parse(serialized)).toMatchObject({
        signals: expect.arrayContaining([
          { id: 'account_state', value: 'buyer' },
          { id: 'order_history_band', value: '6-20' },
          { id: 'contract_pricing', value: 'yes' },
          { id: 'payment_terms', value: 'net' },
          { id: 'reorder_due', value: 'due_soon' },
        ]),
        assignmentUnit: 'location',
        unitHash: first.unitHash,
      });
      expect((JSON.parse(serialized) as { signals: unknown[] }).signals).not.toContainEqual(
        expect.objectContaining({ value: first.unitHash }),
      );
    }

    const exposure = await buildExposureEvent({
      clientId: 'client', requestId: 'b2b-exposure', decision: first, url: new URL('https://store.invalid/'), responseMs: 1,
      outcome: 'ok', contentHash: null, at: new Date(now).toISOString(), expiresAt: firstBrowser.hook.expiresAt(new Date(now)),
    });
    expect(exposure).toMatchObject({ event: { visitorHash: first.visitorHash, assignmentUnit: 'location', unitHash: first.unitHash } });
    expect(EventEnvelopeSchema.safeParse(exposure).success).toBe(true);
    expect(JSON.stringify(exposure)).not.toContain(rawLocationId);
  });

  it('keeps a browser assignment inside a running session when the visitor signs into a company location', async () => {
    const b2bContext = (request: Request) => request.headers.get('x-b2b') === 'yes'
      ? { companyLocationId: 'location-after-browser-assignment', signedIn: true, hasCompanyLocation: true }
      : null;
    const setup = await harness({ options: { b2bContext, holdoutShare: 1 } });
    const anonymous = await setup.hook.handle(new Request('https://store.invalid/', { headers: { cookie: visitorCookie } }));
    const unit = anonymous.setCookies.find((cookie) => cookie.startsWith('aisles_unit='))!.split(';')[0]!;
    const signedIn = await setup.hook.handle(new Request('https://store.invalid/', {
      headers: { cookie: `${visitorCookie}; aisles_sid=${sessionId}; ${unit}`, 'x-b2b': 'yes' },
    }));

    expect(signedIn).toMatchObject({ group: anonymous.group, assignmentUnit: 'visitor', cacheControl: 'private, no-store', cacheSegment: null });
    expect(signedIn.unitHash).toBeUndefined();
  });

  it('assigns a signed-in buyer by company location at the next new session, even with a stored browser unit', async () => {
    const b2bContext = (request: Request) => request.headers.get('x-b2b') === 'yes'
      ? { companyLocationId: 'location-after-browser-assignment', signedIn: true, hasCompanyLocation: true }
      : null;
    const setup = await harness({ options: { b2bContext, holdoutShare: 0 } });
    const anonymous = await setup.hook.handle(new Request('https://store.invalid/', { headers: { cookie: visitorCookie } }));
    const unit = unitCookieOf(anonymous.setCookies);
    const nextSession = await setup.hook.handle(new Request('https://store.invalid/', {
      headers: { cookie: `${visitorCookie}; ${unit}`, 'x-b2b': 'yes' },
    }));

    expect(anonymous).toMatchObject({ assignmentUnit: 'visitor' });
    expect(nextSession).toMatchObject({ assignmentUnit: 'location', unitHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect(unitCookieOf(nextSession.setCookies)).toMatch(/^aisles_unit=v3\.location\./);
  });

  it('keeps a location assignment and measurement hash after the buyer returns signed out', async () => {
    const b2bContext = (request: Request) => request.headers.get('x-b2b') === 'location'
      ? { companyLocationId: 'company-location-first', signedIn: true, hasCompanyLocation: true }
      : null;
    const setup = await harness({ options: { b2bContext, holdoutShare: 0 } });
    const first = await setup.hook.handle(new Request('https://store.invalid/', { headers: { cookie: visitorCookie, 'x-b2b': 'location' } }));
    const returned = await setup.hook.handle(new Request('https://store.invalid/', { headers: { cookie: `${visitorCookie}; ${unitCookieOf(first.setCookies)}` } }));
    const exposure = await buildExposureEvent({
      clientId: 'client', requestId: 'signed-out-location-return', decision: returned, url: new URL('https://store.invalid/'), responseMs: 1,
      outcome: 'ok', contentHash: null, at: new Date(now).toISOString(), expiresAt: setup.hook.expiresAt(new Date(now)),
    });

    expect(returned).toMatchObject({ group: first.group, assignmentUnit: 'location', unitHash: first.unitHash });
    expect(EventEnvelopeSchema.safeParse(exposure).success).toBe(true);
  });

  it('keeps the first location group and hash when the buyer later signs into another location', async () => {
    const b2bContext = (request: Request) => ({
      companyLocationId: request.headers.get('x-location') === 'second' ? 'company-location-second' : 'company-location-first',
      signedIn: true,
      hasCompanyLocation: true,
    });
    const setup = await harness({ options: { b2bContext, holdoutShare: 0 } });
    const first = await setup.hook.handle(new Request('https://store.invalid/', { headers: { cookie: visitorCookie } }));
    const second = await setup.hook.handle(new Request('https://store.invalid/', { headers: { cookie: `${visitorCookie}; ${unitCookieOf(first.setCookies)}`, 'x-location': 'second' } }));

    expect(second).toMatchObject({ group: first.group, assignmentUnit: 'location', unitHash: first.unitHash });
  });

  it.each([
    ['signed out', { signedIn: false, hasCompanyLocation: true }],
    ['without a company location', { signedIn: true, hasCompanyLocation: false }],
  ])('uses the visitor unit for a %s B2B context even when it includes a location ID', async (_case, state) => {
    const setup = await harness({ options: { b2bContext: () => ({ companyLocationId: 'not-an-assignment-location', ...state }), holdoutShare: 0 } });
    const decision = await setup.hook.handle(new Request('https://store.invalid/', { headers: { cookie: visitorCookie } }));

    expect(decision).toMatchObject({ assignmentUnit: 'visitor' });
    expect(decision.unitHash).toBeUndefined();
    expect(unitCookieOf(decision.setCookies)).toMatch(/^aisles_unit=v3\.visitor\./);
  });

  it('honours v2 visitor and location cookies while migrating their retained units to v3', async () => {
    const visitorSetup = await harness({ options: { holdoutShare: 0 } });
    const visitor = await visitorSetup.hook.handle(new Request('https://store.invalid/', { headers: { cookie: `${visitorCookie}; ${await v2UnitCookie('visitor', 'control')}` } }));
    expect(visitor).toMatchObject({ group: 'control', assignmentUnit: 'visitor' });
    expect(unitCookieOf(visitor.setCookies)).toMatch(/^aisles_unit=v3\.visitor\.control\./);

    const b2bContext = (request: Request) => request.headers.get('x-b2b') === 'location'
      ? { companyLocationId: 'legacy-company-location', signedIn: true, hasCompanyLocation: true }
      : null;
    const locationSetup = await harness({ options: { b2bContext, holdoutShare: 0 } });
    const signedIn = await locationSetup.hook.handle(new Request('https://store.invalid/', { headers: { cookie: `${visitorCookie}; ${await v2UnitCookie('location', 'control')}`, 'x-b2b': 'location' } }));
    expect(signedIn).toMatchObject({ group: 'control', assignmentUnit: 'location', unitHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect(unitCookieOf(signedIn.setCookies)).toMatch(/^aisles_unit=v3\.location\.control\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);

    const signedOut = await locationSetup.hook.handle(new Request('https://store.invalid/', { headers: { cookie: `${visitorCookie}; ${await v2UnitCookie('location', 'control')}` } }));
    expect(signedOut).toMatchObject({ group: 'control', assignmentUnit: 'visitor' });
    expect(signedOut.unitHash).toBeUndefined();
    expect(unitCookieOf(signedOut.setCookies)).toMatch(/^aisles_unit=v3\.visitor\.control\./);
  });

  it('rejects v3 location cookies with a tampered group or location hash', async () => {
    const b2bContext = () => ({ companyLocationId: 'tamper-target-location', signedIn: true, hasCompanyLocation: true });
    const setup = await harness({ options: { b2bContext, holdoutShare: 0 } });
    const first = await setup.hook.handle(new Request('https://store.invalid/', { headers: { cookie: visitorCookie } }));
    const unit = unitCookieOf(first.setCookies);

    for (const tampered of [tamperUnitPart(unit, 2), tamperUnitPart(unit, 3)]) {
      const reassigned = await setup.hook.handle(new Request('https://store.invalid/', { headers: { cookie: `${visitorCookie}; ${tampered}` } }));
      expect(reassigned).toMatchObject({ group: first.group, assignmentUnit: 'location', unitHash: first.unitHash });
      expect(reassigned.setCookies).toContainEqual(expect.stringMatching(/^aisles_unit=v3\.location\./));
    }
  });

  it.each([
    ['kit', 0],
    ['control', 1],
  ] as const)('adds the assigned %s visitor to exposures for first, later, program-off, and breaker-open views', async (group, holdoutShare) => {
    const firstView = () => new Request('https://store.invalid/', { headers: { cookie: visitorCookie } });
    const setup = await harness({ options: { holdoutShare } });
    const first = await setup.hook.handle(firstView());
    await Promise.all(first.background);
    const later = await setup.hook.handle(laterRequest());
    const off = await (await harness({
      options: { holdoutShare },
      pointerRead: { ready: false, reason: 'program_off' },
    })).hook.handle(firstView());
    const breaker = await harness({
      options: { holdoutShare, breaker: { failures: 1, windowMs: 100, cooldownMs: 100 } },
      edgeFetch: async () => new Response(null, { status: 500 }),
    });
    const failed = await breaker.hook.handle(firstView());
    await Promise.all(failed.background);
    const breakerOpen = await breaker.hook.handle(firstView());

    for (const [view, decision] of [['first', first], ['later', later], ['program-off', off], ['breaker-open', breakerOpen]] as const) {
      const exposure = await buildExposureEvent({
        clientId: 'client', requestId: `${view}-request`, decision, url: new URL('https://store.invalid/'),
        responseMs: 1, outcome: 'ok', contentHash: null, at: new Date(now).toISOString(), expiresAt: setup.hook.expiresAt(new Date(now)),
      });
      expect(exposure).toMatchObject({
        kind: 'exposure',
        event: { visitorHash: decision.visitorHash, group },
      });
      expect(decision.visitorHash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
  });

  it('signs one event batch for the edge events route', async () => {
    const { hook, calls } = await harness({
      edgeFetch: async () => new Response(JSON.stringify({ accepted: 2 }), { status: 202 }),
    });
    const events = clonedMeasurementEvents().slice(1, 3);

    await hook.sendEvents(events);

    expect(calls).toHaveLength(1);
    expect(new URL(calls[0]!.url).pathname).toBe('/events');
    expect(calls[0]!.headers.get('signature')).toContain('aisles=');
    expect(await calls[0]!.clone().json()).toEqual({ events });
  });

  it('logs the edge reason code and drops a failed event batch', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { hook } = await harness({
      edgeFetch: async () => new Response(JSON.stringify({ error: 'forbidden_event_data' }), { status: 400 }),
    });

    await expect(hook.sendEvents([clonedMeasurementEvents()[1]!])).resolves.toBeUndefined();

    expect(logged).toHaveBeenCalledWith(JSON.stringify({
      message: 'aisles event send failed',
      reasonCode: 'forbidden_event_data',
    }));
    logged.mockRestore();
  });

  it.each([
    ['kit', 0],
    ['control', 1],
  ] as const)('mints a cart join token and sends a private %s-arm CartLink', async (group, holdoutShare) => {
    const { hook, calls } = await harness({
      options: { holdoutShare },
      edgeFetch: async () => new Response(JSON.stringify({ accepted: 1 }), { status: 202 }),
    });

    const result = await hook.cartEvent(laterRequest(), 'bare-cart-token');

    expect(result).toMatchObject({
      joinToken: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
      writeTo: { carrier: 'cart_attribute', key: '__aisles_join' },
      background: expect.any(Promise),
    });
    await result!.background;
    const body = await calls[0]!.clone().json() as { events: EventEnvelope[] };
    expect(body.events).toHaveLength(1);
    expect(body.events[0]).toMatchObject({
      kind: 'cart_link',
      event: {
        joinToken: result!.joinToken,
        cartKey: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        visitorHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        assignmentUnit: 'visitor',
        group,
        at: new Date(now).toISOString(),
        deleteAfter: new Date(now + 7 * 24 * 60 * 60 * 1_000).toISOString(),
        expiresAt: hook.expiresAt(new Date(now)),
      },
    });
    expect(body.events[0]!.event).not.toHaveProperty('unitHash');
    expect(EventEnvelopeSchema.safeParse(body.events[0]).success).toBe(true);
    expect(findForbiddenEventData(body.events[0])).toBeNull();
    const serialized = JSON.stringify(body.events[0]);
    expect(serialized).not.toContain('AAECAwQFBgcICQoLDA0ODw');
    expect(serialized).not.toContain('bare-cart-token');
  });

  it('carries the keyed location unit on a B2B CartLink', async () => {
    const b2bContext = () => ({ companyLocationId: 'company-location', signedIn: true, hasCompanyLocation: true });
    const { hook, calls } = await harness({
      options: { b2bContext, holdoutShare: 0 },
      edgeFetch: async () => new Response(JSON.stringify({ accepted: 1 }), { status: 202 }),
    });

    const result = await hook.cartEvent(laterRequest(), 'b2b-cart-token');
    await result!.background;
    const body = await calls[0]!.clone().json() as { events: EventEnvelope[] };

    expect(body.events[0]).toMatchObject({
      kind: 'cart_link',
      event: { assignmentUnit: 'location', unitHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) },
    });
    expect(EventEnvelopeSchema.safeParse(body.events[0]).success).toBe(true);
    expect(JSON.stringify(body.events[0])).not.toContain('company-location');
  });

  it('sends no CartLink without a valid visitor, for an excluded visitor, or without configuration', async () => {
    const missing = await harness();
    expect(await missing.hook.cartEvent(new Request('https://store.invalid/'), 'bare-cart-token')).toBeNull();
    expect(missing.calls).toHaveLength(0);

    const excluded = await harness({ options: { consent: () => 'denied' } });
    expect(await excluded.hook.cartEvent(laterRequest(), 'bare-cart-token')).toBeNull();
    expect(excluded.calls).toHaveLength(0);

    const unconfigured = await harness({ options: { clientId: '' } });
    expect(await unconfigured.hook.cartEvent(laterRequest(), 'bare-cart-token')).toBeNull();
    expect(unconfigured.calls).toHaveLength(0);
  });

  it('sends one bounded page fact for a consented page without its search text or query', async () => {
    const setup = await harness({
      options: {
        describePage: () => ({
          productKey: 'linen-shirt', categoryKey: null, searched: true, filtered: false, sorted: true, checkoutStarted: false,
        }),
      },
      edgeFetch: async () => new Response(null, { status: 202 }),
    });
    const signedState = await token(payload(sessionId), setup.keys.privateKey);
    const request = new Request('https://store.invalid/search?q=private+search&sort=price', {
      headers: { cookie: `${visitorCookie}; aisles_sid=${sessionId}; aisles_state=${signedState}` },
    });
    const decision = await setup.hook.handle(request);

    await setup.hook.sessionPageFact(request, decision);

    expect(setup.calls.map(({ url }) => new URL(url).pathname)).toEqual(['/session-event']);
    const serialized = await setup.calls[0]!.clone().text();
    expect(JSON.parse(serialized)).toMatchObject({
      sessionId,
      visitorHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      group: 'kit', traffic: 'shopper', tableVersion: 'table',
      fact: {
        pageType: 'home', productKey: 'linen-shirt', categoryKey: null,
        searched: true, filtered: false, sorted: true, cartAction: 'none', checkoutStarted: false,
        at: new Date(now).toISOString(),
      },
    });
    expect(serialized).not.toContain('private+search');
    expect(serialized).not.toContain('q=');
  });

  it('does not send page facts for a prefetch or denied consent', async () => {
    const described = () => ({ productKey: null, categoryKey: null, searched: false, filtered: false, sorted: false, checkoutStarted: false });
    const prefetch = await harness({ options: { describePage: described } });
    const prefetchRequest = new Request('https://store.invalid/', { headers: { cookie: `${visitorCookie}; aisles_sid=${sessionId}`, 'sec-purpose': 'prefetch' } });
    await prefetch.hook.sessionPageFact(prefetchRequest, await prefetch.hook.handle(prefetchRequest));
    expect(prefetch.calls).toHaveLength(0);

    const denied = await harness({ options: { consent: () => 'denied', describePage: described } });
    const deniedRequest = new Request('https://store.invalid/');
    await denied.hook.sessionPageFact(deniedRequest, await denied.hook.handle(deniedRequest));
    expect(denied.calls).toHaveLength(0);
  });

  it('does not send session facts or cart links for a bot request', async () => {
    const setup = await harness({
      options: {
        isBot: undefined,
        describePage: () => ({ productKey: null, categoryKey: null, searched: false, filtered: false, sorted: false, checkoutStarted: false }),
      },
    });
    const request = new Request('https://store.invalid/', {
      headers: { 'user-agent': 'Googlebot/2.1', cookie: `${visitorCookie}; aisles_sid=${sessionId}` },
    });

    await setup.hook.sessionCartAction(request, 'add');
    expect(await setup.hook.cartEvent(request, 'cart-key')).toBeNull();

    expect(setup.calls).toHaveLength(0);
  });

  it('sends the current-page fact when the bag removes an item', async () => {
    const setup = await harness({
      options: { describePage: () => ({ productKey: null, categoryKey: 'summer', searched: false, filtered: true, sorted: false, checkoutStarted: false }) },
      edgeFetch: async () => new Response(null, { status: 202 }),
    });
    const request = new Request('https://store.invalid/collections/summer', { headers: { cookie: `${visitorCookie}; aisles_sid=${sessionId}` } });

    await setup.hook.sessionCartAction(request, 'remove');

    expect(setup.calls.map(({ url }) => new URL(url).pathname)).toEqual(['/session-event']);
    expect(await setup.calls[0]!.clone().json()).toMatchObject({
      sessionId, group: 'kit', tableVersion: 'table',
      fact: { pageType: 'home', categoryKey: 'summer', cartAction: 'remove' },
    });
  });

  it('sends only the host-mapped policy kind and keeps raw policy URLs out of session facts', async () => {
    const setup = await harness({
      options: { describePage: () => ({ productKey: null, categoryKey: null, searched: false, filtered: false, sorted: false, checkoutStarted: false, policyPage: 'returns' }) },
      edgeFetch: async () => new Response(null, { status: 202 }),
    });
    const request = new Request('https://store.invalid/policies/returns?private=shopper-text', { headers: { cookie: `${visitorCookie}; aisles_sid=${sessionId}` } });
    const decision = await setup.hook.handle(request);
    await setup.hook.sessionPageFact(request, decision);
    const body = await setup.calls.find(({ url }) => new URL(url).pathname === '/session-event')!.clone().json();
    expect(body.fact).toMatchObject({ policyPage: 'returns' });
    expect(JSON.stringify(body)).not.toContain('/policies/returns');
    expect(JSON.stringify(body)).not.toContain('shopper-text');
  });

  it('refreshes the state cookie only when a consented session has changed state', async () => {
    let currentState = '';
    const setup = await harness({ edgeFetch: async () => new Response(JSON.stringify({ signedState: currentState })) });
    const oldState = await token(payload(sessionId), setup.keys.privateKey);
    currentState = await token(payload(sessionId, { state: 'comparing' }), setup.keys.privateKey);
    const request = new Request('https://store.invalid/_aisles/signals', {
      method: 'POST', headers: { cookie: `${visitorCookie}; aisles_sid=${sessionId}; aisles_state=${oldState}` },
    });

    const changed = await setup.hook.handleSignals(request);

    expect(changed).toMatchObject({ status: 204 });
    expect(changed!.headers.get('set-cookie')).toBe(`aisles_state=${currentState}; Path=/; HttpOnly; Secure; SameSite=Lax`);
    expect(await changed!.text()).toBe('');
    expect(setup.calls.map(({ url }) => new URL(url).pathname)).toEqual(['/state']);

    setup.calls.splice(0);
    currentState = oldState;
    const unchanged = await setup.hook.handleSignals(request);
    expect(unchanged).toMatchObject({ status: 204 });
    expect(unchanged!.headers.get('set-cookie')).toBeNull();
    expect(setup.calls.map(({ url }) => new URL(url).pathname)).toEqual(['/state']);

    const denied = await harness({ options: { consent: () => 'denied' } });
    const noConsent = await denied.hook.handleSignals(request);
    expect(noConsent).toMatchObject({ status: 204 });
    expect(denied.calls).toHaveLength(0);
  });

  it('returns the cart fields intact when sending its CartLink fails', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { hook, calls } = await harness({ edgeFetch: async () => new Response(null, { status: 503 }) });

    const result = await hook.cartEvent(laterRequest(), null);

    expect(result).toMatchObject({
      joinToken: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
      writeTo: { carrier: 'cart_attribute', key: '__aisles_join' },
    });
    await expect(result!.background).resolves.toBeUndefined();
    expect(await calls[0]!.clone().json()).toMatchObject({ events: [{ kind: 'cart_link', event: { cartKey: null } }] });
    expect(logged).toHaveBeenCalledWith(JSON.stringify({ message: 'aisles event send failed', reasonCode: 'http_503' }));
    logged.mockRestore();
  });

  it('returns a cold-start default promptly when the pointer edge never answers', async () => {
    const time = fakeClock();
    const pointer = createPointerHolder({
      clock: time.clock, pointerTtlMs: 100, pointerRefreshTimeoutMs: 50,
      fetchPointer: async () => new Promise<AdapterPointer>(() => undefined),
    });
    const { hook } = await harness({ clock: time.clock, pointer });
    const decision = await hook.handle(laterRequest());
    expectDecision(decision, { segment: 'default', group: 'kit', state: null });
    expect(decision.background).toHaveLength(1);
  });

  it('reaches a kit segment after a healthy pointer refresh and table load finish', async () => {
    const time = fakeClock();
    const pointer = createPointerHolder({
      clock: time.clock, pointerTtlMs: 100, pointerRefreshTimeoutMs: 50,
      fetchPointer: async () => readyPointer,
    });
    const tables = createTableHolder({ clock: time.clock, pointerTtlMs: 100, loadTimeoutMs: 50, fetchTable: async () => zoneTable.table });
    const setup = await harness({ clock: time.clock, pointer, tableHolder: tables });
    const signedState = await token(payload(sessionId), setup.keys.privateKey);

    const cold = await setup.hook.handle(laterRequest(signedState));
    expect(cold.segment).toBe('default');
    await Promise.all(cold.background);
    const loading = await setup.hook.handle(laterRequest(signedState));
    expect(loading.segment).toBe('default');
    await Promise.all(loading.background);
    expect((await setup.hook.handle(laterRequest(signedState))).segment).toBe('table.1.deciding');
  });

  it('uses a signed classification on a kit visitor first view and sets state', async () => {
    const generatedSessionId = b64(new Uint8Array(16).fill(1));
    const { hook, calls } = await harness({ edgeFetch: async (_request, keys) => new Response(JSON.stringify({ signedState: await token(payload(generatedSessionId), keys.privateKey) })) });
    const decision = await hook.handle(new Request('https://store.invalid/'));
    expectDecision(decision, { segment: 'table.1.deciding', group: 'kit', state: 'deciding' });
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/classify']);
    expect(calls[0]?.headers.get('signature')).toContain('aisles=');
    expect(decision.setCookies.some((cookie) => cookie.startsWith('aisles_state='))).toBe(true);
  });

  it('keeps classify and state allowed after many consecutive first-view deadline misses', async () => {
    const time = fakeClock();
    const { hook, calls } = await harness({
      clock: time.clock,
      options: { breaker: { failures: 3, windowMs: 1_000, cooldownMs: 100 } },
      edgeFetch: async (request) => new URL(request.url).pathname === '/state'
        ? new Response(null, { status: 404 })
        : new Promise<Response>(() => undefined),
    });

    for (let misses = 0; misses < 5; misses += 1) {
      const pending = hook.handle(new Request('https://store.invalid/'));
      for (let attempts = 0; calls.length <= misses && attempts < 10; attempts += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      expect(calls.length).toBeGreaterThan(misses);
      time.advance(20);
      expectDecision(await pending, { segment: 'default', group: 'kit', state: null });
    }

    expectDecision(await hook.handle(laterRequest()), { segment: 'default', group: 'kit', state: null });
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual([
      '/classify', '/classify', '/classify', '/classify', '/classify', '/state',
    ]);
  });

  it('opens only the classify breaker after three classify errors and still recovers through state', async () => {
    const { hook, calls } = await harness({
      options: { breaker: { failures: 3, windowMs: 100, cooldownMs: 100 } },
      edgeFetch: async (request, keys) => new URL(request.url).pathname === '/state'
        ? new Response(JSON.stringify({ signedState: await token(payload(sessionId), keys.privateKey) }))
        : new Response(null, { status: 500 }),
    });

    for (let failures = 0; failures < 3; failures += 1) await hook.handle(new Request('https://store.invalid/'));
    await hook.handle(new Request('https://store.invalid/'));
    const recovered = await hook.handle(laterRequest());

    expectDecision(recovered, { segment: 'table.1.deciding', group: 'kit', state: 'deciding' });
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual([
      '/classify', '/classify', '/classify', '/state',
    ]);
  });

  it('opens only the state breaker after three state failures and still allows classify', async () => {
    const generatedSessionId = b64(new Uint8Array(16).fill(1));
    const { hook, calls } = await harness({
      options: { breaker: { failures: 3, windowMs: 100, cooldownMs: 100 } },
      edgeFetch: async (request, keys) => new URL(request.url).pathname === '/classify'
        ? new Response(JSON.stringify({ signedState: await token(payload(generatedSessionId), keys.privateKey) }))
        : new Response(null, { status: 500 }),
    });

    for (let failures = 0; failures < 3; failures += 1) await hook.handle(laterRequest());
    await hook.handle(laterRequest());
    const classified = await hook.handle(new Request('https://store.invalid/'));

    expectDecision(classified, { segment: 'table.1.deciding', group: 'kit', state: 'deciding' });
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual([
      '/state', '/state', '/state', '/classify',
    ]);
  });

  it('keeps the state breaker closed after three lookup deadline misses', async () => {
    const time = fakeClock();
    const { hook, calls } = await harness({
      clock: time.clock,
      options: { breaker: { failures: 3, windowMs: 1_000, cooldownMs: 1_000 } },
      edgeFetch: async () => new Promise<Response>(() => undefined),
    });

    for (let misses = 0; misses < 3; misses += 1) {
      const pending = hook.handle(laterRequest());
      while (calls.length === misses) await new Promise((resolve) => setTimeout(resolve, 0));
      time.advance(20);
      expect((await pending).adapterError).toBe('lookup_deadline');
    }

    const fourth = hook.handle(laterRequest());
    for (let attempts = 0; calls.length === 3 && attempts < 10; attempts += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(calls).toHaveLength(4);
    time.advance(20);
    await fourth;
  });

  it('opens the state breaker after three HTTP 500 lookup failures and records it on the next kit view', async () => {
    const { hook, calls } = await harness({
      options: { breaker: { failures: 3, windowMs: 100, cooldownMs: 100 } },
      edgeFetch: async () => new Response(null, { status: 500 }),
    });

    for (let failures = 0; failures < 3; failures += 1) {
      expect((await hook.handle(laterRequest())).adapterError).toBe('lookup_error');
    }
    const blocked = await hook.handle(laterRequest());

    expect(blocked.adapterError).toBe('state_breaker_open');
    expect(calls).toHaveLength(3);
  });

  it.each([
    ['lookup_marked', async () => {
      const setup = await harness();
      return setup.hook.handle(laterRequest(undefined, sessionId));
    }],
    ['lookup_not_found', async () => {
      const setup = await harness();
      return setup.hook.handle(laterRequest());
    }],
    ['lookup_failed_classification', async () => {
      const setup = await harness({ edgeFetch: async () => new Response(null, { status: 410 }) });
      return setup.hook.handle(laterRequest());
    }],
    ['lookup_error', async () => {
      const setup = await harness({ edgeFetch: async () => new Response(null, { status: 500 }) });
      return setup.hook.handle(laterRequest());
    }],
    ['verify_failed', async () => {
      const setup = await harness({ edgeFetch: async (_request, keys) => new Response(JSON.stringify({ signedState: await token(payload('other-session'), keys.privateKey) })) });
      return setup.hook.handle(laterRequest());
    }],
    ['classify_breaker_open', async () => {
      const setup = await harness({
        options: { breaker: { failures: 1, windowMs: 100, cooldownMs: 100 } },
        edgeFetch: async () => new Response(null, { status: 500 }),
      });
      await setup.hook.handle(new Request('https://store.invalid/'));
      return setup.hook.handle(new Request('https://store.invalid/'));
    }],
  ] as const)('records %s when that path leaves a kit view without state', async (reason, makeDecision) => {
    expect((await makeDecision()).adapterError).toBe(reason);
  });

  it.each([
    ['lookup_deadline', (url: URL) => url.pathname === '/state', laterRequest],
    ['first_view_deadline', (url: URL) => url.pathname === '/classify', () => new Request('https://store.invalid/')],
  ] as const)('records %s when the edge misses the applicable deadline', async (reason, shouldHang, requestFor) => {
    const time = fakeClock();
    const { hook, calls } = await harness({
      clock: time.clock,
      edgeFetch: async (request) => shouldHang(new URL(request.url)) ? new Promise<Response>(() => undefined) : new Response(null, { status: 404 }),
    });

    const pending = hook.handle(requestFor());
    while (calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    time.advance(20);

    expect((await pending).adapterError).toBe(reason);
  });

  it('defaults without an edge call while the breaker is open', async () => {
    const { hook, calls } = await harness({ options: { breaker: { failures: 1, windowMs: 100, cooldownMs: 100 } }, edgeFetch: async () => new Response(null, { status: 500 }) });
    await hook.handle(new Request('https://store.invalid/'));
    calls.splice(0);
    const decision = await hook.handle(new Request('https://store.invalid/'));
    expectDecision(decision, { segment: 'default', group: 'kit', state: null });
    expect(calls).toHaveLength(0);
  });

  it('looks up a later view without state once and defaults on 404', async () => {
    const { hook, calls } = await harness();
    const decision = await hook.handle(laterRequest());
    expectDecision(decision, { segment: 'default', group: 'kit', state: null });
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/state']);
  });

  it('does not mark a 404 and looks up again on the next view', async () => {
    const { hook, calls } = await harness();

    const first = await hook.handle(laterRequest());
    const second = await hook.handle(laterRequest());

    expect(first.setCookies.some((cookie) => cookie.startsWith('aisles_lookup='))).toBe(false);
    expect(second.setCookies.some((cookie) => cookie.startsWith('aisles_lookup='))).toBe(false);
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/state', '/state']);
  });

  it('marks a failed classification and skips later lookups for that session', async () => {
    const { hook, calls } = await harness({ edgeFetch: async () => new Response(JSON.stringify({ error: 'classification_failed' }), { status: 410 }) });

    const failed = await hook.handle(laterRequest());
    const marked = await hook.handle(laterRequest(undefined, sessionId));

    expectDecision(failed, { segment: 'default', group: 'kit', state: null });
    expect(failed.setCookies).toContain(
      `aisles_lookup=${sessionId}; Max-Age=1800; Path=/; HttpOnly; Secure; SameSite=Lax`,
    );
    expectDecision(marked, { segment: 'default', group: 'kit', state: null });
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/state']);
  });

  it('ignores a lookup marker from another session', async () => {
    const { hook, calls } = await harness();

    const decision = await hook.handle(laterRequest(undefined, 'ZYXWVUTSRQPONMLKJIHGFE'));

    expectDecision(decision, { segment: 'default', group: 'kit', state: null });
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/state']);
    expect(decision.setCookies.some((cookie) => cookie.startsWith('aisles_lookup='))).toBe(false);
  });

  it('counts a failed-classification lookup as a state-breaker success', async () => {
    const { hook, calls } = await harness({
      options: { breaker: { failures: 1, windowMs: 100, cooldownMs: 100 } },
      edgeFetch: async () => new Response(JSON.stringify({ error: 'classification_failed' }), { status: 410 }),
    });

    await hook.handle(laterRequest());
    await hook.handle(laterRequest());

    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/state', '/state']);
  });

  it('reuses a cold first-view classification from this isolate', async () => {
    const generatedSessionId = b64(new Uint8Array(16).fill(1));
    let ready = false;
    const pointer: PointerHolder = {
      current: () => ready ? { ready: true, pointer: readyPointer } : { ready: false, reason: 'cold_start' },
      refreshIfDue: () => null,
    };
    const { hook, calls } = await harness({
      pointer,
      edgeFetch: async (_request, keys) => new Response(JSON.stringify({ signedState: await token(payload(generatedSessionId), keys.privateKey) })),
    });

    const first = await hook.handle(new Request('https://store.invalid/'));
    expectDecision(first, { segment: 'default', group: 'kit', state: null });
    expect(first.background).toHaveLength(1);
    expect(first.setCookies.some((cookie) => cookie.startsWith('aisles_state='))).toBe(false);
    await Promise.all(first.background);

    ready = true;
    const second = await hook.handle(new Request('https://store.invalid/', {
      headers: { cookie: `${visitorCookie}; aisles_sid=${generatedSessionId}` },
    }));
    expectDecision(second, { segment: 'table.1.deciding', group: 'kit', state: 'deciding' });
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/classify']);
  });

  it('reuses a late first-view classification from this isolate without a state lookup', async () => {
    const time = fakeClock();
    const generatedSessionId = b64(new Uint8Array(16).fill(1));
    let resolveClassify: ((response: Response) => void) | undefined;
    const { hook, calls, keys } = await harness({
      clock: time.clock,
      edgeFetch: async () => new Promise<Response>((resolve) => { resolveClassify = resolve; }),
    });

    const firstPending = hook.handle(new Request('https://store.invalid/'));
    while (calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    time.advance(20);
    expectDecision(await firstPending, { segment: 'default', group: 'kit', state: null });

    resolveClassify!(new Response(JSON.stringify({ signedState: await token(payload(generatedSessionId), keys.privateKey) })));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = await hook.handle(new Request('https://store.invalid/', {
      headers: { cookie: `${visitorCookie}; aisles_sid=${generatedSessionId}` },
    }));

    expectDecision(second, { segment: 'table.1.deciding', group: 'kit', state: 'deciding' });
    expect(second.setCookies.some((cookie) => cookie.startsWith('aisles_state='))).toBe(true);
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/classify']);
  });

  it('keeps a late first-view classification in the decision background until its state arrives', async () => {
    // Workers cancels work a response leaves behind unless it is passed to waitUntil, so the late classify must be
    // in the decision's background, or the memo would never fill in production.
    const time = fakeClock();
    const generatedSessionId = b64(new Uint8Array(16).fill(1));
    let resolveClassify: ((response: Response) => void) | undefined;
    const { hook, calls, keys } = await harness({
      clock: time.clock,
      edgeFetch: async () => new Promise<Response>((resolve) => { resolveClassify = resolve; }),
    });

    const firstPending = hook.handle(new Request('https://store.invalid/'));
    while (calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    time.advance(20);
    const first = await firstPending;
    let backgroundDone = false;
    const background = Promise.all(first.background).then(() => { backgroundDone = true; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(backgroundDone).toBe(false);

    resolveClassify!(new Response(JSON.stringify({ signedState: await token(payload(generatedSessionId), keys.privateKey) })));
    await background;
    expect(backgroundDone).toBe(true);
  });

  it('does not use session A’s remembered state for session B', async () => {
    const generatedSessionId = b64(new Uint8Array(16).fill(1));
    const otherSessionId = 'ZYXWVUTSRQPONMLKJIHGFE';
    const { hook, calls } = await harness({
      edgeFetch: async (request, keys) => new Response(JSON.stringify({
        signedState: await token(payload(new URL(request.url).pathname === '/classify' ? generatedSessionId : otherSessionId), keys.privateKey),
      })),
    });

    await hook.handle(new Request('https://store.invalid/'));
    const other = await hook.handle(new Request('https://store.invalid/', {
      headers: { cookie: `${visitorCookie}; aisles_sid=${otherSessionId}` },
    }));

    expectDecision(other, { segment: 'table.1.deciding', group: 'kit', state: 'deciding' });
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/classify', '/state']);
  });

  it('does not use an expired remembered state', async () => {
    const time = fakeClock();
    const generatedSessionId = b64(new Uint8Array(16).fill(1));
    const { hook, calls } = await harness({
      clock: time.clock,
      edgeFetch: async (request, keys) => new Response(JSON.stringify({
        signedState: await token(payload(generatedSessionId, {
          exp: Math.floor(time.clock.now() / 1_000) + (new URL(request.url).pathname === '/classify' ? 1 : 60),
        }), keys.privateKey),
      })),
    });

    await hook.handle(new Request('https://store.invalid/'));
    time.advance(1_001);
    const later = await hook.handle(new Request('https://store.invalid/', {
      headers: { cookie: `${visitorCookie}; aisles_sid=${generatedSessionId}` },
    }));

    expectDecision(later, { segment: 'table.1.deciding', group: 'kit', state: 'deciding' });
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/classify', '/state']);
  });

  it('does not use a remembered state whose key no longer verifies', async () => {
    const firstKeys = await material();
    const nextKeys = await material();
    let activeKeys = firstKeys.jwks;
    const generatedSessionId = b64(new Uint8Array(16).fill(1));
    const { hook, calls } = await harness({
      options: { stateKeys: { jwksUrl: 'jwks', refreshMs: 0 } },
      fetchJwks: async () => activeKeys,
      edgeFetch: async (request) => new Response(JSON.stringify({
        signedState: await token(payload(generatedSessionId), new URL(request.url).pathname === '/classify' ? firstKeys.privateKey : nextKeys.privateKey),
      })),
    });

    await hook.handle(new Request('https://store.invalid/'));
    activeKeys = nextKeys.jwks;
    const later = await hook.handle(new Request('https://store.invalid/', {
      headers: { cookie: `${visitorCookie}; aisles_sid=${generatedSessionId}` },
    }));

    expectDecision(later, { segment: 'table.1.deciding', group: 'kit', state: 'deciding' });
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/classify', '/state']);
  });

  it('uses a valid state cookie without an edge call', async () => {
    const setup = await harness();
    const signedState = await token(payload(sessionId), setup.keys.privateKey);
    const decision = await setup.hook.handle(laterRequest(signedState));
    expectDecision(decision, { segment: 'table.1.deciding', group: 'kit', state: 'deciding' });
    expect(setup.calls).toHaveLength(0);
  });

  it('adds a resolved test arm for every kit state while untreated states still render defaults', async () => {
    const activePointer = { ...readyPointer, zoneTests: [{ runId: 'run-1', testId: 'zone-test', definitionHash: zoneDefinitionHash }] };
    const setup = await harness({ pointerRead: { ready: true, pointer: activePointer }, table: zoneTable.table });
    const signedState = await token(payload(sessionId), setup.keys.privateKey);
    const kit = await setup.hook.handle(laterRequest(signedState));
    expect(kit.segment).toMatch(/^table\.1\.deciding\.run-1:(candidate|default)$/);
    const untreatedState = await token(payload(sessionId, { state: 'exploring' }), setup.keys.privateKey);
    expect((await setup.hook.handle(laterRequest(untreatedState))).segment).toBe('table.1.exploring.run-1:default');
    const controlSetup = await harness({ options: { holdoutShare: 1 }, pointerRead: { ready: true, pointer: activePointer }, table: zoneTable.table });
    const control = await controlSetup.hook.handle(laterRequest(signedState));
    expect(control.segment).toBe('default');
    const offSetup = await harness({ pointerRead: { ready: true, pointer: { ...activePointer, program: 'off' } }, table: zoneTable.table });
    expect((await offSetup.hook.handle(laterRequest(signedState))).arms).toEqual({});
  });

  it('assigns from the running pointer share even when a new configuration has a different share', async () => {
    let visitorId: string | undefined;
    for (let value = 0; value < 256; value += 1) {
      const candidate = b64(new Uint8Array(16).fill(value));
      const atTenth = await assignVisitor(encoder.encode('salt'), candidate, 0.1);
      const atFifth = await assignVisitor(encoder.encode('salt'), candidate, 0.2);
      if (atTenth.group === 'kit' && atFifth.group === 'control') {
        visitorId = candidate;
        break;
      }
    }
    expect(visitorId).toBeDefined();
    const request = new Request('https://store.invalid/', {
      headers: { cookie: `aisles_vid=v1.${visitorId!}.1790000000` },
    });
    const runningPointer = { ...readyPointer, programRun: { runId: 'run-1', holdoutShare: 0.1 } };

    const beforeConfigChange = await (await harness({
      options: { holdoutShare: 0.1 },
      pointerRead: { ready: true, pointer: runningPointer },
    })).hook.handle(request);
    const afterConfigChange = await (await harness({
      options: { holdoutShare: 0.2 },
      pointerRead: { ready: true, pointer: runningPointer },
    })).hook.handle(request);
    const changedRun = await (await harness({
      options: { holdoutShare: 0.1 },
      pointerRead: { ready: true, pointer: { ...runningPointer, programRun: { runId: 'run-2', holdoutShare: 0.2 } } },
    })).hook.handle(request);

    expect(beforeConfigChange.group).toBe('kit');
    expect(afterConfigChange.group).toBe('kit');
    expect(changedRun.group).toBe('control');
  });

  it('serves default with one background load until the pointer table is ready', async () => {
    let calls = 0;
    const holder = createTableHolder({
      clock: fakeClock().clock, pointerTtlMs: 1_000, loadTimeoutMs: 50,
      fetchTable: async () => { calls += 1; return zoneTable.table; },
    });
    const setup = await harness({ tableHolder: holder });
    const signedState = await token(payload(sessionId), setup.keys.privateKey);

    const first = await setup.hook.handle(laterRequest(signedState));
    expect(first).toMatchObject({ segment: 'default', pointer: { snapshotId: 'snapshot-1' }, table: null });
    expect(first.background).toHaveLength(1);
    await first.background[0];
    expect(calls).toBe(1);

    const second = await setup.hook.handle(laterRequest(signedState));
    expect(second).toMatchObject({ segment: 'table.1.deciding', table: { tableVersion: 'table' } });
    expect(second.background).toHaveLength(0);
  });

  it('settles its background work when the table load fails, and keeps serving default', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const holder = createTableHolder({
      clock: fakeClock().clock, pointerTtlMs: 1_000, loadTimeoutMs: 50,
      fetchTable: async () => { throw new Error('synthetic table outage'); },
    });
    const setup = await harness({ tableHolder: holder });
    const signedState = await token(payload(sessionId), setup.keys.privateKey);

    const first = await setup.hook.handle(laterRequest(signedState));
    await expect(Promise.all(first.background)).resolves.toBeDefined();
    const second = await setup.hook.handle(laterRequest(signedState));
    expect(second).toMatchObject({ segment: 'default', table: null });
    expect(logged.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      { message: 'aisles table load failed', reasonCode: 'load_failed', tableVersion: 'table', cause: 'synthetic table outage' },
    ]);
    logged.mockRestore();
  });

  it('never uses a mismatched table and starts a replacement load', async () => {
    let loads = 0;
    const setup = await harness({
      tableHolder: {
        tableFor: () => ({ ...zoneTable.table, clientId: 'other-client' }),
        load: async () => { loads += 1; },
      },
    });
    const signedState = await token(payload(sessionId), setup.keys.privateKey);
    const decision = await setup.hook.handle(laterRequest(signedState));
    expect(decision).toMatchObject({ segment: 'default', table: null });
    await decision.background[0];
    expect(loads).toBe(1);
  });

  it('does not load a table while the program is off', async () => {
    let loads = 0;
    const offPointer = { ...readyPointer, program: 'off' as const, snapshotId: 'snapshot-off' };
    const { hook } = await harness({
      pointerRead: { ready: false, reason: 'program_off', pointer: offPointer },
      tableHolder: { tableFor: () => null, load: async () => { loads += 1; } },
    });
    const decision = await hook.handle(laterRequest());
    expect(decision).toMatchObject({ segment: 'default', pointer: { snapshotId: 'snapshot-off' }, table: null });
    expect(decision.background).toHaveLength(0);
    expect(loads).toBe(0);
  });

  it.each([
    ['cold pointer', { ready: false, reason: 'cold_start' } satisfies PointerRead],
    ['stale pointer', { ready: false, reason: 'stale_pointer' } satisfies PointerRead],
  ])('defaults a control visitor and classifies in the background when the %s', async (_name, pointerRead) => {
    const { hook, calls } = await harness({ options: { holdoutShare: 1 }, pointerRead });
    const first = await hook.handle(new Request('https://store.invalid/'));
    expectDecision(first, { segment: 'default', group: 'control', state: null });
    expect(first.background).toHaveLength(1);
    await Promise.all(first.background);
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/classify']);

    calls.splice(0);
    const later = await hook.handle(laterRequest());
    expectDecision(later, { segment: 'default', group: 'control', state: null });
    expect(later.background).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('defaults a control visitor without classifying when the program is off', async () => {
    const { hook, calls } = await harness({ options: { holdoutShare: 1 }, pointerRead: { ready: false, reason: 'program_off' } });
    const decision = await hook.handle(new Request('https://store.invalid/'));
    expectDecision(decision, { segment: 'default', group: 'control', state: null });
    expect(decision.background).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('never classifies a prefetch', async () => {
    const { hook, calls } = await harness({ pointerRead: { ready: false, reason: 'cold_start' } });
    const decision = await hook.handle(new Request('https://store.invalid/', { headers: { 'sec-purpose': 'prefetch' } }));
    expectDecision(decision, { segment: 'default', group: 'kit', state: null });
    expect(decision.background).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('assigns a control visitor before an unavailable pointer defaults', async () => {
    const { hook, calls } = await harness({ options: { holdoutShare: 1 }, pointerRead: { ready: false, reason: 'cold_start' } });
    const decision = await hook.handle(new Request('https://store.invalid/'));
    expect(decision).toMatchObject({ segment: 'default', group: 'control', state: null });
    await Promise.all(decision.background);
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/classify']);
  });

  it('assigns a control visitor before an unknown page type defaults', async () => {
    const { hook, calls } = await harness({
      options: { holdoutShare: 1, pageTypeOf: () => null },
      pointerRead: { ready: false, reason: 'cold_start' },
    });
    const decision = await hook.handle(new Request('https://store.invalid/'));
    expect(decision).toMatchObject({ segment: 'default', group: 'control', state: null });
    expect(decision.background).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('waits one bounded refresh for a cold pointer and assigns the group from the run, not the brand', async () => {
    const time = fakeClock();
    const runPointer: AdapterPointer = { ...readyPointer, programRun: { runId: 'run-1', holdoutShare: 1 } };
    const holder = () => createPointerHolder({ clock: time.clock, pointerTtlMs: 100, pointerRefreshTimeoutMs: 50, fetchPointer: async () => runPointer });

    const unwaited = await harness({ options: { holdoutShare: 0, pointerWaitMs: 0 }, clock: time.clock, pointer: holder() });
    const cold = await unwaited.hook.handle(new Request('https://store.invalid/'));
    expect(cold).toMatchObject({ group: 'kit', defaultBecause: 'cold_start', pointer: { tableVersion: null } });

    const waited = await harness({ options: { holdoutShare: 0, pointerWaitMs: 30 }, clock: time.clock, pointer: holder() });
    const first = await waited.hook.handle(new Request('https://store.invalid/'));
    expect(first).toMatchObject({ group: 'control', defaultBecause: 'control', pointer: { snapshotId: 'snapshot-1' } });
  });

  it('serves the kit segment on an isolate first request when the pointer and table arrive within the wait', async () => {
    const time = fakeClock();
    const pointer = createPointerHolder({ clock: time.clock, pointerTtlMs: 100, pointerRefreshTimeoutMs: 50, fetchPointer: async () => readyPointer });
    const tables = createTableHolder({ clock: time.clock, pointerTtlMs: 100, loadTimeoutMs: 50, fetchTable: async () => zoneTable.table });
    const setup = await harness({ options: { pointerWaitMs: 30 }, clock: time.clock, pointer, tableHolder: tables });
    const signedState = await token(payload(sessionId), setup.keys.privateKey);

    const decision = await setup.hook.handle(laterRequest(signedState));
    expect(decision).toMatchObject({ segment: 'table.1.deciding', table: { tableVersion: 'table' } });
    expect(decision.background).toHaveLength(0);
  });

  it('gives up at the wait bound, keeps the refresh in the background, and does not wait again after it failed', async () => {
    const time = fakeClock();
    let calls = 0;
    const pointer = createPointerHolder({
      clock: time.clock, pointerTtlMs: 100, pointerRefreshTimeoutMs: 50,
      fetchPointer: () => { calls += 1; return new Promise<AdapterPointer>(() => undefined); },
    });
    const setup = await harness({ options: { pointerWaitMs: 30 }, clock: time.clock, pointer });

    const pending = setup.hook.handle(new Request('https://store.invalid/'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    time.advance(30);
    const first = await pending;
    expect(first).toMatchObject({ defaultBecause: 'cold_start', pointer: { tableVersion: null } });
    expect(calls).toBe(1);
    time.advance(20);
    await Promise.all(first.background);
    expect(pointer.current()).toEqual({ ready: false, reason: 'refresh_timeout', lastFailure: 'refresh_timeout' });

    const second = await setup.hook.handle(laterRequest());
    expect(second).toMatchObject({ defaultBecause: 'refresh_timeout' });
    expect(calls).toBe(2);
  });

  it('records a refresh that failed as refresh_failed, and a loaded pointer with no table as no_table', async () => {
    const time = fakeClock();
    const failing = createPointerHolder({
      clock: time.clock, pointerTtlMs: 100, pointerRefreshTimeoutMs: 50, fetchPointer: async () => { throw new Error('edge down'); },
    });
    const failed = await harness({ options: { pointerWaitMs: 30 }, clock: time.clock, pointer: failing });
    const first = await failed.hook.handle(new Request('https://store.invalid/'));
    expect(first).toMatchObject({ defaultBecause: 'refresh_failed' });

    const unpublished = createPointerHolder({
      clock: time.clock, pointerTtlMs: 100, pointerRefreshTimeoutMs: 50, fetchPointer: async () => ({ ...readyPointer, tableVersion: null }),
    });
    const noTable = await harness({ options: { pointerWaitMs: 30 }, clock: time.clock, pointer: unpublished });
    expect(await noTable.hook.handle(new Request('https://store.invalid/'))).toMatchObject({ defaultBecause: 'no_table' });
  });

  it('never waits for a prefetch', async () => {
    const time = fakeClock();
    const pointer = createPointerHolder({
      clock: time.clock, pointerTtlMs: 100, pointerRefreshTimeoutMs: 50, fetchPointer: () => new Promise<AdapterPointer>(() => undefined),
    });
    const setup = await harness({ options: { pointerWaitMs: 30 }, clock: time.clock, pointer });
    const decision = await setup.hook.handle(new Request('https://store.invalid/', { headers: { 'sec-purpose': 'prefetch' } }));
    expect(decision).toMatchObject({ defaultBecause: 'cold_start' });
  });

  it('logs the edge refusal code when a session event is refused', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const setup = await harness({
      options: { describePage: () => ({ productKey: null, categoryKey: null, searched: false, filtered: false, sorted: false, checkoutStarted: false }) },
      edgeFetch: async (request) => new URL(request.url).pathname === '/session-event'
        ? new Response(JSON.stringify({ error: 'session_context_mismatch' }), { status: 409 })
        : new Response(null, { status: 404 }),
    });
    const signedState = await token(payload(sessionId), setup.keys.privateKey);
    const decision = await setup.hook.handle(laterRequest(signedState));
    await setup.hook.sessionPageFact(laterRequest(signedState), decision);
    expect(logged.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      { message: 'aisles session event send failed', reasonCode: 'http_409', error: 'session_context_mismatch' },
    ]);
    logged.mockRestore();
  });

  it('keeps an assigned group and response cookies after an unexpected error', async () => {
    const { hook, calls } = await harness({ options: { holdoutShare: 1, pageTypeOf: () => { throw new Error('unexpected'); } } });
    const decision = await hook.handle(new Request('https://store.invalid/'));
    expect(decision).toMatchObject({ segment: 'default', group: 'control', state: null });
    expect(decision.sessionId).toHaveLength(22);
    expect(decision.setCookies).toHaveLength(3);
    expect(decision.setCookies.some((cookie) => cookie.startsWith('aisles_unit='))).toBe(true);
    expect(calls).toHaveLength(0);
  });
  it('opens after failures and permits one probe after cooldown', () => { let at = 0; const breaker = createCircuitBreaker({ failures: 2, windowMs: 10, cooldownMs: 20, now: () => at }); breaker.failure(); breaker.failure(); expect(breaker.allow()).toBe(false); at = 20; expect(breaker.allow()).toBe(true); expect(breaker.allow()).toBe(false); breaker.failure(); at = 40; expect(breaker.allow()).toBe(true); breaker.success(); expect(breaker.allow()).toBe(true); });

  it('keeps a breaker half-open after a neutral probe outcome', () => {
    let at = 0;
    const breaker = createCircuitBreaker({ failures: 1, windowMs: 10, cooldownMs: 20, now: () => at });
    breaker.failure();
    at = 20;
    expect(breaker.allow()).toBe(true);
    breaker.neutral();
    expect(breaker.allow()).toBe(true);
    expect(breaker.allow()).toBe(false);
  });
});
