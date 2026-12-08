import { z } from 'zod';

import { FinalCloseEvidenceSchema } from './final-report-review.js';
import { PublicationSourceIdentitySchema } from './publication.js';
import { ZoneTestStartRequestSchema, type ZoneTestStartRequest } from './zone-test-lifecycle.js';

export type {
  OperatorZoneTestReadBinding,
  ZoneTestRunReadRequest,
  ZoneTestRunReadResult,
} from './zone-test-read.js';
export {
  ZONE_TEST_RUN_READ_MAX_BYTES,
  ZoneTestReadClientIdSchema,
  ZoneTestRunReadRequestSchema,
  ZoneTestRunReadResultSchema,
} from './zone-test-read.js';

const IdentifierSchema = z.string().min(1).max(128).refine((value) => value.trim() === value, 'identifier must not have surrounding whitespace').refine(
  (value) => value !== '__proto__' && value !== 'prototype' && value !== 'constructor',
  'reserved identifier',
);

export const OperatorControlContextSchema = z.object({
  clientId: IdentifierSchema.refine((value) => !value.includes('/'), 'invalid client key'),
  userId: IdentifierSchema,
  sessionId: IdentifierSchema,
  role: z.enum(['operator', 'principal', 'merchant']),
}).strict();
export type OperatorControlContext = z.infer<typeof OperatorControlContextSchema>;

const ControlBaseSchema = z.object({
  requestId: IdentifierSchema,
  expectedSnapshotId: IdentifierSchema.nullable(),
});
const ProgramActionSchema = ControlBaseSchema.extend({
  action: z.enum(['programOff', 'programOn']),
}).strict();
const ZoneActionSchema = ControlBaseSchema.extend({
  action: z.enum(['zoneOff', 'zoneCurrent']),
  zoneId: IdentifierSchema,
}).strict();
const RunActionSchema = ControlBaseSchema.extend({
  action: z.enum(['stopZoneTest', 'endRun']),
  runId: IdentifierSchema,
}).strict();
export const StartZoneTestCommandSchema = ZoneTestStartRequestSchema.extend({ action: z.literal('startZoneTest') }).strict();
export type StartZoneTestCommand = z.infer<typeof StartZoneTestCommandSchema>;
const FinalCloseActionSchema = ControlBaseSchema.extend({
  action: z.literal('finalClose'),
  runId: IdentifierSchema,
  reportId: z.string().uuid(),
  reviewId: z.string().uuid(),
}).strict();
const ApprovalActionSchema = ControlBaseSchema.extend({
  action: z.enum(['approveProgram', 'approveZone']),
  offActionId: IdentifierSchema,
}).strict();
const ZoneApprovalActionSchema = ApprovalActionSchema.extend({
  action: z.literal('approveZone'),
  zoneId: IdentifierSchema,
}).strict();
const ProgramApprovalActionSchema = ApprovalActionSchema.extend({
  action: z.literal('approveProgram'),
}).strict();
export const PublishControlCommandSchema = ControlBaseSchema.extend({
  action: z.literal('publish'),
  reviewId: z.uuid(),
  source: PublicationSourceIdentitySchema,
}).strict();
export type PublishControlCommand = z.infer<typeof PublishControlCommandSchema>;
export const RollbackControlCommandSchema = ControlBaseSchema.extend({
  action: z.literal('rollback'),
  publicationId: z.uuid(),
}).strict();
export type RollbackControlCommand = z.infer<typeof RollbackControlCommandSchema>;
export const PublicationControlCommandSchema = z.discriminatedUnion('action', [
  PublishControlCommandSchema,
  RollbackControlCommandSchema,
]);
export type PublicationControlCommand = z.infer<typeof PublicationControlCommandSchema>;

export const ControlCommandSchema = z.discriminatedUnion('action', [
  ProgramActionSchema,
  ZoneActionSchema,
  RunActionSchema,
  StartZoneTestCommandSchema,
  FinalCloseActionSchema,
  ProgramApprovalActionSchema,
  ZoneApprovalActionSchema,
  PublishControlCommandSchema,
  RollbackControlCommandSchema,
]);
export type ControlCommand = z.infer<typeof ControlCommandSchema>;

export const ApprovalReceiptSchema = z.object({
  approvalId: IdentifierSchema,
  clientId: IdentifierSchema.refine((value) => !value.includes('/'), 'invalid client key'),
  userId: IdentifierSchema,
  scope: z.enum(['program', 'zone']),
  zoneId: IdentifierSchema.nullable(),
  offActionId: IdentifierSchema,
}).strict();
export type ApprovalReceipt = z.infer<typeof ApprovalReceiptSchema>;

