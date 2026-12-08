import { programRunFromCheck } from '../analysis/sample-size.js';
import { OperatorControlContextSchema } from '../contracts/operator-control.js';
import {
  ProgramLaunchActionRequestSchema,
  type ProgramLaunchActionResult,
  type ProgramLaunchEvidenceResult,
} from '../contracts/program-launch.js';
import { programRunKey, programRunStatusKey, type OperatorEnv } from './operator.js';
import { readProgramLaunchEvidence, type ProgramLaunchEvidenceDependencies } from './program-launch-evidence.js';

type LaunchStub = {
  reserveLaunch(context: unknown, request: unknown): Promise<LaunchReservation>;
  freezeLaunch(context: unknown, request: unknown, material: unknown): Promise<LaunchFrozen>;
  refuseLaunch(context: unknown, request: unknown, reason: unknown): Promise<ProgramLaunchActionResult>;
  completeLaunch(context: unknown, request: unknown): Promise<ProgramLaunchActionResult>;
};
type Env = Omit<Parameters<typeof readProgramLaunchEvidence>[0], 'EDGE_R2' | 'POINTER'> & { EDGE_R2: Parameters<typeof readProgramLaunchEvidence>[0]['EDGE_R2'] & Pick<OperatorEnv['EDGE_R2'], 'put'>; POINTER: { getByName(clientId: string): LaunchStub } };
type LaunchReservation = ProgramLaunchActionResult | { ok: true; state: 'reserved' } | { ok: true; state: 'frozen'; run: ReturnType<typeof programRunFromCheck>; receipt: string };
type LaunchFrozen = ProgramLaunchActionResult | { ok: true; state: 'frozen'; run: ReturnType<typeof programRunFromCheck>; receipt: string };
type FrozenLaunch = { ok: true; state: 'frozen'; run: ReturnType<typeof programRunFromCheck>; receipt: string };
export const PROGRAM_LAUNCH_WRITE_LIMITS = { timeoutMs: 5_000, concurrent: 8, objectBytes: 262_144, chunks: 4_096 } as const;
let activeWrites = 0;

function failure(reason: Extract<ProgramLaunchActionResult, { ok: false }>['reason']): ProgramLaunchActionResult {
  return { ok: false, reason };
}

function evidenceFailure(evidence: Exclude<ProgramLaunchEvidenceResult, { ok: true }>): ProgramLaunchActionResult {
  return failure(evidence.reason);
}

/**
 * Protected I25 action. A reservation is durable before prerequisite I/O, so a
 * lost response is recoverable only by retrying the same request. Slow reads
 * and R2 writes deliberately happen outside the DO's serialized transaction.
 */
async function performLaunch(env: Env, contextInput: unknown, requestInput: unknown, dependencies: ProgramLaunchEvidenceDependencies = {}): Promise<ProgramLaunchActionResult> {
  const context = OperatorControlContextSchema.safeParse(contextInput);
  const request = ProgramLaunchActionRequestSchema.safeParse(requestInput);
  if (!context.success || !request.success) return failure('invalid_request');
  if (context.data.role !== 'principal') return failure('principal_role_required');
  const stub = env.POINTER.getByName(context.data.clientId) as LaunchStub;
  const reserved = await stub.reserveLaunch(context.data, request.data);
  if (!reserved.ok) return reserved;
  let frozen: FrozenLaunch;
  if (reserved.state === 'frozen') frozen = reserved;
  else if (reserved.state === 'reserved') {
    const evidence = await readProgramLaunchEvidence(env as unknown as Parameters<typeof readProgramLaunchEvidence>[0], context.data, request.data, dependencies);
    // A definite prerequisite refusal is durable, replayable, and releases the
    // request. Unknown reads remain reserved because a late observation never
    // authorizes activation; a retry reconciles it against current authority.
    if (!evidence.ok) return evidence.reason === 'read_unavailable'
      ? evidenceFailure(evidence)
      : await stub.refuseLaunch(context.data, request.data, evidence.reason);
    const next = await stub.freezeLaunch(context.data, request.data, evidence);
    if (!next.ok || next.state !== 'frozen') return next;
    frozen = next;
  } else return reserved;

  // The receipt freezes the exact validated settings separately from the
  // accepted ProgramRun schema. All three objects are conditional immutable
  // writes; writeExact re-reads and compares bytes after a lost ACK.
  if (activeWrites >= PROGRAM_LAUNCH_WRITE_LIMITS.concurrent) return failure('storage_unavailable');
  activeWrites++;
  const writes = (async () => {
    return await writeExact(env, `clients/${context.data.clientId}/launches/${request.data.requestId}.json`, frozen.receipt)
      && await writeExact(env, programRunKey(context.data.clientId, frozen.run.runId), JSON.stringify(frozen.run))
      && await writeExact(env, programRunStatusKey(context.data.clientId, frozen.run.runId), JSON.stringify({ status: 'running', at: frozen.run.startedAt, actor: frozen.run.launchedBy }));
  })();
  // Retain admission until a timed-out R2 call settles. This bounds detached
  // work and the frozen DO intent still rechecks emergency-off before commit.
  void writes.then(() => { activeWrites--; }, () => { activeWrites--; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const stored = await Promise.race([writes, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), PROGRAM_LAUNCH_WRITE_LIMITS.timeoutMs); })]);
    if (stored === null) return failure('storage_unavailable');
    if (!stored) return await stub.refuseLaunch(context.data, request.data, 'conflict');
  } catch { return failure('storage_unavailable');
  } finally { if (timer !== undefined) clearTimeout(timer); }
  return stub.completeLaunch(context.data, request.data);
}

