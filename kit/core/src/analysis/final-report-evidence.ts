import { z } from 'zod';

import { ProgramRunSchema, type ProgramRun } from '../contracts/program-run.js';
import { ReadReportSchema } from './read-report-schema.js';
import type { ReadReport } from './read.js';
import { srmThreshold } from './statistics.js';

const StoredReadReportRowSchema = z.object({
  id: z.string().min(1),
  client_id: z.string().min(1),
  run_id: z.string().min(1).nullable(),
  kind: z.enum(['running', 'read']),
  as_of: z.iso.datetime({ offset: true }),
  status: z.enum(['blocked_srm', 'not_yet_decided', 'blocked_unjoined', 'read']),
  config_version: z.string().min(1),
  planned_reports: z.number().int().positive(),
  core_version: z.string().min(1),
  report: z.unknown(),
  computed_at: z.iso.datetime({ offset: true }),
  computed_by: z.string().min(1),
}).strict();

export type StoredReadReportRow = z.infer<typeof StoredReadReportRowSchema>;

export type FinalReportEvidenceRefusal =
  | 'invalid_run'
  | 'invalid_now'
  | 'malformed_inventory'
  | 'duplicate_report_identity'
  | 'selected_report_missing'
  | 'report_client_mismatch'
  | 'report_run_mismatch'
  | 'report_kind_not_final'
  | 'report_body_invalid'
  | 'report_status_mismatch'
  | 'report_as_of_mismatch'
  | 'report_status_not_final'
  | 'report_before_close_window'
  | 'report_as_of_future'
  | 'report_computed_at_future'
  | 'report_computed_before_as_of'
  | 'report_cutoff_mismatch'
  | 'report_plan_mismatch'
  | 'report_evidence_status_mismatch'
  | 'report_inventory_over_allowance'
  | 'conflicting_final_reports';

export type FinalReportEvidenceAssessment =
  | { eligible: true; row: StoredReadReportRow; report: ReadReport }
  | { eligible: false; reason: FinalReportEvidenceRefusal };

export interface FinalReportEvidenceInput {
  /** The protected store's complete report inventory, decoded only after this assessment begins. */
  persistedReports: unknown;
  selectedReportId: string;
  /** A run record loaded from the immutable run store, not caller-provided request data. */
  run: unknown;
  now: string;
}

const DAY_MS = 24 * 60 * 60 * 1_000;

function refusal(reason: FinalReportEvidenceRefusal): FinalReportEvidenceAssessment {
  return { eligible: false, reason };
}

function instant(value: string): number {
  return Date.parse(value);
}

function horizonInstant(horizon: string): number {
  return instant(/^\d{4}-\d{2}-\d{2}$/.test(horizon) ? `${horizon}T00:00:00.000Z` : horizon);
}

function sameInstant(left: string, right: string): boolean {
  return instant(left) === instant(right);
}

function parseInventory(value: unknown): StoredReadReportRow[] | null {
  const inventory = z.array(z.unknown()).safeParse(value);
  if (!inventory.success) return null;
  const rows = inventory.data.map((row) => StoredReadReportRowSchema.safeParse(row));
  return rows.every((row) => row.success) ? rows.map((row) => row.data) : null;
}

/**
 * Assesses whether a selected saved report is internally sufficient final-report evidence for a future close service.
 *
 * The caller must load the complete inventory from the protected immutable report store and the run from its immutable
 * store. This data check cannot prove persistence or immutability, a recorded human review, current authority, or
 * permission to close. The authenticated close service must still enforce those checks, its current-state/audit rules,
 * and the terminal pointer/test cleanup transaction before it writes anything.
 */
export function assessFinalReportEvidence(input: FinalReportEvidenceInput): FinalReportEvidenceAssessment {
  const runResult = ProgramRunSchema.safeParse(input.run);
  if (!runResult.success) return refusal('invalid_run');
  const run: ProgramRun = runResult.data;
  const nowResult = z.iso.datetime({ offset: true }).safeParse(input.now);
  if (!nowResult.success) return refusal('invalid_now');
  const inventory = parseInventory(input.persistedReports);
  if (inventory === null) return refusal('malformed_inventory');
  if (new Set(inventory.map((row) => row.id)).size !== inventory.length) return refusal('duplicate_report_identity');

  const row = inventory.find((candidate) => candidate.id === input.selectedReportId);
  if (row === undefined) return refusal('selected_report_missing');
  if (row.client_id !== run.clientId) return refusal('report_client_mismatch');
  // A null run ID is historical data, not evidence for this exact run.
  if (row.run_id !== run.runId) return refusal('report_run_mismatch');
  if (row.kind !== 'read') return refusal('report_kind_not_final');

  const reportResult = ReadReportSchema.safeParse(row.report);
  if (!reportResult.success) return refusal('report_body_invalid');
  const report = reportResult.data as ReadReport;
  if (report.status !== row.status) return refusal('report_status_mismatch');
  if (!sameInstant(report.asOf, row.as_of)) return refusal('report_as_of_mismatch');

  const nowMs = instant(nowResult.data);
  const asOfMs = instant(row.as_of);
  const computedAtMs = instant(row.computed_at);
  const finalAtMs = horizonInstant(run.horizon) + run.refundWindowDays * DAY_MS;
  if (asOfMs < finalAtMs) return refusal('report_before_close_window');
  if (asOfMs > nowMs) return refusal('report_as_of_future');
  if (computedAtMs > nowMs) return refusal('report_computed_at_future');
  if (computedAtMs < asOfMs) return refusal('report_computed_before_as_of');
  if (!sameInstant(report.cutoff, new Date(horizonInstant(run.horizon)).toISOString())) return refusal('report_cutoff_mismatch');
  if (row.planned_reports !== run.plannedReports) return refusal('report_plan_mismatch');
  if (report.srm.holdoutShare !== run.holdoutShare || report.srm.threshold !== srmThreshold(run.plannedReports)) {
    return refusal('report_plan_mismatch');
  }
  // A final row may be blocked with an evidence-backed reason; only not-yet-decided contradicts final maturity.
  if (report.status === 'not_yet_decided') return refusal('report_status_not_final');
  if ((report.status === 'blocked_srm') !== !report.srm.passed) return refusal('report_evidence_status_mismatch');
  if (report.status !== 'blocked_srm' && report.unjoinedBound !== null) {
    if ((report.status === 'blocked_unjoined') !== report.unjoinedBound.blocked) return refusal('report_evidence_status_mismatch');
  }

  const sameRun = inventory.filter((candidate) => candidate.client_id === run.clientId && candidate.run_id === run.runId);
  if (sameRun.length > run.plannedReports) return refusal('report_inventory_over_allowance');
  if (sameRun.filter((candidate) => candidate.kind === 'read').length > 1) return refusal('conflicting_final_reports');

  return { eligible: true, row, report };
}
