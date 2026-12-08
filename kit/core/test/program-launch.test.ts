import { describe, expect, it } from 'vitest';

import { ProgramLaunchActionRequestSchema } from '../src/contracts/program-launch.js';

describe('protected program launch command', () => {
  const request = {
    requestId: 'request-a', expectedSnapshotId: 'snapshot-a', runId: 'run-a', sampleCalculationRequestId: 'calculation-a',
    expectedProfileId: 'profile-a', expectedProfileDigest: 'a'.repeat(64), expectedCheckId: 'check-a', expectedConfigVersion: 'config-a',
  };

  it('accepts identities only and rejects browser-supplied authority or launch settings', () => {
    expect(ProgramLaunchActionRequestSchema.safeParse(request).success).toBe(true);
    for (const extra of [
      { actor: 'principal-a' }, { role: 'principal' }, { joins: { token: true } }, { startTime: '2026-10-05T00:00:00Z' },
      { config: {} }, { check: {} }, { expectedSnapshot: { tableVersion: 'table-a' } },
    ]) expect(ProgramLaunchActionRequestSchema.safeParse({ ...request, ...extra }).success).toBe(false);
  });
});
