import type { SupabaseClient } from '@supabase/supabase-js';
import { ProgramReportRequestSchema, ProgramReportActionResultSchema, type OperatorProgramReportBinding } from 'aisles-core';
import { resolveOperatorAuthority } from './operator-authority';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline';

const LIMITS = { bytes: 4096, chunks: 256, timeoutMs: 5000 } as const;
const headers = { 'Cache-Control': 'no-store' };
const refusal = (status: number, reason: string) => Response.json({ ok: false, reason }, { status, headers });
const unavailable = () => refusal(503, 'result_unknown_retry_same_request');

async function boundedBody(request: Request, signal: AbortSignal): Promise<unknown> {
  if (!request.body) throw new Error('invalid_request');
  const reader = request.body.getReader();
  let cancellation: Promise<unknown> | undefined;
  const cancel = () => { cancellation ??= reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const output = new Uint8Array(LIMITS.bytes);
  let length = 0, chunks = 0;
  try {
    while (true) {
      if (signal.aborted) throw new Error('deadline');
      const part = await reader.read();
      if (signal.aborted) throw new Error('deadline');
      if (part.done) break;
      if (!part.value.length || ++chunks > LIMITS.chunks || part.value.length > output.length - length) throw new Error('request_too_large');
      output.set(part.value, length);
      length += part.value.length;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(output.subarray(0, length)));
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    // The admission remains occupied if a broken stream cannot settle cancellation.
    await cancellation;
    reader.releaseLock();
  }
}

export function isProgramReportBinding(value: unknown): value is OperatorProgramReportBinding {
  return value !== null && typeof value === 'object'
    && typeof (value as Partial<OperatorProgramReportBinding>).generateProgramReport === 'function';
}

/** Current authority and identity-only requests cross the private service boundary. */
export async function handleProgramReport(request: Request, clientId: string, supabase: SupabaseClient | undefined, service: OperatorProgramReportBinding | undefined): Promise<Response> {
  if (!clientId || clientId.length > 128 || /[\\/\u0000-\u001f\u007f]/.test(clientId)) return refusal(400, 'invalid_store');
  if (request.method !== 'POST') return refusal(405, 'method_not_allowed');
  if (request.headers.get('origin') !== new URL(request.url).origin) return refusal(403, 'invalid_origin');
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refusal(415, 'json_required');
  if (!supabase) return refusal(401, 'sign_in_required');
  if (!service) return refusal(503, 'report_service_unavailable');
  const abort = new AbortController();
  const cancel = () => abort.abort();
  request.signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, LIMITS.timeoutMs);
  const expires = Date.now() + LIMITS.timeoutMs;
  const remaining = () => Math.max(0, expires - Date.now());
  const current = () => resolveOperatorAuthority(supabase, clientId, { signal: abort.signal, timeoutMs: remaining() });
  const perform = async () => {
    let body: unknown;
    try { body = await boundedBody(request, abort.signal); }
    catch (error) {
      if (abort.signal.aborted) return unavailable();
      return refusal(error instanceof Error && error.message === 'request_too_large' ? 413 : 400, 'invalid_request');
    }
    const parsed = ProgramReportRequestSchema.safeParse(body);
    if (!parsed.success) return refusal(400, 'invalid_request');
    const authority = await current();
    if (!authority.ok) return refusal(authority.code === 'unauthorized' ? 401 : authority.code === 'refused' ? 403 : 503, 'authority_unavailable');
    if (!['operator', 'principal'].includes(authority.authority.role)) return refusal(403, 'operator_role_required');
    if (abort.signal.aborted || remaining() === 0) return unavailable();
    const result = ProgramReportActionResultSchema.safeParse(await service.generateProgramReport(authority.authority, parsed.data));
    if (abort.signal.aborted || !result.success) return unavailable();
    // A completed operation remains durable, but a revoked user cannot read its result.
    const after = await current();
    if (!after.ok || !['operator', 'principal'].includes(after.authority.role) || after.authority.userId !== authority.authority.userId || after.authority.sessionId !== authority.authority.sessionId) return refusal(403, 'current_authority_required');
    if (!result.data.ok) return refusal(['report_service_unavailable', 'report_service_busy', 'result_unknown_retry_same_request'].includes(result.data.reason) ? 503 : 409, result.data.reason);
    if (result.data.runId !== parsed.data.runId || result.data.requestId !== parsed.data.requestId || result.data.target !== parsed.data.target || result.data.reportId !== result.data.jobId) return unavailable();
    if (parsed.data.target === 'monthly' && (result.data.target !== 'monthly' || result.data.savedCutoff !== parsed.data.savedCutoff || result.data.slotId !== `monthly:${parsed.data.savedCutoff}`)) return unavailable();
    return Response.json(result.data, { headers });
  };
  try {
    if (request.signal.aborted) abort.abort();
    const result = await readWithinDeadline(perform, { timeoutMs: LIMITS.timeoutMs, signal: abort.signal });
    return result === READ_DEADLINE_EXPIRED ? unavailable() : result;
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', cancel);
    abort.abort();
  }
}
