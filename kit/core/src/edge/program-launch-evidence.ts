import postgres, { type Sql } from 'postgres';
import { readJoinProof } from '../analysis/read-source.js';
import { canonicalSerialize, hashLayoutTable } from '../compile/assemble.js';
import { BrandConfigSchema } from '../contracts/brand-config.js';
import { LayoutTableSchema, PointerSchema, type Pointer } from '../contracts/layout-table-and-pointer.js';
import { ControlHoldSchema, OperatorControlContextSchema } from '../contracts/operator-control.js';
import { ProgramLaunchEvidenceRequestSchema, type ProgramLaunchEvidenceResult } from '../contracts/program-launch.js';
import { MeasurementInputProfileSchema, SampleCalculationReceiptSchema, sampleCalculationCheckId } from '../contracts/sample-calculation.js';
import { checkKey, publishedTableKey } from './operator.js';
import { measurementInputKey, sampleCalculationReceiptKey } from './sample-calculation.js';
import { configuredOrderSource } from './order-source.js';
import { verifyPublishedTableBytes } from '../publication/published-table.js';
import { isNamedIanaTimeZone } from '../analysis/report-calendar.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
// Tables are compiled artifacts, not profile inputs; they need their own deliberately larger cap.
export const PROGRAM_LAUNCH_EVIDENCE_LIMITS = { objectBytes: 64_000, tableBytes: 2_000_000, configBytes: 64_000, chunks: 4_096, timeoutMs: 5_000, concurrent: 8 } as const;
let active = 0;

type Env = { EDGE_R2: { get(key: string): Promise<{ size: unknown; body: ReadableStream<Uint8Array> } | null> }; EDGE_KV: { get(key: string): Promise<string | null> }; POINTER: { getByName(clientId: string): unknown }; PROGRAM_READ_HYPERDRIVE?: { connectionString: string }; SHOPIFY_CLIENT_CONNECTORS?: unknown; WAREHOUSE_ORDER_CLIENTS?: unknown };
type JoinProof = { token: boolean; cartKey: boolean };
/** Test seam for the SQL leaf only. R2, KV, DO, and all evidence validation stay real. */
export type ProgramLaunchEvidenceDependencies = { now?: () => number; timeoutMs?: number; readJoinProof?: (connectionString: string, clientId: string) => Promise<JoinProof> };