// R2 replay reads are bounded too: a corrupt pre-existing object cannot make
// an otherwise small launch consume an unlimited body or release busy admission.
async function writeExact(env: Env, key: string, body: string): Promise<boolean> {
  const expected = new TextEncoder().encode(body);
  if (expected.length > PROGRAM_LAUNCH_WRITE_LIMITS.objectBytes) return false;
  const written = await env.EDGE_R2.put(key, body, {
    onlyIf: new Headers({ 'If-None-Match': '*' }), httpMetadata: { contentType: 'application/json' },
  });
  if (written !== null) return true;
  const object = await env.EDGE_R2.get(key);
  if (!object) return false;
  if (object.size !== expected.length) { await object.body.cancel().catch(() => {}); return false; }
  const reader = object.body.getReader(); let at = 0, chunks = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) return at === expected.length;
      if (!(part.value instanceof Uint8Array) || !part.value.length || ++chunks > PROGRAM_LAUNCH_WRITE_LIMITS.chunks || part.value.length > expected.length - at) return false;
      for (const byte of part.value) if (byte !== expected[at++]) return false;
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

const outstanding = new Map<string, Promise<ProgramLaunchActionResult>>();
/** Includes DO calls in the deadline and retains admission until all work settles.
 * Retrying the same store/user/request joins that work, including after a lost reply.
 * A timed-out caller has an unknown result; it must reconcile the same request.
 */
export async function launchProgramAction(env: Env, contextInput: unknown, requestInput: unknown, dependencies: ProgramLaunchEvidenceDependencies = {}): Promise<ProgramLaunchActionResult> {
  const context = OperatorControlContextSchema.safeParse(contextInput), request = ProgramLaunchActionRequestSchema.safeParse(requestInput);
  if (!context.success || !request.success) return failure('invalid_request');
  if (context.data.role !== 'principal') return failure('principal_role_required');
  const key = JSON.stringify([context.data.clientId, context.data.userId, request.data]);
  let work = outstanding.get(key);
  if (!work) {
    if (outstanding.size >= PROGRAM_LAUNCH_WRITE_LIMITS.concurrent) return failure('launch_coordination_unavailable');
    work = performLaunch(env, context.data, request.data, dependencies);
    outstanding.set(key, work);
    const cleanup = () => { if (outstanding.get(key) === work) outstanding.delete(key); };
    void work.then(cleanup, cleanup);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<ProgramLaunchActionResult>(resolve => {
      timer = setTimeout(() => resolve(failure('read_unavailable')), PROGRAM_LAUNCH_WRITE_LIMITS.timeoutMs);
    })]);
  } catch { return failure('read_unavailable'); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}
