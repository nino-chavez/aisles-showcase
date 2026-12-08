import { describe, expect, it } from 'vitest';

import { assessFinalReportEvidence, type FinalReportEvidenceInput, type StoredReadReportRow } from '../../src/analysis/final-report-evidence.js';
import { computeRead, type ReadInput } from '../../src/analysis/read.js';
import type { ProgramRun } from '../../src/contracts/program-run.js';

const run: ProgramRun = {
  runId: 'run-a', clientId: 'client-a', checkId: 'check-a', holdoutShare: 0.5,
  conversionWindowDays: 1, refundWindowDays: 2, startedAt: '2026-01-01', horizon: '2026-01-10',
  plannedReports: 2, launchedBy: 'principal-a', status: 'running', endedAt: null,
};
const finalAt = '2026-01-12T00:00:00.000Z';

function readInput(overrides: Partial<ReadInput> = {}): ReadInput {
  return {
    asOf: finalAt,
    config: { holdoutShare: run.holdoutShare, conversionWindowDays: run.conversionWindowDays, refundWindowDays: run.refundWindowDays, horizon: run.horizon },
    currency: 'USD', plannedReports: run.plannedReports,
    visitors: [
      { unitKey: 'control', unit: 'visitor', visitorHashes: ['control'], group: 'control', groupsSeen: 1, entryAt: '2026-01-08T00:00:00.000Z', cartLinks: 0 },
      { unitKey: 'kit', unit: 'visitor', visitorHashes: ['kit'], group: 'kit', groupsSeen: 1, entryAt: '2026-01-08T00:00:00.000Z', cartLinks: 0 },
    ],
    orders: [],
    ...overrides,
  };
}

function row(overrides: Partial<StoredReadReportRow> = {}): StoredReadReportRow {
  const report = computeRead(readInput());
  return {
    id: 'report-a', client_id: run.clientId, run_id: run.runId, kind: 'read', as_of: finalAt,
    status: report.status, config_version: 'config-a', planned_reports: run.plannedReports,
    core_version: 'core-a', report, computed_at: finalAt, computed_by: 'reporter-a', ...overrides,
  };
}

function input(overrides: Partial<FinalReportEvidenceInput> = {}): FinalReportEvidenceInput {
  const selected = row();
  return { persistedReports: [selected], selectedReportId: selected.id, run, now: finalAt, ...overrides };
}

function expectEligible(value: FinalReportEvidenceInput): void {
  expect(assessFinalReportEvidence(value)).toMatchObject({ eligible: true });
}

function expectRefusal(value: FinalReportEvidenceInput, reason: string): void {
  expect(assessFinalReportEvidence(value)).toEqual({ eligible: false, reason });
}

