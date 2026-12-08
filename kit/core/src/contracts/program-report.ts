import { z } from 'zod';

import { BrandConfigSchema } from './brand-config.js';
import { ProgramRunSchema } from './program-run.js';
import { ReportSourceProfileSchema, type ProgramReportComputation } from '../analysis/program-report-computation.js';
import { ReadReportSchema } from '../analysis/read-report-schema.js';
import { canonicalSerialize } from '../compile/canonical-serialization.js';

export const PROGRAM_REPORT_JOURNAL_LIMITS = {
  snapshotBytes: 65_536,
  materialBytes: 196_608,
  envelopeBytes: 1_048_576,
  inventory: 2_048,
} as const;

const IdentifierSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
  .refine((value) => value.trim() === value, 'identifier must not have surrounding whitespace')
  .refine((value) => value !== '__proto__' && value !== 'prototype' && value !== 'constructor', 'reserved identifier')
  .refine((value) => !/[\\/\u0000-\u001f\u007f]/.test(value), 'identifier is not path-safe');
const DigestSchema = z.string().regex(/^[0-9a-f]{64}$/, 'must be a SHA-256 hex digest');
const JsonSnapshotSchema = z.string().min(1).max(PROGRAM_REPORT_JOURNAL_LIMITS.snapshotBytes);

/** Browser-ready shape. The Console derives authority; callers cannot supply it. */
export const ProgramReportRequestSchema = z.discriminatedUnion('target', [
  z.object({ requestId: IdentifierSchema, runId: IdentifierSchema, target: z.literal('final') }).strict(),
  z.object({ requestId: IdentifierSchema, runId: IdentifierSchema, target: z.literal('monthly'), savedCutoff: z.iso.datetime() }).strict(),
]);
export type ProgramReportRequest = z.infer<typeof ProgramReportRequestSchema>;
export type ProgramReportTarget = ProgramReportRequest['target'];

export function programReportSlotId(request: Pick<ProgramReportRequest, 'target'> & { savedCutoff?: string }): string {
  return request.target === 'final' ? 'final' : `monthly:${z.iso.datetime().parse(request.savedCutoff)}`;
}

/** Protected service material, never a browser request or public report response. */
export const ProgramReportMaterialSchema = z.object({
  runJSON: JsonSnapshotSchema,
  configJSON: JsonSnapshotSchema,
  profileJSON: JsonSnapshotSchema,
  runDigest: DigestSchema,
  configDigest: DigestSchema,
  profileDigest: DigestSchema,
  buildVersion: z.string().min(1).max(512),
  observedAt: z.iso.datetime(),
}).strict();
export type ProgramReportMaterial = z.infer<typeof ProgramReportMaterialSchema>;

const ProgramReportCompletionBaseSchema = z.object({
  jobId: z.string().uuid(),
  reportId: z.string().uuid(),
  clientId: IdentifierSchema,
  runId: IdentifierSchema,
  sqlRowId: z.string().uuid(),
  envelopeDigest: DigestSchema,
  reportDigest: DigestSchema,
});
export const ProgramReportCompletionSchema = z.discriminatedUnion('target', [
  ProgramReportCompletionBaseSchema.extend({ target: z.literal('final'), savedCutoff: z.null().optional(), slotId: z.literal('final').optional() }).strict(),
  ProgramReportCompletionBaseSchema.extend({ target: z.literal('monthly'), savedCutoff: z.iso.datetime(), slotId: z.string().startsWith('monthly:') }).strict(),
]);
export type ProgramReportCompletion = z.infer<typeof ProgramReportCompletionSchema>;

export type ProgramReportRefusal =
  | 'operator_role_required'
  | 'planned_schedule_unresolved'
  | 'request_conflict'
  | 'report_slot_unavailable'
  | 'program_report_prerequisite_invalid'
  | 'program_report_not_mature'
  | 'program_report_terminal_claimed'
  | 'program_report_completion_conflict';

