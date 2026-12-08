import { z } from 'zod';

import { LayoutTableSchema, type LayoutTable, type Pointer } from '../contracts/layout-table-and-pointer.js';
import { ApprovedCopySetSchema } from '../contracts/copy-variant-and-approved-asset.js';
import { PageManifestSchema } from '../contracts/page-manifest.js';
import { copySetKey, manifestKey } from '../contracts/preview.js';
import { type PointerOperationResult, type StoredPointerTable } from '../pointer/operations.js';
import type { OperatorAction, OperatorAuditRow, OperatorRefusal } from '../pointer/operator-audit.js';
import { ProgramRunSchema, SampleSizeCheckSchema, type ProgramRun, type SampleSizeCheck } from '../contracts/program-run.js';
import { programRunFromCheck } from '../analysis/sample-size.js';
import { BrandConfigSchema } from '../contracts/brand-config.js';
import { isNamedIanaTimeZone } from '../analysis/report-calendar.js';
import type { ControlResult, ControlState, CoreControlCommand, OperatorControlContext, PublicationControlCommand, PublicationRecoveryResult } from '../contracts/operator-control.js';
import type { ZoneTestRunReadRequest, ZoneTestRunReadResult } from '../contracts/zone-test-read.js';
import type { ZoneTestStartRequest } from '../contracts/zone-test-lifecycle.js';
import { runProtectedPublicationControl } from '../publication/control.js';
import type { PublicationPointerObject } from '../publication/operation.js';
import {
  publishedTableKey,
  readBoundedObject,
  readExactPublishedTable,
  type PublishedBucket,
} from '../publication/published-table.js';
import { checkPublicationActor, readPublicationReview } from '../publication/sql-store.js';

export type OperatorResult =
  | { ok: true; pointer: Pointer }
  | { ok: false; reason: OperatorRefusal | 'run is not ready to read' };

export type InputUploadResult =
  | { ok: true; manifestKey: string; copySetKey: string }
  | { ok: false; reason: 'table_identity_mismatch' };

interface PointerOperatorObject extends PublicationPointerObject {
  read(): Promise<Pointer | null>;
  readControlState(): Promise<ControlState>;
  control(context: OperatorControlContext, command: CoreControlCommand): Promise<ControlResult>;
  readZoneTestRun(context: OperatorControlContext, request: ZoneTestRunReadRequest): Promise<ZoneTestRunReadResult>;
  startZoneTest(context: OperatorControlContext, request: ZoneTestStartRequest): Promise<import('../contracts/operator-control.js').ControlResult>;
  history(limit: number): Promise<OperatorAuditRow[]>;
  hasPendingTermination?(): Promise<boolean>;
  publish(clientId: string, table: StoredPointerTable, actor: string): Promise<PointerOperationResult>;
  rollback(clientId: string, table: StoredPointerTable, actor: string): Promise<PointerOperationResult>;
  setProgram(clientId: string, program: 'on' | 'off', actor: string): Promise<PointerOperationResult>;
  setZone(clientId: string, zoneId: string, state: 'off' | 'current', tables: StoredPointerTable[], actor: string): Promise<PointerOperationResult>;
  stopZoneTest(clientId: string, runId: string, actor: string): Promise<PointerOperationResult>;
  launch(clientId: string, run: ProgramRun, actor: string): Promise<PointerOperationResult>;
  stop(clientId: string, runId: string, actor: string): Promise<PointerOperationResult>;
  markRead(clientId: string, runId: string, actor: string): Promise<PointerOperationResult>;
  recordRefusal(clientId: string, action: OperatorAction, args: Record<string, string>, actor: string, outcome: OperatorRefusal): Promise<void>;
}

export interface OperatorEnv {
  EDGE_KV: {
    get(key: string): Promise<string | null>;
    put(key: string, value: string): Promise<void>;
  };
  EDGE_R2: {
    get(key: string): Promise<{ httpEtag: string; text(): Promise<string> } | null>;
    put(key: string, body: string | Uint8Array, options: { onlyIf: Headers; httpMetadata: { contentType: string } }): Promise<object | null>;
  };
  POINTER: { getByName(clientId: string): unknown };
  PUBLICATION_HYPERDRIVE?: { connectionString: string };
}

