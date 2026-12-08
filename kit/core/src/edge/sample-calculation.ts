import { computeSampleSizeCheck } from '../analysis/sample-size.js';
import {
  MeasurementInputProfileSchema,
  SampleCalculationReceiptSchema,
  SampleCalculationRequestSchema,
  sampleCalculationCheckId,
  type SampleCalculationReceipt,
  type SampleCalculationResult,
} from '../contracts/sample-calculation.js';
import { OperatorControlContextSchema } from '../contracts/operator-control.js';
import { checkKey, type OperatorEnv } from './operator.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const SERVICE_IDENTITY = 'aisles-core/sample-calculation';

// Technical storage and execution limits, not product policy. Calculation input is one small reviewed profile.
export const SAMPLE_CALCULATION_LIMITS = {
  objectBytes: 64_000,
  chunks: 256,
  timeoutMs: 5_000,
  concurrentPerInstance: 8,
} as const;

export const measurementInputKey = (clientId: string, profileId: string) =>
  `clients/${clientId}/measurement-inputs/${profileId}.json`;
export const sampleCalculationReceiptKey = (clientId: string, requestId: string) =>
  `clients/${clientId}/sample-calculations/${requestId}.json`;

type ReadResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: 'missing' | 'unavailable' | 'invalid' };
type ExactWriteResult = 'exact' | 'different' | 'unavailable';
interface Operation { signal: AbortSignal; deadline: number }

let activeCalculations = 0;

function expired(operation: Operation): boolean {
  return operation.signal.aborted || Date.now() >= operation.deadline;
}

function cancel(value: ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array>): void {
  try { void value.cancel().catch(() => {}); } catch { /* best-effort cleanup */ }
}

/** Reads a single small R2 object without trusting text() to allocate an unbounded body. */
async function readBounded(env: Pick<OperatorEnv, 'EDGE_R2'>, key: string, operation: Operation): Promise<ReadResult> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    if (expired(operation)) return { ok: false, reason: 'unavailable' };
    const object = await env.EDGE_R2.get(key) as unknown as { size: unknown; body: ReadableStream<Uint8Array> } | null;
    if (expired(operation)) {
      if (object) cancel(object.body);
      return { ok: false, reason: 'unavailable' };
    }
    if (object === null) return { ok: false, reason: 'missing' };
    const size = object.size;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > SAMPLE_CALCULATION_LIMITS.objectBytes) {
      cancel(object.body);
      return { ok: false, reason: 'invalid' };
    }
    reader = object.body.getReader();
    const bytes = new Uint8Array(size);
    let offset = 0;
    let chunks = 0;
    while (true) {
      if (expired(operation)) return { ok: false, reason: 'unavailable' };
      const next = await reader.read();
      if (expired(operation)) return { ok: false, reason: 'unavailable' };
      if (next.done) break;
      if (!(next.value instanceof Uint8Array) || next.value.byteLength === 0
        || ++chunks > SAMPLE_CALCULATION_LIMITS.chunks || next.value.byteLength > size - offset) {
        return { ok: false, reason: 'invalid' };
      }
      bytes.set(next.value, offset);
      offset += next.value.byteLength;
    }
    return offset === size ? { ok: true, bytes } : { ok: false, reason: 'invalid' };
  } catch {
    return { ok: false, reason: 'unavailable' };
  } finally {
    if (reader) { cancel(reader); reader.releaseLock(); }
  }
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function parseJson(bytes: Uint8Array): unknown | null {
  try { return JSON.parse(decoder.decode(bytes)); } catch { return null; }
}

async function writeExact(
  env: Pick<OperatorEnv, 'EDGE_R2'>,
  key: string,
  body: string,
  operation: Operation,
): Promise<ExactWriteResult> {
  try {
    if (expired(operation)) return 'unavailable';
    await env.EDGE_R2.put(key, body, {
      onlyIf: new Headers({ 'If-None-Match': '*' }),
      httpMetadata: { contentType: 'application/json' },
    });
  } catch {
    // A lost acknowledgement can still have committed. The read below decides safely.
  }
  const existing = await readBounded(env, key, operation);
  if (!existing.ok) return 'unavailable';
  return decoder.decode(existing.bytes) === body ? 'exact' : 'different';
}

async function receiptMatches(
  receipt: SampleCalculationReceipt,
  context: { clientId: string; userId: string },
  request: { requestId: string; profileId: string; expectedProfileDigest: string },
): Promise<boolean> {
  return receipt.request.requestId === request.requestId
    && receipt.request.profileId === request.profileId
    && receipt.request.expectedProfileDigest === request.expectedProfileDigest
    && receipt.profileDigest === request.expectedProfileDigest
    && receipt.requester.clientId === context.clientId
    // A fresh Console session may recover the request. Another user's same request ID may not.
    && receipt.requester.userId === context.userId
    && receipt.check.clientId === context.clientId
    && receipt.check.computedAt === receipt.computedAt
    && receipt.check.computedBy === SERVICE_IDENTITY
    && receipt.check.checkId === await sampleCalculationCheckId(context.clientId, request.requestId);
}

async function recoverReceipt(
  env: Pick<OperatorEnv, 'EDGE_R2'>,
  receipt: SampleCalculationReceipt,
  receiptKey: string,
  operation: Operation,
  replayed = true,
): Promise<SampleCalculationResult> {
  const key = checkKey(receipt.requester.clientId, receipt.check.checkId);
  const write = await writeExact(env, key, JSON.stringify(receipt.check), operation);
  if (write === 'unavailable') return { ok: false, reason: 'storage_unavailable' };
  if (write === 'different') return { ok: false, reason: 'check_conflict' };
  return { ok: true, check: receipt.check, receiptKey, checkKey: key, replayed };
}

