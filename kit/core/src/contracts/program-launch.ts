import { z } from 'zod';

import { type BrandConfig } from './brand-config.js';
import { type SampleSizeCheck } from './program-run.js';

const Id = z.string().min(1).max(128).refine((value) => value.trim() === value && !/[\\/\u0000-\u001f\u007f]/.test(value), 'path-safe identifier required');
export const ProgramLaunchEvidenceRequestSchema = z.object({
  requestId: Id,
  expectedSnapshotId: Id,
  runId: Id,
  sampleCalculationRequestId: Id,
  expectedProfileId: Id,
  expectedProfileDigest: z.string().regex(/^[0-9a-f]{64}$/),
  expectedCheckId: Id,
  expectedConfigVersion: Id,
}).strict();
export type ProgramLaunchEvidenceRequest = z.infer<typeof ProgramLaunchEvidenceRequestSchema>;

export type ProgramLaunchEvidenceResult =
  | { ok: true; observation: 'not_durable_launch_admission'; requestId: string; runId: string; checkId: string; check: SampleSizeCheck; configVersion: string; config: BrandConfig; configDigest: string; profileId: string; profileDigest: string; windows: { conversionWindowDays: number; refundWindowDays: number }; calendar: { timeZone: string }; joins: { token: boolean; cartKey: boolean }; orderSource: 'checkout' | 'warehouse'; observedAt: string; pointer: { snapshotId: string; tableVersion: string } }
  | { ok: false; reason: 'invalid_request' | 'principal_role_required' | 'read_unavailable' | 'stale' | 'prerequisite_missing' | 'prerequisite_invalid' | 'merchant_approval_required' | 'join_not_proven' | 'program_already_running' };

export interface OperatorProgramLaunchEvidenceBinding {
  launchReadiness(context: unknown, request: unknown): Promise<ProgramLaunchEvidenceResult>;
}

/**
 * The browser may name only the immutable prerequisite identities.  Identity,
 * config, joins, clock and run contents are derived inside the private edge
 * service; accepting any of them here would turn a launch into a caller claim.
 */
export const ProgramLaunchActionRequestSchema = ProgramLaunchEvidenceRequestSchema;
export type ProgramLaunchActionRequest = ProgramLaunchEvidenceRequest;

export const ProgramLaunchActionResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), runId: Id, state: z.literal('applied'), pointerSnapshotId: Id }).strict(),
  z.object({ ok: z.literal(false), reason: z.enum(['invalid_request', 'principal_role_required', 'request_conflict', 'conflict', 'merchant_approval_required', 'end_run_coordination_unavailable', 'launch_coordination_unavailable', 'read_unavailable', 'stale', 'prerequisite_missing', 'prerequisite_invalid', 'join_not_proven', 'program_already_running', 'storage_unavailable']) }).strict(),
]);
export type ProgramLaunchActionResult = z.infer<typeof ProgramLaunchActionResultSchema>;

export interface OperatorProgramLaunchBinding extends OperatorProgramLaunchEvidenceBinding {
  launchProgram(context: unknown, request: unknown): Promise<ProgramLaunchActionResult>;
}
