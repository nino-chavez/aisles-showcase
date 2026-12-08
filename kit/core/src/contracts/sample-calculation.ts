import { z } from 'zod';

import { SampleSizeCheckSchema, type SampleSizeCheck } from './program-run.js';
import type { OperatorControlContext } from './operator-control.js';

const IdentifierSchema = z.string().min(1).max(128)
  .refine((value) => value.trim() === value, 'identifier must not have surrounding whitespace')
  .refine((value) => value !== '__proto__' && value !== 'prototype' && value !== 'constructor', 'reserved identifier')
  .refine((value) => !/[\\/\u0000-\u001f\u007f]/.test(value), 'identifier is not path-safe');
const DigestSchema = z.string().regex(/^[0-9a-f]{64}$/, 'must be a SHA-256 hex digest');
const SourceReferenceSchema = z.string().min(1).max(2_048);

/** The only caller-controlled calculation inputs are an idempotency key and an exact reviewed profile version. */
export const SampleCalculationRequestSchema = z.object({
  requestId: IdentifierSchema,
  profileId: IdentifierSchema,
  expectedProfileDigest: DigestSchema,
}).strict();
export type SampleCalculationRequest = z.infer<typeof SampleCalculationRequestSchema>;

/**
 * Infrastructure-provisioned reviewed planning source. This is not a browser approval
 * record, and this package deliberately exposes no user-facing method that writes one.
 */
export const MeasurementInputProfileSchema = z.object({
  clientId: IdentifierSchema,
  profileId: IdentifierSchema,
  createdAt: z.iso.datetime(),
  approvedAt: z.iso.datetime(),
  approvedBy: IdentifierSchema,
  sourceReferences: z.object({
    baselineRate: SourceReferenceSchema,
    dailyEligibleVisitors: SourceReferenceSchema,
  }).strict(),
  baselineRate: z.number().finite().gt(0).lt(1),
  dailyEligibleVisitors: z.number().int().positive().max(10_000_000),
  minimumDetectableLift: z.number().finite().gt(0).max(10),
  alpha: z.number().finite().gte(0.0001).lte(0.9999),
  power: z.number().finite().gte(0.0001).lte(0.9999),
  maxDays: z.number().int().positive().max(3_660),
}).strict().superRefine((profile, ctx) => {
  if (Date.parse(profile.approvedAt) < Date.parse(profile.createdAt)) {
    ctx.addIssue({ code: 'custom', path: ['approvedAt'], message: 'approval must not precede source creation' });
  }
  if (profile.baselineRate * (1 + profile.minimumDetectableLift) > 1) {
    ctx.addIssue({ code: 'custom', path: ['minimumDetectableLift'], message: 'treatment rate must not exceed one' });
  }
});
export type MeasurementInputProfile = z.infer<typeof MeasurementInputProfileSchema>;

const RequesterAuditSchema = z.object({
  clientId: IdentifierSchema,
  userId: IdentifierSchema,
  sessionId: IdentifierSchema,
  role: z.enum(['operator', 'principal']),
}).strict();
export type SampleCalculationRequesterAudit = z.infer<typeof RequesterAuditSchema>;

/** Immutable recovery record. It retains the source digest and result so a retry never needs a vanished profile. */
export const SampleCalculationReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  request: SampleCalculationRequestSchema,
  requester: RequesterAuditSchema,
  computedAt: z.iso.datetime(),
  profileDigest: DigestSchema,
  check: SampleSizeCheckSchema,
}).strict();
export type SampleCalculationReceipt = z.infer<typeof SampleCalculationReceiptSchema>;

const SampleCalculationRefusalSchema = z.enum(['invalid_request', 'operator_role_required', 'profile_unavailable', 'profile_invalid', 'profile_digest_mismatch', 'request_conflict', 'receipt_conflict', 'storage_unavailable', 'check_conflict']);
export type SampleCalculationRefusal = z.infer<typeof SampleCalculationRefusalSchema>;
export const SampleCalculationResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), check: SampleSizeCheckSchema, receiptKey: z.string().min(1).max(1024), checkKey: z.string().min(1).max(1024), replayed: z.boolean() }).strict(),
  z.object({ ok: z.literal(false), reason: SampleCalculationRefusalSchema }).strict(),
]);
export type SampleCalculationResult = z.infer<typeof SampleCalculationResultSchema>;

/** Same request in one store always names the same immutable result. */
export async function sampleCalculationCheckId(clientId: string, requestId: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${clientId}\u0000${requestId}`);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return `sample-${[...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 48)}`;
}

export interface OperatorSampleCalculationBinding {
  sampleCalculation(context: OperatorControlContext, request: SampleCalculationRequest): Promise<SampleCalculationResult>;
}