export type ProgramReportReservation =
  | { ok: true; state: 'reserved'; requestId: string; runId: string; target: 'final'; jobId: string; reportId: string; admittedAt: string }
  | { ok: true; state: 'reserved'; requestId: string; runId: string; target: 'monthly'; savedCutoff: string; slotId: string; jobId: string; reportId: string; admittedAt: string }
  | { ok: true; state: 'frozen'; requestId: string; runId: string; target: 'final'; jobId: string; reportId: string; admittedAt: string; asOf: string; cutoff: string }
  | { ok: true; state: 'frozen'; requestId: string; runId: string; target: 'monthly'; savedCutoff: string; slotId: string; jobId: string; reportId: string; admittedAt: string; asOf: string; cutoff: string }
  | { ok: true; state: 'computed'; requestId: string; runId: string; target: 'final'; jobId: string; reportId: string; admittedAt: string; envelopeDigest: string }
  | { ok: true; state: 'computed'; requestId: string; runId: string; target: 'monthly'; savedCutoff: string; slotId: string; jobId: string; reportId: string; admittedAt: string; envelopeDigest: string }
  | { ok: true; state: 'reconciling'; requestId: string; runId: string; target: 'final'; jobId: string; reportId: string; admittedAt: string }
  | { ok: true; state: 'reconciling'; requestId: string; runId: string; target: 'monthly'; savedCutoff: string; slotId: string; jobId: string; reportId: string; admittedAt: string }
  | { ok: true; state: 'stored'; requestId: string; runId: string; target: 'final'; jobId: string; reportId: string; admittedAt: string; envelopeDigest: string }
  | { ok: true; state: 'stored'; requestId: string; runId: string; target: 'monthly'; savedCutoff: string; slotId: string; jobId: string; reportId: string; admittedAt: string; envelopeDigest: string }
  | { ok: false; reason: ProgramReportRefusal };

export interface FrozenProgramReportMaterial {
  requestId: string;
  clientId: string;
  runId: string;
  target: ProgramReportTarget;
  savedCutoff: string | null;
  slotId: string;
  jobId: string;
  reportId: string;
  admittedAt: string;
  asOf: string;
  cutoff: string;
  runJSON: string;
  configJSON: string;
  profileJSON: string;
  runDigest: string;
  configDigest: string;
  profileDigest: string;
  configVersion: string;
  profileId: string;
  buildVersion: string;
  observedAt: string;
}

const ComputationWithoutDigestSchema = z.object({
  report: ReadReportSchema,
  clientId: IdentifierSchema,
  runId: IdentifierSchema,
  asOf: z.iso.datetime(),
  cutoff: z.iso.datetime(),
  sourceProfileId: IdentifierSchema,
  sourceProfileDigest: DigestSchema,
  configVersion: IdentifierSchema,
  configDigest: DigestSchema,
  runDigest: DigestSchema,
  coreVersion: z.string().min(1).max(512),
  computedBy: z.literal('aisles-program-report-computation-v1'),
}).strict();

export const FinalProgramReportComputationSchema = ComputationWithoutDigestSchema.extend({ bodyDigest: DigestSchema }).strict();
const ProgramReportEnvelopeBaseSchema = z.object({
  schemaVersion: z.literal(1),
  jobId: z.string().uuid(),
  reportId: z.string().uuid(),
  requestId: IdentifierSchema,
  requester: z.object({ userId: IdentifierSchema, sessionId: IdentifierSchema, role: z.enum(['operator', 'principal']) }).strict(),
  admittedAt: z.iso.datetime(),
  runSnapshot: ProgramRunSchema,
  runDigest: DigestSchema,
  runSnapshotJson: JsonSnapshotSchema,
  computation: FinalProgramReportComputationSchema,
  computationJson: z.string().min(1).max(PROGRAM_REPORT_JOURNAL_LIMITS.envelopeBytes),
});
export const ProgramReportEnvelopeSchema = z.discriminatedUnion('target', [
  ProgramReportEnvelopeBaseSchema.extend({ target: z.literal('final'), savedCutoff: z.null(), slotId: z.literal('final') }).strict(),
  ProgramReportEnvelopeBaseSchema.extend({ target: z.literal('monthly'), savedCutoff: z.iso.datetime(), slotId: z.string().startsWith('monthly:') }).strict(),
]);
export type ProgramReportEnvelope = z.infer<typeof ProgramReportEnvelopeSchema>;

export interface ProgramReportWork {
  context: { clientId: string; userId: string; sessionId: string; role: 'operator' | 'principal' | 'merchant' };
  frozen: FrozenProgramReportMaterial | null;
  envelopeJSON: string | null;
  envelopeDigest: string | null;
  state: 'reserved' | 'frozen' | 'computed' | 'reconciling' | 'stored' | 'refused';
}

const encoder = new TextEncoder();

export async function sha256Utf8(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Same client/run/final always yields the same v5-shaped UUID pair. */
export async function finalProgramReportIds(clientId: string, runId: string): Promise<{ jobId: string; reportId: string }> {
  return programReportIds(clientId, runId, { target: 'final' });
}

export async function programReportIds(clientId: string, runId: string, slot: { target: 'final' } | { target: 'monthly'; savedCutoff: string }): Promise<{ jobId: string; reportId: string }> {
  const client = IdentifierSchema.parse(clientId), run = IdentifierSchema.parse(runId);
  const identity = slot.target === 'final' ? 'final' : `monthly\n${z.iso.datetime().parse(slot.savedCutoff)}`;
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`aisles-program-report-v1\n${client}\n${run}\n${identity}`))).slice(0, 16);
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return { jobId: id, reportId: id };
}