function object(env: OperatorEnv, clientId: string): PointerOperatorObject {
  return env.POINTER.getByName(clientId) as unknown as PointerOperatorObject;
}

async function hasPendingTermination(pointerObject: PointerOperatorObject): Promise<boolean> {
  return pointerObject.hasPendingTermination === undefined ? false : pointerObject.hasPendingTermination();
}

export { publishedTableKey } from '../publication/published-table.js';
export const checkKey = (clientId: string, checkId: string) => `clients/${clientId}/checks/${checkId}.json`;
export const programRunKey = (clientId: string, runId: string) => `clients/${clientId}/runs/${runId}.json`;
export const programRunStatusKey = (clientId: string, runId: string) => `clients/${clientId}/runs/${runId}.status.json`;
const activeConfigKey = (clientId: string) => `clients/${clientId}/config/active`;

const ProgramRunStatusSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('running'), at: z.string().min(1), actor: z.string().min(1) }).strict(),
  z.object({ status: z.enum(['read', 'aborted']), endedAt: z.string().min(1), actor: z.string().min(1) }).strict(),
]);
type ProgramRunStatus = z.infer<typeof ProgramRunStatusSchema>;
type ProgramRunTerminalStatus = 'read' | 'aborted';

export type LaunchPreconditionReason = 'check is missing' | 'check has no chosen option' | 'no table is published' | 'active configuration is missing' | 'store timezone is missing or invalid' | 'a program run is already running' | 'token join is not proven' | 'order join is not proven';
export function checkLaunchPreconditions(input: { check: SampleSizeCheck | null; pointer: Pointer | null; activeConfiguration: boolean; timeZone?: string; joins: { token: boolean; cartKey: boolean }; orderSource: 'checkout' | 'warehouse' }): { ok: true } | { ok: false; reason: LaunchPreconditionReason } {
  if (input.check === null) return { ok: false, reason: 'check is missing' };
  if (input.check.chosen === null) return { ok: false, reason: 'check has no chosen option' };
  if (input.pointer?.tableVersion === null || input.pointer === null) return { ok: false, reason: 'no table is published' };
  if (!input.activeConfiguration) return { ok: false, reason: 'active configuration is missing' };
  if (!isNamedIanaTimeZone(input.timeZone)) return { ok: false, reason: 'store timezone is missing or invalid' };
  if (input.pointer.programRun !== null) return { ok: false, reason: 'a program run is already running' };
  if (input.orderSource === 'checkout' && !input.joins.token) return { ok: false, reason: 'token join is not proven' };
  if (input.orderSource === 'warehouse' && !input.joins.token && !input.joins.cartKey) return { ok: false, reason: 'order join is not proven' };
  return { ok: true };
}

function sameIdentity(table: LayoutTable, clientId: string, tableVersion: string): boolean {
  return table.clientId === clientId && table.tableVersion === tableVersion;
}

function parseTable(body: string, clientId: string, tableVersion: string): LayoutTable | null {
  try {
    const parsed = LayoutTableSchema.safeParse(JSON.parse(body));
    return parsed.success && sameIdentity(parsed.data, clientId, tableVersion) ? parsed.data : null;
  } catch {
    return null;
  }
}

async function readR2(env: Pick<OperatorEnv, 'EDGE_R2'>, key: string): Promise<string | null> {
  const object = await env.EDGE_R2.get(key);
  return object === null ? null : object.text();
}

async function readPublishedTable(env: OperatorEnv, clientId: string, tableVersion: string, rawSourceSha256?: string): Promise<LayoutTable | null> {
  const key = publishedTableKey(clientId, tableVersion);
  if (rawSourceSha256 !== undefined) {
    const exact = await readExactPublishedTable(env.EDGE_R2 as unknown as PublishedBucket, env.EDGE_KV, {
      clientId, tableVersion, rawSourceSha256,
    });
    return exact.ok ? exact.table : null;
  }
  // Explicit legacy path for pointers written before publication identities.
  const fromKv = await env.EDGE_KV.get(key);
  if (fromKv !== null) return parseTable(fromKv, clientId, tableVersion);
  const fromR2 = await readR2(env, key);
  return fromR2 === null ? null : parseTable(fromR2, clientId, tableVersion);
}