async function digest(bytes: Uint8Array) { const value = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer); return [...new Uint8Array(value)].map((b) => b.toString(16).padStart(2, '0')).join(''); }
class ReadDeadline {
  readonly endsAt: number;
  private readonly pending = new Set<Promise<unknown>>();
  constructor(private readonly now: () => number, milliseconds: number) { this.endsAt = now() + milliseconds; }
  remaining() { return Math.max(0, this.endsAt - this.now()); }
  track<T>(promise: Promise<T>): Promise<T> {
    const observed = Promise.resolve(promise);
    this.pending.add(observed);
    // Both handlers deliberately return void: this observer never becomes an unhandled rejection.
    void observed.then(() => { this.pending.delete(observed); }, () => { this.pending.delete(observed); });
    return observed;
  }
  cancel(value: ReadableStreamDefaultReader<Uint8Array>) {
    try { this.track(Promise.resolve(value.cancel()).catch(() => {})); } catch { /* best-effort cancellation */ }
  }
  async wait<T>(promise: Promise<T>, track = true): Promise<T> {
    const observed = track ? this.track(promise) : promise;
    if (this.remaining() === 0) throw new Error('deadline');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([observed, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('deadline')), this.remaining()); })]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }
  async settle() { while (this.pending.size > 0) await Promise.allSettled([...this.pending]); }
  check() { if (this.remaining() === 0) throw new Error('deadline'); }
}
async function boundedRead(bucket: Env['EDGE_R2'], key: string, limit: number, deadline: ReadDeadline): Promise<Uint8Array | null> {
  const object = await deadline.wait(bucket.get(key));
  if (!object || typeof object.size !== 'number' || !Number.isSafeInteger(object.size) || object.size < 0 || object.size > limit) return null;
  const reader = object.body.getReader(); const output = new Uint8Array(object.size); let at = 0; let chunks = 0;
  try {
    while (true) {
      const part = await deadline.wait(reader.read());
      if (part.done) break;
      if (!(part.value instanceof Uint8Array) || part.value.byteLength === 0 || ++chunks > PROGRAM_LAUNCH_EVIDENCE_LIMITS.chunks || part.value.byteLength > output.byteLength - at) return null;
      output.set(part.value, at); at += part.value.byteLength;
    }
    return at === output.byteLength ? output : null;
  } finally { deadline.cancel(reader); reader.releaseLock(); }
}
function bounded(bucket: Env['EDGE_R2'], key: string, limit: number, deadline: ReadDeadline): Promise<Uint8Array | null> {
  return deadline.track(boundedRead(bucket, key, limit, deadline));
}
function json(bytes: Uint8Array | null): unknown | null { try { return bytes === null ? null : JSON.parse(decoder.decode(bytes)); } catch { return null; } }
function currentPointer(value: unknown, clientId: string): Pointer | null {
  const parsed = PointerSchema.safeParse(value);
  return parsed.success && parsed.data.clientId === clientId ? parsed.data : null;
}
function validHold(value: unknown) {
  const hold = ControlHoldSchema.safeParse(value);
  return hold.success && hold.data.state !== 'unknown' && (hold.data.state !== 'held' || hold.data.approval !== null) ? hold.data : null;
}
function beforeOrEqual(left: string, right: string) {
  const leftAt = Date.parse(left), rightAt = Date.parse(right);
  return Number.isFinite(leftAt) && Number.isFinite(rightAt) && leftAt <= rightAt;
}
async function reporterJoinProof(connectionString: string, clientId: string): Promise<JoinProof> {
  const sql: Sql = postgres(connectionString, { max: 5, fetch_types: false, prepare: true, connect_timeout: 5, idle_timeout: 5, max_lifetime: 5 });
  try { return await readJoinProof(sql, clientId); }
  finally { await sql.end({ timeout: 5 }).catch(() => {}); }
}

