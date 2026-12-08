import type { Sql, TransactionSql } from 'postgres';
import { z } from 'zod';

import { parseReadReport } from './read-report-schema.js';
import type { ReadReport } from './read.js';

const MAX_SERIALIZED_BYTES = 1_048_576;
const SERVICE_IDENTITY = 'aisles-program-report-service-v1';

const IdentifierSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const DigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const UuidSchema = z.string().uuid();
const RequesterSchema = z.object({
  userId: UuidSchema,
  sessionId: UuidSchema,
  role: z.enum(['operator', 'principal']),
}).strict();

/** Identity and admission provenance selected by the protected coordinator. */
const ProgramReportStoreExpectedBaseSchema = z.object({
  clientId: IdentifierSchema,
  runId: IdentifierSchema,
  requestId: IdentifierSchema,
  jobId: UuidSchema,
  reportId: UuidSchema,
  envelopeDigest: DigestSchema,
  requester: RequesterSchema,
});
export const ProgramReportStoreExpectedSchema = z.discriminatedUnion('target', [
  ProgramReportStoreExpectedBaseSchema.extend({ target: z.literal('final'), savedCutoff: z.null(), slotId: z.literal('final') }).strict(),
  ProgramReportStoreExpectedBaseSchema.extend({ target: z.literal('monthly'), savedCutoff: z.iso.datetime(), slotId: z.string().startsWith('monthly:') }).strict(),
]).superRefine((value, context) => {
  if (value.jobId !== value.reportId) context.addIssue({ code: 'custom', path: ['reportId'], message: 'final job and report IDs must be identical' });
  if (value.target === 'monthly' && value.slotId !== `monthly:${value.savedCutoff}`) context.addIssue({ code: 'custom', path: ['slotId'], message: 'monthly slot ID must bind the saved cutoff' });
});
export type ProgramReportStoreExpected = z.infer<typeof ProgramReportStoreExpectedSchema>;

const TimestampSchema = z.union([z.date(), z.iso.datetime({ offset: true })]).transform((value, context) => {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    context.addIssue({ code: 'custom', message: 'invalid timestamp' });
    return z.NEVER;
  }
  return date.toISOString();
});

const SqlRequesterSchema = z.object({
  userId: UuidSchema,
  sessionId: UuidSchema,
  role: z.enum(['operator', 'principal']),
}).strict();

const SqlReceiptBaseSchema = z.object({
  report_id: UuidSchema,
  job_id: UuidSchema,
  client_id: IdentifierSchema,
  run_id: IdentifierSchema,
  request_id: IdentifierSchema,
  report_digest: DigestSchema,
  envelope_digest: DigestSchema,
  stored_at: TimestampSchema,
  requester: SqlRequesterSchema,
});
const SqlReceiptSchema = z.union([
  SqlReceiptBaseSchema.extend({ slot_id: z.literal('final') }).strict().transform(row => ({ ...row, target: 'final' as const, saved_cutoff: null })),
  SqlReceiptBaseSchema.extend({ target: z.literal('final'), saved_cutoff: z.null(), slot_id: z.literal('final') }).strict(),
  SqlReceiptBaseSchema.extend({ target: z.literal('monthly'), saved_cutoff: z.iso.datetime(), slot_id: z.string().startsWith('monthly:') }).strict(),
]);

const StoredReportSchema = z.object({
  id: UuidSchema,
  client_id: IdentifierSchema,
  run_id: IdentifierSchema,
  kind: z.enum(['running', 'read']),
  as_of: TimestampSchema,
  status: z.enum(['blocked_srm', 'not_yet_decided', 'blocked_unjoined', 'read']),
  config_version: z.string().min(1),
  planned_reports: z.number().int().positive(),
  core_version: z.string().min(1),
  report: z.unknown(),
  computed_at: TimestampSchema,
  computed_by: z.literal(SERVICE_IDENTITY),
}).strict();

const LoadSqlRowSchema = z.object({ report: StoredReportSchema }).passthrough();

export type ProgramReportReceipt = {
  jobId: string;
  reportId: string;
  clientId: string;
  runId: string;
  requestId: string;
  target: 'final' | 'monthly';
  savedCutoff: string | null;
  slotId: string;
  /** The immutable public.read_reports identifier, equal to reportId for this final slot. */
  sqlRowId: string;
  reportDigest: string;
  envelopeDigest: string;
  storedAt: string;
  requester: z.infer<typeof RequesterSchema>;
};

