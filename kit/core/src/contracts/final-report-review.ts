import { z } from 'zod';

/**
 * Immutable receipt emitted by Console after it has authenticated the current
 * principal and locked the selected final report/review rows. It is carried
 * only across the private Console-to-Core service binding, never by a browser.
 */
export const FinalReportReviewReceiptSchema = z.object({
  review_id: z.string().uuid(),
  client_id: z.string().min(1).max(128),
  report_id: z.string().uuid(),
  run_id: z.string().min(1).max(128),
  report_digest: z.string().regex(/^[0-9a-f]{64}$/, 'must be a SHA-256 hex digest'),
  report_serialization: z.string().max(1_048_576),
  principal_user_id: z.string().uuid(),
  principal_session_id: z.string().uuid(),
  request_id: z.string().min(1).max(128),
  attestation: z.literal('reviewed-entire-final-report'),
  reviewed_at: z.iso.datetime({ offset: true }),
}).strict();
export type FinalReportReviewReceipt = z.infer<typeof FinalReportReviewReceiptSchema>;

export const FinalCloseEvidenceSchema = z.object({
  review: FinalReportReviewReceiptSchema,
  reports: z.array(z.unknown()).max(256),
}).strict();
export type FinalCloseEvidence = z.infer<typeof FinalCloseEvidenceSchema>;
