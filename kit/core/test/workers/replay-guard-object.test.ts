import { env } from 'cloudflare:workers';
import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

import { DurableObjectReplayGuard } from '../../src/edge/workers/durable-object-replay-guard.js';

const VALID_FOR_MS = 60_000;

describe('ReplayGuardObject', () => {
  it('accepts a first claim and refuses its unexpired repeat', async () => {
    const stub = env.REPLAY_GUARD.getByName('first-and-repeat');
    const expiresAt = Date.now() + VALID_FOR_MS;

    expect(await stub.claim('request-1', expiresAt)).toBe(true);
    expect(await stub.claim('request-1', expiresAt)).toBe(false);
  });

  it('keeps the same request ID independent across clients', async () => {
    const replayGuard = new DurableObjectReplayGuard(env.REPLAY_GUARD);
    const expiresAt = Date.now() + VALID_FOR_MS;

    expect(await replayGuard.claim('client-a', 'shared-request', expiresAt)).toBe(true);
    expect(await replayGuard.claim('client-b', 'shared-request', expiresAt)).toBe(true);
  });

  it('deletes an expired claim on its alarm and accepts the ID again', async () => {
    const stub = env.REPLAY_GUARD.getByName('expiry-and-alarm');
    const expiresAt = Date.now() + VALID_FOR_MS;

    expect(await stub.claim('expiring-request', expiresAt)).toBe(true);
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(
        'UPDATE replay_requests SET expires_at = ? WHERE request_id = ?',
        Date.now() - 1,
        'expiring-request',
      );
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    const rows = await runInDurableObject(stub, (_instance, state) => (
      state.storage.sql.exec(
        'SELECT request_id FROM replay_requests WHERE request_id = ?',
        'expiring-request',
      ).toArray()
    ));
    expect(rows).toHaveLength(0);
    expect(await stub.claim('expiring-request', Date.now() + VALID_FOR_MS)).toBe(true);
  });

  it('preserves a claim when the object is evicted', async () => {
    const stub = env.REPLAY_GUARD.getByName('eviction');
    const expiresAt = Date.now() + VALID_FOR_MS;

    expect(await stub.claim('durable-request', expiresAt)).toBe(true);
    await evictDurableObject(stub);
    expect(await stub.claim('durable-request', expiresAt)).toBe(false);
  });

  it('accepts exactly one of concurrent claims for one ID', async () => {
    const stub = env.REPLAY_GUARD.getByName('concurrent');
    const expiresAt = Date.now() + VALID_FOR_MS;

    const results = await Promise.all(
      Array.from({ length: 20 }, () => stub.claim('contended-request', expiresAt)),
    );

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.filter((accepted) => !accepted)).toHaveLength(19);
  });
});
