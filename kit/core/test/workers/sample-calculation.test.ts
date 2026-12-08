import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import type { MeasurementInputProfile } from '../../src/contracts/sample-calculation.js';
import { calculateSampleSize, measurementInputKey, sampleCalculationReceiptKey } from '../../src/edge/sample-calculation.js';

const encoder = new TextEncoder();

async function digest(value: string): Promise<string> {
  const bytes = encoder.encode(value);
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(result)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function context(clientId: string, userId = 'synthetic-operator', sessionId = 'synthetic-session', role: 'operator' | 'principal' | 'merchant' = 'operator') {
  return { clientId, userId, sessionId, role };
}

function syntheticProfile(clientId: string, profileId: string, changes: Partial<MeasurementInputProfile> = {}): MeasurementInputProfile {
  return {
    clientId,
    profileId,
    createdAt: '2026-10-05T12:00:00.000Z',
    approvedAt: '2026-10-05T12:05:00.000Z',
    approvedBy: 'synthetic-reviewer',
    sourceReferences: { baselineRate: 'synthetic-baseline-source', dailyEligibleVisitors: 'synthetic-daily-visitors-source' },
    baselineRate: 0.025,
    dailyEligibleVisitors: 5_000,
    minimumDetectableLift: 0.1,
    alpha: 0.05,
    power: 0.8,
    maxDays: 60,
    ...changes,
  };
}

async function seedSyntheticProfile(profile: MeasurementInputProfile): Promise<{ body: string; expectedProfileDigest: string }> {
  const body = JSON.stringify(profile);
  await env.EDGE_R2.put(measurementInputKey(profile.clientId, profile.profileId), body);
  return { body, expectedProfileDigest: await digest(body) };
}

async function requestFor(profile: MeasurementInputProfile, requestId = `synthetic-request-${crypto.randomUUID()}`) {
  const { expectedProfileDigest } = await seedSyntheticProfile(profile);
  return { requestId, profileId: profile.profileId, expectedProfileDigest };
}

describe('private sample calculation service', () => {
  it('allows O/P only through the private entrypoint and refuses a merchant before writing', async () => {
    const clientId = `synthetic-client-${crypto.randomUUID()}`;
    const profile = syntheticProfile(clientId, `synthetic-profile-${crypto.randomUUID()}`);
    const request = await requestFor(profile);
    const entrypoint = exports.OperatorEntrypoint as unknown as { sampleCalculation(context: unknown, request: unknown): Promise<unknown> };
    await expect(entrypoint.sampleCalculation(context(clientId, 'synthetic-merchant', 'synthetic-session', 'merchant'), request))
      .resolves.toEqual({ ok: false, reason: 'operator_role_required' });
    await expect(entrypoint.sampleCalculation(context(clientId), { ...request, baselineRate: 0.9 }))
      .resolves.toEqual({ ok: false, reason: 'invalid_request' });
    await expect(env.EDGE_R2.get(sampleCalculationReceiptKey(clientId, request.requestId))).resolves.toBeNull();
    await expect(entrypoint.sampleCalculation(context(clientId, 'synthetic-principal', 'synthetic-principal-session', 'principal'), request))
      .resolves.toMatchObject({ ok: true, replayed: false, check: { clientId, computedBy: 'aisles-core/sample-calculation' } });
  });

  it('binds the source profile to the current store and exact raw SHA-256 bytes', async () => {
    const clientId = `synthetic-client-${crypto.randomUUID()}`;
    const profileId = `synthetic-profile-${crypto.randomUUID()}`;
    const source = syntheticProfile('synthetic-other-client', profileId);
    const body = JSON.stringify(source);
    await env.EDGE_R2.put(measurementInputKey(clientId, profileId), body);
    const request = { requestId: `synthetic-request-${crypto.randomUUID()}`, profileId, expectedProfileDigest: await digest(body) };
    await expect(calculateSampleSize(env, context(clientId), request)).resolves.toEqual({ ok: false, reason: 'profile_invalid' });
    await expect(calculateSampleSize(env, context(clientId), { ...request, expectedProfileDigest: '0'.repeat(64) }))
      .resolves.toEqual({ ok: false, reason: 'profile_digest_mismatch' });
    await expect(calculateSampleSize(env, context(`synthetic-spoof-${crypto.randomUUID()}`), request))
      .resolves.toEqual({ ok: false, reason: 'profile_unavailable' });
  });

  it('stores one exact result for concurrent duplicate first requests', async () => {
    const clientId = `synthetic-client-${crypto.randomUUID()}`;
    const profile = syntheticProfile(clientId, `synthetic-profile-${crypto.randomUUID()}`);
    const request = await requestFor(profile);
    const results = await Promise.all(Array.from({ length: 4 }, () => calculateSampleSize(env, context(clientId), request)));
    expect(results.every((result) => result.ok)).toBe(true);
    const checks = results.map((result) => result.ok ? JSON.stringify(result.check) : 'refusal');
    expect(new Set(checks).size).toBe(1);
    await expect(env.EDGE_R2.get(sampleCalculationReceiptKey(clientId, request.requestId))).resolves.not.toBeNull();
  });

  it('reserves a request ID across a changed profile digest and another principal', async () => {
    const clientId = `synthetic-client-${crypto.randomUUID()}`;
    const profile = syntheticProfile(clientId, `synthetic-profile-${crypto.randomUUID()}`);
    const request = await requestFor(profile, `synthetic-request-${crypto.randomUUID()}`);
    await expect(calculateSampleSize(env, context(clientId), request)).resolves.toMatchObject({ ok: true });
    await expect(calculateSampleSize(env, context(clientId), { ...request, expectedProfileDigest: 'a'.repeat(64) }))
      .resolves.toEqual({ ok: false, reason: 'request_conflict' });
    await expect(calculateSampleSize(env, context(clientId, 'synthetic-other-principal', 'synthetic-other-session', 'principal'), request))
      .resolves.toEqual({ ok: false, reason: 'request_conflict' });
  });

  it('recovers a lost receipt acknowledgement and a fresh-session retry without rereading the profile', async () => {
    const clientId = `synthetic-client-${crypto.randomUUID()}`;
    const profile = syntheticProfile(clientId, `synthetic-profile-${crypto.randomUUID()}`);
    const request = await requestFor(profile);
    let loseAcknowledgement = true;
    const lossy = {
      EDGE_R2: new Proxy(env.EDGE_R2, { get(target, property) {
        if (property === 'put') return async (...args: Parameters<R2Bucket['put']>) => {
          const result = await target.put(...args);
          if (loseAcknowledgement && String(args[0]).includes('/sample-calculations/')) {
            loseAcknowledgement = false;
            throw new Error('synthetic lost R2 acknowledgement');
          }
          return result;
        };
        const value = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      } }),
    };
    const first = await calculateSampleSize(lossy, context(clientId), request);
    expect(first).toMatchObject({ ok: true, replayed: false });
    // Simulated restart: the retry uses a fresh session and needs only the saved receipt/result.
    await env.EDGE_R2.delete(measurementInputKey(clientId, profile.profileId));
    const recovered = await calculateSampleSize(env, context(clientId, 'synthetic-operator', 'synthetic-new-session'), request);
    expect(recovered).toMatchObject({ ok: true, replayed: true, check: first.ok ? first.check : undefined });
  });

  it('stores a no-fit check instead of treating it as a calculation failure', async () => {
    const clientId = `synthetic-client-${crypto.randomUUID()}`;
    const profile = syntheticProfile(clientId, `synthetic-profile-${crypto.randomUUID()}`, { dailyEligibleVisitors: 1, maxDays: 1 });
    const result = await calculateSampleSize(env, context(clientId), await requestFor(profile));
    expect(result).toMatchObject({ ok: true, check: { chosen: null } });
  });

  it.each([
    ['absent profile', async (clientId: string, profileId: string) => ({ requestId: `synthetic-request-${crypto.randomUUID()}`, profileId, expectedProfileDigest: 'a'.repeat(64) }), 'profile_unavailable'],
    ['malformed profile', async (clientId: string, profileId: string) => {
      const body = '{'; await env.EDGE_R2.put(measurementInputKey(clientId, profileId), body);
      return { requestId: `synthetic-request-${crypto.randomUUID()}`, profileId, expectedProfileDigest: await digest(body) };
    }, 'profile_invalid'],
  ])('refuses a %s source without calculating', async (_case, setup, reason) => {
    const clientId = `synthetic-client-${crypto.randomUUID()}`, profileId = `synthetic-profile-${crypto.randomUUID()}`;
    await expect(calculateSampleSize(env, context(clientId), await setup(clientId, profileId))).resolves.toEqual({ ok: false, reason });
  });

  it('refuses unapproved, nonfinite, and out-of-domain reviewed-source shapes', async () => {
    for (const profile of [
      (() => { const { approvedAt: _approvedAt, ...unapproved } = syntheticProfile('synthetic-client', 'synthetic-profile'); return unapproved; })(),
      { ...syntheticProfile('synthetic-client', 'synthetic-profile'), baselineRate: null },
      { ...syntheticProfile('synthetic-client', 'synthetic-profile'), baselineRate: 0.9, minimumDetectableLift: 0.2 },
      { ...syntheticProfile('synthetic-client', 'synthetic-profile'), approvedAt: '2026-10-05T11:59:00.000Z' },
      { ...syntheticProfile('synthetic-client', 'synthetic-profile'), approvedAt: '2099-01-01T00:00:00.000Z' },
    ]) {
      const clientId = `synthetic-client-${crypto.randomUUID()}`, profileId = `synthetic-profile-${crypto.randomUUID()}`;
      const body = JSON.stringify({ ...profile, clientId, profileId });
      await env.EDGE_R2.put(measurementInputKey(clientId, profileId), body);
      await expect(calculateSampleSize(env, context(clientId), {
        requestId: `synthetic-request-${crypto.randomUUID()}`, profileId, expectedProfileDigest: await digest(body),
      })).resolves.toEqual({ ok: false, reason: 'profile_invalid' });
    }
    const clientId = `synthetic-client-${crypto.randomUUID()}`, profileId = `synthetic-profile-${crypto.randomUUID()}`;
    const finiteBody = JSON.stringify(syntheticProfile(clientId, profileId));
    const nonfiniteBody = finiteBody.replace('"baselineRate":0.025', '"baselineRate":1e999');
    await env.EDGE_R2.put(measurementInputKey(clientId, profileId), nonfiniteBody);
    await expect(calculateSampleSize(env, context(clientId), {
      requestId: `synthetic-request-${crypto.randomUUID()}`, profileId, expectedProfileDigest: await digest(nonfiniteBody),
    })).resolves.toEqual({ ok: false, reason: 'profile_invalid' });
  });

  it('preserves a small invalid receipt rather than replacing it', async () => {
    const clientId = `synthetic-client-${crypto.randomUUID()}`, requestId = `synthetic-request-${crypto.randomUUID()}`;
    const receiptKey = sampleCalculationReceiptKey(clientId, requestId), body = '{"schemaVersion":1}';
    await env.EDGE_R2.put(receiptKey, body);
    await expect(calculateSampleSize(env, context(clientId), {
      requestId, profileId: 'synthetic-profile', expectedProfileDigest: 'a'.repeat(64),
    })).resolves.toEqual({ ok: false, reason: 'receipt_conflict' });
    await expect(env.EDGE_R2.get(receiptKey).then((object) => object?.text())).resolves.toBe(body);
  });

  it('refuses a wrong existing check body instead of overwriting it', async () => {
    const clientId = `synthetic-client-${crypto.randomUUID()}`;
    const profile = syntheticProfile(clientId, `synthetic-profile-${crypto.randomUUID()}`);
    const request = await requestFor(profile);
    const saved = await calculateSampleSize(env, context(clientId), request);
    if (!saved.ok) throw new Error('synthetic setup failed');
    await env.EDGE_R2.put(saved.checkKey, JSON.stringify({ different: true }));
    await expect(calculateSampleSize(env, context(clientId, 'synthetic-operator', 'synthetic-new-session'), request))
      .resolves.toEqual({ ok: false, reason: 'check_conflict' });
  });

  it('refuses an oversized profile before allocating its contents', async () => {
    const clientId = `synthetic-client-${crypto.randomUUID()}`, profileId = `synthetic-profile-${crypto.randomUUID()}`;
    const body = `{"padding":"${'x'.repeat(64_000)}"}`;
    await env.EDGE_R2.put(measurementInputKey(clientId, profileId), body);
    await expect(calculateSampleSize(env, context(clientId), {
      requestId: `synthetic-request-${crypto.randomUUID()}`, profileId, expectedProfileDigest: await digest(body),
    })).resolves.toEqual({ ok: false, reason: 'profile_invalid' });
  });

  it('detects the source digest guard when a profile changes after request selection', async () => {
    const clientId = `synthetic-client-${crypto.randomUUID()}`;
    const profile = syntheticProfile(clientId, `synthetic-profile-${crypto.randomUUID()}`);
    const request = await requestFor(profile);
    await env.EDGE_R2.put(measurementInputKey(clientId, profile.profileId), JSON.stringify({ ...profile, maxDays: 59 }));
    await expect(calculateSampleSize(env, context(clientId), request)).resolves.toEqual({ ok: false, reason: 'profile_digest_mismatch' });
  });
});
