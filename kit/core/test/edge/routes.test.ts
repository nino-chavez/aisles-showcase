import { describe, expect, it, vi } from 'vitest';

import type { DecisionProvider } from '../../src/contracts/decision-provider.js';
import { signEdgeRequest } from '../../src/edge/auth.js';
import { InMemoryReplayGuard } from '../../src/edge/replay.js';
import { handleEdgeRequest, type EdgeServices, type SignedStatePayload } from '../../src/edge/routes.js';
import type { StoredSessionResult, StoredSessionSnapshot } from '../../src/edge/session-state.js';
import { createMemoryPointerStore } from '../../src/pointer/store.js';

const KEY = { clientId: 'client-a', secret: 'synthetic-secret' };

const provider = {
  id: 'synthetic-provider',
  version: 'provider-1',
  classify: async () => ({ state: 'deciding', probabilities: { deciding: 1 }, certainty: 1 }),
  choose: async () => [],
  score: async () => [],
} satisfies DecisionProvider;

const result: StoredSessionResult = {
  state: 'deciding',
  certainty: 0.91,
  probabilities: { deciding: 0.91, exploring: 0.09 },
  configVersion: 'config-1',
  provider: { id: provider.id, version: provider.version },
  traffic: 'shopper',
  classifiedAt: 1_800_000_000_000,
};

async function stateRequest(): Promise<Request> {
  const body = JSON.stringify({ requestId: 'state-request-001', sessionId: 'session-1' });
  const headers = await signEdgeRequest({
    method: 'POST',
    path: '/state',
    created: Math.floor(Date.now() / 1_000),
    body,
    keyId: 'key-a',
    secret: KEY.secret,
  });
  return new Request('https://edge.test/state', { method: 'POST', headers, body });
}

async function signedRequest(path: '/state' | '/session-event', payload: Record<string, unknown>): Promise<Request> {
  const body = JSON.stringify(payload);
  const headers = await signEdgeRequest({
    method: 'POST', path, created: Math.floor(Date.now() / 1_000), body, keyId: 'key-a', secret: KEY.secret,
  });
  return new Request(`https://edge.test${path}`, { method: 'POST', headers, body });
}

const snapshot: StoredSessionSnapshot = {
  landing: null,
  current: null,
  landingSignals: [],
  facts: [],
  factCount: 0,
  lastBands: [],
  lastReclassificationFactCount: 0,
  reclassificationCount: 0,
  group: null,
  traffic: null,
};

