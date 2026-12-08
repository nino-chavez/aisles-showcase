import postgres from 'postgres';
import { z } from 'zod';

const Digest = z.string().regex(/^[0-9a-f]{64}$/);
const Identifier = z.string().min(1).refine(value => !/[\\/\x00-\x1f]/.test(value) && value !== '.' && value !== '..');
const JsonText = z.string().refine(value => new TextEncoder().encode(value).length <= 1_048_576);
const Timestamp = z.union([z.date().transform(value => value.toISOString()), z.iso.datetime({ offset: true })]);
const Claim = z.object({ claim_id: z.uuid(), job_id: z.uuid(), claim_version: z.union([z.number().int().positive(), z.string().regex(/^[1-9][0-9]*$/)]) }).strict();
export const CompileProfileSchema = z.object({
  profileId: z.uuid(), profileKey: z.string().min(1), profileVersion: z.string().min(1),
  catalogSnapshotId: z.string().min(1).max(256), providerRequestIdentity: z.string().min(1), providerRequestVersion: z.string().min(1),
  timeoutMs: z.number().int().positive().max(600_000), permittedAttempts: z.number().int().positive().max(32),
  providerUnitCap: z.number().int().positive().max(1_000_000),
}).strict();
export type CompileProfile = z.infer<typeof CompileProfileSchema>;
export const CompileJobRowSchema = z.object({
  job_id: z.uuid(), client_id: Identifier, table_version: z.uuid(), source_snapshot: z.unknown(),
  source_snapshot_json: JsonText, source_digest: Digest, profile_snapshot: z.unknown(),
  profile_snapshot_json: JsonText, profile_digest: Digest, status: z.literal('held'),
}).strict();
export type CompileJobRow = z.infer<typeof CompileJobRowSchema>;
export type CompileProviderPhase = 'candidates' | 'copy' | 'scores';
export const CompileAttemptSchema = z.object({
  attempt_id: z.uuid(), job_id: z.uuid(), phase: z.enum(['candidates', 'copy', 'scores']),
  payload_digest: Digest, units: z.number().int().positive(), reserved_units: z.number().int().positive(),
  state: z.enum(['started', 'succeeded']), may_call: z.boolean(), response_json: JsonText.nullable(), response_digest: Digest.nullable(),
}).strict().refine(row => row.reserved_units >= row.units && (row.state === 'started'
  ? row.response_json === null && row.response_digest === null
  : !row.may_call && row.response_json !== null && row.response_digest !== null));
export type CompileAttempt = z.infer<typeof CompileAttemptSchema>;
const Completion = z.object({
  job_id: z.uuid(), table_version: z.uuid(), content_hash: Digest, source_digest: Digest, profile_digest: Digest,
  artifact_key: z.string().min(1), completed_at: Timestamp, status: z.literal('compiled'),
}).strict();
export type CompileCompletion = z.infer<typeof Completion>;
const Result = z.object({
  job_id: z.uuid(), table_version: z.uuid(), status: z.enum(['held', 'failed', 'compiled']),
  content_hash: Digest.nullable(), source_digest: Digest.nullable(), profile_digest: Digest.nullable(),
  artifact_key: z.string().nullable(), completed_at: Timestamp.nullable(), failure_code: z.string().nullable(),
}).strict().refine(row => row.status === 'compiled'
  ? row.content_hash !== null && row.source_digest !== null && row.profile_digest !== null && row.artifact_key !== null && row.completed_at !== null && row.failure_code === null
  : row.content_hash === null && row.source_digest === null && row.profile_digest === null && row.artifact_key === null && row.completed_at === null && (row.status === 'failed' ? row.failure_code !== null : row.failure_code === null));
