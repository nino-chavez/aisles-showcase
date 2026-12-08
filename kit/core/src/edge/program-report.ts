import postgres, { type Sql } from 'postgres';
import { z } from 'zod';
import { canonicalSerialize } from '../compile/canonical-serialization.js';
import { BrandConfigSchema } from '../contracts/brand-config.js';
import { OperatorControlContextSchema, type OperatorControlContext } from '../contracts/operator-control.js';
import { ProgramRunSchema } from '../contracts/program-run.js';
import { ProgramReportRequestSchema, programReportSlotId, sha256Utf8, type ProgramReportRequest, type ProgramReportReservation, type ProgramReportWork } from '../contracts/program-report.js';
import { computeProgramReport, ProgramReportPrerequisiteError, ReportSourceProfileSchema } from '../analysis/program-report-computation.js';
import { completeProgramReportInSql, loadProgramReportFromSql, type ProgramReportReceipt } from '../analysis/program-report-store.js';
import { ProgramReportActionResultSchema, type ProgramReportActionResult } from '../contracts/program-report-action.js';
import { programRunKey, programRunStatusKey } from './operator.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
export const PROGRAM_REPORT_SERVICE_LIMITS = { concurrent: 4, timeoutMs: 5_000, snapshotBytes: 65_536, chunks: 512, history: 2_048 } as const;
const Id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
export const reportSourceProfileKey = (clientId: string, profileId: string) => `clients/${clientId}/report-sources/${profileId}.json`;
type Work = ProgramReportWork & { frozen: NonNullable<ProgramReportWork['frozen']> };
type Stub = {
  reserveProgramReport(context: unknown, request: unknown): Promise<ProgramReportReservation>;
  freezeProgramReport(context: unknown, request: unknown, material: unknown): Promise<ProgramReportReservation>;
  refuseProgramReport(context: unknown, request: unknown, reason: string): Promise<ProgramReportReservation>;
  readProgramReportWork(context: unknown, request: unknown): Promise<Work | null>;
  freezeProgramReportEnvelope(context: unknown, request: unknown, envelopeJSON: string): Promise<ProgramReportReservation>;
  markReportReconciling(requestId: string): Promise<ProgramReportReservation>;
  completeProgramReport(receipt: unknown): Promise<ProgramReportReservation>;
  history(limit: number): Promise<unknown[]>;
};
type Env = {
  POINTER: { getByName(clientId: string): Stub };
  EDGE_R2: { get(key: string): Promise<{ size: number; body: ReadableStream<Uint8Array> } | null> };
  EDGE_KV: { get(key: string): Promise<string | null> };
  PROGRAM_READ_HYPERDRIVE?: { connectionString: string };
  CF_VERSION_METADATA?: { id: string };
};
const failure = (reason: Extract<ProgramReportActionResult, { ok: false }>['reason'] = 'result_unknown_retry_same_request'): ProgramReportActionResult => ({ ok: false, reason });
class PrerequisiteError extends Error {}
function check(signal: AbortSignal) { if (signal.aborted) throw new Error('deadline'); }
async function settleAll<T extends readonly unknown[]>(promises: { [K in keyof T]: Promise<T[K]> }): Promise<T> {
  const results = await Promise.allSettled(promises);
  const failed = results.find(result => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
  return results.map(result => (result as PromiseFulfilledResult<unknown>).value) as unknown as T;
}
function parse(text: string) { return JSON.parse(text) as unknown; }

/** Cancellation is awaited by the underlying work, even after the caller's deadline. */
async function readSnapshot(env: Env, key: string, signal: AbortSignal): Promise<string> {
  check(signal);
  const object = await env.EDGE_R2.get(key);
  if (signal.aborted) { if (object) await object.body.cancel().catch(() => {}); check(signal); }
  if (!object) throw new PrerequisiteError('source_missing');
  if (!Number.isSafeInteger(object.size) || object.size < 1 || object.size > PROGRAM_REPORT_SERVICE_LIMITS.snapshotBytes) {
    await object.body.cancel().catch(() => {}); throw new PrerequisiteError('source_invalid');
  }
  const reader = object.body.getReader();
  let cancellation: Promise<unknown> | undefined;
  const cancel = () => { cancellation ??= reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const bytes = new Uint8Array(object.size); let offset = 0, chunks = 0;
  try {
    for (;;) {
      check(signal); const next = await reader.read(); check(signal);
      if (next.done) break;
      if (!(next.value instanceof Uint8Array) || next.value.length === 0 || ++chunks > PROGRAM_REPORT_SERVICE_LIMITS.chunks || next.value.length > bytes.length - offset) throw new PrerequisiteError('source_invalid');
      bytes.set(next.value, offset); offset += next.value.length;
    }
    if (offset !== bytes.length) throw new PrerequisiteError('source_invalid');
    return decoder.decode(bytes);
  } finally {
    signal.removeEventListener('abort', cancel); cancel(); await cancellation; reader.releaseLock();
  }
}
async function loadMaterial(env: Env, context: OperatorControlContext, request: ProgramReportRequest, signal: AbortSignal) {
  const clientId = context.clientId;
  const [runJSON, statusJSON, configVersion, profileId] = await settleAll([
    readSnapshot(env, programRunKey(clientId, request.runId), signal),
    readSnapshot(env, programRunStatusKey(clientId, request.runId), signal),
    env.EDGE_KV.get(`clients/${clientId}/config/active`),
    env.EDGE_KV.get(`clients/${clientId}/report-sources/active`),
  ]);
  check(signal);
  if (!Id.safeParse(configVersion).success || !Id.safeParse(profileId).success) throw new PrerequisiteError('source_missing');
  const [configJSON, profileJSON] = await settleAll([
    env.EDGE_KV.get(`clients/${clientId}/configs/${configVersion}.json`),
    readSnapshot(env, reportSourceProfileKey(clientId, profileId!), signal),
  ]);
  check(signal);
  if (!configJSON || encoder.encode(configJSON).byteLength > PROGRAM_REPORT_SERVICE_LIMITS.snapshotBytes) throw new PrerequisiteError('source_invalid');
  const run = ProgramRunSchema.parse(parse(runJSON)), config = BrandConfigSchema.parse(parse(configJSON)), profile = ReportSourceProfileSchema.parse(parse(profileJSON));
  const status = z.object({ status: z.literal('running'), at: z.iso.datetime(), actor: z.string() }).strict().parse(parse(statusJSON));
  if (run.clientId !== clientId || run.runId !== request.runId || run.status !== 'running' || status.at !== run.startedAt || status.actor !== run.launchedBy
    || config.clientId !== clientId || config.configVersion !== configVersion || profile.clientId !== clientId || profile.profileId !== profileId) throw new PrerequisiteError('source_invalid');
  const buildVersion = env.CF_VERSION_METADATA?.id;
  if (!buildVersion || buildVersion.length > 512) throw new PrerequisiteError('build_version_unavailable');
  const [runDigest, configDigest, profileDigest] = await settleAll([sha256Utf8(runJSON), sha256Utf8(configJSON), sha256Utf8(profileJSON)]);
  check(signal);
  return { runJSON, configJSON, profileJSON, runDigest, configDigest, profileDigest, buildVersion, observedAt: new Date().toISOString() };
}
function expected(work: Work) {
  const frozen = work.frozen;
  if (!work.envelopeDigest) throw new Error('computed envelope missing');
  return {
    clientId: frozen.clientId, runId: frozen.runId, requestId: frozen.requestId, target: frozen.target,
    savedCutoff: frozen.savedCutoff, slotId: frozen.slotId, jobId: frozen.jobId, reportId: frozen.reportId,
    envelopeDigest: work.envelopeDigest,
    requester: { userId: work.context.userId, sessionId: work.context.sessionId, role: work.context.role },
  };
}
export type ProgramReportDependencies = { compute?: typeof computeProgramReport; complete?: typeof completeProgramReportInSql; onError?: (error: unknown) => void };
async function perform(env: Env, context: OperatorControlContext, request: ProgramReportRequest, signal: AbortSignal, dependencies: ProgramReportDependencies): Promise<ProgramReportActionResult> {
  const connection = env.PROGRAM_READ_HYPERDRIVE?.connectionString;
  if (!connection) return failure('report_service_unavailable');
  const stub = env.POINTER.getByName(context.clientId);
  const reserved = await stub.reserveProgramReport(context, request);
  if (!reserved.ok) return reserved;
  check(signal);
  if (reserved.state === 'reserved') {
    let material;
    try { material = await loadMaterial(env, context, request, signal); }
    catch (error) {
      if (error instanceof PrerequisiteError || error instanceof z.ZodError || error instanceof SyntaxError) {
        const refused = await stub.refuseProgramReport(context, request, 'program_report_prerequisite_invalid');
        return refused.ok ? failure() : refused;
      }
      throw error;
    }
    const frozen = await stub.freezeProgramReport(context, request, material);
    if (!frozen.ok) {
      if (['program_report_prerequisite_invalid', 'program_report_not_mature'].includes(frozen.reason)) await stub.refuseProgramReport(context, request, frozen.reason);
      return frozen;
    }
  }
  check(signal);
  let work = await stub.readProgramReportWork(context, request);
  if (!work?.frozen) return failure();
  const sql: Sql = postgres(connection, { max: 1, fetch_types: false, prepare: true, connect_timeout: 5, idle_timeout: 5, max_lifetime: 30 });
  try {
    if (!work.envelopeJSON) {
      const frozen = work.frozen;
      let computation;
      try {
        const config = BrandConfigSchema.parse(parse(frozen.configJSON)), profile = ReportSourceProfileSchema.parse(parse(frozen.profileJSON));
        computation = await (dependencies.compute ?? computeProgramReport)({
        sql, run: parse(frozen.runJSON), runSnapshotBytes: encoder.encode(frozen.runJSON), configSnapshotBytes: encoder.encode(frozen.configJSON), profileSnapshotBytes: encoder.encode(frozen.profileJSON),
        expected: { clientId: context.clientId, runId: request.runId, runDigest: frozen.runDigest, configVersion: config.configVersion, configDigest: frozen.configDigest, profileId: profile.profileId, profileDigest: frozen.profileDigest },
        coreVersion: frozen.buildVersion, observationNow: new Date().toISOString(),
        historyReader: async ({ clientId, limit }) => {
          const records = await stub.history(limit);
          return { storeClientId: clientId, complete: records.length <= PROGRAM_REPORT_SERVICE_LIMITS.history, records, approvedCopySet: { state: 'unavailable' } };
        },
        }, request.target === 'final' ? { target: 'final' } : { target: 'monthly', savedCutoff: request.savedCutoff });
        check(signal);
      } catch (error) {
        // Computation has settled and only performed reads. A concurrent caller
        // may already have frozen an envelope; the DO refuses to release that.
        if (!(error instanceof ProgramReportPrerequisiteError || error instanceof z.ZodError || error instanceof SyntaxError || error instanceof PrerequisiteError)) throw error;
        dependencies.onError?.(error);
        const refused = await stub.refuseProgramReport(context, request, 'program_report_prerequisite_invalid');
        return refused.ok ? failure() : refused;
      }
      const { bodyDigest: _digest, ...body } = computation;
      const envelopeJSON = canonicalSerialize({
        schemaVersion: 1, jobId: frozen.jobId, reportId: frozen.reportId, requestId: request.requestId,
        target: request.target, savedCutoff: request.target === 'monthly' ? request.savedCutoff : null, slotId: programReportSlotId(request),
        requester: { userId: work.context.userId, sessionId: work.context.sessionId, role: work.context.role }, admittedAt: frozen.admittedAt,
        runSnapshot: parse(frozen.runJSON), runDigest: frozen.runDigest, runSnapshotJson: frozen.runJSON,
        computation, computationJson: canonicalSerialize(body),
      });
      const saved = await stub.freezeProgramReportEnvelope(context, request, envelopeJSON);
      if (!saved.ok) return saved;
      work = await stub.readProgramReportWork(context, request);
      if (!work?.envelopeJSON) return failure();
    }
    check(signal);
    const identity = expected(work);
    // Reconcile before writing. An absent receipt permits only this exact frozen envelope.
    let stored: ProgramReportReceipt | null = await loadProgramReportFromSql(sql, identity);
    check(signal);
    if (!stored) {
      const marked = await stub.markReportReconciling(request.requestId);
      if (!marked.ok) return marked;
      check(signal);
      stored = await (dependencies.complete ?? completeProgramReportInSql)(sql, identity, work.envelopeJSON);
    }
    // SQL may have committed after the caller timed out. Completing its already
    // admitted journal is safe; no new computation or authority is manufactured.
    const completed = await stub.completeProgramReport({ jobId: stored.jobId, reportId: stored.reportId, clientId: stored.clientId, runId: stored.runId,
      target: request.target, savedCutoff: request.target === 'monthly' ? request.savedCutoff : null, slotId: programReportSlotId(request),
      sqlRowId: stored.sqlRowId, envelopeDigest: stored.envelopeDigest, reportDigest: stored.reportDigest });
    if (!completed.ok || completed.state !== 'stored') return failure();
    return request.target === 'final'
      ? { ok: true, state: 'stored', requestId: request.requestId, runId: request.runId, target: 'final', jobId: stored.jobId, reportId: stored.reportId, envelopeDigest: stored.envelopeDigest, reportDigest: stored.reportDigest }
      : { ok: true, state: 'stored', requestId: request.requestId, runId: request.runId, target: 'monthly', savedCutoff: request.savedCutoff, slotId: programReportSlotId(request), jobId: stored.jobId, reportId: stored.reportId, envelopeDigest: stored.envelopeDigest, reportDigest: stored.reportDigest };
  } finally { await sql.end({ timeout: 2 }); }
}
const outstanding = new Map<string, Promise<ProgramReportActionResult>>();
/** Identity-only private action; pending calls retain admission until their work settles. */
export async function generateProgramReport(env: Env, contextInput: unknown, requestInput: unknown, dependencies: ProgramReportDependencies = {}): Promise<ProgramReportActionResult> {
  const context = OperatorControlContextSchema.safeParse(contextInput), request = ProgramReportRequestSchema.safeParse(requestInput);
  if (!context.success || !request.success || !Id.safeParse(context.data.clientId).success) return failure('invalid_request');
  if (context.data.role !== 'operator' && context.data.role !== 'principal') return failure('operator_role_required');
  const key = JSON.stringify([context.data.clientId, context.data.userId, request.data]);
  let work = outstanding.get(key);
  let controller: AbortController | undefined;
  if (!work) {
    if (outstanding.size >= PROGRAM_REPORT_SERVICE_LIMITS.concurrent) return failure('report_service_busy');
    controller = new AbortController();
    work = perform(env, context.data, request.data, controller.signal, dependencies);
    outstanding.set(key, work);
    const cleanup = () => { if (outstanding.get(key) === work) outstanding.delete(key); };
    void work.then(cleanup, cleanup);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([work, new Promise<ProgramReportActionResult>(resolve => {
      timer = setTimeout(() => { controller?.abort(); resolve(failure()); }, PROGRAM_REPORT_SERVICE_LIMITS.timeoutMs);
    })]);
    const parsed = ProgramReportActionResultSchema.safeParse(result);
    return parsed.success ? parsed.data : failure();
  } catch (error) { dependencies.onError?.(error); return failure(); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}