describe('edge routes', () => {
  it('reads stored state and signs a fresh 30-minute state payload', async () => {
    const sign = vi.fn(async (_state: SignedStatePayload) => 'signed-state-token');
    const services = {
      lookupKey: async (keyId) => keyId === 'key-a' ? KEY : undefined,
      activeConfig: async () => { throw new Error('not used by /state'); },
      provider,
      budget: async () => ({ reserve: async () => true }),
      sessions: {
        getByName: vi.fn(() => ({
          claimLanding: async () => true,
          store: async () => undefined,
          storeFailed: async () => undefined,
          read: async () => result,
          claimAndRead: async () => ({ replayed: false, result }),
          claimAndReadSnapshot: async () => ({ replayed: false, snapshot }),
          readSnapshot: async () => ({ landing: result, current: result, landingSignals: [], facts: [], factCount: 0, lastBands: [], lastReclassificationFactCount: 0, reclassificationCount: 0, group: 'kit' as const, traffic: 'shopper' as const }),
          appendFact: async () => ({ landing: result, current: result, landingSignals: [], facts: [], factCount: 0, lastBands: [], lastReclassificationFactCount: 0, reclassificationCount: 0, group: 'kit' as const, traffic: 'shopper' as const }),
          beginReclassification: async () => null,
          completeReclassification: async () => undefined,
        })),
      },
      replayGuard: new InMemoryReplayGuard(),
      signer: { sign, jwks: () => ({ keys: [] }) },
      pointers: createMemoryPointerStore(),
      layoutTable: async () => null,
      events: { sendBatch: async () => undefined },
    } satisfies EdgeServices;

    const response = await handleEdgeRequest(await stateRequest(), services);
    const body = await response.json() as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body).toEqual({ signedState: 'signed-state-token' });
    expect(services.sessions.getByName).toHaveBeenCalledWith('client-a:session-1');
    expect(sign).toHaveBeenCalledWith(expect.objectContaining({
      clientId: 'client-a',
      sessionId: 'session-1',
      state: 'deciding',
      p: 0.91,
      configVersion: 'config-1',
      providerVersion: 'provider-1',
    }));
    const payload = sign.mock.calls[0]![0];
    expect(payload.exp - payload.iat).toBe(30 * 60);
  });

  it('claims and reads /state inside its session object without calling the client replay guard', async () => {
    const claimAndRead = vi.fn()
      .mockResolvedValueOnce({ replayed: false, result })
      .mockResolvedValueOnce({ replayed: true });
    const read = vi.fn(async () => result);
    const replayGuard = { claim: vi.fn(async () => true) };
    const session = {
      claimLanding: async () => true,
      store: async () => undefined,
      storeFailed: async () => undefined,
      read,
      claimAndRead,
      claimAndReadSnapshot: vi.fn(async () => ({ replayed: false, snapshot })),
      readSnapshot: async () => snapshot,
      appendFact: async () => snapshot,
      beginReclassification: async () => null,
      completeReclassification: async () => undefined,
    };
    const services = {
      lookupKey: async (keyId: string) => keyId === 'key-a' ? KEY : undefined,
      activeConfig: async () => { throw new Error('not used by /state'); },
      provider,
      budget: async () => ({ reserve: async () => true }),
      sessions: { getByName: vi.fn(() => session) },
      replayGuard,
      signer: { sign: async () => 'signed-state-token', jwks: () => ({ keys: [] }) },
      pointers: createMemoryPointerStore(),
      layoutTable: async () => null,
      events: { sendBatch: async () => undefined },
    } satisfies EdgeServices;

    const first = await handleEdgeRequest(await stateRequest(), services);
    const second = await handleEdgeRequest(await stateRequest(), services);

    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'replayed_request' });
    expect(claimAndRead).toHaveBeenCalledTimes(2);
    expect(read).not.toHaveBeenCalled();
    expect(replayGuard.claim).not.toHaveBeenCalled();
  });

  it('claims and reads the /session-event snapshot inside its session before appending a fact', async () => {
    const claimAndReadSnapshot = vi.fn()
      .mockResolvedValueOnce({ replayed: false, snapshot })
      .mockResolvedValueOnce({ replayed: true });
    const appendFact = vi.fn(async () => snapshot);
    const replayGuard = { claim: vi.fn(async () => true) };
    const session = {
      claimLanding: async () => true,
      store: async () => undefined,
      storeFailed: async () => undefined,
      read: async () => result,
      claimAndRead: vi.fn(async () => ({ replayed: false, result })),
      claimAndReadSnapshot,
      readSnapshot: vi.fn(async () => snapshot),
      appendFact,
      beginReclassification: async () => null,
      completeReclassification: async () => undefined,
    };
    const services = {
      lookupKey: async (keyId: string) => keyId === 'key-a' ? KEY : undefined,
      activeConfig: async () => { throw new Error('not used without a landing'); },
      provider,
      budget: async () => ({ reserve: async () => true }),
      sessions: { getByName: vi.fn(() => session) },
      replayGuard,
      signer: { sign: async () => 'signed-state-token', jwks: () => ({ keys: [] }) },
      pointers: createMemoryPointerStore(),
      layoutTable: async () => null,
      events: { sendBatch: async () => undefined },
    } satisfies EdgeServices;
    const payload = {
      requestId: 'session-event-request-001', sessionId: 'session-1', visitorHash: 'visitor-1',
      group: 'kit', traffic: 'shopper', tableVersion: null,
      fact: { pageType: 'product', productKey: 'product-1', categoryKey: null, searched: false, filtered: false, sorted: false, cartAction: 'none', checkoutStarted: false, at: '2026-10-01T18:00:00.000Z' },
    };

    const first = await handleEdgeRequest(await signedRequest('/session-event', payload), services);
    const second = await handleEdgeRequest(await signedRequest('/session-event', payload), services);

    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'replayed_request' });
    expect(claimAndReadSnapshot).toHaveBeenCalledTimes(2);
    expect(appendFact).toHaveBeenCalledOnce();
    expect(session.readSnapshot).not.toHaveBeenCalled();
    expect(replayGuard.claim).not.toHaveBeenCalled();
  });
});
