import { describe, expect, it } from 'vitest';
import { computeZoneTestSample } from '../../src/analysis/zone-test-sample.js';

const source = {
  client_id: 'client-a', program_run_id: 'program-a', test_id: 'hero', page_type: 'category', zone_id: 'hero-zone', table_version: 'table-a', definition_hash: 'a'.repeat(64), treatment_by_state: { focused: 'candidate-a' }, source_profile_id: 'profile-a', source_profile_digest: 'b'.repeat(64), source_cutoff: '2026-01-01T00:00:00.000Z', eligible_visitors: 10_000, converted_visitors: 500, observed_days: 10, minimum_detectable_lift: 0.1, max_days: 365, planned_zone_tests: 2, source_digest: 'c'.repeat(64),
};

describe('zone test protected sample calculation', () => {
  it('derives 50/50 sample and fixed horizon from trusted aggregates', () => {
    const result = computeZoneTestSample({ checkId: 'check-a', computedAt: '2026-01-02T00:00:00.000Z', source });
    expect(result).toMatchObject({ allocation: 0.5, alpha: 0.025, sourceRows: 10_000, pageType: 'category', zoneId: 'hero-zone' });
    expect(Date.parse(result!.horizon)).toBeGreaterThan(Date.parse(result!.computedAt));
  });
  it('honestly refuses infeasible or zero-baseline inputs', () => {
    expect(computeZoneTestSample({ checkId: 'check-a', computedAt: '2026-01-02T00:00:00.000Z', source: { ...source, max_days: 1 } })).toBeNull();
    expect(computeZoneTestSample({ checkId: 'check-a', computedAt: '2026-01-02T00:00:00.000Z', source: { ...source, converted_visitors: 0 } })).toBeNull();
  });
});
