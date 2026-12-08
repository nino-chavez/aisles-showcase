import { describe, expect, it } from 'vitest';

import { ZoneTestSampleCheckSchema, ZoneTestStartRequestSchema, zoneTestSampleKey } from '../src/contracts/zone-test-lifecycle.js';
import { ZoneTestResultSchema } from '../src/contracts/zone-test-lifecycle.js';

const sample = {
  schemaVersion: 1, checkId: 'sample-1', clientId: 'client-a', programRunId: 'program-1', testId: 'hero-test', pageType: 'category', zoneId: 'hero', tableVersion: 'table-1', definitionHash: 'a'.repeat(64), treatmentByState: { focused: 'candidate-a' },
  computedAt: '2026-01-01T00:00:00.000Z', sourceCutoff: '2026-01-01T00:00:00.000Z', baselineRate: 0.1, dailyEligibleVisitors: 100,
  minimumDetectableLift: 0.1, visitorsNeeded: 1000, maxDays: 10, plannedZoneTests: 2, alpha: 0.025, power: 0.8, allocation: 0.5,
  horizon: '2026-01-11T00:00:00.000Z', sourceProfileId: 'profile-1', sourceProfileDigest: 'c'.repeat(64), sourceDigest: 'd'.repeat(64), sourceRows: 100,
};

describe('zone test protected contracts', () => {
  it('makes the planned-test alpha and 50/50 allocation part of saved server evidence', () => {
    expect(ZoneTestSampleCheckSchema.parse(sample)).toMatchObject({ alpha: 0.025, allocation: 0.5 });
    expect(ZoneTestSampleCheckSchema.safeParse({ ...sample, alpha: 0.05 }).success).toBe(false);
    expect(ZoneTestSampleCheckSchema.safeParse({ ...sample, allocation: 0.2 }).success).toBe(false);
  });

  it('limits callers to saved-check identity rather than browser sample values or arm hashes', () => {
    expect(ZoneTestStartRequestSchema.parse({ requestId: 'request-1', runId: 'run-1', testId: 'hero-test', sampleCheckId: 'sample-1', expectedSampleDigest: 'b'.repeat(64), expectedSnapshotId: 'snapshot-1' }))
      .toEqual({ requestId: 'request-1', runId: 'run-1', testId: 'hero-test', sampleCheckId: 'sample-1', expectedSampleDigest: 'b'.repeat(64), expectedSnapshotId: 'snapshot-1' });
    expect(ZoneTestStartRequestSchema.safeParse({ requestId: 'request-1', runId: 'run-1', testId: 'hero-test', sampleCheckId: 'sample-1', expectedSampleDigest: 'b'.repeat(64), expectedSnapshotId: 'snapshot-1', armHashes: {} }).success).toBe(false);
    expect(zoneTestSampleKey('client-a', 'sample-1')).toBe('clients/client-a/zone-test-samples/sample-1.json');
  });

  it('does not accept opaque JSON in an immutable result receipt', () => {
    expect(ZoneTestResultSchema.safeParse({ schemaVersion: 1, clientId: 'client-a', run: { runId: 'run-a', clientId: 'client-a', testId: 'test-a', definitionHash: 'a'.repeat(64), armHashes: {}, saltRef: 'salt', startedAt: '2026-01-01T00:00:00.000Z', horizon: '2026-01-02T00:00:00.000Z', status: 'read' }, sourceDigest: 'a'.repeat(64), computedAt: '2026-01-03T00:00:00.000Z', state: 'stored', report: { forged: true }, admissionDigest: 'b'.repeat(64), resultDigest: 'c'.repeat(64) }).success).toBe(false);
  });

  it('does not allow a null report to masquerade as a stored outcome', () => {
    expect(ZoneTestResultSchema.safeParse({ schemaVersion: 1, clientId: 'client-a', run: { runId: 'run-a', clientId: 'client-a', testId: 'test-a', definitionHash: 'a'.repeat(64), armHashes: {}, saltRef: 'salt', startedAt: '2026-01-01T00:00:00.000Z', horizon: '2026-01-02T00:00:00.000Z', status: 'read' }, sourceDigest: 'a'.repeat(64), computedAt: '2026-01-03T00:00:00.000Z', state: 'stored', report: null, admissionDigest: 'b'.repeat(64), resultDigest: 'c'.repeat(64) }).success).toBe(false);
  });

  it('preserves legacy receipts while requiring currency provenance on new ones', () => {
    const legacy = { schemaVersion: 1 as const, clientId: 'client-a', run: { runId: 'run-a', clientId: 'client-a', testId: 'test-a', definitionHash: 'a'.repeat(64), armHashes: {}, saltRef: 'salt', startedAt: '2026-01-01T00:00:00.000Z', horizon: '2026-01-02T00:00:00.000Z', status: 'read' as const }, sourceDigest: 'a'.repeat(64), computedAt: '2026-01-03T00:00:00.000Z', state: 'insufficient' as const, report: null, admissionDigest: 'b'.repeat(64), resultDigest: 'c'.repeat(64) };
    expect(ZoneTestResultSchema.parse(legacy).schemaVersion).toBe(1);
    expect(ZoneTestResultSchema.parse({ ...legacy, schemaVersion: 2, currency: 'CAD', sourceProfile: { profileId: 'profile-cad', digest: 'd'.repeat(64) } })).toMatchObject({ schemaVersion: 2, currency: 'CAD' });
    expect(ZoneTestResultSchema.safeParse({ ...legacy, schemaVersion: 2, currency: 'CAD' }).success).toBe(false);
  });
});
