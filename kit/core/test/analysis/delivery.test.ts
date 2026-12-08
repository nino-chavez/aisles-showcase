import { describe, expect, it } from 'vitest';

import { computeDelivery } from '../../src/analysis/delivery.js';

const period = { startedAt: '2026-01-02T00:00:00.000Z', cutoff: '2026-01-04T00:00:00.000Z' };

describe('computeDelivery', () => {
  it('computes per-group delivery, guardrails, and an off period that began before the report period', () => {
    const result = computeDelivery({
      period,
      history: [
        { seq: 1, clientId: 'client', at: '2026-01-01T00:00:00.000Z', actor: 'operator', action: 'setProgram', args: { program: 'off' }, fromSnapshotId: null, toSnapshotId: 'a', outcome: 'applied' },
        { seq: 2, clientId: 'client', at: '2026-01-03T00:00:00.000Z', actor: 'operator', action: 'setProgram', args: { program: 'on' }, fromSnapshotId: 'a', toSnapshotId: 'b', outcome: 'applied' },
      ],
      exposures: [
        { visitorHash: 'visitor-a', group: 'kit', responseMs: 10, cacheStatus: 'hit', outcome: 'ok', defaultBecause: null, at: '2026-01-02T01:00:00.000Z' },
        { visitorHash: 'visitor-b', group: 'kit', responseMs: 100, cacheStatus: 'miss', outcome: 'error', defaultBecause: 'timeout', at: '2026-01-03T01:00:00.000Z' },
        { visitorHash: 'visitor-c', group: 'control', responseMs: 20, cacheStatus: 'hit', outcome: 'ok', defaultBecause: 'control', at: '2026-01-03T02:00:00.000Z' },
      ],
    });

    expect(result.groups.kit).toMatchObject({ pageViews: 2, kitPageShare: 0.5, todaysPageShare: 0.5, todaysPageByReason: { timeout: 1 }, errorRate: 0.5, cacheHitShare: 0.5, networkWaitMs: { p50: 10, p95: 100 } });
    expect(result.guardrails).toEqual({ errorRate: { kit: 0.5, control: 0 }, networkWaitP95Ms: { kit: 100, control: 20 } });
    expect(result.offPeriods).toEqual([{ startedAt: period.startedAt, endedAt: '2026-01-03T00:00:00.000Z', eligibleVisitorDays: 1, shareOfEligibleVisitorDays: 1 / 3 }]);
  });

  it('reports no off period when the cutoff falls before the run started, even if the program was off before it', () => {
    const offBeforeRun = [{ seq: 1, clientId: 'client', at: '2026-01-01T00:00:00.000Z', actor: 'operator', action: 'setProgram' as const, args: { program: 'off' as const }, fromSnapshotId: null, toSnapshotId: 'a', outcome: 'applied' as const }];
    for (const emptyPeriod of [
      { startedAt: '2026-01-04T00:00:00.000Z', cutoff: '2026-01-02T00:00:00.000Z' },
      { startedAt: '2026-01-02T00:00:00.000Z', cutoff: '2026-01-02T00:00:00.000Z' },
    ]) {
      expect(computeDelivery({ period: emptyPeriod, history: offBeforeRun, exposures: [] }).offPeriods).toEqual([]);
      expect(computeDelivery({ period: emptyPeriod, history: [], exposures: [] }).offPeriods).toEqual([]);
    }
  });
});

it('counts off intervals from the new control audit and ignores approval as activation', () => {
  const common = { clientId: 'client', actor: 'merchant', fromSnapshotId: null, toSnapshotId: 'x', outcome: 'applied' as const, args: {} };
  const result = computeDelivery({ period, exposures: [], history: [
    { ...common, seq: 1, at: '2026-01-01T00:00:00.000Z', action: 'programOn' },
    { ...common, seq: 2, at: '2026-01-02T12:00:00.000Z', action: 'programOff' },
    { ...common, seq: 3, at: '2026-01-02T13:00:00.000Z', action: 'approveProgram' },
    { ...common, seq: 4, at: '2026-01-03T00:00:00.000Z', action: 'programOn' },
  ] });
  expect(result.offPeriods).toMatchObject([{ startedAt: '2026-01-02T12:00:00.000Z', endedAt: '2026-01-03T00:00:00.000Z' }]);
});
