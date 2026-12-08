import type { Sql } from 'postgres';
import { z } from 'zod';

import { canonicalSerialize } from '../compile/canonical-serialization.js';
import { BrandConfigSchema } from '../contracts/brand-config.js';
import { ProgramRunSchema, type ProgramRun } from '../contracts/program-run.js';
import { OPERATOR_ACTIONS, type OperatorAuditRow } from '../pointer/operator-audit.js';
import { computeCost } from './cost.js';
import { computeDelivery } from './delivery.js';
import { computeRead, readCutoff, readReportKind, type ReadReport } from './read.js';
import { ReadReportSchema } from './read-report-schema.js';
import { loadBoundedReadRows, type BoundedReadRows, type BoundedReadSourceArguments } from './read-source.js';
import { assertReportSourceLimits, REPORT_SOURCE_LIMIT_MAXIMUMS, type ReportSourceLimits } from './report-source-limits.js';
import { computeTrust } from './trust.js';

const MAX_SNAPSHOT_BYTES = 1_048_576;
const MAX_HISTORY_RECORDS = 2_048;
const MAX_RESULT_BYTES = 1_048_576;
const SERVICE_IDENTITY = 'aisles-program-report-computation-v1';

const DigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const IdentifierSchema = z.string().min(1).max(128)
  .refine((value) => value.trim() === value && value !== '__proto__' && value !== 'prototype' && value !== 'constructor')
  .refine((value) => !/[\\/\u0000-\u001f\u007f]/.test(value), 'identifier is not path-safe');
const SourceReferenceSchema = z.string().min(1).max(2_048)
  .refine((value) => !/[\\\u0000-\u001f\u007f]/.test(value) && !value.includes('..'), 'source reference is not path-safe');

const ProtectedLimitsSchema = z.object({
  maxRowsPerSource: z.number().int().positive().max(REPORT_SOURCE_LIMIT_MAXIMUMS.rowsPerSource),
  maxEncodedBytesPerSource: z.number().int().positive().max(REPORT_SOURCE_LIMIT_MAXIMUMS.encodedBytesPerSource),
  maxTotalEncodedBytes: z.number().int().positive().max(REPORT_SOURCE_LIMIT_MAXIMUMS.totalEncodedBytes),
  statementTimeoutMs: z.number().int().positive(),
  lockTimeoutMs: z.number().int().positive(),
  transactionTimeoutMs: z.number().int().positive(),
}).strict();

/** Immutable infrastructure profile; it is not a browser request or an approval record. */
/** Invalid frozen inputs are distinct from temporary loader or transport failures. */
export class ProgramReportPrerequisiteError extends TypeError {}

export const ReportSourceProfileSchema = z.object({
  clientId: IdentifierSchema,
  profileId: IdentifierSchema,
  currency: z.string().regex(/^[A-Z]{3}$/),
  limits: ProtectedLimitsSchema,
  createdAt: z.iso.datetime(),
  approvedAt: z.iso.datetime(),
  approvedBy: IdentifierSchema,
  sourceReference: SourceReferenceSchema,
}).strict().superRefine((profile, ctx) => {
  if (Date.parse(profile.approvedAt) < Date.parse(profile.createdAt)) {
    ctx.addIssue({ code: 'custom', path: ['approvedAt'], message: 'approval must not precede creation' });
  }
  try { assertReportSourceLimits(profile.limits); }
  catch { ctx.addIssue({ code: 'custom', path: ['limits'], message: 'limits are not an allowed report-source profile' }); }
});
export type ReportSourceProfile = z.infer<typeof ReportSourceProfileSchema>;

const ExpectedIdentitySchema = z.object({
  clientId: IdentifierSchema,
  runId: IdentifierSchema,
  runDigest: DigestSchema,
  configVersion: IdentifierSchema,
  configDigest: DigestSchema,
  profileId: IdentifierSchema,
  profileDigest: DigestSchema,
}).strict();

