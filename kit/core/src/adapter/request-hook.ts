import { z } from 'zod';
import { isbot } from 'isbot';

import { signEdgeRequest } from '../edge/auth.js';
import { measurementExpiresAt, type CartLink, type EventEnvelope } from '../contracts/events.js';
import type { RequestDefaultReason, Traffic } from '../contracts/events.js';
import type { MeasurementConfig } from '../contracts/brand-config.js';
import type { TraitBands } from '../contracts/brand-config.js';
import type { AdapterPointer, PointerHolder, PointerRead } from './pointer-holder.js';
import type { TableHolder } from './table-holder.js';
import type { LayoutTable } from '../contracts/layout-table-and-pointer.js';
import { createAssignment, hashCartKey } from './assignment.js';
import { createCircuitBreaker, type CircuitBreaker } from './circuit-breaker.js';
import {
  prepareConsentAndCookies,
  existingVisitorId,
  SESSION_COOKIE_MAX_AGE_SECONDS,
  type ConsentState,
} from './consent-and-cookies.js';
import { createRequestDecision, type RequestDecision } from './request-decision.js';
import { createSignedStateVerifier, type JsonWebKeySet, type SignedState, type SignedStateVerifier } from './signed-state.js';
import { resolvedActiveZoneTests } from '../pointer/segment.js';
import { PageFactSchema, type PageFact } from '../signals/in-session.js';
import { verifySyntheticMark } from './synthetic-mark.js';
import { bandTraits } from '../signals/traits.js';
import { bandAccount, type AccountContextInput } from '../signals/account.js';

export interface PageDescription {
  productKey: string | null;
  categoryKey: string | null;
  searched: boolean;
  filtered: boolean;
  sorted: boolean;
  checkoutStarted: boolean;
  /** Map only a known delivery or returns route; raw URLs and query values stay in the host. */
  policyPage?: PageFact['policyPage'];
}

export type B2BContext = AccountContextInput & {
  companyLocationId: string;
};

