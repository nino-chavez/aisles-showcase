import { describe, expect, it } from 'vitest';

import {
  ZoneTestRunReadRequestSchema,
  ZoneTestRunReadResultSchema,
} from '../src/contracts/zone-test-read.js';

const run = {
  runId: 'run-1',
  clientId: 'client-1',
  testId: 'hero-test',
  definitionHash: 'definition',
  armHashes: {},
  saltRef: 'salt',
  startedAt: '2026-10-01T00:00:00.000Z',
  horizon: '2026-10-02T00:00:00.000Z',
  status: 'read',
};

describe('zone test run read contracts', () => {
  it.each(['', ' spaced ', 'run/a', 'run\n1', '..', '__proto__', 'a'.repeat(129)])('rejects unsafe bounded run id %j', (runId) => {
    expect(ZoneTestRunReadRequestSchema.safeParse({ runId }).success).toBe(false);
  });

  it('accepts one bounded path-safe run id', () => {
    expect(ZoneTestRunReadRequestSchema.parse({ runId: 'run_1.a-2:part' })).toEqual({ runId: 'run_1.a-2:part' });
  });

  it('requires the persisted run client to match the returned client', () => {
    expect(ZoneTestRunReadResultSchema.safeParse({
      ok: true,
      clientId: 'client-1',
      run: { ...run, clientId: 'other-client' },
      result: { state: 'unavailable', reason: 'result_service_unavailable' },
    }).success).toBe(false);
  });

  it('rejects a stored result for another exact run identity', () => {
    expect(ZoneTestRunReadResultSchema.safeParse({
      ok: true, clientId: 'client-1', run,
      result: { state: 'stored', value: { schemaVersion: 1, clientId: 'client-1', run: { ...run, runId: 'other-run' }, sourceDigest: 'a'.repeat(64), computedAt: '2026-10-03T00:00:00.000Z', state: 'stored', report: null } },
    }).success).toBe(false);
  });
});