export type CompileResult = z.infer<typeof Result>;
export interface CompileJobStore {
  claim(jobId: string, claimRequestId: string): Promise<{ claimId: string } | null>;
  load(jobId: string, claimId: string): Promise<CompileJobRow | null>;
  beginAttempt(input: { jobId: string; claimId: string; phase: CompileProviderPhase; payloadDigest: string }): Promise<CompileAttempt | null>;
  finishAttempt(input: { jobId: string; claimId: string; attemptId: string; payloadDigest: string; responseJson: string }): Promise<CompileAttempt | null>;
  complete(input: { jobId: string; claimId: string; tableVersion: string; contentHash: string; sourceDigest: string; profileDigest: string; artifactKey: string }): Promise<CompileCompletion | null>;
  result(jobId: string, claimId: string): Promise<CompileResult | null>;
  fail(jobId: string, claimId: string, failureKey: string, code: string): Promise<void>;
  close(): Promise<void>;
}
function one<S extends z.ZodType>(schema: S, rows: readonly unknown[]): z.infer<S> | null {
  if (rows.length !== 1) return null;
  const result = schema.safeParse(rows[0]); return result.success ? result.data : null;
}
/** Direct PostgreSQL only: a cached SELECT must never replay a physical-call grant.
 * The restricted LOGIN is the identity; never SET ROLE or use reporting credentials. */
function openStore(connectionString: string): CompileJobStore {
  const sql = postgres(connectionString, { max: 1, fetch_types: false, prepare: true, onnotice() {} });
  return {
    async claim(jobId, claimRequestId) {
      const row = one(Claim, await sql`select * from private.claim_compile_job(${jobId}::uuid,${claimRequestId})`);
      return row?.job_id === jobId ? { claimId: row.claim_id } : null;
    },
    async load(jobId, claimId) {
      const row = one(CompileJobRowSchema, await sql`select * from private.load_compile_job(${jobId}::uuid,${claimId}::uuid)`);
      return row?.job_id === jobId ? row : null;
    },
    async beginAttempt(i) {
      const row = one(CompileAttemptSchema, await sql`select * from private.begin_compile_provider_attempt(${i.jobId}::uuid,${i.claimId}::uuid,${i.phase},${i.payloadDigest})`);
      return row?.job_id === i.jobId && row.phase === i.phase && row.payload_digest === i.payloadDigest ? row : null;
    },
    async finishAttempt(i) {
      const row = one(CompileAttemptSchema, await sql`select * from private.finish_compile_provider_attempt(${i.jobId}::uuid,${i.claimId}::uuid,${i.attemptId}::uuid,${i.payloadDigest},${i.responseJson})`);
      return row?.job_id === i.jobId && row.attempt_id === i.attemptId && row.payload_digest === i.payloadDigest ? row : null;
    },
    async complete(i) {
      const row = one(Completion, await sql`select * from private.complete_compile_job(${i.jobId}::uuid,${i.claimId}::uuid,${i.tableVersion},${i.contentHash},${i.sourceDigest},${i.profileDigest},${i.artifactKey})`);
      return row?.job_id === i.jobId && row.table_version === i.tableVersion && row.content_hash === i.contentHash && row.source_digest === i.sourceDigest && row.profile_digest === i.profileDigest && row.artifact_key === i.artifactKey ? row : null;
    },
    async result(jobId, claimId) {
      const row = one(Result, await sql`select * from private.read_compile_job_result(${jobId}::uuid,${claimId}::uuid)`);
      return row?.job_id === jobId ? row : null;
    },
    async fail(jobId, claimId, key, code) { await sql`select * from private.fail_compile_job(${jobId}::uuid,${claimId}::uuid,${key},${code})`; },
    async close() { await sql.end({ timeout: 5 }); },
  };
}

// A connection never survives a Workflow step or its request context.
export function createPostgresCompileJobStore(connectionString: string): CompileJobStore {
  const use = async <T>(operation: (store: CompileJobStore) => Promise<T>): Promise<T> => {
    const store = openStore(connectionString);
    try { return await operation(store); } finally { await store.close(); }
  };
  return {
    claim: (job, key) => use(store => store.claim(job, key)),
    load: (job, claim) => use(store => store.load(job, claim)),
    beginAttempt: input => use(store => store.beginAttempt(input)),
    finishAttempt: input => use(store => store.finishAttempt(input)),
    complete: input => use(store => store.complete(input)),
    result: (job, claim) => use(store => store.result(job, claim)),
    fail: (job, claim, key, code) => use(store => store.fail(job, claim, key, code)),
    close: async () => {},
  };
}