/** Parse and bind protected bytes before a Durable Object transaction persists them. */
export async function parseProgramReportMaterial(input: unknown): Promise<{
  material: ProgramReportMaterial;
  run: z.infer<typeof ProgramRunSchema>;
  config: z.infer<typeof BrandConfigSchema>;
  profile: z.infer<typeof ReportSourceProfileSchema>;
}> {
  if (input === null || typeof input !== 'object') throw new TypeError('protected program-report material is not an object');
  const raw = input as Record<string, unknown>;
  const rawSnapshots = [raw.runJSON, raw.configJSON, raw.profileJSON];
  if (!rawSnapshots.every((value) => typeof value === 'string')) throw new TypeError('protected program-report material snapshots are not strings');
  const rawSizes = rawSnapshots.map((value) => encoder.encode(value).byteLength);
  if (rawSizes.some((size) => size > PROGRAM_REPORT_JOURNAL_LIMITS.snapshotBytes)
    || rawSizes.reduce((total, size) => total + size, 0) > PROGRAM_REPORT_JOURNAL_LIMITS.materialBytes) {
    throw new TypeError('protected program-report material exceeds its serialization bound');
  }
  const material = ProgramReportMaterialSchema.parse(input);
  const [run, config, profile] = [
    ProgramRunSchema.parse(JSON.parse(material.runJSON)),
    BrandConfigSchema.parse(JSON.parse(material.configJSON)),
    ReportSourceProfileSchema.parse(JSON.parse(material.profileJSON)),
  ];
  const [runDigest, configDigest, profileDigest] = await Promise.all([
    sha256Utf8(material.runJSON), sha256Utf8(material.configJSON), sha256Utf8(material.profileJSON),
  ]);
  if (runDigest !== material.runDigest || configDigest !== material.configDigest || profileDigest !== material.profileDigest) {
    throw new TypeError('protected program-report material digest mismatch');
  }
  return { material, run, config, profile };
}

/** Parse exact computation bytes without recomputing statistics. */
export async function parseProgramReportEnvelope(envelopeJSON: unknown): Promise<{ envelope: ProgramReportEnvelope; envelopeDigest: string }> {
  if (typeof envelopeJSON !== 'string' || encoder.encode(envelopeJSON).byteLength > PROGRAM_REPORT_JOURNAL_LIMITS.envelopeBytes) {
    throw new TypeError('program-report envelope exceeds its serialization bound');
  }
  let raw: unknown;
  try { raw = JSON.parse(envelopeJSON); }
  catch { throw new TypeError('program-report envelope is not JSON'); }
  const envelope = ProgramReportEnvelopeSchema.parse(raw);
  if (encoder.encode(envelope.runSnapshotJson).byteLength > PROGRAM_REPORT_JOURNAL_LIMITS.snapshotBytes) {
    throw new TypeError('program-report envelope run snapshot exceeds its serialization bound');
  }
  let runSnapshot: unknown, computationBody: unknown;
  try {
    runSnapshot = JSON.parse(envelope.runSnapshotJson);
    computationBody = JSON.parse(envelope.computationJson);
  } catch { throw new TypeError('program-report envelope raw member is not JSON'); }
  const parsedRun = ProgramRunSchema.parse(runSnapshot);
  const parsedBody = ComputationWithoutDigestSchema.parse(computationBody);
  const { bodyDigest: _bodyDigest, ...expectedBody } = envelope.computation;
  if (canonicalSerialize(parsedRun) !== canonicalSerialize(envelope.runSnapshot)
    || canonicalSerialize(parsedBody) !== canonicalSerialize(expectedBody)) {
    throw new TypeError('program-report envelope does not match its raw members');
  }
  const [runDigest, bodyDigest, envelopeDigest] = await Promise.all([
    sha256Utf8(envelope.runSnapshotJson), sha256Utf8(envelope.computationJson), sha256Utf8(envelopeJSON),
  ]);
  if (runDigest !== envelope.runDigest || bodyDigest !== envelope.computation.bodyDigest) {
    throw new TypeError('program-report envelope digest mismatch');
  }
  return { envelope: { ...envelope, computation: envelope.computation as ProgramReportComputation }, envelopeDigest };
}
