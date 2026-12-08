import { z } from 'zod';

import type { IntentStateId } from '../contracts/brand-config.js';
import type { BrandConfig } from '../contracts/brand-config.js';
import { ClassifyResultSchema, type BudgetHandle, type ClassifyResult, type DecisionProvider } from '../contracts/decision-provider.js';
import { measurementExpiresAt, TrafficSchema, type Traffic } from '../contracts/events.js';
import { runUnderSpendGuard } from '../compile/spend-guard.js';
import { PageFactSchema, sessionBands } from '../signals/in-session.js';
import type { LayoutTable } from '../contracts/layout-table-and-pointer.js';
import type { CommerceConnector } from '../contracts/commerce-connector.js';
import type { WarehouseOrderClientSettings } from './warehouse-feed.js';
import type { PointerStore } from '../pointer/store.js';
import { REPLAY_WINDOW_MS, verifyEdgeRequest, type LookupEdgeKey } from './auth.js';
import { handleClassify, knownSignals } from './classify.js';
import { handleTraits, type TraitStore } from './traits.js';
import { handleEventIngest, queuedEvent, queuedOrderEvent, type EventQueue } from './events.js';
import type { ReplayGuard } from './replay.js';
import {
  isStoredClassificationFailure,
  type SessionStateNamespace,
  type SessionStateStub,
  type StoredSessionResult,
} from './session-state.js';
import type { StateSigner } from './state-signer.js';

const SESSION_DURATION_SECONDS = 30 * 60;
const CLASSIFY_TIMEOUT_MS = 1_000;

const EdgeStateRequestSchema = z.object({
  requestId: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
  sessionId: z.string(),
});

const SuccessfulClassifySchema = z.object({
  state: z.string(),
  probabilities: z.record(z.string(), z.number()),
  certainty: z.number(),
  configVersion: z.string(),
  traffic: TrafficSchema.optional(),
});

const FailedClassifySchema = z.object({
  state: z.null(),
  fallback: z.enum(['timeout', 'aborted', 'provider_failed', 'invalid_output']),
});

const SessionEventRequestSchema = z.object({
  requestId: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
  sessionId: z.string(),
  fact: PageFactSchema,
  visitorHash: z.string().min(1),
  group: z.enum(['kit', 'control']),
  traffic: TrafficSchema,
  tableVersion: z.string().min(1).nullable(),
}).strict();

export interface SignedStatePayload {
  clientId: string;
  sessionId: string;
  state: IntentStateId;
  p: number;
  configVersion: string;
  providerVersion: string;
  traffic: Traffic;
  iat: number;
  exp: number;
}

export interface EdgeServices {
  lookupKey: LookupEdgeKey;
  activeConfig(clientId: string): BrandConfig | Promise<BrandConfig>;
  provider: DecisionProvider;
  budget(clientId: string): BudgetHandle | Promise<BudgetHandle>;
  sessions: SessionStateNamespace;
  replayGuard: ReplayGuard;
  signer: StateSigner;
  pointers: PointerStore;
  layoutTable(clientId: string, tableVersion: string): LayoutTable | null | Promise<LayoutTable | null>;
  events: EventQueue;
  traitStore?: TraitStore;
  shopifyConnector?(clientId: string): CommerceConnector | undefined;
  shopifyClientIds?(): readonly string[];
  warehouseClientSettings?(): Readonly<Record<string, WarehouseOrderClientSettings>>;
  assignmentSalt?(clientId: string): Uint8Array | undefined;
  clientKind?(clientId: string): 'client' | 'reference';
}

const loggedSimulatedTrafficRefusals = new Set<string>();

function allowTraffic(services: EdgeServices, clientId: string, traffic: Traffic): boolean {
  if (traffic !== 'simulated' || (services.clientKind?.(clientId) ?? 'client') === 'reference') return true;
  if (!loggedSimulatedTrafficRefusals.has(clientId)) {
    loggedSimulatedTrafficRefusals.add(clientId);
    console.error(JSON.stringify({ message: 'simulated traffic refused for client store', clientId }));
  }
  return false;
}

type UsageBudget = BudgetHandle & {
  recordUsage?(usage: NonNullable<ClassifyResult['usage']>): void | Promise<void>;
};

