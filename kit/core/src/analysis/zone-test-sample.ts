import { visitorsNeeded } from './sample-size.js';
import { ZoneTestSampleCheckSchema, type ZoneTestSampleCheck } from '../contracts/zone-test-lifecycle.js';
import { type ZoneTestSampleSource } from '../contracts/zone-test-sample.js';

const DAY_MS = 86_400_000;

/** Pure calculation over a restricted reporter's trusted, bounded aggregate. */
export function computeZoneTestSample(input: { checkId: string; computedAt: string; source: ZoneTestSampleSource }): ZoneTestSampleCheck | null {
  const { source } = input;
  const baselineRate = source.converted_visitors / source.eligible_visitors;
  const dailyEligibleVisitors = Math.floor(source.eligible_visitors / source.observed_days);
  if (!(baselineRate > 0 && baselineRate < 1) || dailyEligibleVisitors < 1 || baselineRate * (1 + source.minimum_detectable_lift) > 1) return null;
  const alpha = 0.05 / source.planned_zone_tests;
  const requiredVisitors = Math.ceil(visitorsNeeded({ baselineRate, minimumDetectableLift: source.minimum_detectable_lift, holdoutShare: 0.5, alpha, power: 0.8 }));
  const days = Math.ceil(requiredVisitors / dailyEligibleVisitors);
  if (days > source.max_days) return null;
  const horizon = new Date(Date.parse(input.computedAt) + days * DAY_MS).toISOString();
  return ZoneTestSampleCheckSchema.parse({
    schemaVersion: 1, checkId: input.checkId, clientId: source.client_id, programRunId: source.program_run_id,
    testId: source.test_id, pageType: source.page_type, zoneId: source.zone_id, tableVersion: source.table_version,
    definitionHash: source.definition_hash, treatmentByState: source.treatment_by_state, computedAt: input.computedAt,
    sourceCutoff: source.source_cutoff, baselineRate, dailyEligibleVisitors, minimumDetectableLift: source.minimum_detectable_lift,
    visitorsNeeded: requiredVisitors, maxDays: source.max_days, plannedZoneTests: source.planned_zone_tests, alpha, power: 0.8,
    allocation: 0.5, horizon, sourceProfileId: source.source_profile_id, sourceProfileDigest: source.source_profile_digest,
    sourceDigest: source.source_digest, sourceRows: source.eligible_visitors,
  });
}
