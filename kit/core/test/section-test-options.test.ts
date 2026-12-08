import { describe, expect, it } from 'vitest';
import { SectionTestOptionsResultSchema } from '../src/contracts/protected-readers.js';

describe('section test option projection', () => {
  it('caps historical saved runs at 32 and rejects an oversized projection', () => {
    const base = { ok: true, clientId: 'client', snapshotId: 'snapshot', tableVersion: 'table', programRunId: null, tests: [], activeRuns: [], savedRuns: Array.from({ length: 33 }, (_, i) => ({ runId: `run-${i}`, testId: 'test', status: 'read', startedAt: '2026-10-01T00:00:00.000Z', horizon: '2026-10-02T00:00:00.000Z' })) };
    expect(SectionTestOptionsResultSchema.safeParse(base).success).toBe(false);
  });
});