const AuditRowSchema = z.object({
  seq: z.number().int().nonnegative(),
  clientId: IdentifierSchema,
  at: z.iso.datetime(),
  actor: z.string().min(1).max(512),
  action: z.enum(OPERATOR_ACTIONS),
  args: z.record(z.string().max(128), z.string().max(2_048)).refine((value) => Object.keys(value).length <= 64),
  fromSnapshotId: z.string().max(512).nullable(),
  toSnapshotId: z.string().max(512).nullable(),
  outcome: z.string().min(1).max(128),
}).strict();

const TrustedCopySetSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('unavailable') }).strict(),
  z.object({
    state: z.literal('derived'),
    tableVersion: IdentifierSchema,
    tableDigest: DigestSchema,
    copySetVersion: IdentifierSchema,
    copySetDigest: DigestSchema,
    version: IdentifierSchema,
    reviewByDates: z.array(z.iso.date()).max(MAX_HISTORY_RECORDS),
  }).strict(),
]);

const TrustedHistorySchema = z.object({
  storeClientId: IdentifierSchema,
  complete: z.literal(true),
  records: z.array(AuditRowSchema).max(MAX_HISTORY_RECORDS + 1),
  approvedCopySet: TrustedCopySetSchema,
}).strict();

/** The history reader is a protected-store dependency. It must use `limit + 1` to prove it did not truncate. */
export interface TrustedReportHistoryReader {
  (input: { clientId: string; limit: number }): Promise<unknown>;
}

type BoundedRowsLoader = (sql: Sql, args: BoundedReadSourceArguments) => Promise<BoundedReadRows>;

export interface FinalProgramReportComputationInput {
  /** Restricted reporter connection. The real SQL/RLS policy belongs to the service integration. */
  sql: Sql;
  /** Immutable run loaded by the protected coordinator; bytes bind the parsed value to its stored snapshot. */
  run: unknown;
  runSnapshotBytes: Uint8Array;
  /** Immutable active configuration selected at admission. Its measurement settings are intentionally ignored. */
  configSnapshotBytes: Uint8Array;
  /** Immutable infrastructure profile selected at admission. */
  profileSnapshotBytes: Uint8Array;
  expected: unknown;
  coreVersion: string;
  /** Service-clock observation time. This must never come from a browser request. */
  observationNow: string;
  historyReader: TrustedReportHistoryReader;
  /** Narrow test seam only. Production uses loadBoundedReadRows. */
  loadRows?: BoundedRowsLoader;
}

export type FinalProgramReportComputation = {
  report: ReadReport;
  clientId: string;
  runId: string;
  asOf: string;
  cutoff: string;
  sourceProfileId: string;
  sourceProfileDigest: string;
  configVersion: string;
  configDigest: string;
  runDigest: string;
  coreVersion: string;
  computedBy: typeof SERVICE_IDENTITY;
  bodyDigest: string;
};
export type ProgramReportComputation = FinalProgramReportComputation;
export type ProgramReportSlot = { target: 'final' } | { target: 'monthly'; savedCutoff: string };

const ResultWithoutDigestSchema = z.object({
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
  computedBy: z.literal(SERVICE_IDENTITY),
}).strict();

function assertExactInputShape(input: FinalProgramReportComputationInput): void {
  const allowed = new Set(['sql', 'run', 'runSnapshotBytes', 'configSnapshotBytes', 'profileSnapshotBytes', 'expected', 'coreVersion', 'observationNow', 'historyReader', 'loadRows']);
  if (Object.keys(input as object).some((key) => !allowed.has(key))) throw new ProgramReportPrerequisiteError('final report computation received unsupported caller input');
  if (typeof input.historyReader !== 'function' || (input.loadRows !== undefined && typeof input.loadRows !== 'function')) {
    throw new ProgramReportPrerequisiteError('final report computation requires protected loader dependencies');
  }
}

function decodeSnapshot(bytes: Uint8Array, label: string): unknown {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_SNAPSHOT_BYTES) throw new ProgramReportPrerequisiteError(`${label} snapshot is not bounded bytes`);
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new ProgramReportPrerequisiteError(`${label} snapshot is not JSON`); }
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function finalAsOf(run: ProgramRun): string {
  return new Date(Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(run.horizon) ? `${run.horizon}T00:00:00.000Z` : run.horizon) + run.refundWindowDays * 86_400_000).toISOString();
}