async function recordUsageQuietly(budget: BudgetHandle, usage: ClassifyResult['usage']): Promise<void> {
  if (!usage || !('recordUsage' in budget) || typeof budget.recordUsage !== 'function') return;
  try {
    await (budget as UsageBudget).recordUsage?.(usage);
  } catch {
    // The call was already reserved. Usage observability must not discard the classification result.
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function signedState(
  clientId: string,
  sessionId: string,
  result: StoredSessionResult,
  now: number,
): SignedStatePayload {
  const issuedAt = Math.floor(now / 1_000);
  return {
    clientId,
    sessionId,
    state: result.state,
    p: result.certainty,
    configVersion: result.configVersion,
    providerVersion: result.provider.version,
    traffic: result.traffic,
    iat: issuedAt,
    exp: issuedAt + SESSION_DURATION_SECONDS,
  };
}

async function handleEdgeClassify(request: Request, services: EdgeServices): Promise<Response> {
  const now = Date.now();
  const input = await request.clone().json().catch(() => null) as {
    signals?: { id: string; value: string }[];
    group?: 'kit' | 'control';
    traffic?: Traffic;
  } | null;
  let session: SessionStateStub | undefined;
  let sessionClientId: string | undefined;
  let claimedSessionId: string | undefined;
  const response = await handleClassify(request, {
    lookupKey: services.lookupKey,
    replayGuard: services.replayGuard,
    activeConfig: services.activeConfig,
    traitStore: services.traitStore,
    provider: async () => services.provider,
    budget: services.budget,
    now,
    timeoutMs: CLASSIFY_TIMEOUT_MS,
    allowTraffic: (clientId, traffic) => allowTraffic(services, clientId, traffic),
    claimLanding: async (clientId, sessionId) => {
      sessionClientId = clientId;
      claimedSessionId = sessionId;
      session = services.sessions.getByName(`${clientId}:${sessionId}`);
      return session.claimLanding();
    },
    recordSession: async (record) => {
      await services.events.sendBatch([{
        body: queuedEvent(record.clientId, { kind: 'session_record', event: record }),
        contentType: 'json',
      }]);
    },
  });
  if (!response.ok || !session || !sessionClientId || !claimedSessionId) return response;

  const body = await response.clone().json();
  const classified = SuccessfulClassifySchema.safeParse(body);
  if (!classified.success) {
    if (FailedClassifySchema.safeParse(body).success) await session.storeFailed(Date.now());
    return response;
  }

  const result: StoredSessionResult = {
    state: classified.data.state,
    certainty: classified.data.certainty,
    probabilities: classified.data.probabilities,
    configVersion: classified.data.configVersion,
    provider: { id: services.provider.id, version: services.provider.version },
    traffic: classified.data.traffic ?? 'shopper',
    classifiedAt: Date.now(),
  };
  await session.store(result, input?.signals && input.group
    ? { landingSignals: input.signals, group: input.group, traffic: input.traffic ?? 'shopper' }
    : undefined);

  const token = await services.signer.sign(signedState(
    sessionClientId,
    claimedSessionId,
    result,
    now,
  ));
  return json({
    state: result.state,
    certainty: result.certainty,
    signedState: token,
    traffic: result.traffic,
  });
}

async function callUnderDeadline<Value>(timeoutMs: number, call: (signal: AbortSignal) => Promise<Value>): Promise<Value> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject('timeout'); }, timeoutMs);
  });
  try {
    return await Promise.race([call(controller.signal), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function handleSessionEvent(request: Request, services: EdgeServices): Promise<Response> {
  const now = Date.now();
  const authenticated = await verifyEdgeRequest(request, services.lookupKey, now);
  if (!authenticated.ok) return json({ error: authenticated.reason }, 401);

  const parsed = SessionEventRequestSchema.safeParse(await request.clone().json());
  if (!parsed.success) return json({ error: 'invalid_request' }, 400);
  const body = parsed.data;
  if (!allowTraffic(services, authenticated.clientId, body.traffic)) return json({ error: 'simulated_traffic_not_allowed' }, 400);
  const expiresAt = authenticated.created * 1_000 + REPLAY_WINDOW_MS;
  const session = services.sessions.getByName(`${authenticated.clientId}:${body.sessionId}`);
  const claimed = await session.claimAndReadSnapshot(body.requestId, expiresAt);
  if (claimed.replayed) return json({ error: 'replayed_request' }, 409);
  const before = claimed.snapshot;
  if (!before.landing) {
    await session.appendFact(body.fact);
    return json({ reclassified: false });
  }
  if (before.group !== body.group || before.traffic !== body.traffic) return json({ error: 'session_context_mismatch' }, 409);
  const snapshot = await session.appendFact(body.fact);

  let config: BrandConfig;
  try {
    config = await services.activeConfig(authenticated.clientId);
  } catch {
    return json({ error: 'edge_not_configured' }, 503);
  }
  if (config.clientId !== authenticated.clientId) return json({ reclassified: false });
  if (!config.signals.some(({ atLanding }) => !atLanding)) return json({ reclassified: false });

  // The added policy-page band stays inert for older reviewed configurations. Keep the existing
  // vocabulary check for every other band and for all incoming landing signals.
  const policyPagesDeclared = config.signals.some(({ id, atLanding }) => id === 'policy_pages' && !atLanding);
  const bands = sessionBands(snapshot.facts)
    .filter(({ id }) => id !== 'policy_pages' || policyPagesDeclared)
    .map(({ id, value }) => ({ id, value }));
  const checkedSignals = knownSignals([...snapshot.landingSignals, ...bands], config);
  if (!checkedSignals.ok) return json({ error: 'invalid_signals', ids: checkedSignals.ids }, 400);
  const reclassification = await session.beginReclassification(bands);
  if (!reclassification) return json({ reclassified: false });

  try {
    const budget = await services.budget(authenticated.clientId);
    const guarded = await runUnderSpendGuard(
      budget,
      () => callUnderDeadline(CLASSIFY_TIMEOUT_MS, (signal) => services.provider.classify({
        clientId: authenticated.clientId,
        configVersion: config.configVersion,
        states: config.intentStates.map(({ id, testSentence }) => ({ id, testSentence })),
        signals: checkedSignals.signals,
      }, { timeoutMs: CLASSIFY_TIMEOUT_MS, signal, budget })),
    );
    if (!guarded.ok) return json({ reclassified: false });
    const classified = ClassifyResultSchema.safeParse(guarded.value);
    if (!classified.success) return json({ reclassified: false });
    await recordUsageQuietly(budget, classified.data.usage);
    const state = classified.data.certainty < config.unclearBelow ? 'unclear' : classified.data.state;
    const result: StoredSessionResult = {
      state,
      certainty: classified.data.certainty,
      probabilities: classified.data.probabilities,
      configVersion: config.configVersion,
      provider: { id: services.provider.id, version: services.provider.version },
      traffic: reclassification.traffic,
      classifiedAt: now,
    };
    const at = new Date(now).toISOString();
    await services.events.sendBatch([{
      body: queuedEvent(authenticated.clientId, {
        kind: 'reclassification',
        event: {
          clientId: authenticated.clientId,
          sessionId: body.sessionId,
          from: reclassification.current.state,
          to: state,
          probabilities: classified.data.probabilities,
          traffic: reclassification.traffic,
          ...(classified.data.usage ? { usage: classified.data.usage } : {}),
          at,
          expiresAt: measurementExpiresAt(config.measurement, at),
        },
      }),
      contentType: 'json',
    }]);
    await session.completeReclassification(result, reclassification.claimToken);
    return json({ reclassified: true });
  } catch {
    return json({ reclassified: false });
  }
}

async function handleEdgeState(request: Request, services: EdgeServices): Promise<Response> {
  const now = Date.now();
  const authenticated = await verifyEdgeRequest(request, services.lookupKey, now);
  if (!authenticated.ok) return json({ error: authenticated.reason }, 401);

  const parsed = EdgeStateRequestSchema.safeParse(await request.clone().json());
  if (!parsed.success) return json({ error: 'invalid_request' }, 400);

  const expiresAt = authenticated.created * 1_000 + REPLAY_WINDOW_MS;
  const claimed = await services.sessions
    .getByName(`${authenticated.clientId}:${parsed.data.sessionId}`)
    .claimAndRead(parsed.data.requestId, expiresAt);
  if (claimed.replayed) return json({ error: 'replayed_request' }, 409);
  const { result } = claimed;
  if (!result) return json({ error: 'state_not_found' }, 404);
  if (isStoredClassificationFailure(result)) return json({ error: 'classification_failed' }, 410);

  const token = await services.signer.sign(signedState(
    authenticated.clientId,
    parsed.data.sessionId,
    result,
    now,
  ));
  return json({ signedState: token });
}

async function authenticateTableRead(request: Request, services: EdgeServices): Promise<string | Response> {
  const authenticated = await verifyEdgeRequest(request, services.lookupKey, Date.now());
  return authenticated.ok ? authenticated.clientId : json({ error: authenticated.reason }, 401);
}

async function handlePointerRead(request: Request, services: EdgeServices): Promise<Response> {
  const clientId = await authenticateTableRead(request, services);
  if (clientId instanceof Response) return clientId;

  const pointer = await services.pointers.read(clientId);
  return pointer === null ? new Response('not found', { status: 404 }) : json(pointer);
}

async function handleTableRead(request: Request, services: EdgeServices, tableVersion: string): Promise<Response> {
  const clientId = await authenticateTableRead(request, services);
  if (clientId instanceof Response) return clientId;

  let table: LayoutTable | null;
  try {
    table = await services.layoutTable(clientId, tableVersion);
  } catch {
    return json({ error: 'edge_not_configured' }, 503);
  }
  return table === null
    ? new Response('not found', { status: 404 })
    : new Response(JSON.stringify(table), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'private, max-age=31536000, immutable',
      },
    });
}

export async function handleShopifyWebhook(
  request: Request,
  services: Pick<EdgeServices, 'events' | 'shopifyConnector'>,
  clientId: string,
): Promise<Response> {
  const connector = services.shopifyConnector?.(clientId);
  if (!connector) return new Response(null, { status: 401 });

  let event;
  try {
    event = await connector.verifyWebhook(request);
  } catch {
    return new Response(null, { status: 401 });
  }
  if (!event || event.platform !== 'shopify') return new Response(null, { status: 401 });
  if (event.topic !== 'orders/create' && event.topic !== 'orders/updated') return new Response(null, { status: 200 });

  try {
    await services.events.sendBatch([{
      body: queuedOrderEvent(clientId, {
        orderRef: event.resourceId,
        topic: event.topic,
        dedupeKey: event.dedupeKey,
      }),
      contentType: 'json',
    }]);
  } catch {
    return new Response(null, { status: 503 });
  }
  return new Response(null, { status: 200 });
}

export function handleEdgeRequest(request: Request, services: EdgeServices): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (request.method === 'POST' && pathname === '/classify') return handleEdgeClassify(request, services);
  if (request.method === 'POST' && pathname === '/session-event') return handleSessionEvent(request, services);
  if (request.method === 'POST' && pathname === '/state') return handleEdgeState(request, services);
  if (request.method === 'POST' && pathname === '/events') {
    return handleEventIngest(request, {
      lookupKey: services.lookupKey,
      queue: services.events,
      now: Date.now(),
      allowTraffic: (clientId, traffic) => allowTraffic(services, clientId, traffic),
    });
  }
  if (request.method === 'POST' && pathname === '/traits') {
    if (!services.traitStore) return Promise.resolve(json({ error: 'edge_not_configured' }, 503));
    return handleTraits(request, {
      lookupKey: services.lookupKey,
      replayGuard: services.replayGuard,
      activeConfig: services.activeConfig,
      traitStore: services.traitStore,
      now: Date.now(),
      allowTraffic: (clientId, traffic) => allowTraffic(services, clientId, traffic),
    });
  }
  const shopifyWebhook = request.method === 'POST' ? /^\/webhooks\/shopify\/([^/]+)$/.exec(pathname) : null;
  if (shopifyWebhook) return handleShopifyWebhook(request, services, decodeURIComponent(shopifyWebhook[1]!));
  if (request.method === 'GET' && pathname === '/tables/pointer') return handlePointerRead(request, services);
  if (request.method === 'GET' && pathname === '/.well-known/jwks.json') return Promise.resolve(json(services.signer.jwks()));
  const table = request.method === 'GET' ? /^\/tables\/([^/]+)$/.exec(pathname) : null;
  if (table) return handleTableRead(request, services, decodeURIComponent(table[1]!));
  return Promise.resolve(new Response('not found', { status: 404 }));
}