export type StoredProgramReport = {
  id: string;
  clientId: string;
  runId: string;
  kind: 'running' | 'read';
  asOf: string;
  status: 'blocked_srm' | 'not_yet_decided' | 'blocked_unjoined' | 'read';
  configVersion: string;
  plannedReports: number;
  coreVersion: string;
  report: ReadReport;
  computedAt: string;
  computedBy: typeof SERVICE_IDENTITY;
};

export type LoadedProgramReport = ProgramReportReceipt & { storedReport: StoredProgramReport };

type IdentityRow = {
  sessionUser: string;
  currentUser: string;
  reporterMember: boolean;
  superuser: boolean;
  bypassrls: boolean;
  canExecute: boolean;
};

function serializedBytes(value: unknown): number {
  let serialized: string;
  try { serialized = JSON.stringify(value); }
  catch { throw new TypeError('SQL program report result is not serializable'); }
  return new TextEncoder().encode(serialized).byteLength;
}

function assertResultBounded(rows: unknown): void {
  if (serializedBytes(rows) > MAX_SERIALIZED_BYTES) throw new TypeError('SQL program report result exceeds its serialization bound');
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function receiptFromSql(value: unknown, expected: ProgramReportStoreExpected): ProgramReportReceipt {
  const row = SqlReceiptSchema.parse(value);
  if (row.job_id !== expected.jobId || row.report_id !== expected.reportId || row.report_id !== row.job_id
    || row.target !== expected.target || row.saved_cutoff !== expected.savedCutoff || row.slot_id !== expected.slotId
    || row.client_id !== expected.clientId || row.run_id !== expected.runId || row.request_id !== expected.requestId
    || row.envelope_digest !== expected.envelopeDigest || row.requester.userId !== expected.requester.userId
    || row.requester.sessionId !== expected.requester.sessionId || row.requester.role !== expected.requester.role) {
    throw new TypeError('SQL program report receipt does not match admission');
  }
  return {
    jobId: row.job_id, reportId: row.report_id, clientId: row.client_id, runId: row.run_id, requestId: row.request_id,
    target: row.target, savedCutoff: row.saved_cutoff, slotId: row.slot_id, sqlRowId: row.report_id, reportDigest: row.report_digest, envelopeDigest: row.envelope_digest,
    storedAt: row.stored_at, requester: row.requester,
  };
}

function storedReportFromSql(value: unknown, expected: ProgramReportStoreExpected): StoredProgramReport {
  const row = StoredReportSchema.parse(value);
  const report = parseReadReport(row.report);
  if (report === null || row.id !== expected.reportId || row.client_id !== expected.clientId || row.run_id !== expected.runId
    || row.kind !== (expected.target === 'final' ? 'read' : 'running')
    || row.status !== report.status || row.as_of !== report.asOf || row.computed_by !== SERVICE_IDENTITY) {
    throw new TypeError('SQL stored program report is inconsistent');
  }
  return {
    id: row.id, clientId: row.client_id, runId: row.run_id, kind: row.kind, asOf: row.as_of, status: row.status,
    configVersion: row.config_version, plannedReports: row.planned_reports, coreVersion: row.core_version,
    report, computedAt: row.computed_at, computedBy: row.computed_by,
  };
}

function expectedInput(value: unknown): ProgramReportStoreExpected {
  return ProgramReportStoreExpectedSchema.parse(value);
}

async function expectedEnvelope(expected: ProgramReportStoreExpected, envelopeJSON: string): Promise<void> {
  if (typeof envelopeJSON !== 'string' || new TextEncoder().encode(envelopeJSON).byteLength > MAX_SERIALIZED_BYTES) {
    throw new TypeError('program report envelope exceeds its serialization bound');
  }
  if (await sha256Hex(envelopeJSON) !== expected.envelopeDigest) throw new TypeError('program report envelope digest mismatch');
  let envelope: unknown;
  try { envelope = JSON.parse(envelopeJSON); }
  catch { throw new TypeError('program report envelope is not JSON'); }
  // SQL owns the full versioned envelope contract. This projection only binds its
  // raw bytes to the coordinator's immutable admission before the database call.
  const binding = z.object({
    jobId: UuidSchema, reportId: UuidSchema, requestId: IdentifierSchema,
    target: z.enum(['final', 'monthly']).optional(), savedCutoff: z.iso.datetime().nullable().optional(),
    slotId: z.string().min(1).max(128), requester: RequesterSchema,
  }).passthrough().safeParse(envelope);
  const target = binding.success ? binding.data.target ?? 'final' : null;
  const savedCutoff = binding.success ? binding.data.savedCutoff ?? null : null;
  if (!binding.success || binding.data.jobId !== expected.jobId || binding.data.reportId !== expected.reportId
    || binding.data.requestId !== expected.requestId || target !== expected.target
    || savedCutoff !== expected.savedCutoff || binding.data.slotId !== expected.slotId
    || (expected.target === 'monthly' && (binding.data.target === undefined || binding.data.savedCutoff === undefined))
    || binding.data.requester.userId !== expected.requester.userId
    || binding.data.requester.sessionId !== expected.requester.sessionId || binding.data.requester.role !== expected.requester.role) {
    throw new TypeError('program report envelope does not match admission');
  }
}

async function restrictedReporter(transaction: TransactionSql, functionName: 'private.complete_program_report(text,text)' | 'private.load_program_report_completion(text,uuid)'): Promise<void> {
  await transaction`select set_config('statement_timeout', ${'5s'}, true)`;
  await transaction`select set_config('lock_timeout', ${'1s'}, true)`;
  await transaction`select set_config('transaction_timeout', ${'8s'}, true)`;
  const rows = await transaction<IdentityRow[]>`
    select session_user as "sessionUser", current_user as "currentUser",
      pg_has_role(current_user, 'aisles_reporter', 'member') as "reporterMember",
      (select rolsuper from pg_roles where rolname = current_user) as "superuser",
      (select rolbypassrls from pg_roles where rolname = current_user) as "bypassrls",
      has_function_privilege(current_user, ${functionName}, 'execute') as "canExecute"
  `;
  const identity = rows[0];
  if (rows.length !== 1 || !identity || identity.sessionUser !== identity.currentUser || !identity.reporterMember
    || identity.superuser || identity.bypassrls || !identity.canExecute) {
    throw new Error('reporter identity is not a restricted report completion caller');
  }
}

async function completeOrLoad<T>(
  sql: Sql,
  expected: ProgramReportStoreExpected,
  functionName: 'private.complete_program_report(text,text)' | 'private.load_program_report_completion(text,uuid)',
  call: (transaction: TransactionSql) => Promise<T>,
): Promise<T> {
  return await sql.begin(async transaction => {
    await restrictedReporter(transaction, functionName);
    await transaction`select set_config('aisles.client_id', ${expected.clientId}, true)`;
    return call(transaction);
  }) as T;
}

/** Persist the one admitted final report through the SQL completion function. It never retries SQL. */
export async function completeProgramReportInSql(sql: Sql, expectedInputValue: unknown, envelopeJSON: string): Promise<ProgramReportReceipt> {
  const expected = expectedInput(expectedInputValue);
  await expectedEnvelope(expected, envelopeJSON);
  return completeOrLoad(sql, expected, 'private.complete_program_report(text,text)', async transaction => {
    const rows = await transaction`select * from private.complete_program_report(${expected.clientId}, ${envelopeJSON})`;
    assertResultBounded(rows);
    if (rows.length !== 1) throw new TypeError('SQL program report completion did not return exactly one receipt');
    return receiptFromSql(rows[0], expected);
  });
}

/** Load the immutable completion for a lost-ack reconciliation. Absent completion is the only null result. */
export async function loadProgramReportFromSql(sql: Sql, expectedInputValue: unknown): Promise<LoadedProgramReport | null> {
  const expected = expectedInput(expectedInputValue);
  return completeOrLoad(sql, expected, 'private.load_program_report_completion(text,uuid)', async transaction => {
    const rows = await transaction`select * from private.load_program_report_completion(${expected.clientId}, ${expected.jobId}::uuid)`;
    assertResultBounded(rows);
    if (rows.length === 0) return null;
    if (rows.length !== 1) throw new TypeError('SQL program report lookup did not return zero or one receipt');
    const row = LoadSqlRowSchema.parse(rows[0]);
    const { report: _report, ...receiptRow } = row;
    const receipt = receiptFromSql(receiptRow, expected);
    const storedReport = storedReportFromSql(row.report, expected);
    if (receipt.sqlRowId !== storedReport.id) throw new TypeError('SQL program report receipt and stored row disagree');
    return { ...receipt, storedReport };
  });
}
