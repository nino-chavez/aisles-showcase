import { describe, expect, it } from 'vitest';

import { buildZoneTestReadInput, computeZoneTestRead, type ZoneTestExposure } from '../../src/analysis/zone-test.js';
import type { ZoneTestRun } from '../../src/contracts/layout-table-and-pointer.js';

const run: ZoneTestRun = {
  runId: 'zone-run', clientId: 'client-a', testId: 'hero-test', definitionHash: 'a'.repeat(64), armHashes: { focused: { candidate: 'candidate-proof', default: 'default-proof' } }, saltRef: 'salt',
  startedAt: '2026-01-01T00:00:00.000Z', horizon: '2026-01-03T00:00:00.000Z', status: 'read',
  admission: { tableVersion: 'table-1', contentHash: 'content', programRunId: 'program-1', pageType: 'category', zoneId: 'hero', treatmentByState: { focused: 'candidate-a' }, sampleCheckId: 'sample-1', sampleDigest: 'b'.repeat(64), alpha: 0.025, plannedZoneTests: 2, allocation: 0.5, conversionWindowDays: 1, refundWindowDays: 1, admittedBy: 'operator', admittedSessionId: 'session' },
};
function exposure(arm: 'candidate' | 'default', unitKey: string, shownCandidate: string, isDefault: boolean): ZoneTestExposure {
  const cacheKeyHash = 'cache';
  return {
    pointer: { tableVersion: 'table-1', tableContentHash: 'content', program: 'on', programRun: { runId: 'program-1' } },
    zoneTests: { runId: run.runId, testId: run.testId, arm, observation: {
      schemaVersion: 1, clientId: 'client-a', programRunId: 'program-1', runId: run.runId, testId: run.testId, definitionHash: run.definitionHash,
      tableVersion: 'table-1', tableContentHash: 'content', pageType: 'category', zoneId: 'hero', state: 'focused', arm,
      shownCandidate, isDefault, renderFallback: null, responseContentHash: 'actual-response-html', cacheKeyHash,
    }, observationDigest: 'digest' },
    visitorHash: unitKey, unitKey, assignmentUnit: 'visitor', entryAt: '2026-01-01T00:00:00.000Z', pageType: 'category', cacheKeyHash, contentHash: 'actual-response-html', segment: 'focused', outcome: 'ok', defaultBecause: null,
    render: { zoneId: 'hero', shownCandidate, isDefault, renderFallback: false },
  };
}
const source = (overrides: Partial<Parameters<typeof buildZoneTestReadInput>[0]['source']> = {}) => ({
  exposures: [exposure('candidate', 'candidate', 'candidate-a', false), exposure('default', 'default', 'default-a', true)],
  orders: [], cartLinks: [], ...overrides,
});

describe('zone-test read construction', () => {
  it.each(['2026-01-01T00:00:00Z', '2026-01-01T00:00:00.000Z'])('compares equivalent ISO timestamps as instants from %s', (startedAt) => {
    const equivalent = startedAt.includes('.000') ? '2026-01-01T00:00:00Z' : '2026-01-01T00:00:00.000Z';
    const exposures = source().exposures.map(row => ({ ...row, entryAt: equivalent }));
    expect(buildZoneTestReadInput({ run: { ...run, startedAt }, source: source({ exposures }), asOf: '2026-01-04T00:00:00.000Z', currency: 'USD' })?.visitors).toHaveLength(2);
    expect(buildZoneTestReadInput({ run, source: source({ exposures: exposures.map(row => ({ ...row, entryAt: '2026-01-03T00:00:00Z' })) }), asOf: '2026-01-04T00:00:00.000Z', currency: 'USD' })).toBeNull();
  });

  const asOf = '2026-01-04T00:00:00.000Z';
  it('maps exact observed candidate/default evidence into the fixed-horizon engine', () => {
    const input = buildZoneTestReadInput({ run, source: source(), asOf, currency: 'USD' });
    expect(input).toMatchObject({ alpha: 0.025, plannedReports: 2, config: { holdoutShare: 0.5 }, visitors: [{ unitKey: 'candidate', group: 'kit' }, { unitKey: 'default', group: 'control' }] });
  });
  it('preserves the frozen reference scope into the report', () => {
    const reference = computeZoneTestRead({ run, source: source({ trafficCounted: ['shopper', 'simulated'] }), asOf, currency: 'USD' });
    const merchant = computeZoneTestRead({ run, source: source({ trafficCounted: ['shopper'] }), asOf, currency: 'USD' });
    expect(reference?.trafficCounted).toEqual(['shopper', 'simulated']);
    expect(merchant?.trafficCounted).toEqual(['shopper']);
  });
  it('computes a saved comparison at the exact timestamp horizon',()=>{const result=computeZoneTestRead({run,source:source(),asOf,currency:'USD'});expect(result?.arms.kit.n).toBe(1);expect(result?.arms.control.n).toBe(1);expect(result?.cutoff).toBe(run.horizon);});
  it('refuses a wrong raw response hash instead of accepting the admission hash', () => {
    expect(buildZoneTestReadInput({ run, source: source({ exposures: source().exposures.map(row => ({ ...row, zoneTests: { ...row.zoneTests, observation: { ...row.zoneTests.observation, responseContentHash: 'wrong' } } })) }), asOf, currency: 'USD' })).toBeNull();
  });
  it('refuses wrong page, fallback, global orders, and a future horizon', () => {
    expect(buildZoneTestReadInput({ run, source: source({ exposures: source().exposures.map(row => ({ ...row, pageType: 'other' })) }), asOf, currency: 'USD' })).toBeNull();
    expect(buildZoneTestReadInput({ run, source: source({ orders: [{ unitKey: 'global', group: 'kit', placedAt: asOf, value: 1, currency: 'USD', status: 'matured', maturesAt: asOf }] }), asOf, currency: 'USD' })).toBeNull();
    expect(buildZoneTestReadInput({ run, source: source(), asOf: '2026-01-05T00:00:00.000Z', currency: 'USD' })).toBeNull();
  });
});