function stored(table: LayoutTable): StoredPointerTable {
  return { table, renderedZoneTests: [] };
}

function result(result: PointerOperationResult): OperatorResult {
  return result.ok ? { ok: true, pointer: result.pointer } : result;
}

async function refused(
  env: OperatorEnv,
  clientId: string,
  action: OperatorAction,
  args: Record<string, string>,
  actor: string,
  reason: OperatorRefusal,
): Promise<OperatorResult> {
  await object(env, clientId).recordRefusal(clientId, action, args, actor, reason);
  return { ok: false, reason };
}

export async function readPointer(env: OperatorEnv, clientId: string): Promise<Pointer | null> {
  return object(env, clientId).read();
}

export async function readControlState(env: OperatorEnv, clientId: string): Promise<ControlState> {
  return object(env, clientId).readControlState();
}

export async function control(env: OperatorEnv, context: OperatorControlContext, command: CoreControlCommand): Promise<ControlResult> {
  if (command.action === 'publish' || command.action === 'rollback') {
    const pointerObject = object(env, context.clientId);
    const connectionString = env.PUBLICATION_HYPERDRIVE?.connectionString;
    if (!connectionString) return { ok: false, reason: 'publication_unavailable', state: await pointerObject.readControlState() };
    const bucket: PublishedBucket & import('../rendered-evidence.js').RenderedEvidenceBucket = {
      get: async (key) => {
        const value = await env.EDGE_R2.get(key);
        if (value === null) return null;
        const object = value as typeof value & { size?: unknown; body?: unknown };
        if (!Number.isSafeInteger(object.size) || !(object.body instanceof ReadableStream)) throw new TypeError('bounded R2 body unavailable');
        return { size: object.size as number, body: object.body as ReadableStream<Uint8Array> };
      },
    };
    return runProtectedPublicationControl({
      bucket,
      cache: env.EDGE_KV,
      pointer: () => pointerObject,
      readReview: async (actor, reviewId) => readPublicationReview(connectionString, actor, reviewId),
      checkActor: actor => checkPublicationActor(connectionString, actor),
      putPublished: async (key, bytes) => {
        try {
          const written = await env.EDGE_R2.put(key, bytes, {
            onlyIf: new Headers({ 'If-None-Match': '*' }),
            httpMetadata: { contentType: 'application/json' },
          });
          if (written !== null) return 'written';
          return (await readBoundedObject(bucket, key)).ok ? 'exists' : 'unavailable';
        } catch {
          return (await readBoundedObject(bucket, key)).ok ? 'exists' : 'unavailable';
        }
      },
    }, context, command);
  }
  return object(env, context.clientId).control(context, command);
}

/**
 * Private recovery read. SQL checks current authority on both sides of the DO
 * lookup; the DO binds the result to this store, user, and full command.
 */
export async function readPublicationRecovery(
  env: OperatorEnv,
  context: OperatorControlContext,
  command: PublicationControlCommand,
): Promise<PublicationRecoveryResult> {
  const pointerObject = object(env, context.clientId);
  const connectionString = env.PUBLICATION_HYPERDRIVE?.connectionString;
  const unknown = (): PublicationRecoveryResult => ({
    outcome: 'unknown', requestId: command.requestId, command,
    savedTableVersion: null, priorLive: { tableVersion: null, publicationId: null },
  });
  if (!connectionString) return unknown();
  try {
    const actor = await checkPublicationActor(connectionString, context);
    const recovery = await pointerObject.readPublicationRecovery(actor, command);
    await checkPublicationActor(connectionString, context);
    return recovery;
  } catch { return unknown(); }
}

/** Private operator binding read. It observes one durable run and never derives a result. */
export async function readZoneTestRun(
  env: OperatorEnv,
  context: OperatorControlContext,
  request: ZoneTestRunReadRequest,
): Promise<ZoneTestRunReadResult> {
  return object(env, context.clientId).readZoneTestRun(context, request);
}

/** Private service binding. The DO re-reads immutable sample and publication evidence. */
export async function startZoneTest(env: OperatorEnv, context: OperatorControlContext, request: ZoneTestStartRequest) {
  return object(env, context.clientId).startZoneTest(context, request);
}

export async function history(env: OperatorEnv, clientId: string, limit: number): Promise<OperatorAuditRow[]> {
  return object(env, clientId).history(limit);
}