function trustedHistory(value: unknown, clientId: string, observationNow: string): {
  history: OperatorAuditRow[];
  approvedCopySet: { version: string; reviewByDates: readonly string[] } | null;
} {
  const parsed = TrustedHistorySchema.safeParse(value);
  if (!parsed.success || parsed.data.storeClientId !== clientId || parsed.data.records.length > MAX_HISTORY_RECORDS) {
    throw new ProgramReportPrerequisiteError('trusted history is incomplete, oversized, or for another store');
  }
  if (new TextEncoder().encode(canonicalSerialize(parsed.data)).byteLength > MAX_RESULT_BYTES) {
    throw new ProgramReportPrerequisiteError('trusted history exceeds its serialization bound');
  }
  const now = Date.parse(observationNow);
  if (parsed.data.records.some((row) => row.clientId !== clientId || Date.parse(row.at) > now)) {
    throw new ProgramReportPrerequisiteError('trusted history contains unrelated or future rows');
  }
  if (new Set(parsed.data.records.map(row => row.seq)).size !== parsed.data.records.length) {
    throw new ProgramReportPrerequisiteError('trusted history contains duplicate audit rows');
  }
  const copy = parsed.data.approvedCopySet;
  return {
    history: parsed.data.records as OperatorAuditRow[],
    approvedCopySet: copy.state === 'derived' ? { version: copy.version, reviewByDates: copy.reviewByDates } : null,
  };
}

function assertLoadedRowsBounded(rows: BoundedReadRows, limits: ReportSourceLimits): void {
  const sources = [rows.visitors, rows.orders, rows.exposures, rows.landings, rows.reclassifications, rows.multiDeviceVisitorHashes];
  if (sources.some((source) => source.length > limits.maxRowsPerSource
      || new TextEncoder().encode(canonicalSerialize(source)).byteLength > limits.maxEncodedBytesPerSource)
    || new TextEncoder().encode(canonicalSerialize(rows)).byteLength > limits.maxTotalEncodedBytes) {
    throw new ProgramReportPrerequisiteError('loaded report rows exceed the protected source bound');
  }
}

/**
 * Computes, but never stores or admits, the one exact final program report.
 * This is deliberately an internal leaf: browser/RPC admission, durable slots,
 * completion reconciliation, and real PostgreSQL policy are separate owners.
 */
