import { env } from 'cloudflare:workers';
import { evictDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { StoredSessionResult } from '../../src/edge/session-state.js';

const storedResult: StoredSessionResult = {
  state: 'deciding',
  certainty: 0.82,
  probabilities: { deciding: 0.82, exploring: 0.18 },
  configVersion: 'config-1',
  provider: { id: 'synthetic-provider', version: 'provider-1' },
  traffic: 'shopper',
  classifiedAt: 1_800_000_000_000,
};

describe('SessionStateObject', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('claims replay IDs per session and purges an expired claim before reclaiming it', async () => {
    const now = 1_800_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const first = env.SESSION_STATE.getByName('client-a:replay-first');
    const second = env.SESSION_STATE.getByName('client-a:replay-second');

    expect(await first.claimAndRead('shared-request', now + 1_000)).toMatchObject({ replayed: false });
    expect(await first.claimAndRead('shared-request', now + 1_000)).toEqual({ replayed: true });
    // Request IDs are scoped to their session because the signature binds the body sessionId.
    expect(await second.claimAndRead('shared-request', now + 1_000)).toMatchObject({ replayed: false });

    vi.spyOn(Date, 'now').mockReturnValue(now + 1_000);
    expect(await first.claimAndRead('shared-request', now + 2_000)).toMatchObject({ replayed: false });

    expect(await first.claimAndReadSnapshot('snapshot-request', now + 2_000)).toMatchObject({ replayed: false, snapshot: expect.any(Object) });
    expect(await first.claimAndReadSnapshot('snapshot-request', now + 2_000)).toEqual({ replayed: true });
  });

  it('allows exactly one of 20 concurrent landing claims', async () => {
    const stub = env.SESSION_STATE.getByName('client-a:concurrent-session');

    const results = await Promise.all(
      Array.from({ length: 20 }, () => stub.claimLanding()),
    );

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.filter((claimed) => !claimed)).toHaveLength(19);
  });

  it('keeps a stored classification after eviction', async () => {
    const stub = env.SESSION_STATE.getByName('client-a:durable-session');

    expect(await stub.claimLanding()).toBe(true);
    await stub.store(storedResult);
    await evictDurableObject(stub);

    expect(await stub.read()).toEqual(storedResult);
  });

  it('keeps a successful classification regardless of failure write order', async () => {
    const successFirst = env.SESSION_STATE.getByName('client-a:success-first');
    const failureFirst = env.SESSION_STATE.getByName('client-a:failure-first');

    expect(await successFirst.claimLanding()).toBe(true);
    await successFirst.store(storedResult);
    await successFirst.storeFailed(1_800_000_001_000);
    expect(await failureFirst.claimLanding()).toBe(true);
    await failureFirst.storeFailed(1_800_000_001_000);
    await failureFirst.store(storedResult);

    expect(await successFirst.read()).toEqual(storedResult);
    expect(await failureFirst.read()).toEqual(storedResult);
  });

  it('keeps different sessions independent', async () => {
    const first = env.SESSION_STATE.getByName('client-a:first-session');
    const second = env.SESSION_STATE.getByName('client-a:second-session');

    expect(await first.claimLanding()).toBe(true);
    expect(await first.claimLanding()).toBe(false);
    expect(await second.claimLanding()).toBe(true);
    expect(await second.read()).toBeNull();
  });

  it('keeps landing and group immutable while bounding facts and completing three reclassifications', async () => {
    const stub = env.SESSION_STATE.getByName('client-a:reclassification-session');
    expect(await stub.claimLanding()).toBe(true);
    await stub.store(storedResult, {
      landingSignals: [{ id: 'landing', value: 'home' }],
      group: 'control',
      traffic: 'synthetic',
    });
    for (let index = 0; index < 2; index += 1) {
      await stub.appendFact({
        pageType: 'product', productKey: `product-${index}`, categoryKey: null,
        searched: false, filtered: false, sorted: false, cartAction: 'none', checkoutStarted: false,
        at: `2026-09-30T12:${String(index % 60).padStart(2, '0')}:00.000Z`,
      });
    }
    for (const [claimIndex, value] of ['1', '2-3', '4-7'].entries()) {
      const next = await stub.beginReclassification([{ id: 'pages_in_session', value }]);
      expect(next).toMatchObject({ group: 'control', traffic: 'synthetic', current: expect.objectContaining({ state: expect.any(String) }) });
      await stub.completeReclassification(
        { ...storedResult, state: 'exploring', classifiedAt: storedResult.classifiedAt + 1 },
        next!.claimToken,
      );
      if (claimIndex < 2) {
        for (let factIndex = 0; factIndex < 2; factIndex += 1) {
          await stub.appendFact({
            pageType: 'product', productKey: `between-${claimIndex}-${factIndex}`, categoryKey: null,
            searched: false, filtered: false, sorted: false, cartAction: 'none', checkoutStarted: false,
            at: `2026-09-30T13:${claimIndex}${factIndex}:00.000Z`,
          });
        }
      }
    }
    for (let index = 0; index < 49; index += 1) {
      await stub.appendFact({
        pageType: 'product', productKey: `retained-${index}`, categoryKey: null,
        searched: false, filtered: false, sorted: false, cartAction: 'none', checkoutStarted: false,
        at: `2026-09-30T14:${String(index % 60).padStart(2, '0')}:00.000Z`,
      });
    }

    expect(await stub.beginReclassification([{ id: 'pages_in_session', value: '8+' }])).toBeNull();
    expect(await stub.readSnapshot()).toMatchObject({
      landing: storedResult,
      current: expect.objectContaining({ state: 'exploring' }),
      group: 'control',
      traffic: 'synthetic',
      reclassificationCount: 3,
      landingSignals: [{ id: 'landing', value: 'home' }],
    });
    expect((await stub.readSnapshot()).facts).toHaveLength(50);
  });

  it('spaces changed-band claims even when five requests arrive together', async () => {
    const stub = env.SESSION_STATE.getByName('client-a:concurrent-reclassification-cap');
    await stub.claimLanding();
    await stub.store(storedResult, {
      landingSignals: [{ id: 'landing', value: 'home' }], group: 'kit', traffic: 'shopper',
    });

    for (let index = 0; index < 2; index += 1) {
      await stub.appendFact({
        pageType: 'product', productKey: `product-${index}`, categoryKey: null,
        searched: false, filtered: false, sorted: false, cartAction: 'none', checkoutStarted: false,
        at: `2026-09-30T15:0${index}:00.000Z`,
      });
    }
    const attempts = await Promise.all(['1', '2-3', '4-7', '8+', '9+'].map((value) => (
      stub.beginReclassification([{ id: 'pages_in_session', value }])
    )));

    expect(attempts.filter((attempt) => attempt !== null)).toHaveLength(1);
    expect((await stub.readSnapshot()).reclassificationCount).toBe(1);
  });

  it('reserves a changed band once and leaves a failed call charged', async () => {
    const stub = env.SESSION_STATE.getByName('client-a:failed-reclassification-slot');
    await stub.claimLanding();
    await stub.store(storedResult, {
      landingSignals: [{ id: 'landing', value: 'home' }], group: 'kit', traffic: 'shopper',
    });
    for (let index = 0; index < 2; index += 1) {
      await stub.appendFact({
        pageType: 'product', productKey: `product-${index}`, categoryKey: null,
        searched: false, filtered: false, sorted: false, cartAction: 'none', checkoutStarted: false,
        at: `2026-09-30T16:0${index}:00.000Z`,
      });
    }
    const first = await stub.beginReclassification([{ id: 'pages_in_session', value: '2-3' }]);

    expect(first).not.toBeNull();
    expect(await stub.beginReclassification([{ id: 'pages_in_session', value: '2-3' }])).toBeNull();
    // Do not complete the first claim: this models a failed provider call.
    expect((await stub.readSnapshot())).toMatchObject({
      reclassificationCount: 1,
      lastBands: [{ id: 'pages_in_session', value: '2-3' }],
    });
  });

  it('does not store a result for an unclaimed token', async () => {
    const stub = env.SESSION_STATE.getByName('client-a:unclaimed-reclassification-result');
    await stub.claimLanding();
    await stub.store(storedResult, {
      landingSignals: [{ id: 'landing', value: 'home' }], group: 'kit', traffic: 'shopper',
    });

    await stub.completeReclassification({ ...storedResult, state: 'exploring' }, 'not-a-claim');

    expect((await stub.readSnapshot()).current).toEqual(storedResult);
  });

  it('claims after the second new page fact, not the landing or first page fact', async () => {
    const stub = env.SESSION_STATE.getByName('client-a:reclassification-spacing');
    await stub.claimLanding();
    await stub.store(storedResult, {
      landingSignals: [{ id: 'landing', value: 'home' }], group: 'kit', traffic: 'shopper',
    });
    for (const [index, productKey] of ['first', 'second'].entries()) {
      await stub.appendFact({
        pageType: 'product', productKey, categoryKey: null,
        searched: false, filtered: false, sorted: false, cartAction: 'none', checkoutStarted: false,
        at: `2026-09-30T17:0${index}:00.000Z`,
      });
      const claim = await stub.beginReclassification([{ id: 'product_views', value: index === 0 ? '1' : '2-3' }]);
      if (index === 0) expect(claim).toBeNull();
      else expect(claim).toMatchObject({ claimToken: expect.any(String) });
    }
    expect(await stub.readSnapshot()).toMatchObject({ factCount: 2, lastReclassificationFactCount: 2 });
  });

  it('requires six page facts to claim three reclassifications', async () => {
    const stub = env.SESSION_STATE.getByName('client-a:three-spaced-reclassifications');
    await stub.claimLanding();
    await stub.store(storedResult, {
      landingSignals: [{ id: 'landing', value: 'home' }], group: 'kit', traffic: 'shopper',
    });
    for (const [claimIndex, value] of ['1', '2-3', '4-7'].entries()) {
      for (let factIndex = 0; factIndex < 2; factIndex += 1) {
        await stub.appendFact({
          pageType: 'product', productKey: `claim-${claimIndex}-${factIndex}`, categoryKey: null,
          searched: false, filtered: false, sorted: false, cartAction: 'none', checkoutStarted: false,
          at: `2026-09-30T18:${claimIndex}${factIndex}:00.000Z`,
        });
      }
      const claim = await stub.beginReclassification([{ id: 'pages_in_session', value }]);
      expect(claim).not.toBeNull();
    }
    expect(await stub.readSnapshot()).toMatchObject({ factCount: 6, lastReclassificationFactCount: 6, reclassificationCount: 3 });

    // The cap, apart from spacing: enough new facts and a new band still get no fourth call.
    for (let factIndex = 0; factIndex < 2; factIndex += 1) {
      await stub.appendFact({
        pageType: 'product', productKey: `cap-${factIndex}`, categoryKey: null,
        searched: false, filtered: false, sorted: false, cartAction: 'none', checkoutStarted: false,
        at: `2026-09-30T19:0${factIndex}:00.000Z`,
      });
    }
    expect(await stub.beginReclassification([{ id: 'pages_in_session', value: '8+' }])).toBeNull();
    expect(await stub.readSnapshot()).toMatchObject({ reclassificationCount: 3 });
  });
});
