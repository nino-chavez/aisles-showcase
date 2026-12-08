import { expect, it } from 'vitest';
import { assessFinalReportEvidence } from '../../src/analysis/final-report-evidence.js';
import { computeRead } from '../../src/analysis/read.js';

function evidence() {
  const now = '2026-10-03T00:00:00.000Z';
  const run = { runId: 'run-a', clientId: 'client-a', checkId: 'check-a', holdoutShare: 0.5,
    conversionWindowDays: 1, refundWindowDays: 2, startedAt: '2026-09-01', horizon: '2026-10-01',
    plannedReports: 2, launchedBy: 'principal-a', status: 'running', endedAt: null };
  const report = computeRead({ asOf: now, config: run, currency: 'USD', plannedReports: 2, visitors: [], orders: [] });
  const row = { id: '5d81a480-8c84-465f-964a-8a4c305bbf94', client_id: run.clientId, run_id: run.runId,
    kind: 'read', as_of: now, status: report.status, config_version: 'config-a', planned_reports: 2,
    core_version: 'core-a', report, computed_at: now, computed_by: 'reporter-a' };
  return { persistedReports: [row], selectedReportId: row.id, run, now };
}

it('accepts the offset timestamps returned by a database for the same instant', () => {
  const input = evidence();
  input.persistedReports[0]!.as_of = '2026-10-03T00:00:00+00:00';
  input.persistedReports[0]!.computed_at = '2026-10-03T00:00:00+00:00';
  input.now = '2026-10-02T19:00:00-05:00';
  expect(assessFinalReportEvidence(input)).toMatchObject({ eligible: true });
});

it('refuses a report body computed under a different holdout plan', () => {
  const input = evidence();
  input.persistedReports[0]!.report.srm.holdoutShare = 0.2;
  expect(assessFinalReportEvidence(input)).toMatchObject({ eligible: false });
});

it('refuses a report body whose split threshold used a different report allowance', () => {
  const input = evidence();
  input.persistedReports[0]!.report.srm.threshold *= 2;
  expect(assessFinalReportEvidence(input)).toMatchObject({ eligible: false });
});

it('refuses a blocked-unjoined label when the saved bound says it was not blocked', () => {
  const input = evidence();
  input.persistedReports[0]!.status = 'blocked_unjoined';
  input.persistedReports[0]!.report.status = 'blocked_unjoined';
  expect(input.persistedReports[0]!.report.unjoinedBound!.blocked).toBe(false);
  expect(assessFinalReportEvidence(input)).toMatchObject({ eligible: false });
});