async function calculate(
  env: Pick<OperatorEnv, 'EDGE_R2'>,
  contextInput: unknown,
  requestInput: unknown,
  operation: Operation,
): Promise<SampleCalculationResult> {
  const context = OperatorControlContextSchema.safeParse(contextInput);
  const request = SampleCalculationRequestSchema.safeParse(requestInput);
  if (!context.success || !request.success) return { ok: false, reason: 'invalid_request' };
  if (context.data.role !== 'operator' && context.data.role !== 'principal') return { ok: false, reason: 'operator_role_required' };

  const receiptKey = sampleCalculationReceiptKey(context.data.clientId, request.data.requestId);
  const existingReceipt = await readBounded(env, receiptKey, operation);
  if (existingReceipt.ok) {
    const receipt = SampleCalculationReceiptSchema.safeParse(parseJson(existingReceipt.bytes));
    if (!receipt.success) return { ok: false, reason: 'receipt_conflict' };
    if (!await receiptMatches(receipt.data, context.data, request.data)) return { ok: false, reason: 'request_conflict' };
    return recoverReceipt(env, receipt.data, receiptKey, operation);
  }
  if (existingReceipt.reason === 'unavailable') return { ok: false, reason: 'storage_unavailable' };
  if (existingReceipt.reason === 'invalid') return { ok: false, reason: 'receipt_conflict' };

  const profileRead = await readBounded(env, measurementInputKey(context.data.clientId, request.data.profileId), operation);
  if (!profileRead.ok) return { ok: false, reason: profileRead.reason === 'missing' ? 'profile_unavailable' : 'profile_invalid' };
  const profileDigest = await sha256(profileRead.bytes);
  if (profileDigest !== request.data.expectedProfileDigest) return { ok: false, reason: 'profile_digest_mismatch' };
  const profile = MeasurementInputProfileSchema.safeParse(parseJson(profileRead.bytes));
  if (!profile.success || profile.data.clientId !== context.data.clientId || profile.data.profileId !== request.data.profileId
    || Date.parse(profile.data.approvedAt) > Date.now()) {
    return { ok: false, reason: 'profile_invalid' };
  }

  let check;
  try {
    check = computeSampleSizeCheck({
      checkId: await sampleCalculationCheckId(context.data.clientId, request.data.requestId),
      clientId: context.data.clientId,
      computedAt: new Date().toISOString(),
      computedBy: SERVICE_IDENTITY,
      baselineRate: profile.data.baselineRate,
      dailyEligibleVisitors: profile.data.dailyEligibleVisitors,
      minimumDetectableLift: profile.data.minimumDetectableLift,
      alpha: profile.data.alpha,
      power: profile.data.power,
      maxDays: profile.data.maxDays,
    });
  } catch {
    return { ok: false, reason: 'profile_invalid' };
  }
  const receipt: SampleCalculationReceipt = {
    schemaVersion: 1,
    request: request.data,
    requester: { clientId: context.data.clientId, userId: context.data.userId, sessionId: context.data.sessionId, role: context.data.role },
    computedAt: check.computedAt,
    profileDigest,
    check,
  };
  const receiptBody = JSON.stringify(receipt);
  const storedReceipt = await writeExact(env, receiptKey, receiptBody, operation);
  if (storedReceipt === 'unavailable') return { ok: false, reason: 'storage_unavailable' };
  if (storedReceipt === 'different') {
    const winner = await readBounded(env, receiptKey, operation);
    if (!winner.ok) return { ok: false, reason: winner.reason === 'invalid' ? 'receipt_conflict' : 'storage_unavailable' };
    const parsed = SampleCalculationReceiptSchema.safeParse(parseJson(winner.bytes));
    if (!parsed.success) return { ok: false, reason: 'receipt_conflict' };
    if (!await receiptMatches(parsed.data, context.data, request.data)) return { ok: false, reason: 'request_conflict' };
    return recoverReceipt(env, parsed.data, receiptKey, operation);
  }
  return recoverReceipt(env, receipt, receiptKey, operation, false);
}

/**
 * Bounded private service operation. A timed-out storage call retains its admission
 * until it settles, preventing an unbounded pile of detached R2 work.
 */
export async function calculateSampleSize(
  env: Pick<OperatorEnv, 'EDGE_R2'>,
  context: unknown,
  request: unknown,
): Promise<SampleCalculationResult> {
  if (activeCalculations >= SAMPLE_CALCULATION_LIMITS.concurrentPerInstance) return { ok: false, reason: 'storage_unavailable' };
  activeCalculations++;
  const controller = new AbortController();
  const operation = { signal: controller.signal, deadline: Date.now() + SAMPLE_CALCULATION_LIMITS.timeoutMs };
  const timeout = setTimeout(() => controller.abort(), SAMPLE_CALCULATION_LIMITS.timeoutMs);
  const work = calculate(env, context, request, operation).finally(() => { activeCalculations--; });
  const timedOut = new Promise<SampleCalculationResult>((resolve) => controller.signal.addEventListener(
    'abort', () => resolve({ ok: false, reason: 'storage_unavailable' }), { once: true },
  ));
  try {
    return await Promise.race([work, timedOut]);
  } finally {
    clearTimeout(timeout);
  }
}