export async function computeProgramReport(input: FinalProgramReportComputationInput, slot: ProgramReportSlot): Promise<ProgramReportComputation> {
  assertExactInputShape(input);
  const expected = ExpectedIdentitySchema.parse(input.expected);
  if (!z.iso.datetime().safeParse(input.observationNow).success || !z.string().min(1).max(512).safeParse(input.coreVersion).success) {
    throw new ProgramReportPrerequisiteError('service clock or core version is invalid');
  }

  // Reject oversized or invalid inputs before allocating/copying them for hashing.
  const runValue = decodeSnapshot(input.runSnapshotBytes, 'run');
  const configValue = decodeSnapshot(input.configSnapshotBytes, 'config');
  const profileValue = decodeSnapshot(input.profileSnapshotBytes, 'report source profile');
  const [runDigest, configDigest, profileDigest] = await Promise.all([
    sha256(input.runSnapshotBytes), sha256(input.configSnapshotBytes), sha256(input.profileSnapshotBytes),
  ]);
  if (runDigest !== expected.runDigest || configDigest !== expected.configDigest || profileDigest !== expected.profileDigest) {
    throw new ProgramReportPrerequisiteError('immutable snapshot digest mismatch');
  }
  const run = ProgramRunSchema.parse(input.run);
  const runSnapshot = ProgramRunSchema.parse(runValue);
  if (canonicalSerialize(run) !== canonicalSerialize(runSnapshot)) throw new ProgramReportPrerequisiteError('run does not match immutable snapshot');
  const config = BrandConfigSchema.parse(configValue);
  const profile = ReportSourceProfileSchema.parse(profileValue);
  if (run.status !== 'running') throw new ProgramReportPrerequisiteError('final report requires a running run');
  if (run.clientId !== expected.clientId || run.runId !== expected.runId || config.clientId !== expected.clientId
    || config.configVersion !== expected.configVersion || profile.clientId !== expected.clientId || profile.profileId !== expected.profileId) {
    throw new ProgramReportPrerequisiteError('protected identity mismatch');
  }
  if (Date.parse(profile.createdAt) > Date.parse(input.observationNow) || Date.parse(profile.approvedAt) > Date.parse(input.observationNow)) {
    throw new ProgramReportPrerequisiteError('report source profile is future-dated');
  }

  let asOf: string;
  let cutoff: string;
  if (slot.target === 'final') {
    asOf = finalAsOf(run);
    if (Date.parse(input.observationNow) < Date.parse(asOf) || readReportKind(asOf, run) !== 'read') {
      throw new ProgramReportPrerequisiteError('final report is not mature');
    }
    cutoff = readCutoff(asOf, run);
  } else {
    if (!z.iso.datetime().safeParse(slot.savedCutoff).success) throw new ProgramReportPrerequisiteError('monthly saved cutoff is invalid');
    if (run.reportCalendar === undefined) throw new ProgramReportPrerequisiteError('monthly report calendar is unresolved');
    if (!run.reportCalendar.monthlyCutoffs.includes(slot.savedCutoff)) throw new ProgramReportPrerequisiteError('monthly saved cutoff is not scheduled');
    cutoff = slot.savedCutoff;
    asOf = new Date(Date.parse(cutoff) + run.refundWindowDays * 86_400_000).toISOString();
    if (Date.parse(input.observationNow) < Date.parse(asOf) || Date.parse(cutoff) >= Date.parse(run.horizon)
      || readReportKind(asOf, run) !== 'running') throw new ProgramReportPrerequisiteError('monthly report is not mature');
  }
  const period = { startedAt: run.startedAt, cutoff };
  const sources = await Promise.allSettled([
    (input.loadRows ?? loadBoundedReadRows)(input.sql, { clientId: run.clientId, cutoff, period, limits: profile.limits as ReportSourceLimits }),
    input.historyReader({ clientId: run.clientId, limit: MAX_HISTORY_RECORDS + 1 }),
  ]);
  const rejected = sources.find(source => source.status === 'rejected');
  if (rejected?.status === 'rejected') throw rejected.reason;
  const rows = (sources[0] as PromiseFulfilledResult<BoundedReadRows>).value;
  const historyInput = (sources[1] as PromiseFulfilledResult<unknown>).value;
  assertLoadedRowsBounded(rows, profile.limits as ReportSourceLimits);
  const trust = trustedHistory(historyInput, run.clientId, input.observationNow);
  const base = computeRead({
    ...rows, asOf, config: run, currency: profile.currency, plannedReports: run.plannedReports,
    multiDeviceVisitorHashes: rows.multiDeviceVisitorHashes,
  });
  const report = computeRead({
    ...rows, asOf, config: run, currency: profile.currency, plannedReports: run.plannedReports,
    multiDeviceVisitorHashes: rows.multiDeviceVisitorHashes,
    delivery: computeDelivery({ exposures: rows.exposures, history: trust.history, period }),
    cost: computeCost({ landings: rows.landings, reclassifications: rows.reclassifications, visitors: base.arms.control.n + base.arms.kit.n }),
    trust: computeTrust({ history: trust.history, startedAt: period.startedAt, cutoff: period.cutoff, approvedCopySet: trust.approvedCopySet }),
  });
  const body = ResultWithoutDigestSchema.parse({
    report, clientId: run.clientId, runId: run.runId, asOf, cutoff,
    sourceProfileId: profile.profileId, sourceProfileDigest: profileDigest,
    configVersion: config.configVersion, configDigest, runDigest,
    coreVersion: input.coreVersion, computedBy: SERVICE_IDENTITY,
  });
  const bytes = new TextEncoder().encode(canonicalSerialize(body));
  if (bytes.byteLength > MAX_RESULT_BYTES) throw new ProgramReportPrerequisiteError('final report result exceeds its serialization bound');
  return { ...body, bodyDigest: await sha256(bytes) } as ProgramReportComputation;
}

export async function computeFinalProgramReport(input: FinalProgramReportComputationInput): Promise<FinalProgramReportComputation> {
  return computeProgramReport(input, { target: 'final' });
}
