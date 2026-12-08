import { FinalCloseEvidenceSchema, type FinalCloseEvidence, type FinalReportReviewReceipt } from '../contracts/final-report-review.js';
import { canonicalSerialize } from '../compile/canonical-serialization.js';
import { assessFinalReportEvidence, type FinalReportEvidenceAssessment } from './final-report-evidence.js';

const MAX_EVIDENCE_BYTES = 1_048_576;
const MAX_EVIDENCE_DEPTH = 32;

export type FinalCloseEvidenceRefusal =
  | 'final_report_evidence_invalid'
  | 'final_report_review_invalid'
  | 'final_report_review_mismatch'
  | 'final_report_review_future'
  | 'final_report_serialization_invalid'
  | 'final_report_digest_mismatch';

export type FinalCloseEvidenceAssessment =
  | { eligible: true; review: FinalReportReviewReceipt; finalReport: Extract<FinalReportEvidenceAssessment, { eligible: true }> }
  | { eligible: false; reason: FinalCloseEvidenceRefusal };

function hasSafeDepth(value: unknown, maxDepth = MAX_EVIDENCE_DEPTH): boolean {
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  let nodes = 0, characters = 0;
  while (pending.length > 0) {
    const { value: current, depth } = pending.pop()!;
    if (depth > maxDepth || ++nodes > 32_768) return false;
    if (typeof current === 'string') characters += current.length;
    if (characters > 2 * MAX_EVIDENCE_BYTES) return false;
    if (current !== null && typeof current === 'object') {
      const keys = Object.keys(current);
      if (keys.length + pending.length + nodes > 32_768) return false;
      for (const key of keys) {
        characters += key.length;
        pending.push({ value: (current as Record<string, unknown>)[key], depth: depth + 1 });
      }
    }
  }
  return true;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Verify Console's immutable review receipt before terminal admission. Console
 * has already verified current membership/session at the private boundary;
 * Core binds that trusted context to the receipt and independently validates
 * the immutable report bytes and final-report rules.
 */
export async function assessFinalCloseEvidence(input: {
  evidence: unknown;
  clientId: string;
  runId: string;
  userId: string;
  reportId: string;
  reviewId: string;
  run: unknown;
  now: string;
}): Promise<FinalCloseEvidenceAssessment> {
  const parsed = FinalCloseEvidenceSchema.safeParse(input.evidence);
  if (!parsed.success || !hasSafeDepth(parsed.data)) return { eligible: false, reason: 'final_report_review_invalid' };
  const evidence: FinalCloseEvidence = parsed.data;
  if (new TextEncoder().encode(evidence.review.report_serialization).byteLength > MAX_EVIDENCE_BYTES) {
    return { eligible: false, reason: 'final_report_evidence_invalid' };
  }
  // This inventory is scoped by Console to this store/run, so the run's
  // existing planned-report allowance is the only product count limit here.
  const allowance = typeof input.run === 'object' && input.run !== null && 'plannedReports' in input.run
    ? (input.run as { plannedReports?: unknown }).plannedReports : undefined;
  if (!Number.isInteger(allowance) || typeof allowance !== 'number' || evidence.reports.length > allowance) {
    return { eligible: false, reason: 'final_report_evidence_invalid' };
  }
  let inventoryBytes: string;
  try { inventoryBytes = JSON.stringify(evidence.reports); }
  catch { return { eligible: false, reason: 'final_report_evidence_invalid' }; }
  if (new TextEncoder().encode(inventoryBytes).byteLength > MAX_EVIDENCE_BYTES) {
    return { eligible: false, reason: 'final_report_evidence_invalid' };
  }
  if (evidence.review.client_id !== input.clientId
    || evidence.review.run_id !== input.runId
    || evidence.review.principal_user_id !== input.userId
    || evidence.review.report_id !== input.reportId
    || evidence.review.review_id !== input.reviewId) {
    return { eligible: false, reason: 'final_report_review_mismatch' };
  }
  if (Date.parse(evidence.review.reviewed_at) > Date.parse(input.now)) {
    return { eligible: false, reason: 'final_report_review_future' };
  }
  let serializedReport: unknown;
  try { serializedReport = JSON.parse(evidence.review.report_serialization); }
  catch { return { eligible: false, reason: 'final_report_serialization_invalid' }; }
  if (!hasSafeDepth(serializedReport)) return { eligible: false, reason: 'final_report_serialization_invalid' };
  if (await sha256Hex(evidence.review.report_serialization) !== evidence.review.report_digest) {
    return { eligible: false, reason: 'final_report_digest_mismatch' };
  }
  const finalReport = assessFinalReportEvidence({
    persistedReports: evidence.reports,
    selectedReportId: evidence.review.report_id,
    run: input.run,
    now: input.now,
  });
  if (!finalReport.eligible) return { eligible: false, reason: 'final_report_evidence_invalid' };
  // Compare parsed database bytes to the selected persisted row. Do not
  // reserialize JS before hashing: the digest above intentionally covers raw
  // UTF-8 bytes produced by Console/SQL.
  if (canonicalSerialize(serializedReport) !== canonicalSerialize(finalReport.row)) {
    return { eligible: false, reason: 'final_report_review_mismatch' };
  }
  return { eligible: true, review: evidence.review, finalReport };
}
