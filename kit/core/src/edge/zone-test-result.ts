import postgres, { type Sql, type TransactionSql } from 'postgres';
import { canonicalSerialize } from '../compile/canonical-serialization.js';
import { buildZoneTestReadInput, computeZoneTestRead } from '../analysis/zone-test.js';
import { ReportSourceProfileSchema, type ReportSourceProfile } from '../analysis/program-report-computation.js';
import { ReadReportSchema } from '../analysis/read-report-schema.js';
import { OperatorControlContextSchema } from '../contracts/operator-control.js';
import { ZoneTestResultSchema } from '../contracts/zone-test-lifecycle.js';
import { ZoneTestResultActionSchema, ZoneTestResultRequestSchema, ZoneTestSqlSourceSchema, type ZoneTestResultAction } from '../contracts/zone-test-result.js';
import type { ZoneTestRunReadResult } from '../contracts/zone-test-read.js';
import { reportSourceProfileKey } from './program-report.js';
import { readBoundedZoneTestObject, zoneTestDeadline, type ZoneTestBucket } from './zone-test-io.js';

const encoder = new TextEncoder();
const sha256 = async (value: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
const MAX_BYTES = 1_048_576;
const SQL_TIMEOUT_MS = '5000ms';
const SQL_LOCK_TIMEOUT_MS = '1000ms';
const ProfileId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
type Env = {
  ZONE_TEST_READ_HYPERDRIVE?: { connectionString: string };
  EDGE_R2: ZoneTestBucket;
  EDGE_KV: { get(key: string): Promise<string | null> };
  POINTER: { getByName(clientId: string): { readZoneTestRun(context: unknown, request: unknown): Promise<unknown> } };
};

/** ADR-0007 first-read gate waits for both frozen windows after the horizon. */
export function zoneTestResultMatureAt(run: { horizon: string; admission?: { conversionWindowDays: number; refundWindowDays: number } }): number | null {
  const horizon = Date.parse(run.horizon);
  if (!run.admission || !Number.isFinite(horizon)) return null;
  const matureAt = horizon + (run.admission.conversionWindowDays + run.admission.refundWindowDays) * 86_400_000;
  return Number.isFinite(matureAt) ? matureAt : null;
}

async function expectedResultDigest(result: Record<string, unknown>): Promise<string> {
  return sha256(canonicalSerialize(result));
}

async function profileHead(env: Pick<Env, 'EDGE_KV'>, clientId: string, signal: AbortSignal): Promise<string | null> {
  if (signal.aborted) return null;
  let abort!: () => void;
  const expired = new Promise<null>(resolve => { abort = () => resolve(null); signal.addEventListener('abort', abort, { once: true }); });
  try { return await Promise.race([env.EDGE_KV.get(`clients/${clientId}/report-sources/active`), expired]); }
  finally { signal.removeEventListener('abort', abort); }
}

/** The result path only accepts the same protected currency source as final reporting. */
export async function loadZoneTestResultSourceProfile(
  env: Pick<Env, 'EDGE_R2' | 'EDGE_KV'>,
  clientId: string,
  signal: AbortSignal,
): Promise<{ ok: true; profile: ReportSourceProfile; digest: string } | { ok: false; reason: 'source_unavailable' | 'source_invalid' }> {
  const profileId = await profileHead(env, clientId, signal);
  if (profileId === null) return { ok: false, reason: 'source_unavailable' };
  if (!ProfileId.test(profileId)) return { ok: false, reason: 'source_invalid' };
  const raw = await readBoundedZoneTestObject(env.EDGE_R2, reportSourceProfileKey(clientId, profileId), signal);
  if (raw === null) return { ok: false, reason: 'source_unavailable' };
  let profile: ReportSourceProfile;
  try { profile = ReportSourceProfileSchema.parse(JSON.parse(raw)); }
  catch { return { ok: false, reason: 'source_invalid' }; }
  if (profile.clientId !== clientId || profile.profileId !== profileId || Date.parse(profile.approvedAt) > Date.now()) return { ok: false, reason: 'source_invalid' };
  // The active pointer may not change while its exact source receipt is read.
  if (signal.aborted || await profileHead(env, clientId, signal) !== profileId) return { ok: false, reason: 'source_unavailable' };
  return { ok: true, profile, digest: await sha256(raw) };
}

async function hasObservedRenderDigests(source: import('../contracts/zone-test-result.js').ZoneTestSqlSource): Promise<boolean> {
  const checks = await Promise.all(source.exposures.map(async exposure =>
    exposure.zoneTests.observationDigest === await sha256(canonicalSerialize(exposure.zoneTests.observation)),
  ));
  return checks.every(Boolean);
}

async function hasExactResultProof(value: import('../contracts/zone-test-lifecycle.js').ZoneTestResult, run: import('../contracts/layout-table-and-pointer.js').ZoneTestRun, admissionDigest: string): Promise<boolean> {
  const { resultDigest, ...unsigned } = value;
  return value.clientId === run.clientId
    && value.admissionDigest === admissionDigest
    && canonicalSerialize(value.run) === canonicalSerialize(run)
    && value.resultDigest === await expectedResultDigest(unsigned);
}

/** SQL is the immutable result authority. The DO supplies only the exact terminal run. */
export async function readStoredZoneTestResult(
  env: Pick<Env, 'ZONE_TEST_READ_HYPERDRIVE'>,
  clientId: string,
  run: import('../contracts/layout-table-and-pointer.js').ZoneTestRun,
): Promise<Extract<ZoneTestRunReadResult, { ok: true }>['result']> {
  if (run.clientId !== clientId || run.status !== 'read' || !run.admission) {
    return { state: 'unavailable', reason: 'result_service_unavailable' };
  }
  const connection = env.ZONE_TEST_READ_HYPERDRIVE?.connectionString;
  if (!connection) return { state: 'unavailable', reason: 'result_service_unavailable' };
  const admissionDigest = await sha256(canonicalSerialize(run.admission));
  const sql: Sql = postgres(connection, { max: 1, fetch_types: false, prepare: true, connect_timeout: 5, idle_timeout: 5, max_lifetime: 30 });
  try {
    const rows = await readTransaction(sql, clientId, transaction => transaction<{ receipt: unknown }[]>`select private.load_zone_test_result(${clientId}, ${run.runId}, ${admissionDigest}) as receipt`);
    const receipt = rows.length === 1 ? ZoneTestResultSchema.safeParse(rows[0]?.receipt) : { success: false as const };
    if (!receipt.success || new TextEncoder().encode(canonicalSerialize(receipt.data)).byteLength > 65_536
      || !await hasExactResultProof(receipt.data, run, admissionDigest)) {
      return { state: 'unavailable', reason: 'result_service_unavailable' };
    }
    return { state: 'stored', value: receipt.data };
  } catch {
    return { state: 'unavailable', reason: 'result_service_unavailable' };
  } finally {
    await sql.end({ timeout: 2 });
  }
}

async function readTransaction<T>(sql: Sql, clientId: string, work: (transaction: TransactionSql) => Promise<T>): Promise<T> {
  return sql.begin('read only', async transaction => {
    await transaction`select set_config('statement_timeout', ${SQL_TIMEOUT_MS}, true)`;
    await transaction`select set_config('lock_timeout', ${SQL_LOCK_TIMEOUT_MS}, true)`;
    await transaction`select set_config('aisles.client_id', ${clientId}, true)`;
    return work(transaction);
  }) as Promise<T>;
}

async function writeTransaction<T>(sql: Sql, clientId: string, work: (transaction: TransactionSql) => Promise<T>): Promise<T> {
  return sql.begin(async transaction => {
    await transaction`select set_config('statement_timeout', ${SQL_TIMEOUT_MS}, true)`;
    await transaction`select set_config('lock_timeout', ${SQL_LOCK_TIMEOUT_MS}, true)`;
    await transaction`select set_config('aisles.client_id', ${clientId}, true)`;
    return work(transaction);
  }) as Promise<T>;
}

/** Result action uses immutable SQL admission/result receipts; the DO is only the terminal run authority. */
export async function generateZoneTestResult(env: Env, contextInput: unknown, requestInput: unknown): Promise<ZoneTestResultAction> {
  const context = OperatorControlContextSchema.safeParse(contextInput), request = ZoneTestResultRequestSchema.safeParse(requestInput);
  if (!context.success || !request.success) return { ok: false, reason: 'invalid_request' };
  if (context.data.role !== 'operator' && context.data.role !== 'principal') return { ok: false, reason: 'operator_role_required' };
  const connection = env.ZONE_TEST_READ_HYPERDRIVE?.connectionString;
  if (!connection) return { ok: false, reason: 'result_service_unavailable' };
  const observed = await env.POINTER.getByName(context.data.clientId).readZoneTestRun(context.data, { runId: request.data.runId }) as { ok?: boolean; run?: unknown };
  if (!observed.ok || !observed.run) return { ok: false, reason: 'run_unavailable' };
  const parsedRun = (await import('../contracts/layout-table-and-pointer.js')).ZoneTestRunSchema.safeParse(observed.run);
  if (!parsedRun.success || parsedRun.data.clientId !== context.data.clientId || parsedRun.data.status !== 'read' || !parsedRun.data.admission) return { ok: false, reason: 'run_unavailable' };
  const run = parsedRun.data, admission = run.admission;
  if (!admission) return { ok: false, reason: 'run_unavailable' };
  const admissionJSON = canonicalSerialize(admission), admissionDigest = await sha256(admissionJSON);
  // Wait for the accepted conversion-plus-refund first-read boundary.
  // This does not move the fixed report cutoff or admit later outcomes.
  const matureAt = zoneTestResultMatureAt(run);
  if (matureAt === null || Date.now() < matureAt) return { ok: false, reason: 'result_not_mature' };
  const sql: Sql = postgres(connection, { max: 1, fetch_types: false, prepare: true, connect_timeout: 5, idle_timeout: 5, max_lifetime: 30 });
  try {
    const prior = await readTransaction(sql, context.data.clientId, transaction => transaction<{ receipt: unknown }[]>`select private.load_zone_test_result(${context.data.clientId}, ${run.runId}, ${admissionDigest}) as receipt`);
    if (prior.length === 1 && (prior[0] as { receipt?: unknown }).receipt) {
      const value = ZoneTestResultSchema.safeParse((prior[0] as { receipt: unknown }).receipt);
      if (!value.success || !await hasExactResultProof(value.data, run, admissionDigest)) return { ok: false, reason: 'result_conflict' };
      return ZoneTestResultActionSchema.parse({ ok: true, state: value.data.state === 'stored' ? 'stored' : 'insufficient', requestId: request.data.requestId, runId: run.runId, resultDigest: value.data.resultDigest, sourceDigest: value.data.sourceDigest, replayed: true });
    }
    const loaded = await readTransaction(sql, context.data.clientId, transaction => transaction<{ source: unknown }[]>`select private.load_zone_test_rows(${context.data.clientId}, ${run.runId}, ${canonicalSerialize(run)}::text::jsonb) as source`);
    const rawSource = loaded.length === 1 ? (loaded[0] as { source?: unknown }).source : undefined;
    if (rawSource === undefined || encoder.encode(JSON.stringify(rawSource)).byteLength > MAX_BYTES) return { ok: false, reason: 'source_invalid' };
    const source = ZoneTestSqlSourceSchema.safeParse(rawSource);
    if (!source.success || !await hasObservedRenderDigests(source.data) || source.data.client_id !== context.data.clientId || source.data.program_run_id !== admission.programRunId
      || source.data.test_id !== run.testId || source.data.table_version !== admission.tableVersion || source.data.definition_hash !== run.definitionHash) return { ok: false, reason: 'source_invalid' };
    const { source_digest, ...unsignedSource } = source.data;
    if (source_digest !== await sha256(canonicalSerialize(unsignedSource))) return { ok: false, reason: 'source_invalid' };
    const deadline = zoneTestDeadline();
    const profile = await loadZoneTestResultSourceProfile(env, context.data.clientId, deadline.signal).finally(() => deadline.settle());
    if (!profile.ok) return profile;
    const readSource = {
      exposures: source.data.exposures,
      orders: source.data.orders,
      cartLinks: source.data.cart_links,
      trafficCounted: source.data.traffic_counted,
    };
    // The read engine still reports the fixed horizon and its closed cohorts.
    const asOf = new Date(Date.parse(run.horizon) + admission.refundWindowDays * 86_400_000).toISOString();
    const input = buildZoneTestReadInput({ run, source: readSource, asOf, currency: profile.profile.currency });
    const report = input === null ? null : computeZoneTestRead({ run, source: readSource, asOf, currency: profile.profile.currency });
    if (report !== null && !ReadReportSchema.safeParse(report).success) return { ok: false, reason: 'source_invalid' };
    const state = report === null ? 'insufficient' as const : 'stored' as const;
    const resultWithoutDigest = {
      schemaVersion: 2 as const, clientId: context.data.clientId, run, sourceDigest: source.data.source_digest,
      sourceProfile: { profileId: profile.profile.profileId, digest: profile.digest }, currency: profile.profile.currency,
      computedAt: new Date().toISOString(), state, report, admissionDigest,
    };
    const resultDigest = await expectedResultDigest(resultWithoutDigest);
    const result = ZoneTestResultSchema.parse({ ...resultWithoutDigest, resultDigest });
    const completed = await writeTransaction(sql, context.data.clientId, transaction => transaction<{ receipt: unknown }[]>`select private.complete_zone_test_result(${context.data.clientId}, ${request.data.requestId}, ${run.runId}, ${canonicalSerialize(run)}::text::jsonb, ${admissionDigest}, ${canonicalSerialize(result)}::text::jsonb, ${canonicalSerialize(resultWithoutDigest)}::text) as receipt`);
    const receipt = completed.length === 1 ? ZoneTestResultSchema.safeParse((completed[0] as { receipt?: unknown }).receipt) : { success: false as const };
    if (!receipt.success || !await hasExactResultProof(receipt.data, run, admissionDigest) || receipt.data.resultDigest !== resultDigest) return { ok: false, reason: 'result_conflict' };
    return ZoneTestResultActionSchema.parse({ ok: true, state, requestId: request.data.requestId, runId: run.runId, resultDigest, sourceDigest: source.data.source_digest, replayed: false });
  } catch { return { ok: false, reason: 'source_unavailable' }; }
  finally { await sql.end({ timeout: 2 }); }
}