export async function writeImmutable(env: Pick<OperatorEnv, 'EDGE_R2'>, key: string, body: string): Promise<boolean> {
  const written = await env.EDGE_R2.put(key, body, {
    onlyIf: new Headers({ 'If-None-Match': '*' }),
    httpMetadata: { contentType: 'application/json' },
  });
  if (written !== null) return true;
  return await readR2(env, key) === body;
}

export async function uploadInputs(env: Pick<OperatorEnv, 'EDGE_R2'>, clientId: string, manifestBody: string, copySetBody: string): Promise<InputUploadResult> {
  let manifest;
  let copySet;
  try {
    manifest = PageManifestSchema.parse(JSON.parse(manifestBody));
    copySet = ApprovedCopySetSchema.parse(JSON.parse(copySetBody));
  } catch {
    return { ok: false, reason: 'table_identity_mismatch' };
  }
  if (manifest.clientId !== clientId || copySet.clientId !== clientId) {
    return { ok: false, reason: 'table_identity_mismatch' };
  }
  if (!await writeImmutable(env, manifestKey(clientId, manifest.manifestVersion), manifestBody)) {
    return { ok: false, reason: 'table_identity_mismatch' };
  }
  if (!await writeImmutable(env, copySetKey(clientId, copySet.approvedCopySet), copySetBody)) {
    return { ok: false, reason: 'table_identity_mismatch' };
  }
  return {
    ok: true,
    manifestKey: manifestKey(clientId, manifest.manifestVersion),
    copySetKey: copySetKey(clientId, copySet.approvedCopySet),
  };
}

export async function publish(env: OperatorEnv, clientId: string, tableVersion: string, actor: string): Promise<OperatorResult> {
  void env; void clientId; void tableVersion; void actor;
  return { ok: false, reason: 'verified_control_required' };
}

export async function rollback(env: OperatorEnv, clientId: string, tableVersion: string, actor: string): Promise<OperatorResult> {
  void env; void clientId; void tableVersion; void actor;
  return { ok: false, reason: 'verified_control_required' };
}

export async function setProgram(env: OperatorEnv, clientId: string, program: 'on' | 'off', actor: string): Promise<OperatorResult> {
  return result(await object(env, clientId).setProgram(clientId, program, actor));
}

export async function storeCheck(env: OperatorEnv, clientId: string, check: SampleSizeCheck): Promise<{ ok: true; key: string } | { ok: false; reason: 'check_identity_mismatch' }> {
  const parsed = SampleSizeCheckSchema.parse(check);
  if (parsed.clientId !== clientId) return { ok: false, reason: 'check_identity_mismatch' };
  const key = checkKey(clientId, parsed.checkId);
  return await writeImmutable(env, key, JSON.stringify(parsed)) ? { ok: true, key } : { ok: false, reason: 'check_identity_mismatch' };
}

async function readCheck(env: OperatorEnv, clientId: string, checkId: string): Promise<SampleSizeCheck | null> {
  const body = await readR2(env, checkKey(clientId, checkId));
  if (body === null) return null;
  const parsed = SampleSizeCheckSchema.safeParse(JSON.parse(body));
  return parsed.success && parsed.data.clientId === clientId ? parsed.data : null;
}
export async function readProgramRun(env: OperatorEnv, clientId: string, runId: string): Promise<ProgramRun | null> {
  try {
    const body = await readR2(env, programRunKey(clientId, runId));
    if (body === null) return null;
    const parsed = ProgramRunSchema.safeParse(JSON.parse(body));
    return parsed.success && parsed.data.clientId === clientId && parsed.data.runId === runId ? parsed.data : null;
  } catch {
    return null;
  }
}

