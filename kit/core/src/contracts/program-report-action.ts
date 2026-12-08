import { z } from 'zod';

const Id = z.string().min(1).max(128);
const Digest = z.string().regex(/^[0-9a-f]{64}$/);
export const ProgramReportActionResultSchema = z.union([
  z.object({
    ok: z.literal(true), state: z.literal('stored'), requestId: Id, runId: Id, target: z.literal('final'),
    jobId: z.string().uuid(), reportId: z.string().uuid(), reportDigest: Digest, envelopeDigest: Digest,
  }).strict(),
  z.object({
    ok: z.literal(true), state: z.literal('stored'), requestId: Id, runId: Id, target: z.literal('monthly'),
    savedCutoff: z.iso.datetime(), slotId: z.string().startsWith('monthly:'),
    jobId: z.string().uuid(), reportId: z.string().uuid(), reportDigest: Digest, envelopeDigest: Digest,
  }).strict(),
  z.object({ ok: z.literal(false), reason: z.enum([
    'invalid_request', 'operator_role_required', 'planned_schedule_unresolved', 'request_conflict',
    'report_slot_unavailable', 'program_report_prerequisite_invalid', 'program_report_not_mature',
    'program_report_terminal_claimed', 'program_report_completion_conflict', 'report_service_unavailable',
    'report_service_busy', 'result_unknown_retry_same_request',
  ]) }).strict(),
]);
export type ProgramReportActionResult = z.infer<typeof ProgramReportActionResultSchema>;
export interface OperatorProgramReportBinding {
  generateProgramReport(context: unknown, request: unknown): Promise<ProgramReportActionResult>;
}