const CoreProgramApprovalSchema = ProgramApprovalActionSchema.extend({ approval: ApprovalReceiptSchema }).strict();
const CoreZoneApprovalSchema = ZoneApprovalActionSchema.extend({ approval: ApprovalReceiptSchema }).strict();
const CoreFinalCloseActionSchema = FinalCloseActionSchema.extend({ evidence: FinalCloseEvidenceSchema }).strict();
export const CoreControlCommandSchema = z.discriminatedUnion('action', [
  ProgramActionSchema,
  ZoneActionSchema,
  RunActionSchema,
  StartZoneTestCommandSchema,
  CoreProgramApprovalSchema,
  CoreZoneApprovalSchema,
  CoreFinalCloseActionSchema,
  PublishControlCommandSchema,
  RollbackControlCommandSchema,
]);
export type CoreControlCommand = z.infer<typeof CoreControlCommandSchema>;

export interface ControlApproval {
  approvalId: string;
  userId: string;
}
export const ControlHoldSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('clear') }).strict(),
  z.object({ state: z.literal('unknown') }).strict(),
  z.object({
    state: z.literal('held'),
    offActionId: IdentifierSchema,
    approval: z.object({ approvalId: IdentifierSchema, userId: IdentifierSchema }).strict().nullable(),
  }).strict(),
]);
export type ControlHold = z.infer<typeof ControlHoldSchema>;
export interface ControlState {
  pointer: import('./layout-table-and-pointer.js').Pointer | null;
  program: ControlHold;
  zones: Record<string, ControlHold>;
  publication?: import('./publication.js').AppliedPublicationSummary | null;
}
export type ControlRefusal =
  | 'conflict'
  | 'request_conflict'
  | 'verified_control_required'
  | 'unsupported_action'
  | 'merchant_approval_required'
  | 'merchant_role_required'
  | 'operator_role_required'
  | 'principal_role_required'
  | 'approval_mismatch'
  | 'unknown_zone'
  | 'unknown_run'
  | 'unknown_table'
  | 'zone_sample_unavailable'
  | 'zone_sample_invalid'
  | 'zone_test_conflict'
  | 'program_run_not_running'
  | 'final_report_evidence_invalid'
  | 'final_report_review_invalid'
  | 'final_report_review_mismatch'
  | 'final_report_review_future'
  | 'final_report_serialization_invalid'
  | 'final_report_digest_mismatch'
  | 'publication_review_invalid'
  | 'publication_source_invalid'
  | 'publication_evidence_invalid'
  | 'running_test_changed'
  | 'publication_not_applied'
  | 'publication_unavailable'
  // Retryable: an admitted endRun intent is durable, but R2 terminal evidence
  // is currently missing, corrupt, or ambiguous. Exact retry reconciles it.
  | 'end_run_coordination_unavailable';
export type ControlResult =
  | { ok: true; state: ControlState }
  | { ok: false; reason: ControlRefusal; state: ControlState };

const PublicationRecoveryLiveSchema = z.object({
  tableVersion: IdentifierSchema.nullable(),
  publicationId: z.uuid().nullable(),
}).strict();
const PublicationRecoveryBaseSchema = z.object({
  requestId: IdentifierSchema,
  command: PublicationControlCommandSchema,
  savedTableVersion: IdentifierSchema.nullable(),
  priorLive: PublicationRecoveryLiveSchema,
}).strict();

/**
 * Durable publication storage outcome. This deliberately is not a publication
 * receipt: only `applied` has an immutable applied receipt in the pointer DO.
 */
export const PublicationRecoveryResultSchema = z.union([
  PublicationRecoveryBaseSchema.extend({ outcome: z.literal('applied') }).strict(),
  PublicationRecoveryBaseSchema.extend({ outcome: z.literal('saved_but_not_live'), retryable: z.literal(true) }).strict(),
  PublicationRecoveryBaseSchema.extend({
    outcome: z.literal('saved_but_not_live'),
    retryable: z.literal(false),
    terminalReason: z.string().min(1),
  }).strict(),
  PublicationRecoveryBaseSchema.extend({ outcome: z.literal('refused_before_storage'), reason: z.string().min(1) }).strict(),
  PublicationRecoveryBaseSchema.extend({ outcome: z.literal('unknown') }).strict(),
]);
export type PublicationRecoveryResult = z.infer<typeof PublicationRecoveryResultSchema>;

export interface OperatorControlBinding {
  control(context: OperatorControlContext, command: CoreControlCommand): Promise<ControlResult>;
  readControlState(clientId: string): Promise<ControlState>;
  readPublicationRecovery(context: OperatorControlContext, command: PublicationControlCommand): Promise<PublicationRecoveryResult>;
}

export interface PublicationControlRetryIdentity {
  clientId: string;
  userId: string;
  payload: PublicationControlCommand;
}

/**
 * Exact retry identity keeps the currently admitted user and full payload while
 * deliberately excluding session and role. Every call still parses and checks
 * the supplied current context before this identity is consulted.
 */
export function publicationControlRetryIdentity(
  context: OperatorControlContext,
  command: PublicationControlCommand,
): PublicationControlRetryIdentity {
  return {
    clientId: context.clientId,
    userId: context.userId,
    payload: structuredClone(command),
  };
}