async function parseRunStatus(object: { text(): Promise<string> }): Promise<ProgramRunStatus | null> {
  try {
    const parsed = ProgramRunStatusSchema.safeParse(JSON.parse(await object.text()));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The immutable run and its current status must both agree before a held program resumes. */
export async function readRunningProgramRun(env: OperatorEnv, clientId: string, runId: string): Promise<ProgramRun | null> {
  if (runId.includes('/')) return null;
  try {
    const [run, statusObject] = await Promise.all([readProgramRun(env, clientId, runId), env.EDGE_R2.get(programRunStatusKey(clientId, runId))]);
    if (run?.runId !== runId || run.status !== 'running' || statusObject === null) return null;
    const status = await parseRunStatus(statusObject);
    return status?.status === 'running' ? run : null;
  } catch { return null; }
}

export type ProgramRunTerminalEvidence = Extract<ProgramRunStatus, { status: 'read' | 'aborted' }>;

/** Reconcile one admitted terminal intent without ever replacing a first terminal outcome. */
export async function reconcileRunTerminal(
  env: OperatorEnv,
  clientId: string,
  runId: string,
  intended: ProgramRunTerminalEvidence,
): Promise<{ ok: true; terminal: ProgramRunTerminalEvidence } | { ok: false; reason: 'conflict' | 'unavailable' }> {
  const key = programRunStatusKey(clientId, runId);
  try {
    const currentObject = await env.EDGE_R2.get(key);
    if (currentObject === null) return { ok: false, reason: 'unavailable' };
    const current = await parseRunStatus(currentObject);
    if (current === null) return { ok: false, reason: 'unavailable' };
    if (current.status !== 'running') return { ok: true, terminal: current };

    const written = await env.EDGE_R2.put(key, JSON.stringify(intended), {
      onlyIf: new Headers({ 'If-Match': currentObject.httpEtag }),
      httpMetadata: { contentType: 'application/json' },
    });
    if (written !== null) return { ok: true, terminal: intended };

    const racedObject = await env.EDGE_R2.get(key);
    if (racedObject === null) return { ok: false, reason: 'unavailable' };
    const raced = await parseRunStatus(racedObject);
    return raced?.status === 'read' || raced?.status === 'aborted'
      ? { ok: true, terminal: raced }
      : { ok: false, reason: raced === null ? 'unavailable' : 'conflict' };
  } catch {
    // A failed acknowledgement is ambiguous. Re-read once; an exact retry can
    // continue later if this read is also unavailable.
    try {
      const object = await env.EDGE_R2.get(key);
      if (object !== null) {
        const status = await parseRunStatus(object);
        if (status?.status === 'read' || status?.status === 'aborted') return { ok: true, terminal: status };
      }
    } catch { /* leave the admitted intent pending */ }
    return { ok: false, reason: 'unavailable' };
  }
}

async function transitionRunToTerminal(
  env: OperatorEnv,
  clientId: string,
  runId: string,
  status: ProgramRunTerminalStatus,
  actor: string,
): Promise<{ ok: true } | { ok: false; reason: 'conflict' }> {
  const key = programRunStatusKey(clientId, runId);
  const currentObject = await env.EDGE_R2.get(key);
  if (currentObject === null) return { ok: false, reason: 'conflict' };
  const current = await parseRunStatus(currentObject);
  if (current === null) return { ok: false, reason: 'conflict' };
  if (current.status !== 'running') {
    return current.status === status ? { ok: true } : { ok: false, reason: 'conflict' };
  }

  const terminalBody = JSON.stringify({ status, endedAt: new Date().toISOString(), actor });
  const written = await env.EDGE_R2.put(key, terminalBody, {
    onlyIf: new Headers({ 'If-Match': currentObject.httpEtag }),
    httpMetadata: { contentType: 'application/json' },
  });
  if (written !== null) return { ok: true };

  // A competing request won the conditional write. A matching terminal state
  // is an idempotent retry; a different one must never be overwritten.
  const racedObject = await env.EDGE_R2.get(key);
  if (racedObject === null) return { ok: false, reason: 'conflict' };
  const raced = await parseRunStatus(racedObject);
  return raced?.status === status
    ? { ok: true }
    : { ok: false, reason: 'conflict' };
}

export async function launch(env: OperatorEnv, clientId: string, input: { checkId: string; runId: string; conversionWindowDays: number; refundWindowDays: number; actor: string; joins: { token: boolean; cartKey: boolean }; orderSource: 'checkout' | 'warehouse' }): Promise<OperatorResult | { ok: false; reason: LaunchPreconditionReason }> {
  const pointerObject = object(env, clientId);
  if (await hasPendingTermination(pointerObject)) return { ok: false, reason: 'a program run is already running' };
  const pointer = await pointerObject.read();
  const check = await readCheck(env, clientId, input.checkId);
  const configVersion = await env.EDGE_KV.get(activeConfigKey(clientId));
  const configText = configVersion === null ? null : await env.EDGE_KV.get(`clients/${clientId}/configs/${configVersion}.json`);
  let config: unknown = null; try { config = configText === null ? null : JSON.parse(configText); } catch { /* refusal below */ }
  const parsedConfig = BrandConfigSchema.safeParse(config);
  const activeConfiguration = configVersion !== null && parsedConfig.success && parsedConfig.data.clientId === clientId && parsedConfig.data.configVersion === configVersion;
  const timeZone = parsedConfig.success ? parsedConfig.data.landing.timeZone : undefined;
  const preconditions = checkLaunchPreconditions({ check, pointer, activeConfiguration, timeZone, joins: input.joins, orderSource: input.orderSource });
  if (!preconditions.ok) return { ok: false, reason: preconditions.reason };
  if (!parsedConfig.success) return { ok: false, reason: 'active configuration is missing' };
  const run = programRunFromCheck(check!, { runId: input.runId, startedAt: new Date().toISOString(), conversionWindowDays: input.conversionWindowDays, refundWindowDays: input.refundWindowDays, launchedBy: input.actor, timeZone: parsedConfig.data.landing.timeZone });
  if (!await writeImmutable(env, programRunKey(clientId, input.runId), JSON.stringify(run))) return { ok: false, reason: 'a program run is already running' };
  if (!await writeImmutable(env, programRunStatusKey(clientId, input.runId), JSON.stringify({ status: 'running', at: run.startedAt, actor: input.actor }))) {
    return { ok: false, reason: 'conflict' };
  }
  return result(await object(env, clientId).launch(clientId, run, input.actor));
}

export async function stop(env: OperatorEnv, clientId: string, actor: string): Promise<OperatorResult> {
  const pointerObject = object(env, clientId);
  if (await hasPendingTermination(pointerObject)) return { ok: false, reason: 'conflict' };
  const pointer = await pointerObject.read();
  if (pointer?.programRun === null || pointer === null) return { ok: false, reason: 'program_run_not_running' };
  const run = await readProgramRun(env, clientId, pointer.programRun.runId);
  if (run === null) return { ok: false, reason: 'program_run_not_running' };
  const transitioned = await transitionRunToTerminal(env, clientId, run.runId, 'aborted', actor);
  if (!transitioned.ok) return transitioned;
  return result(await object(env, clientId).stop(clientId, run.runId, actor));
}

export async function markRead(env: OperatorEnv, clientId: string, runId: string, actor: string): Promise<OperatorResult> {
  const pointerObject = object(env, clientId);
  if (await hasPendingTermination(pointerObject)) return { ok: false, reason: 'conflict' };
  const pointer = await pointerObject.read();
  const run = await readProgramRun(env, clientId, runId);
  if (pointer?.programRun?.runId !== runId || run === null) return { ok: false, reason: 'program_run_not_running' };
  const eligibleAt = Date.parse(run.horizon) + run.refundWindowDays * 86_400_000;
  if (Date.now() < eligibleAt) return { ok: false, reason: 'run is not ready to read' };
  const transitioned = await transitionRunToTerminal(env, clientId, runId, 'read', actor);
  if (!transitioned.ok) return transitioned;
  return result(await object(env, clientId).markRead(clientId, runId, actor));
}

export async function setZone(env: OperatorEnv, clientId: string, zoneId: string, state: 'off' | 'current', actor: string): Promise<OperatorResult> {
  const pointer = await object(env, clientId).read();
  if (pointer?.tableVersion === null || pointer === null) {
    return result(await object(env, clientId).setZone(clientId, zoneId, state, [], actor));
  }
  const table = await readPublishedTable(env, clientId, pointer.tableVersion, pointer.publication?.rawSourceSha256);
  if (table === null) return refused(env, clientId, 'setZone', { zoneId, state }, actor, 'conflict');
  return result(await object(env, clientId).setZone(clientId, zoneId, state, [stored(table)], actor));
}

export async function stopZoneTest(env: OperatorEnv, clientId: string, runId: string, actor: string): Promise<OperatorResult> {
  return result(await object(env, clientId).stopZoneTest(clientId, runId, actor));
}