function parseNonnegativeInteger(value: string): number | null {
  if (!/^(?:0|[1-9]\d*)$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * Parses the account context carried by a verified simulated buyer request.
 * This is deliberately all-or-nothing: malformed simulation input never
 * changes a shopper's assignment or B2B signals.
 */
export function parseSimulatedB2BAccount(header: string | null): B2BContext | null {
  if (header === null) return null;
  const fields = header.split(';');
  if (fields.length !== 4) return null;
  const [companyLocationId, completedOrders, daysSinceLastOrder, paymentTerms] = fields as [string, string, string, string];
  if (companyLocationId.trim().length === 0 || companyLocationId.length > 200) return null;
  const parsedCompletedOrders = parseNonnegativeInteger(completedOrders);
  if (parsedCompletedOrders === null) return null;
  const parsedDaysSinceLastOrder = daysSinceLastOrder === '-' ? null : parseNonnegativeInteger(daysSinceLastOrder);
  if (daysSinceLastOrder !== '-' && parsedDaysSinceLastOrder === null) return null;
  if (paymentTerms !== 'prepaid' && paymentTerms !== 'net') return null;

  return {
    signedIn: true,
    hasCompanyLocation: true,
    companyLocationId,
    completedOrders: parsedCompletedOrders,
    ...(parsedDaysSinceLastOrder === null ? {} : { daysSinceLastOrder: parsedDaysSinceLastOrder }),
    paymentTerms,
  };
}

export interface AislesRuntimeOptions {
  clientId: string;
  kitEdgeUrl: string;
  credential: { keyId: string; secretRef: string };
  synthetic?: { keys: Record<string, string> };
  simulated?: { keys: Record<string, string> };
  traitsToken?: string;
  // Supplied from the active brand configuration by the host integration.
  traitBands?: TraitBands;
  assignmentSaltRef: string;
  stateKeys: { jwksUrl: string; refreshMs: number };
  consent(request: Request): ConsentState;
  /** Derived by the host from its Customer Account API session; the kit never calls Shopify. */
  b2bContext?(request: Request): B2BContext | null;
  customerId?(request: Request): string | null;
  isPrefetch?(request: Request): boolean;
  isBot?(request: Request): boolean;
  pageTypeOf(url: URL): string | null;
  describePage?(request: Request, pageType: string): PageDescription;
  deriveSignals(request: Request): { id: string; value: string }[];
  holdoutShare: number;
  measurement: Pick<MeasurementConfig, 'horizon' | 'conversionWindowDays' | 'refundWindowDays'>;
  classifyTimeoutMs: number;
  /** Bound on one request's wait for a cold or idle pointer and its table; 0 defaults such a request at once. */
  pointerWaitMs: number;
  breaker: { failures: number; windowMs: number; cooldownMs: number };
}

export interface RequestHookDependencies {
  clock: { now(): number; setTimeout(callback: () => void, delayMs: number): unknown; clearTimeout(handle: unknown): void };
  randomBytes(length: number): Uint8Array;
  resolveSigningSecret(ref: string): Promise<string>;
  resolveAssignmentSalt(ref: string): Promise<Uint8Array>;
  fetchJwks(url: string): Promise<JsonWebKeySet>;
  edgeFetch(request: Request): Promise<Response>;
  pointer: PointerHolder;
  tableHolder: TableHolder;
}

export interface RequestHook {
  readonly clientId: string;
  handle(request: Request): Promise<RequestDecision>;
  requestId(): string;
  expiresAt(recordAt: string | Date): string;
  sendEvents(events: readonly EventEnvelope[]): Promise<void>;
  cartEvent(request: Request, cartKey: string | null): Promise<CartEventResult | null>;
  sessionPageFact(request: Request, decision: RequestDecision, cartAction?: 'add' | 'remove' | 'none'): Promise<void>;
  sessionCartAction(request: Request, cartAction: 'add' | 'remove'): Promise<void>;
  handleSignals(request: Request): Promise<Response | null>;
  handleTraits(request: Request): Promise<Response | null>;
}

export interface CartEventResult {
  joinToken: string;
  writeTo: { carrier: 'cart_attribute'; key: '__aisles_join' };
  background: Promise<void>;
}

export function signalsBeaconScript(consentAllows: boolean): string {
  return consentAllows
    ? "window.addEventListener('load', () => { void fetch('/_aisles/signals', { method: 'POST', keepalive: true }); }, { once: true });"
    : '';
}

const defaultPointer: AdapterPointer = { clientId: '', tableVersion: null, generation: 0, program: 'off', programRun: null, zones: {}, zoneTests: [], snapshotId: '' };

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function stateCookie(value: string): string {
  return `aisles_state=${value}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

function lookupCookie(sessionId: string): string {
  return `aisles_lookup=${sessionId}; Max-Age=${SESSION_COOKIE_MAX_AGE_SECONDS}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

function unitCookie(unit: 'visitor' | 'location', group: 'kit' | 'control', signature: string, locationHash = ''): string {
  const value = unit === 'location'
    ? `v3.location.${group}.${locationHash}.${signature}`
    : `v3.visitor.${group}.${signature}`;
  return `aisles_unit=${value}; Max-Age=${400 * 24 * 60 * 60}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

type StoredUnit = {
  version: 'v2' | 'v3';
  unit: 'visitor' | 'location';
  group: 'kit' | 'control';
  locationHash?: string;
  signature: string;
};

function storedUnit(request: Request): StoredUnit | null {
  const value = cookieValue(request, 'aisles_unit');
  if (value === null) return null;
  const v2 = /^v2\.(visitor|location)\.(kit|control)\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (v2 !== null) return { version: 'v2', unit: v2[1] as 'visitor' | 'location', group: v2[2] as 'kit' | 'control', signature: v2[3]! };
  const v3Visitor = /^v3\.visitor\.(kit|control)\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (v3Visitor !== null) return { version: 'v3', unit: 'visitor', group: v3Visitor[1] as 'kit' | 'control', signature: v3Visitor[2]! };
  const v3Location = /^v3\.location\.(kit|control)\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(value);
  return v3Location === null ? null : {
    version: 'v3', unit: 'location', group: v3Location[1] as 'kit' | 'control', locationHash: v3Location[2]!, signature: v3Location[3]!,
  };
}

function cookieValue(request: Request, name: string): string | null {
  return request.headers.get('cookie')?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;
}

function hadSession(request: Request): boolean {
  const value = cookieValue(request, 'aisles_sid');
  return value !== null && /^[A-Za-z0-9_-]{22}$/.test(value);
}

function signedStateCookie(request: Request): string | null {
  return cookieValue(request, 'aisles_state');
}

async function constantTimeEquals(left: string, right: string): Promise<boolean> {
  const bytes = new TextEncoder();
  const [leftDigest, rightDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', bytes.encode(left)),
    crypto.subtle.digest('SHA-256', bytes.encode(right)),
  ]);
  const leftBytes = new Uint8Array(leftDigest);
  const rightBytes = new Uint8Array(rightDigest);
  let difference = 0;
  for (let index = 0; index < leftBytes.length; index += 1) difference |= leftBytes[index]! ^ rightBytes[index]!;
  return difference === 0;
}

const TraitPushBodySchema = z.object({ records: z.array(z.unknown()).max(100) }).strict();
const TraitPushRecordSchema = z.object({
  customerId: z.string().min(1),
  orderCount: z.number().int().nonnegative().optional(),
  daysSinceLastOrder: z.number().int().nonnegative().optional(),
  lifetimeValue: z.number().nonnegative().optional(),
  topCategory: z.string().min(1).optional(),
  daysUntilExpectedOrder: z.number().int().optional(),
}).strict();

function hasLookupMarker(request: Request, sessionId: string): boolean {
  return cookieValue(request, 'aisles_lookup') === sessionId;
}

function defaultDecision(
  sessionId: string,
  group: 'kit' | 'control' | 'excluded',
  setCookies: string[] = [],
  background: Promise<unknown>[] = [],
  pointer: AdapterPointer = defaultPointer,
  pageType = '',
  defaultBecause?: RequestDefaultReason | null,
  adapterError?: string | null,
  traffic: Traffic = 'shopper',
  visitorHash?: string,
  assignmentUnit?: 'visitor' | 'location',
  unitHash?: string,
  cacheControl?: 'private, no-store',
): RequestDecision {
  return createRequestDecision({
    sessionId, visitorHash, assignmentUnit, unitHash, group, traffic, state: null, pointer, table: null, pageType, arms: {}, setCookies, background,
    defaultBecause, adapterError,
    ...(cacheControl === undefined ? {} : { cacheControl, cacheSegment: null }),
  });
}

class DeadlineMiss extends Error {}

export const STATE_MEMO_MAX_ENTRIES = 5_000;

interface RememberedState {
  token: string;
  expiresAt: number;
}

export interface StateMemo {
  remember(sessionId: string, token: string, state: Pick<SignedState, 'exp'>): void;
  take(sessionId: string): string | null;
  forget(sessionId: string): void;
}

export function createStateMemo(
  clientId: string,
  now: () => number,
  maxEntries = STATE_MEMO_MAX_ENTRIES,
): StateMemo {
  const entries = new Map<string, RememberedState>();
  const keyFor = (sessionId: string) => JSON.stringify([clientId, sessionId]);
  const pruneExpired = () => {
    const at = now();
    for (const [key, entry] of entries) if (entry.expiresAt <= at) entries.delete(key);
  };
  return {
    remember(sessionId, token, state) {
      pruneExpired();
      const expiresAt = Math.min(now() + SESSION_COOKIE_MAX_AGE_SECONDS * 1_000, state.exp * 1_000);
      if (expiresAt <= now()) return;
      const key = keyFor(sessionId);
      entries.delete(key);
      entries.set(key, { token, expiresAt });
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value!);
    },
    take(sessionId) {
      pruneExpired();
      const key = keyFor(sessionId);
      const entry = entries.get(key);
      if (entry === undefined) return null;
      entries.delete(key);
      entries.set(key, entry);
      return entry.token;
    },
    forget(sessionId) { entries.delete(keyFor(sessionId)); },
  };
}

const StateMissReasons = [
  'state_breaker_open',
  'lookup_marked',
  'lookup_not_found',
  'lookup_failed_classification',
  'lookup_deadline',
  'lookup_error',
  'verify_failed',
  'first_view_deadline',
  'classify_breaker_open',
] as const;
type StateMissReason = typeof StateMissReasons[number];

interface StateResult {
  token: string | null;
  adapterError: StateMissReason | null;
}

interface ClassifyResult extends StateResult {
  /** The whole edge call, past the page deadline: hosts keep it alive with waitUntil so a late state reaches the memo. */
  settled: Promise<void>;
}

async function underDeadline<Value>(
  clock: RequestHookDependencies['clock'], timeoutMs: number, call: (signal: AbortSignal) => Promise<Value>,
): Promise<Value> {
  const controller = new AbortController();
  return new Promise<Value>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => { if (!settled) { settled = true; clock.clearTimeout(timer); callback(); } };
    const timer = clock.setTimeout(() => { controller.abort(); finish(() => reject(new DeadlineMiss('timeout'))); }, timeoutMs);
    call(controller.signal).then((value) => finish(() => resolve(value)), (error: unknown) => finish(() => reject(error)));
  });
}

/** Resolves when `work` settles or the clock reaches `untilMs`, whichever comes first; never rejects. */
function settledWithin(clock: RequestHookDependencies['clock'], work: Promise<unknown>, untilMs: number): Promise<void> {
  const delayMs = untilMs - clock.now();
  if (delayMs <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => { if (!settled) { settled = true; clock.clearTimeout(timer); resolve(); } };
    const timer = clock.setTimeout(finish, delayMs);
    work.then(finish, finish);
  });
}

async function edgeErrorOf(response: Response): Promise<string | null> {
  try {
    const body = await response.json() as { error?: unknown };
    return typeof body.error === 'string' ? body.error : null;
  } catch {
    return null;
  }
}

export function createRequestHook(options: AislesRuntimeOptions, deps: RequestHookDependencies): RequestHook {
  const verifier: SignedStateVerifier = createSignedStateVerifier({ ...options.stateKeys, now: deps.clock.now, fetchJwks: deps.fetchJwks });
  const classifyBreaker: CircuitBreaker = createCircuitBreaker({ ...options.breaker, now: deps.clock.now });
  const stateBreaker: CircuitBreaker = createCircuitBreaker({ ...options.breaker, now: deps.clock.now });
  const stateMemo = createStateMemo(options.clientId, deps.clock.now);
  let assignmentSalt: Uint8Array | null = null;
  let assignment: ReturnType<typeof createAssignment> | null = null;
  const assignmentSaltFor = async () => assignmentSalt ??= await deps.resolveAssignmentSalt(options.assignmentSaltRef);
  const assignmentFor = async () => assignment ??= createAssignment(await assignmentSaltFor());
  // The remembered group is signed over the visitor and the program run, so a cookie copied from another visitor,
  // or kept from an earlier run, is refused and the unit is assigned afresh.
  const unitSignature = async (
    version: 'v2' | 'v3', visitorId: string, runKey: string, unit: 'visitor' | 'location', group: 'kit' | 'control', locationHash = '',
  ) => (await assignmentFor()).hash(
    version === 'v2'
      ? `aisles-unit:v2:${visitorId}:${runKey}:${unit}:${group}`
      : `aisles-unit:v3:${visitorId}:${runKey}:${unit}:${group}:${locationHash}`,
  );
  const markedTrafficByRequest = new WeakMap<Request, Promise<Traffic | null>>();
  const markedTrafficFor = (request: Request): Promise<Traffic | null> => {
    const cached = markedTrafficByRequest.get(request);
    if (cached !== undefined) return cached;
    const mark = (async (): Promise<Traffic | null> => {
      const header = request.headers.get('X-Aisles-Synthetic');
      if (header === null) return null;
      if (options.simulated && await verifySyntheticMark(header, {
        clientId: options.clientId,
        keys: options.simulated.keys,
        now: deps.clock.now(),
      })) return 'simulated';
      if (options.synthetic && await verifySyntheticMark(header, {
        clientId: options.clientId,
        keys: options.synthetic.keys,
        now: deps.clock.now(),
      })) return 'synthetic';
      return null;
    })();
    markedTrafficByRequest.set(request, mark);
    return mark;
  };
  const b2bFor = async (request: Request): Promise<B2BContext | null> => {
    const hostContext = options.b2bContext?.(request) ?? null;
    if (hostContext !== null) return hostContext;
    if (await markedTrafficFor(request) !== 'simulated') return null;
    return parseSimulatedB2BAccount(request.headers.get('X-Aisles-Simulated-Account'));
  };
  const botByRequest = new WeakMap<Request, Promise<boolean>>();
  const isBotFor = (request: Request): Promise<boolean> => {
    const cached = botByRequest.get(request);
    if (cached !== undefined) return cached;
    const bot = (async () => {
      if (request.headers.has('X-Aisles-Synthetic') && await markedTrafficFor(request) !== null) return false;
      const userAgent = request.headers.get('user-agent');
      return options.isBot?.(request) ?? (userAgent === null || userAgent.trim() === '' || isbot(userAgent));
    })();
    botByRequest.set(request, bot);
    return bot;
  };
  const resolveAssignment = async (request: Request, visitorId: string, holdoutShare: number, b2b: B2BContext | null) => {
    const visitorAssignment = await assignmentFor();
    const runKey = deps.pointer.current().pointer?.programRun?.runId ?? 'none';
    const locationHash = b2b !== null && b2b.signedIn && b2b.hasCompanyLocation
      ? await visitorAssignment.hash(b2b.companyLocationId)
      : undefined;
    const stored = storedUnit(request);
    // A B2B buyer with a location starts each new session under the location (ADR-0004 B2B amendment, doc 04): a stored
    // browser unit gives way when no session is running yet, never inside one, because one session must keep one group.
    const browserGivesWay = stored !== null && stored.unit === 'visitor' && locationHash !== undefined && !hadSession(request);
    if (stored !== null && !browserGivesWay) {
      const expected = await unitSignature(stored.version, visitorId, runKey, stored.unit, stored.group, stored.locationHash);
      if (await constantTimeEquals(stored.signature, expected)) {
        const retainedUnit = stored.version === 'v2' && stored.unit === 'location' && locationHash === undefined ? 'visitor' : stored.unit;
        const retainedHash = retainedUnit === 'location'
          ? stored.version === 'v3' ? stored.locationHash : locationHash
          : undefined;
        const migratedSignature = stored.version === 'v2'
          ? await unitSignature('v3', visitorId, runKey, retainedUnit, stored.group, retainedHash)
          : null;
        return {
          group: stored.group,
          assignmentUnit: retainedUnit,
          unitHash: retainedHash,
          setCookie: migratedSignature === null ? null : unitCookie(retainedUnit, stored.group, migratedSignature, retainedHash),
        };
      }
    }
    if (locationHash !== undefined) {
      const group = (await visitorAssignment.assign(`location:${locationHash}`, holdoutShare)).group;
      return {
        group,
        assignmentUnit: 'location' as const,
        unitHash: locationHash,
        setCookie: unitCookie('location', group, await unitSignature('v3', visitorId, runKey, 'location', group, locationHash), locationHash),
      };
    }
    const group = (await visitorAssignment.assign(visitorId, holdoutShare)).group;
    return { group, assignmentUnit: 'visitor' as const, unitHash: undefined, setCookie: unitCookie('visitor', group, await unitSignature('v3', visitorId, runKey, 'visitor', group)) };
  };
  // A Worker isolate refreshes the pointer only when a request reaches it, so a new or idle isolate would otherwise
  // default this request and assign its group from the brand's holdout share instead of the run's. The request waits
  // for one bounded refresh instead; the refresh itself keeps its own deadline (03 step 3). A refresh that already
  // failed is not waited on again until one succeeds, so an edge outage costs each isolate one wait, not one per request.
  const awaitedPointer = async (skip: boolean, waitUntil: number): Promise<PointerRead> => {
    const read = deps.pointer.current();
    if (skip || read.ready || options.pointerWaitMs <= 0) return read;
    if ((read.reason !== 'cold_start' && read.reason !== 'stale_pointer') || read.lastFailure !== undefined) return read;
    const refresh = deps.pointer.refreshIfDue();
    if (refresh === null) return read;
    await settledWithin(deps.clock, refresh, waitUntil);
    return deps.pointer.current();
  };
  const awaitedTable = async (pointer: AdapterPointer, skip: boolean, waitUntil: number): Promise<{ table: LayoutTable | null; load: Promise<void> | null }> => {
    const current = (): LayoutTable | null => {
      const loaded = deps.tableHolder.tableFor(pointer);
      return loaded !== null && loaded.clientId === pointer.clientId && loaded.tableVersion === pointer.tableVersion ? loaded : null;
    };
    const table = current();
    if (table !== null) return { table, load: null };
    // The holder records a failed load and waits before retrying, so the rejection is dropped here, at once: a
    // handler attached after later awaits would come too late, and a host without waitUntil would surface it as an
    // unhandled rejection.
    const load = deps.tableHolder.load(pointer).catch(() => undefined);
    if (skip || options.pointerWaitMs <= 0) return { table: null, load };
    await settledWithin(deps.clock, load, waitUntil);
    const loaded = current();
    return loaded === null ? { table: null, load } : { table: loaded, load: null };
  };
  const trafficFor = async (request: Request, sessionId: string): Promise<Traffic> => {
    const token = signedStateCookie(request);
    const checked = token === null ? null : await verifier.verify(token, options.clientId, sessionId);
    if (checked !== null) return checked.traffic;
    return await markedTrafficFor(request) ?? 'shopper';
  };
  const edge = async (path: string, body: unknown, timeout: boolean): Promise<Response> => {
    const bodyText = JSON.stringify(body);
    const secret = await deps.resolveSigningSecret(options.credential.secretRef);
    const headers = await signEdgeRequest({ method: 'POST', path, created: Math.floor(deps.clock.now() / 1_000), body: bodyText, keyId: options.credential.keyId, secret });
    const request = new Request(new URL(path, options.kitEdgeUrl), { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: bodyText });
    return timeout ? underDeadline(deps.clock, options.classifyTimeoutMs, () => deps.edgeFetch(request)) : deps.edgeFetch(request);
  };
  const configured = [
    options.clientId,
    options.kitEdgeUrl,
    options.credential.keyId,
    options.credential.secretRef,
    options.assignmentSaltRef,
  ].every((value) => value.trim().length > 0);
  const describeFact = (request: Request, pageType: string, cartAction: 'add' | 'remove' | 'none'): PageFact | null => {
    const description = options.describePage?.(request, pageType);
    if (!description) return null;
    const parsed = PageFactSchema.safeParse({
      pageType,
      productKey: description.productKey,
      categoryKey: description.categoryKey,
      searched: description.searched,
      filtered: description.filtered,
      sorted: description.sorted,
      cartAction,
      checkoutStarted: description.checkoutStarted,
      ...(description.policyPage === undefined ? {} : { policyPage: description.policyPage }),
      at: new Date(deps.clock.now()).toISOString(),
    });
    return parsed.success ? parsed.data : null;
  };
  const sendSessionEvent = async (input: {
    sessionId: string;
    visitorHash: string;
    group: 'kit' | 'control';
    traffic: Traffic;
    tableVersion: string | null;
    fact: PageFact;
  }): Promise<void> => {
    try {
      const response = await edge('/session-event', { requestId: base64Url(deps.randomBytes(16)), ...input }, false);
      if (!response.ok) {
        const error = await edgeErrorOf(response);
        console.error(JSON.stringify({ message: 'aisles session event send failed', reasonCode: `http_${response.status}`, ...(error === null ? {} : { error }) }));
      }
    } catch {
      console.error(JSON.stringify({ message: 'aisles session event send failed', reasonCode: 'network_error' }));
    }
  };
  const classify = async (
    sessionId: string,
    request: Request,
    session: {
      visitorHash: string;
      customerHash: string | null;
      group: 'kit' | 'control';
      tableVersion: string | null;
      traffic: Traffic;
      assignmentUnit: 'visitor' | 'location';
      unitHash?: string;
    },
    accountSignals: { id: string; value: string }[],
  ): Promise<ClassifyResult> => {
    if (!classifyBreaker.allow()) return { token: null, adapterError: 'classify_breaker_open', settled: Promise.resolve() };
    let settled: Promise<void> = Promise.resolve();
    try {
      const classified = edge('/classify', {
        requestId: base64Url(deps.randomBytes(16)),
        sessionId,
        signals: [...options.deriveSignals(request), ...accountSignals],
        ...session,
      }, false).then(async (response) => {
        if (!response.ok) throw new Error('edge classify failed');
        const body = await response.json() as { signedState?: unknown };
        if (typeof body.signedState !== 'string') throw new Error('missing signed state');
        const checked = await verifier.verify(body.signedState, options.clientId, sessionId);
        if (!checked) throw new Error('invalid signed state');
        stateMemo.remember(sessionId, body.signedState, checked);
        return body.signedState;
      });
      settled = classified.then(() => undefined, () => undefined);
      const token = await underDeadline(deps.clock, options.classifyTimeoutMs, () => classified);
      classifyBreaker.success();
      return { token, adapterError: null, settled };
    } catch (error) {
      if (error instanceof DeadlineMiss) classifyBreaker.neutral();
      else classifyBreaker.failure();
      return { token: null, adapterError: error instanceof DeadlineMiss ? 'first_view_deadline' : null, settled };
    }
  };
  const lookup = async (sessionId: string): Promise<StateResult & { classificationFailed: boolean }> => {
    if (!stateBreaker.allow()) return { token: null, classificationFailed: false, adapterError: 'state_breaker_open' };
    try {
      const response = await edge('/state', { requestId: base64Url(deps.randomBytes(16)), sessionId }, true);
      if (response.status === 404) { stateBreaker.success(); return { token: null, classificationFailed: false, adapterError: 'lookup_not_found' }; }
      if (response.status === 410) { stateBreaker.success(); return { token: null, classificationFailed: true, adapterError: 'lookup_failed_classification' }; }
      if (!response.ok) throw new Error('edge lookup failed');
      const body = await response.json() as { signedState?: unknown };
      if (typeof body.signedState !== 'string') throw new Error('missing signed state');
      const checked = await verifier.verify(body.signedState, options.clientId, sessionId);
      if (!checked) {
        stateBreaker.failure();
        return { token: null, classificationFailed: false, adapterError: 'verify_failed' };
      }
      stateBreaker.success();
      stateMemo.remember(sessionId, body.signedState, checked);
      return { token: body.signedState, classificationFailed: false, adapterError: null };
    } catch (error) {
      if (error instanceof DeadlineMiss) stateBreaker.neutral();
      else stateBreaker.failure();
      return { token: null, classificationFailed: false, adapterError: error instanceof DeadlineMiss ? 'lookup_deadline' : 'lookup_error' };
    }
  };
  const sendEvents = async (events: readonly EventEnvelope[]): Promise<void> => {
    if (events.length === 0) return;
    try {
      const response = await edge('/events', { events }, false);
      if (response.ok) return;
      let reasonCode = `http_${response.status}`;
      try {
        const body = await response.json() as { error?: unknown };
        if (typeof body.error === 'string') reasonCode = body.error;
      } catch {
        // The status remains the bounded reason when the edge returns no JSON reason.
      }
      console.error(JSON.stringify({ message: 'aisles event send failed', reasonCode }));
    } catch {
      console.error(JSON.stringify({ message: 'aisles event send failed', reasonCode: 'network_error' }));
    }
  };
  const handleTraits = async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/_aisles/traits') return null;
    const authorization = request.headers.get('authorization');
    const token = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : null;
    if (!options.traitsToken || token === null || !await constantTimeEquals(token, options.traitsToken)) {
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'content-type': 'application/json; charset=utf-8' } });
    }
    const body = TraitPushBodySchema.safeParse(await request.json().catch(() => undefined));
    if (!body.success) return new Response(JSON.stringify({ error: 'invalid_request' }), { status: 400, headers: { 'content-type': 'application/json; charset=utf-8' } });

    const results: { index: number; ok: boolean }[] = body.data.records.map((record, index) => ({ index, ok: false }));
    const traitBandConfig = options.traitBands;
    if (!traitBandConfig) return new Response(JSON.stringify({ results }), { headers: { 'content-type': 'application/json; charset=utf-8' } });
    const assignment = await assignmentFor();
    const records = await Promise.all(body.data.records.map(async (record, index) => {
      const parsed = TraitPushRecordSchema.safeParse(record);
      if (!parsed.success) return null;
      return { sourceIndex: index, customerHash: await assignment.hash(parsed.data.customerId), bands: bandTraits(parsed.data, traitBandConfig) };
    }));
    const validRecords = records.flatMap((record) => record === null ? [] : [record]);
    if (validRecords.length === 0) return new Response(JSON.stringify({ results }), { headers: { 'content-type': 'application/json; charset=utf-8' } });

    try {
      const response = await edge('/traits', {
        requestId: base64Url(deps.randomBytes(16)),
        traffic: await trafficFor(request, ''),
        records: validRecords.map(({ customerHash, bands }) => ({ customerHash, bands })),
      }, false);
      if (!response.ok) return new Response(JSON.stringify({ results }), { headers: { 'content-type': 'application/json; charset=utf-8' } });
      const edgeResults = await response.json() as { results?: unknown };
      if (!Array.isArray(edgeResults.results)) return new Response(JSON.stringify({ results }), { headers: { 'content-type': 'application/json; charset=utf-8' } });
      for (const edgeResult of edgeResults.results) {
        if (!edgeResult || typeof edgeResult !== 'object') continue;
        const index = (edgeResult as { index?: unknown }).index;
        const ok = (edgeResult as { ok?: unknown }).ok;
        if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= validRecords.length || typeof ok !== 'boolean') continue;
        results[validRecords[index]!.sourceIndex] = { index: validRecords[index]!.sourceIndex, ok };
      }
    } catch {
      // A CDP retries every false result. Raw values and customer IDs are never logged.
    }
    return new Response(JSON.stringify({ results }), { headers: { 'content-type': 'application/json; charset=utf-8' } });
  };
  return {
    clientId: options.clientId,
    requestId: () => base64Url(deps.randomBytes(16)),
    expiresAt: (recordAt) => measurementExpiresAt(options.measurement, recordAt),
    sendEvents,
    async sessionPageFact(request, decision, cartAction = 'none') {
      if (!configured || decision.group === 'excluded' || decision.pageType === '' || decision.visitorHash === undefined || await isBotFor(request)) return;
      const consent = prepareConsentAndCookies(request, {
        now: deps.clock.now, randomBytes: deps.randomBytes, consent: options.consent, isPrefetch: options.isPrefetch,
      });
      if (consent.consent === 'denied' || consent.isPrefetch) return;
      try {
        const fact = describeFact(request, decision.pageType, cartAction);
        if (fact === null) return;
        await sendSessionEvent({
          sessionId: decision.sessionId,
          visitorHash: decision.visitorHash,
          group: decision.group,
          traffic: decision.traffic ?? 'shopper',
          tableVersion: decision.pointer.tableVersion,
          fact,
        });
      } catch {
        // Page facts never make the rendered response fail.
      }
    },
    async sessionCartAction(request, cartAction) {
      if (!configured || await isBotFor(request) || options.consent(request) === 'denied' || !hadSession(request)) return;
      const isPrefetch = options.isPrefetch?.(request) ?? (request.headers.get('sec-purpose') ?? '').split(',').some((token) => token.trim().toLowerCase() === 'prefetch');
      if (isPrefetch) return;
      try {
        const pageType = options.pageTypeOf(new URL(request.url));
        const visitorId = existingVisitorId(request, deps.clock.now());
        const sessionId = cookieValue(request, 'aisles_sid');
        if (pageType === null || visitorId === null || sessionId === null) return;
        const b2b = await b2bFor(request);
        const assignmentContext = await resolveAssignment(request, visitorId, deps.pointer.current().pointer?.programRun?.holdoutShare ?? options.holdoutShare, b2b);
        const fact = describeFact(request, pageType, cartAction);
        if (fact === null) return;
        await sendSessionEvent({
          sessionId,
          visitorHash: await (await assignmentFor()).hash(visitorId),
          group: assignmentContext.group,
          traffic: await trafficFor(request, sessionId),
          tableVersion: deps.pointer.current().pointer?.tableVersion ?? null,
          fact,
        });
      } catch {
        // Bag requests continue when an optional session fact cannot be delivered.
      }
    },
    async handleSignals(request) {
      const url = new URL(request.url);
      if (request.method !== 'POST' || url.pathname !== '/_aisles/signals') return null;
      if (await isBotFor(request)) return new Response(null, { status: 204 });
      if (options.consent(request) === 'denied') return new Response(null, { status: 204 });
      const sessionId = cookieValue(request, 'aisles_sid');
      if (sessionId === null || !hadSession(request)) return new Response(null, { status: 204 });
      const lookedUp = await lookup(sessionId);
      if (lookedUp.token === null || lookedUp.token === signedStateCookie(request)) return new Response(null, { status: 204 });
      return new Response(null, { status: 204, headers: { 'set-cookie': stateCookie(lookedUp.token) } });
    },
    handleTraits,
    async cartEvent(request, cartKey) {
      if (!configured) return null;
      try {
        if (await isBotFor(request)) return null;
        if (options.consent(request) === 'denied') return null;
        const visitorId = existingVisitorId(request, deps.clock.now());
        if (visitorId === null) return null;
        const salt = await assignmentSaltFor();
        const b2b = await b2bFor(request);
        const assignmentContext = await resolveAssignment(request, visitorId, deps.pointer.current().pointer?.programRun?.holdoutShare ?? options.holdoutShare, b2b);
        const atMs = deps.clock.now();
        const at = new Date(atMs).toISOString();
        const event: CartLink = {
          clientId: options.clientId,
          joinToken: base64Url(deps.randomBytes(16)),
          cartKey: cartKey === null ? null : await hashCartKey(salt, cartKey),
          visitorHash: await (await assignmentFor()).hash(visitorId),
          assignmentUnit: assignmentContext.assignmentUnit,
          ...(assignmentContext.unitHash === undefined ? {} : { unitHash: assignmentContext.unitHash }),
          // Remove this fallback after all deployed edges parse programRun.
          group: assignmentContext.group,
          traffic: await trafficFor(request, cookieValue(request, 'aisles_sid') ?? ''),
          at,
          deleteAfter: new Date(atMs + options.measurement.conversionWindowDays * 24 * 60 * 60 * 1_000).toISOString(),
          expiresAt: measurementExpiresAt(options.measurement, at),
        };
        return {
          joinToken: event.joinToken,
          writeTo: { carrier: 'cart_attribute', key: '__aisles_join' },
          background: sendEvents([{ kind: 'cart_link', event }]),
        };
      } catch {
        return null;
      }
    },
    async handle(request) {
    let fallbackSessionId = '';
    let fallbackGroup: 'kit' | 'control' = 'control';
    let fallbackCookies: string[] = [];
    let fallbackPointer = defaultPointer;
    let fallbackPageType = '';
    let fallbackVisitorHash: string | undefined;
    let fallbackAssignmentUnit: 'visitor' | 'location' | undefined;
    let fallbackUnitHash: string | undefined;
    let fallbackCacheControl: 'private, no-store' | undefined;
    try {
      if (await isBotFor(request)) return defaultDecision('', 'excluded');
      const cookies = prepareConsentAndCookies(request, { now: deps.clock.now, randomBytes: deps.randomBytes, consent: options.consent, isPrefetch: options.isPrefetch });
      if (cookies.visitorId === null || cookies.sessionId === null) return defaultDecision('', 'excluded');
      const lookupMarked = hasLookupMarker(request, cookies.sessionId);
      const sessionCookies = [
        ...cookies.setCookies,
        ...(lookupMarked ? [lookupCookie(cookies.sessionId)] : []),
      ];
      fallbackSessionId = cookies.sessionId;
      fallbackCookies = sessionCookies;
      const waitUntil = deps.clock.now() + options.pointerWaitMs;
      const pointerRead = await awaitedPointer(cookies.isPrefetch, waitUntil);
      // Remove this fallback after all deployed edges parse programRun.
      const holdoutShare = pointerRead.pointer?.programRun?.holdoutShare ?? options.holdoutShare;
      const visitorAssignment = await assignmentFor();
      const b2b = await b2bFor(request);
      const assignmentContext = await resolveAssignment(request, cookies.visitorId, holdoutShare, b2b);
      const group = assignmentContext.group;
      const assignedSessionCookies = [
        ...sessionCookies,
        ...(assignmentContext.setCookie === null ? [] : [assignmentContext.setCookie]),
      ];
      const visitorHash = await visitorAssignment.hash(cookies.visitorId);
      fallbackVisitorHash = visitorHash;
      fallbackCookies = assignedSessionCookies;
      fallbackAssignmentUnit = assignmentContext.assignmentUnit;
      fallbackUnitHash = assignmentContext.unitHash;
      fallbackCacheControl = b2b === null ? undefined : 'private, no-store';
      const traffic = await trafficFor(request, cookies.sessionId);
      const configuredCustomerId = options.customerId?.(request) ?? null;
      const customerId = configuredCustomerId ?? (traffic === 'simulated' ? request.headers.get('X-Aisles-Simulated-Customer') : null);
      const customerHash = customerId === null ? null : await visitorAssignment.hash(customerId);
      fallbackGroup = group;
      const refresh = deps.pointer.refreshIfDue();
      fallbackPointer = pointerRead.pointer ?? defaultPointer;
      const classifySession = {
        visitorHash,
        assignmentUnit: assignmentContext.assignmentUnit,
        ...(assignmentContext.unitHash === undefined ? {} : { unitHash: assignmentContext.unitHash }),
        customerHash,
        group,
        tableVersion: pointerRead.pointer?.tableVersion ?? null,
        traffic,
      };
      const accountSignals = b2b === null ? [] : bandAccount(b2b);
      const background = refresh === null ? [] : [refresh];
      const pageType = options.pageTypeOf(new URL(request.url));
      fallbackPageType = pageType ?? '';
      if (!pointerRead.ready || pageType === null) {
        const pointerReason = pointerRead.ready ? null : pointerRead.reason;
        const classifyColdFirstView = pointerReason !== null
          && (pointerReason === 'cold_start' || pointerReason === 'stale_pointer')
          && pageType !== null
          && !cookies.isPrefetch
          && !hadSession(request);
        return defaultDecision(
          cookies.sessionId,
          group,
          assignedSessionCookies,
          [...background, ...(classifyColdFirstView ? [classify(cookies.sessionId, request, classifySession, accountSignals).then((result) => result.settled)] : [])],
          pointerRead.pointer ?? defaultPointer,
          pageType ?? '',
          // The holder's own reason is kept, so a pointer that never loaded is not read as a missing table.
          group === 'kit' ? pointerReason ?? 'no_table' : undefined,
          undefined,
          classifySession.traffic,
          visitorHash, assignmentContext.assignmentUnit, assignmentContext.unitHash, fallbackCacheControl,
        );
      }
      const { table, load: tableLoad } = await awaitedTable(pointerRead.pointer, cookies.isPrefetch, waitUntil);
      let token = signedStateCookie(request);
      let checked = token ? await verifier.verify(token, options.clientId, cookies.sessionId) : null;
      let classificationFailed = false;
      let stateMissReason: StateMissReason | null = null;
      let classifySettled: Promise<void> | null = null;
      if (checked === null && !cookies.isPrefetch) {
        if (!hadSession(request)) {
          if (group === 'control') {
            return defaultDecision(
              cookies.sessionId,
              group,
              assignedSessionCookies,
              [classify(cookies.sessionId, request, classifySession, accountSignals).then((result) => result.settled)],
              pointerRead.pointer,
              pageType,
              undefined,
              undefined,
              classifySession.traffic,
              visitorHash, assignmentContext.assignmentUnit, assignmentContext.unitHash, fallbackCacheControl,
            );
          }
          const classified = await classify(cookies.sessionId, request, classifySession, accountSignals);
          token = classified.token;
          stateMissReason = classified.adapterError;
          classifySettled = classified.settled;
        } else if (group === 'kit') {
          const remembered = stateMemo.take(cookies.sessionId);
          if (remembered !== null) {
            token = remembered;
            checked = await verifier.verify(token, options.clientId, cookies.sessionId);
            if (checked === null) {
              stateMemo.forget(cookies.sessionId);
              token = null;
            }
          }
          if (checked === null && lookupMarked) {
            stateMissReason = 'lookup_marked';
          } else if (checked === null) {
            const lookedUp = await lookup(cookies.sessionId);
            token = lookedUp.token;
            classificationFailed = lookedUp.classificationFailed;
            stateMissReason = lookedUp.adapterError;
          }
        }
        if (checked === null) checked = token ? await verifier.verify(token, options.clientId, cookies.sessionId) : null;
      }
      const setCookies = [
        ...assignedSessionCookies,
        ...(classificationFailed ? [lookupCookie(cookies.sessionId)] : []),
        ...(checked !== null && token !== null && token !== signedStateCookie(request) ? [stateCookie(token)] : []),
      ];
      // Control visitors get no arm. Their segment is always 'default', so no output of this hook shows an arm
      // today; a break-check on 2026-09-27 confirmed no test can fail here. Test it on the exposure record (step 9),
      // which records arms.
      const arms = group === 'kit' && pointerRead.pointer.program === 'on' && table !== null
        ? Object.fromEntries(await Promise.all(resolvedActiveZoneTests({ pointer: pointerRead.pointer, pageType, table }).map(async ({ runId }) => [runId, await (await assignmentFor()).armFor(cookies.visitorId!, runId)] as const)))
        : {};
      return createRequestDecision({
        sessionId: cookies.sessionId, visitorHash, assignmentUnit: assignmentContext.assignmentUnit, unitHash: assignmentContext.unitHash, group, traffic: checked?.traffic ?? classifySession.traffic, state: checked?.state ?? null, pointer: pointerRead.pointer,
        table, pageType, arms, setCookies, background: [...background, ...(tableLoad === null ? [] : [tableLoad]), ...(classifySettled === null ? [] : [classifySettled])],
        adapterError: checked === null && group === 'kit' ? stateMissReason : null,
        ...(fallbackCacheControl === undefined ? {} : { cacheControl: fallbackCacheControl, cacheSegment: null }),
      });
    } catch { return defaultDecision(fallbackSessionId, fallbackGroup, fallbackCookies, [], fallbackPointer, fallbackPageType, undefined, undefined, 'shopper', fallbackVisitorHash, fallbackAssignmentUnit, fallbackUnitHash, fallbackCacheControl); }
    },
  };
}
