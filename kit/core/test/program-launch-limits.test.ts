import { afterEach, describe, expect, it, vi } from 'vitest';
import { launchProgramAction, PROGRAM_LAUNCH_WRITE_LIMITS } from '../src/edge/program-launch.js';

afterEach(() => vi.useRealTimers());

describe('launch service outstanding-call bounds', () => {
  it('keeps unsettled DO calls admitted after timeout, coalesces retries, and recovers capacity on settlement', async () => {
    vi.useFakeTimers();
    const context = { clientId: 'bounded-launch', userId: 'principal-a', sessionId: 'session-a', role: 'principal' };
    const request = { requestId: 'request-a', expectedSnapshotId: 'snapshot-a', runId: 'run-a', sampleCalculationRequestId: 'calculation-a', expectedProfileId: 'profile-a', expectedProfileDigest: 'a'.repeat(64), expectedCheckId: 'check-a', expectedConfigVersion: 'config-a' };
    const releases: Array<() => void> = [];
    let calls = 0;
    const env = { POINTER: { getByName: () => ({ reserveLaunch: () => {
      calls++;
      return new Promise(resolve => releases.push(() => resolve({ ok: false, reason: 'prerequisite_missing' })));
    } }) } } as unknown as Parameters<typeof launchProgramAction>[0];
    const pending = Array.from({ length: PROGRAM_LAUNCH_WRITE_LIMITS.concurrent }, (_, i) => launchProgramAction(env, context, { ...request, requestId: `request-${i}` }));
    const retry = launchProgramAction(env, { ...context, sessionId: 'new-session' }, { ...request, requestId: 'request-0' });
    try {
      expect(calls).toBe(PROGRAM_LAUNCH_WRITE_LIMITS.concurrent);
      await vi.advanceTimersByTimeAsync(PROGRAM_LAUNCH_WRITE_LIMITS.timeoutMs);
      expect(await Promise.all([...pending, retry])).toEqual(Array.from({ length: pending.length + 1 }, () => ({ ok: false, reason: 'read_unavailable' })));
      expect(await launchProgramAction(env, context, request)).toEqual({ ok: false, reason: 'launch_coordination_unavailable' });
      expect(calls).toBe(PROGRAM_LAUNCH_WRITE_LIMITS.concurrent);
    } finally {
      releases.forEach(release => release());
      await vi.runAllTimersAsync();
    }
    const recovered = launchProgramAction(env, context, request);
    releases.at(-1)!();
    expect(await recovered).toEqual({ ok: false, reason: 'prerequisite_missing' });
    expect(calls).toBe(PROGRAM_LAUNCH_WRITE_LIMITS.concurrent + 1);
  });
});
