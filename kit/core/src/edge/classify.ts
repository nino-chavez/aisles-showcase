import { z } from 'zod';

import type { BrandConfig } from '../contracts/brand-config.js';
import { measurementExpiresAt, type SessionRecord, type Traffic } from '../contracts/events.js';
import {
  ClassifyResultSchema,
  ProviderFailureSchema,
  type BudgetHandle,
  type ClassifyResult,
  type DecisionProvider,
  type ProviderFailure,
} from '../contracts/decision-provider.js';
import { runUnderSpendGuard } from '../compile/spend-guard.js';
import { REPLAY_WINDOW_MS, verifyEdgeRequest, type LookupEdgeKey } from './auth.js';
import type { ReplayGuard } from './replay.js';
import { traitsKey, type TraitStore } from './traits.js';

const EdgeClassifyRequestSchema = z.object({
  requestId: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
  sessionId: z.string(),
  signals: z.array(z.object({ id: z.string(), value: z.string() })),
  // Optional so an adapter older than these fields still classifies during a rollout in either order; its
  // session simply writes no SessionRecord (04 §6).
  visitorHash: z.string().min(1).optional(),
  assignmentUnit: z.enum(['visitor', 'location']).optional(),
  unitHash: z.string().min(1).optional(),
  customerHash: z.string().min(1).nullable().optional(),
  group: z.enum(['kit', 'control']).optional(),
  traffic: z.enum(['shopper', 'synthetic', 'simulated']).optional(),
  tableVersion: z.string().min(1).nullable().optional(),
});

type EdgeClassifyRequest = z.infer<typeof EdgeClassifyRequestSchema>;

export type EdgeSessionRecord = SessionRecord;

export interface HandleClassifyDependencies {
  lookupKey: LookupEdgeKey;
  replayGuard: ReplayGuard;
  activeConfig(clientId: string): BrandConfig | Promise<BrandConfig>;
  provider(clientId: string): DecisionProvider | Promise<DecisionProvider>;
  budget(clientId: string): BudgetHandle | Promise<BudgetHandle>;
  now: number | (() => number);
  timeoutMs: number;
  claimLanding?(clientId: string, sessionId: string): boolean | Promise<boolean>;
  allowTraffic?(clientId: string, traffic: Traffic): boolean;
  traitStore?: TraitStore;
  recordSession(record: EdgeSessionRecord): void | Promise<void>;
}

type FallbackReason = ProviderFailure | 'configuration_mismatch';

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

