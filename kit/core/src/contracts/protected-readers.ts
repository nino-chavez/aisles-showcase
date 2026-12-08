import { z } from 'zod';
import { SampleSizeCheckSchema, ProgramRunSchema } from './program-run.js';
import { PointerPublicationIdentitySchema } from './layout-table-and-pointer.js';
import { PassedRenderIdentitySchema, PublicationSourceIdentitySchema } from './publication.js';

const Id = z.string().min(1).max(128).refine(value => value.trim() === value && !/[\\/\u0000-\u001f\u007f]/.test(value), 'path-safe identifier required');
const Uuid = z.uuid();
export const PROTECTED_READER_LIMIT = 32;
const Cursor = z.number().int().positive();
const EmptyRequestSchema = z.object({}).strict();
export const CurrentMeasurementInputRequestSchema = EmptyRequestSchema;
export const CurrentMeasurementInputResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), eligibility: z.literal('eligible'), profile: z.object({ profileId: Id, digest: z.string().regex(/^[0-9a-f]{64}$/) }).strict() }).strict(),
  z.object({ ok: z.literal(false), eligibility: z.literal('refused'), reason: z.enum(['invalid_request', 'operator_role_required', 'profile_missing', 'profile_invalid', 'stale', 'read_unavailable']) }).strict(),
]);
export type CurrentMeasurementInputResult = z.infer<typeof CurrentMeasurementInputResultSchema>;
export const LaunchReadinessRequestSchema = z.object({ sampleCalculationRequestId: Id }).strict();
export const LaunchReadinessResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), eligibility: z.literal('eligible'), sampleCalculationRequestId: Id, checkId: Id, check: SampleSizeCheckSchema, profile: z.object({ profileId: Id, digest: z.string().regex(/^[0-9a-f]{64}$/) }).strict(), config: z.object({ configVersion: Id, digest: z.string().regex(/^[0-9a-f]{64}$/) }).strict(), pointer: z.object({ snapshotId: Id, tableVersion: Id }).strict(), calendar: z.object({ timeZone: z.string().min(1) }).strict(), windows: z.object({ conversionWindowDays: z.number().int().nonnegative(), refundWindowDays: z.number().int().nonnegative() }).strict(), orderSource: z.enum(['checkout', 'warehouse']) }).strict(),
  z.object({ ok: z.literal(false), eligibility: z.literal('refused'), reason: z.enum(['invalid_request', 'principal_role_required', 'receipt_missing', 'receipt_invalid', 'read_unavailable', 'stale', 'prerequisite_missing', 'prerequisite_invalid', 'merchant_approval_required', 'join_not_proven', 'program_already_running']) }).strict(),
]);
export type LaunchReadinessResult = z.infer<typeof LaunchReadinessResultSchema>;
export const PublicationHistoryRequestSchema = z.object({ limit: z.number().int().min(1).max(PROTECTED_READER_LIMIT), cursor: Cursor.optional(), selectedPublicationId: Uuid.optional() }).strict();
export const PublicationHistoryEntrySchema = z.object({ publicationId: Uuid, action: z.enum(['publish', 'rollback']), targetPublicationId: Uuid.nullable(), appliedAt: z.iso.datetime({ offset: true }), source: PublicationSourceIdentitySchema, review: z.object({ reviewId: Uuid, renderRequestId: Uuid, evidenceDigest: z.string().regex(/^[0-9a-f]{64}$/) }).strict() }).strict();
export type PublicationHistoryEntry = z.infer<typeof PublicationHistoryEntrySchema>;
export const PublicationHistoryResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), eligibility: z.literal('eligible'), entries: z.array(PublicationHistoryEntrySchema).max(PROTECTED_READER_LIMIT), nextCursor: Cursor.nullable(), selected: PublicationHistoryEntrySchema.nullable() }).strict(),
  z.object({ ok: z.literal(false), eligibility: z.literal('refused'), reason: z.enum(['invalid_request', 'operator_role_required', 'read_unavailable', 'selected_publication_missing', 'history_invalid']) }).strict(),
]);
export type PublicationHistoryResult = z.infer<typeof PublicationHistoryResultSchema>;
const HistoricalRenderPointerSchema = z.object({
  snapshotId: Id,
  tableVersion: Id,
  generation: z.number().int().nonnegative(),
  tableContentHash: z.string().regex(/^[0-9a-f]{64}$/),
  publication: PointerPublicationIdentitySchema,
}).strict();
export const HistoricalRenderRequestSchema = z.object({ pointer: HistoricalRenderPointerSchema }).strict();
export type HistoricalRenderRequest = z.infer<typeof HistoricalRenderRequestSchema>;
export const HistoricalRenderResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), eligibility: z.literal('eligible'), publicationId: Uuid, render: PassedRenderIdentitySchema }).strict(),
  z.object({ ok: z.literal(false), eligibility: z.literal('refused'), reason: z.enum(['invalid_request', 'operator_role_required', 'read_unavailable', 'receipt_missing', 'identity_mismatch']) }).strict(),
]);
export type HistoricalRenderResult = z.infer<typeof HistoricalRenderResultSchema>;
export const ProgramRunReadRequestSchema = z.object({ runId: Id }).strict();
export const ProgramRunReadResultSchema = z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), run: ProgramRunSchema }).strict(), z.object({ ok: z.literal(false), reason: z.enum(['not_found', 'invalid_request', 'read_unavailable', 'forbidden']) }).strict()]);
export type ProgramRunReadResult = z.infer<typeof ProgramRunReadResultSchema>;
export interface OperatorProtectedReadersBinding { sectionTestOptions(context:unknown,request:unknown):Promise<SectionTestOptionsResult>; currentMeasurementInput(context: unknown, request: unknown): Promise<CurrentMeasurementInputResult>; protectedLaunchReadiness(context: unknown, request: unknown): Promise<LaunchReadinessResult>; publicationHistory(context: unknown, request: unknown): Promise<PublicationHistoryResult>; historicalRender(context: unknown, request: unknown): Promise<HistoricalRenderResult>; programRun(context: unknown, request: unknown): Promise<ProgramRunReadResult>; }
export const SectionTestOptionsResultSchema = z.discriminatedUnion('ok', [
 z.object({ok:z.literal(true),clientId:Id,snapshotId:Id,tableVersion:Id,programRunId:Id.nullable(),tests:z.array(z.object({testId:Id,pageType:Id,zoneId:Id,definitionHash:z.string().regex(/^[0-9a-f]{64}$/),treatmentByState:z.record(Id,Id)}).strict()).max(64),activeRuns:z.array(z.object({runId:Id,testId:Id,definitionHash:z.string().min(1)}).strict()).max(64),savedRuns:z.array(z.object({runId:Id,testId:Id,status:z.enum(['running','read','aborted']),startedAt:z.string().min(1),horizon:z.string().min(1)}).strict()).max(32)}).strict(),
 z.object({ok:z.literal(false),reason:z.enum(['invalid_request','operator_role_required','read_unavailable','published_source_unavailable','stale'])}).strict(),
]);
export type SectionTestOptionsResult=z.infer<typeof SectionTestOptionsResultSchema>;