describe('assessFinalReportEvidence', () => {
  it('accepts a final report exactly at the horizon plus refund-window boundary', () => {
    expectEligible(input());
  });

  it('refuses an absent selection, the wrong store/run, and a legacy null run', () => {
    expectRefusal(input({ selectedReportId: 'missing' }), 'selected_report_missing');
    expectRefusal(input({ persistedReports: [row({ client_id: 'client-b' })] }), 'report_client_mismatch');
    expectRefusal(input({ persistedReports: [row({ run_id: 'run-b' })] }), 'report_run_mismatch');
    expectRefusal(input({ persistedReports: [row({ run_id: null })] }), 'report_run_mismatch');
  });

  it('refuses a running row, malformed inventory/body, and inconsistent report identity fields', () => {
    expectRefusal(input({ persistedReports: [row({ kind: 'running' })] }), 'report_kind_not_final');
    expectRefusal(input({ persistedReports: [{}] }), 'malformed_inventory');
    expectRefusal(input({ persistedReports: [row({ as_of: 'not-a-date' })] }), 'malformed_inventory');
    expectRefusal(input({ persistedReports: [row({ report: { no: 'report' } })] }), 'report_body_invalid');
    const status = row();
    expectRefusal(input({ persistedReports: [{ ...status, status: 'blocked_srm' }] }), 'report_status_mismatch');
    const asOf = row();
    expectRefusal(input({ persistedReports: [{ ...asOf, as_of: '2026-01-12T00:00:01.000Z' }] }), 'report_as_of_mismatch');
  });

  it('refuses premature, future, stale-plan, malformed-cutoff, and impossible computation evidence', () => {
    const early = row({ as_of: '2026-01-11T23:59:59.999Z', computed_at: '2026-01-11T23:59:59.999Z' });
    const earlyReport = computeRead(readInput({ asOf: early.as_of }));
    early.report = earlyReport;
    early.status = earlyReport.status;
    expectRefusal(input({ persistedReports: [early], now: early.as_of }), 'report_before_close_window');
    expectRefusal(input({ now: '2026-01-11T23:59:59.999Z', persistedReports: [row()] }), 'report_as_of_future');
    expectRefusal(input({ persistedReports: [row({ planned_reports: 1 })] }), 'report_plan_mismatch');
    const cutoff = row();
    const cutoffReport = computeRead(readInput());
    cutoff.report = { ...cutoffReport, cutoff: '2026-01-09T00:00:00.000Z' };
    expectRefusal(input({ persistedReports: [cutoff] }), 'report_cutoff_mismatch');
    expectRefusal(input({ persistedReports: [row({ computed_at: '2026-01-11T23:59:59.999Z' })] }), 'report_computed_before_as_of');
    expectRefusal(input({ persistedReports: [row({ computed_at: '2026-01-12T00:00:00.001Z' })] }), 'report_computed_at_future');
  });

  it('refuses duplicate identities, over-allowance, and competing final evidence without counting other runs', () => {
    const first = row();
    expectRefusal(input({ persistedReports: [first, { ...first }] }), 'duplicate_report_identity');
    expectRefusal(input({ persistedReports: [first, row({ id: 'running-a', kind: 'running' }), row({ id: 'running-b', kind: 'running' })] }), 'report_inventory_over_allowance');
    expectRefusal(input({ persistedReports: [first, row({ id: 'report-b' })] }), 'conflicting_final_reports');
    expectEligible(input({ persistedReports: [first, row({ id: 'other-run', run_id: 'run-b', client_id: 'client-b' }), row({ id: 'other-run-2', run_id: 'run-b', client_id: 'client-b' })] }));
  });

  it('keeps legitimate no-estimate evidence intact', () => {
    const blockedSrm = computeRead(readInput({ visitors: [
      { unitKey: 'control', unit: 'visitor', visitorHashes: ['control'], group: 'control', groupsSeen: 1, entryAt: '2026-01-08T00:00:00.000Z', cartLinks: 0 },
      ...Array.from({ length: 100 }, (_, index) => ({ unitKey: `kit-${index}`, unit: 'visitor' as const, visitorHashes: [`kit-${index}`], group: 'kit' as const, groupsSeen: 1, entryAt: '2026-01-08T00:00:00.000Z', cartLinks: 0 })),
    ] }));
    const blockedUnjoinedVisitors = ['control', 'kit'].flatMap((group) => Array.from({ length: 1_000 }, (_, index) => ({
      unitKey: `${group}-${index}`, unit: 'visitor' as const, visitorHashes: [`${group}-${index}`], group: group as 'control' | 'kit', groupsSeen: 1,
      entryAt: '2026-01-08T00:00:00.000Z', cartLinks: 0,
    })));
    const blockedUnjoinedOrders = [
      ...Array.from({ length: 900 }, (_, index) => ({ unitKey: `control-${index}`, group: 'control' as const, placedAt: '2026-01-08T00:00:00.000Z', value: 10, currency: 'USD', status: 'matured' as const, maturesAt: '2026-01-08T00:00:00.000Z' })),
      ...Array.from({ length: 950 }, (_, index) => ({ unitKey: `kit-${index}`, group: 'kit' as const, placedAt: '2026-01-08T00:00:00.000Z', value: 10, currency: 'USD', status: 'matured' as const, maturesAt: '2026-01-08T00:00:00.000Z' })),
      ...Array.from({ length: 200 }, () => ({ unitKey: null, group: null, placedAt: '2026-01-08T00:00:00.000Z', value: 10, currency: 'USD', status: 'matured' as const, maturesAt: '2026-01-08T00:00:00.000Z' })),
    ];
    const blockedUnjoined = computeRead(readInput({ visitors: blockedUnjoinedVisitors, orders: blockedUnjoinedOrders }));
    const zeroUnits = computeRead(readInput({ visitors: [] }));
    expect(blockedSrm.status).toBe('blocked_srm');
    expect(blockedUnjoined.status).toBe('blocked_unjoined');
    expect(zeroUnits.metrics?.conversion.errorMessage).not.toBeNull();
    for (const report of [blockedSrm, blockedUnjoined, zeroUnits]) {
      expectEligible(input({ persistedReports: [row({ report, status: report.status })] }));
    }
  });

  it('does not mutate caller input; each refusal guard is restored by the unmodified control', () => {
    const value = input();
    const before = structuredClone(value);
    expectRefusal({ ...value, persistedReports: [row({ planned_reports: 1 })] }, 'report_plan_mismatch');
    expectEligible(value);
    expect(value).toEqual(before);
  });
});
