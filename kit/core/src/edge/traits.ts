import { z } from 'zod';

import type { BrandConfig } from '../contracts/brand-config.js';
import { REPLAY_WINDOW_MS, verifyEdgeRequest, type LookupEdgeKey } from './auth.js';
import type { ReplayGuard } from './replay.js';

const TraitBandSchema = z.object({ id: z.string().min(1), value: z.string().min(1) }).strict();
const TraitsRequestSchema = z.object({
  requestId: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
  traffic: z.enum(['shopper', 'simulated']),
  records: z.array(z.object({ customerHash: z.string().min(1), bands: z.array(TraitBandSchema) }).strict()).max(100),
}).strict();

export interface TraitStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
}

export interface HandleTraitsDependencies {
  lookupKey: LookupEdgeKey;
  replayGuard: ReplayGuard;
  activeConfig(clientId: string): BrandConfig | Promise<BrandConfig>;
  traitStore: TraitStore;
  now: number | (() => number);
  allowTraffic?(clientId: string, traffic: 'shopper' | 'simulated'): boolean;
}

function currentTime(now: HandleTraitsDependencies['now']): number {
  return typeof now === 'function' ? now() : now;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

export function traitsKey(clientId: string, customerHash: string): string {
  return `traits:${clientId}:${customerHash}`;
}

export async function handleTraits(request: Request, deps: HandleTraitsDependencies): Promise<Response> {
  const now = currentTime(deps.now);
  const authenticated = await verifyEdgeRequest(request, deps.lookupKey, now);
  if (!authenticated.ok) return json({ error: authenticated.reason }, 401);

  const parsed = TraitsRequestSchema.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return json({ error: 'invalid_request' }, 400);
  const body = parsed.data;
  if (body.traffic === 'simulated' && deps.allowTraffic && !deps.allowTraffic(authenticated.clientId, body.traffic)) {
    return json({ error: 'simulated_traffic_not_allowed' }, 400);
  }

  const expiresAt = authenticated.created * 1_000 + REPLAY_WINDOW_MS;
  if (!await deps.replayGuard.claim(authenticated.clientId, body.requestId, expiresAt)) return json({ error: 'replayed_request' }, 409);

  let config: BrandConfig;
  try {
    config = await deps.activeConfig(authenticated.clientId);
  } catch {
    return json({ error: 'edge_not_configured' }, 503);
  }
  if (config.clientId !== authenticated.clientId) return json({ error: 'configuration_mismatch' }, 409);

  const definitions = new Map(config.signals.filter(({ family }) => family === 'external').map((signal) => [signal.id, signal]));
  const results = await Promise.all(body.records.map(async ({ customerHash, bands }, index) => {
    const matched = bands.map((band) => ({ band, signal: definitions.get(band.id) }));
    if (matched.some(({ band, signal }) => !signal || !signal.values.includes(band.value))) {
      return { index, ok: false, error: 'invalid_band' as const };
    }
    const expirationTtl = Math.max(60, ...matched.map(({ signal }) => signal!.retentionDays * 24 * 60 * 60));
    try {
      await deps.traitStore.put(traitsKey(authenticated.clientId, customerHash), JSON.stringify(bands), { expirationTtl });
      return { index, ok: true };
    } catch {
      return { index, ok: false, error: 'storage_failed' as const };
    }
  }));
  return json({ results });
}