/** Read-only prerequisite observation. It does not write a run, status, pointer, or journal. */
export async function readProgramLaunchEvidence(env: Env, contextInput: unknown, requestInput: unknown, dependencies: ProgramLaunchEvidenceDependencies = {}): Promise<ProgramLaunchEvidenceResult> {
  const context = OperatorControlContextSchema.safeParse(contextInput); const request = ProgramLaunchEvidenceRequestSchema.safeParse(requestInput);
  if (!context.success || !request.success) return { ok: false, reason: 'invalid_request' };
  if (context.data.role !== 'principal') return { ok: false, reason: 'principal_role_required' };
  const connectionString = env.PROGRAM_READ_HYPERDRIVE?.connectionString;
  if (!connectionString || active >= PROGRAM_LAUNCH_EVIDENCE_LIMITS.concurrent) return { ok: false, reason: 'read_unavailable' };
  const now = dependencies.now ?? Date.now;
  const deadline = new ReadDeadline(now, dependencies.timeoutMs ?? PROGRAM_LAUNCH_EVIDENCE_LIMITS.timeoutMs);
  active++;
  const work = (async (): Promise<ProgramLaunchEvidenceResult> => { try {
    const clientId = context.data.clientId, r = request.data;
    const pointerObject = env.POINTER.getByName(clientId) as unknown as { readControlState: () => Promise<{ pointer: unknown; program: unknown }>; hasPendingTermination?: () => Promise<boolean> };
    const [receiptBytes, pointerState] = await Promise.all([bounded(env.EDGE_R2, sampleCalculationReceiptKey(clientId, r.sampleCalculationRequestId), PROGRAM_LAUNCH_EVIDENCE_LIMITS.objectBytes, deadline), deadline.wait(pointerObject.readControlState())]);
    deadline.check();
    const receipt = SampleCalculationReceiptSchema.safeParse(json(receiptBytes));
    if (!receipt.success || receipt.data.request.requestId !== r.sampleCalculationRequestId || receipt.data.request.profileId !== r.expectedProfileId || receipt.data.request.expectedProfileDigest !== r.expectedProfileDigest || receipt.data.requester.clientId !== clientId || receipt.data.check.clientId !== clientId || receipt.data.check.computedBy !== 'aisles-core/sample-calculation' || receipt.data.check.checkId !== r.expectedCheckId || receipt.data.check.checkId !== await sampleCalculationCheckId(clientId, r.sampleCalculationRequestId)) return { ok: false, reason: 'prerequisite_invalid' };
    if (receipt.data.computedAt !== receipt.data.check.computedAt || !beforeOrEqual(receipt.data.check.computedAt, new Date(now()).toISOString()) || receipt.data.check.chosen === null) return { ok: false, reason: 'prerequisite_invalid' };
    const pointer = currentPointer(pointerState.pointer, clientId);
    if (!pointer || pointer.snapshotId !== r.expectedSnapshotId) return { ok: false, reason: 'stale' };
    if (!pointer.tableVersion) return { ok: false, reason: 'prerequisite_missing' };
    if (pointer.programRun !== null || pointer.program === 'on') return { ok: false, reason: 'program_already_running' };
    if (!validHold(pointerState.program)) return { ok: false, reason: 'merchant_approval_required' };
    if (pointerObject.hasPendingTermination === undefined || await deadline.wait(pointerObject.hasPendingTermination())) return { ok: false, reason: 'prerequisite_invalid' };
    const [storedCheck, profileHead, configVersion, tableBytes] = await Promise.all([
      bounded(env.EDGE_R2, checkKey(clientId, receipt.data.check.checkId), PROGRAM_LAUNCH_EVIDENCE_LIMITS.objectBytes, deadline), deadline.wait(env.EDGE_KV.get(`clients/${clientId}/measurement-inputs/active`)), deadline.wait(env.EDGE_KV.get(`clients/${clientId}/config/active`)), bounded(env.EDGE_R2, publishedTableKey(clientId, pointer.tableVersion), PROGRAM_LAUNCH_EVIDENCE_LIMITS.tableBytes, deadline),
    ]);
    if (!profileHead || !configVersion || !tableBytes) return { ok: false, reason: 'prerequisite_missing' };
    if (pointer.publication !== undefined && pointer.publication !== null
      && await verifyPublishedTableBytes(tableBytes, {
        clientId, tableVersion: pointer.tableVersion, rawSourceSha256: pointer.publication.rawSourceSha256,
      }) === null) return { ok: false, reason: 'prerequisite_invalid' };
    if (profileHead !== r.expectedProfileId || profileHead !== receipt.data.request.profileId || configVersion !== r.expectedConfigVersion) return { ok: false, reason: 'stale' };
    if (!ProgramLaunchEvidenceRequestSchema.shape.expectedConfigVersion.safeParse(configVersion).success || !ProgramLaunchEvidenceRequestSchema.shape.expectedProfileId.safeParse(profileHead).success) return { ok: false, reason: 'prerequisite_invalid' };
    const [check, profileBytes, configText, table] = await Promise.all([Promise.resolve(json(storedCheck)), bounded(env.EDGE_R2, measurementInputKey(clientId, profileHead), PROGRAM_LAUNCH_EVIDENCE_LIMITS.objectBytes, deadline), deadline.wait(env.EDGE_KV.get(`clients/${clientId}/configs/${configVersion}.json`)), Promise.resolve(LayoutTableSchema.safeParse(json(tableBytes)))]);
    let configValue: unknown = null; try { configValue = configText === null || encoder.encode(configText).byteLength > PROGRAM_LAUNCH_EVIDENCE_LIMITS.configBytes ? null : JSON.parse(configText); } catch { /* refusal below */ }
    const profile = MeasurementInputProfileSchema.safeParse(json(profileBytes)); const config = BrandConfigSchema.safeParse(configValue);
    if (!profile.success || profile.data.clientId !== clientId || profile.data.profileId !== profileHead || !profileBytes || await digest(profileBytes) !== r.expectedProfileDigest || receipt.data.profileDigest !== r.expectedProfileDigest || !beforeOrEqual(profile.data.createdAt, profile.data.approvedAt) || !beforeOrEqual(profile.data.approvedAt, receipt.data.computedAt)) return { ok: false, reason: 'prerequisite_invalid' };
    const sourceMatches = receipt.data.check.baselineRate === profile.data.baselineRate && receipt.data.check.dailyEligibleVisitors === profile.data.dailyEligibleVisitors && receipt.data.check.minimumDetectableLift === profile.data.minimumDetectableLift && receipt.data.check.alpha === profile.data.alpha && receipt.data.check.power === profile.data.power && receipt.data.check.maxDays === profile.data.maxDays;
    if (!sourceMatches || canonicalSerialize(check) !== canonicalSerialize(receipt.data.check) || !table.success || table.data.clientId !== clientId || table.data.tableVersion !== pointer.tableVersion || hashLayoutTable((( { contentHash: _hash, ...withoutHash }) => withoutHash)(table.data)) !== table.data.contentHash || !config.success || config.data.clientId !== clientId || config.data.configVersion !== configVersion) return { ok: false, reason: 'prerequisite_invalid' };
    const consent = config.data.consent.source; if (!config.data.consent || ((consent.kind === 'cookie' || consent.kind === 'header') && !consent.name) || !isNamedIanaTimeZone(config.data.landing.timeZone)) return { ok: false, reason: 'prerequisite_invalid' };
    const orderSource = configuredOrderSource(env, clientId); if (!orderSource) return { ok: false, reason: 'prerequisite_invalid' };
    const joins = await deadline.wait((dependencies.readJoinProof ?? reporterJoinProof)(connectionString, clientId));
    if ((orderSource === 'checkout' && !joins.token) || (orderSource === 'warehouse' && !joins.token && !joins.cartKey)) return { ok: false, reason: 'join_not_proven' };
    // Re-read volatile authority after proof I/O; this result must not assert a stale current snapshot.
    const [current, currentProfileHead, currentConfigVersion, terminationPending] = await Promise.all([
      deadline.wait(pointerObject.readControlState()),
      deadline.wait(env.EDGE_KV.get(`clients/${clientId}/measurement-inputs/active`)),
      deadline.wait(env.EDGE_KV.get(`clients/${clientId}/config/active`)),
      pointerObject.hasPendingTermination === undefined ? Promise.resolve(true) : deadline.wait(pointerObject.hasPendingTermination()),
    ]);
    const finalPointer = currentPointer(current.pointer, clientId);
    if (!finalPointer || finalPointer.snapshotId !== r.expectedSnapshotId || finalPointer.tableVersion !== pointer.tableVersion || finalPointer.program !== 'off' || finalPointer.programRun !== null || currentProfileHead !== profileHead || currentConfigVersion !== configVersion || !validHold(current.program) || terminationPending) return { ok: false, reason: 'stale' };
    deadline.check();
    return { ok: true, observation: 'not_durable_launch_admission', requestId: r.requestId, runId: r.runId, checkId: receipt.data.check.checkId, check: receipt.data.check, configVersion, config: config.data, configDigest: await digest(encoder.encode(configText!)), profileId: profileHead, profileDigest: receipt.data.profileDigest, windows: { conversionWindowDays: config.data.measurement.conversionWindowDays, refundWindowDays: config.data.measurement.refundWindowDays }, calendar: { timeZone: config.data.landing.timeZone }, joins, orderSource, observedAt: new Date(now()).toISOString(), pointer: { snapshotId: pointer.snapshotId, tableVersion: pointer.tableVersion } };
  } catch { await deadline.settle(); return { ok: false, reason: 'read_unavailable' }; } })();
  // Keep the admission until every timed-out storage/DO/SQL operation, including cancel(), actually settles.
  const release = work.then(async () => { await deadline.settle(); }, async () => { await deadline.settle(); });
  void release.then(() => { active--; }, () => { active--; });
  try { return await deadline.wait(work, false); } catch { return { ok: false, reason: 'read_unavailable' }; }
}