function currentTime(now: HandleClassifyDependencies['now']): number {
  return typeof now === 'function' ? now() : now;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function fallback(reason: FallbackReason): Response {
  return json({ state: null, fallback: reason });
}

function providerFailure(error: unknown): ProviderFailure {
  const parsed = ProviderFailureSchema.safeParse(error);
  return parsed.success ? parsed.data : 'provider_failed';
}

function sessionOutcome(reason: ProviderFailure): 'timeout' | 'error' | 'budget_refused' {
  if (reason === 'timeout' || reason === 'aborted') return 'timeout';
  if (reason === 'budget_refused') return 'budget_refused';
  return 'error';
}

// A stored-trait read shares the landing's classify deadline with the model call, so it gets its own bound: a slow
// KV read classifies without traits instead of spending the model's time. 50 ms was too short live (2026-09-30):
// each customer's key is read rarely, so the read is usually cold, and every signed-in landing timed out. The page
// waits at most the adapter's classify deadline either way, so a longer read only delays the state the next view uses.
export const TRAIT_LOOKUP_TIMEOUT_MS = 200;

function logTraitLookup(reasonCode: 'timeout' | 'kv_error' | 'invalid_stored_bands'): void {
  console.error(JSON.stringify({ message: 'aisles trait lookup skipped', reasonCode }));
}

// Awaited, not left floating: on Workers a promise nothing waits on can be cut off when the request ends, and
// the send is a queue write of a few milliseconds. A failure is swallowed so storage never blocks the response.
async function recordQuietly(
  recordSession: HandleClassifyDependencies['recordSession'],
  record: EdgeSessionRecord,
): Promise<void> {
  try {
    await recordSession(record);
  } catch {
    // Measurement storage is outside the storefront response path.
  }
}

async function callUnderDeadline<Value>(
  timeoutMs: number,
  call: (signal: AbortSignal) => Promise<Value>,
): Promise<Value> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject('timeout');
    }, timeoutMs);
  });

  try {
    return await Promise.race([call(controller.signal), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function knownSignals(
  requestedSignals: readonly { id: string; value: string }[],
  config: BrandConfig,
): { ok: true; signals: { id: string; value: string; meaning: string }[] } | { ok: false; ids: string[] } {
  const definitions = new Map(config.signals.map((signal) => [signal.id, signal]));
  const offendingIds = new Set<string>();
  const signals = requestedSignals.flatMap((signal) => {
    const definition = definitions.get(signal.id);
    if (!definition || !definition.values.includes(signal.value)) {
      offendingIds.add(signal.id);
      return [];
    }
    return [{ ...signal, meaning: definition.meaning }];
  });
  return offendingIds.size === 0
    ? { ok: true, signals }
    : { ok: false, ids: [...offendingIds] };
}

export async function handleClassify(request: Request, deps: HandleClassifyDependencies): Promise<Response> {
  const startedAt = currentTime(deps.now);
  const authenticated = await verifyEdgeRequest(request, deps.lookupKey, startedAt);
  if (!authenticated.ok) return json({ error: authenticated.reason }, 401);

  let body: EdgeClassifyRequest;
  try {
    body = EdgeClassifyRequestSchema.parse(await request.json());
  } catch {
    return json({ error: 'invalid_request' }, 400);
  }
  if (body.traffic === 'simulated' && deps.allowTraffic && !deps.allowTraffic(authenticated.clientId, body.traffic)) {
    return json({ error: 'simulated_traffic_not_allowed' }, 400);
  }

  const expiresAt = authenticated.created * 1_000 + REPLAY_WINDOW_MS;
  if (!await deps.replayGuard.claim(authenticated.clientId, body.requestId, expiresAt)) {
    return json({ error: 'replayed_request' }, 409);
  }
  if (deps.claimLanding && !await deps.claimLanding(authenticated.clientId, body.sessionId)) {
    return json({ error: 'landing_already_classified' }, 409);
  }

  let config: BrandConfig;
  try {
    config = await deps.activeConfig(authenticated.clientId);
  } catch {
    return json({ error: 'edge_not_configured' }, 503);
  }
  if (config.clientId !== authenticated.clientId) return fallback('configuration_mismatch');

  let storedTraits: { id: string; value: string }[] = [];
  if (body.customerHash && deps.traitStore) {
    try {
      const serialized = await callUnderDeadline(Math.min(deps.timeoutMs, TRAIT_LOOKUP_TIMEOUT_MS), () => deps.traitStore!.get(traitsKey(authenticated.clientId, body.customerHash!)));
      if (serialized !== null) {
        const parsed = z.array(z.object({ id: z.string(), value: z.string() }).strict()).safeParse(JSON.parse(serialized));
        if (!parsed.success) logTraitLookup('invalid_stored_bands');
        else {
          const landingExternal = new Map(config.signals
            .filter(({ family, atLanding }) => family === 'external' && atLanding)
            .map((signal) => [signal.id, signal]));
          storedTraits = parsed.data.filter(({ id, value }) => landingExternal.get(id)?.values.includes(value));
        }
      }
    } catch (error) {
      logTraitLookup(error === 'timeout' ? 'timeout' : 'kv_error');
    }
  }

  const requestedSignals = [...body.signals, ...storedTraits];
  const checkedSignals = knownSignals(requestedSignals, config);
  if (!checkedSignals.ok) return json({ error: 'invalid_signals', ids: checkedSignals.ids }, 400);

  const provider = await deps.provider(authenticated.clientId);
  const budget = await deps.budget(authenticated.clientId);
  const { visitorHash, assignmentUnit, unitHash, customerHash, group, tableVersion, traffic = 'shopper' } = body;
  const recordLanding = async (landing: EdgeSessionRecord['landing']): Promise<void> => {
    if (visitorHash === undefined || customerHash === undefined || group === undefined || tableVersion === undefined) return;
    await recordQuietly(deps.recordSession, {
      clientId: authenticated.clientId,
      sessionId: body.sessionId,
      visitorHash,
      ...(assignmentUnit === undefined ? {} : { assignmentUnit }),
      ...(unitHash === undefined ? {} : { unitHash }),
      customerHash,
      group,
      traffic,
      landing,
      tableVersion,
      startedAt: new Date(startedAt).toISOString(),
      expiresAt: measurementExpiresAt(config.measurement, new Date(startedAt)),
    });
  };
  try {
    const guarded = await runUnderSpendGuard(
      budget,
      () => callUnderDeadline(deps.timeoutMs, (signal) => provider.classify({
        clientId: authenticated.clientId,
        configVersion: config.configVersion,
        states: config.intentStates.map(({ id, testSentence }) => ({ id, testSentence })),
        signals: checkedSignals.signals,
      }, { timeoutMs: deps.timeoutMs, signal, budget })),
    );
    if (!guarded.ok) {
      await recordLanding({
        state: null,
        probabilities: null,
        certainty: null,
        signals: requestedSignals,
        configVersion: config.configVersion,
        provider: { id: provider.id, version: provider.version },
        outcome: sessionOutcome(guarded.reason),
        latencyMs: Math.max(0, currentTime(deps.now) - startedAt),
      });
      return fallback(guarded.reason);
    }

    const classified = ClassifyResultSchema.safeParse(guarded.value);
    if (!classified.success) {
      await recordLanding({
        state: null,
        probabilities: null,
        certainty: null,
        signals: requestedSignals,
        configVersion: config.configVersion,
        provider: { id: provider.id, version: provider.version },
        outcome: 'error',
        latencyMs: Math.max(0, currentTime(deps.now) - startedAt),
      });
      return fallback('invalid_output');
    }
    const state = classified.data.certainty < config.unclearBelow ? 'unclear' : classified.data.state;
    const latencyMs = Math.max(0, currentTime(deps.now) - startedAt);
    await recordUsageQuietly(budget, classified.data.usage);

    await recordLanding({
      state,
      probabilities: classified.data.probabilities,
      certainty: classified.data.certainty,
      signals: requestedSignals,
      configVersion: config.configVersion,
      provider: { id: provider.id, version: provider.version },
      outcome: 'ok',
      latencyMs,
      ...(classified.data.usage ? { usage: classified.data.usage } : {}),
    });

    return json({
      state,
      probabilities: classified.data.probabilities,
      certainty: classified.data.certainty,
      configVersion: config.configVersion,
      traffic,
    });
  } catch (error) {
    const reason = providerFailure(error);
    await recordLanding({
      state: null,
      probabilities: null,
      certainty: null,
      signals: requestedSignals,
      configVersion: config.configVersion,
      provider: { id: provider.id, version: provider.version },
      outcome: sessionOutcome(reason),
      latencyMs: Math.max(0, currentTime(deps.now) - startedAt),
    });
    return fallback(reason);
  }
}
