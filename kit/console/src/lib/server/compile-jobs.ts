import type { SupabaseClient } from '@supabase/supabase-js';
import { CompileWorkflowStartReceiptSchema, type CompileEntrypoint } from 'aisles-core/compile-jobs';

const headers = { 'Cache-Control': 'no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BODY_BYTES = 4096;
const refusal = (status: number, reason: string) => Response.json({ ok: false, reason }, { status, headers });

export type CompileJobReceipt = { job_id: string; table_version: string; client_id: string; request_id: string; input_id: string; source_import_id: string; source_hash: string; source_digest: string; profile_id: string; profile_digest: string; requested_at: string; status: 'pending' | 'held' | 'failed' | 'compiled'; failed_at: string | null; failure_code: string | null; reserved_units: number };

async function json(request: Request): Promise<unknown> {
	if (!request.body) throw new Error('invalid');
	const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
	try { while (true) { const next = await reader.read(); if (next.done) break; length += next.value.byteLength; if (length > MAX_BODY_BYTES) { await reader.cancel(); throw new Error('large'); } chunks.push(next.value); } }
	finally { reader.releaseLock(); }
	const body = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
}

function requestCommand(value: unknown): { requestId: string; inputId: string } | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	if (Object.keys(record).length !== 2 || typeof record.requestId !== 'string' || record.requestId.length < 1 || record.requestId.length > 128 || record.requestId.trim() !== record.requestId || typeof record.inputId !== 'string' || !uuid.test(record.inputId)) return null;
	return { requestId: record.requestId, inputId: record.inputId };
}

function validTimestamp(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	const match = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
	if (!match || !Number.isFinite(Date.parse(value))) return false;
	const day = new Date(`${match[1]}T00:00:00Z`);
	return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === match[1];
}

const receiptKeys = ['job_id', 'table_version', 'client_id', 'request_id', 'input_id', 'source_import_id', 'source_hash', 'source_digest', 'profile_id', 'profile_digest', 'requested_at', 'status', 'failed_at', 'failure_code', 'reserved_units'];
export function parseCompileJobReceipt(value: unknown, clientId: string, request: { requestId?: string; inputId?: string; jobId?: string }): CompileJobReceipt {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid job receipt');
	const row = value as Record<string, unknown>;
	if (Object.keys(row).length !== receiptKeys.length || receiptKeys.some(key => !(key in row))) throw new Error('invalid job receipt');
	if (row.client_id !== clientId || typeof row.request_id !== 'string' || row.request_id.trim() !== row.request_id || row.request_id.length < 1 || row.request_id.length > 128 || !['pending', 'held', 'failed', 'compiled'].includes(String(row.status)) || !validTimestamp(row.requested_at) || !Number.isSafeInteger(row.reserved_units) || Number(row.reserved_units) < 0 || Number(row.reserved_units) > 1000000) throw new Error('invalid job receipt');
	for (const key of ['job_id', 'table_version', 'input_id', 'source_import_id', 'profile_id']) if (typeof row[key] !== 'string' || !uuid.test(row[key])) throw new Error('invalid job receipt');
	for (const key of ['source_hash', 'source_digest', 'profile_digest']) if (typeof row[key] !== 'string' || !/^[0-9a-f]{64}$/.test(row[key])) throw new Error('invalid job receipt');
	if ((request.requestId !== undefined && row.request_id !== request.requestId) || (request.inputId !== undefined && row.input_id !== request.inputId) || (request.jobId !== undefined && row.job_id !== request.jobId)) throw new Error('invalid job receipt');
	if (row.status === 'failed') {
		if (!validTimestamp(row.failed_at) || Date.parse(row.failed_at) < Date.parse(row.requested_at as string) || typeof row.failure_code !== 'string' || row.failure_code.trim() !== row.failure_code || row.failure_code.length < 1 || row.failure_code.length > 128) throw new Error('invalid job receipt');
	} else if (row.failed_at !== null || row.failure_code !== null || (row.status === 'pending' && row.reserved_units !== 0)) throw new Error('invalid job receipt');
	return row as CompileJobReceipt;
}

export type CompileJobRead =
	| { kind: 'ready'; job: CompileJobReceipt; contentHash: string | null }
	| { kind: 'missing' | 'denied' | 'unavailable' };

/** Authorized draft read; the protected RPC also updates its internal authority revision. */
export async function readCompileJobForDraft(supabase: SupabaseClient | undefined, clientId: string, jobId: string, signal?: AbortSignal): Promise<CompileJobRead> {
	if (!supabase || !clientId || clientId.includes('/') || !uuid.test(jobId)) return { kind: 'denied' };
	if (signal?.aborted) return { kind: 'unavailable' };
	try {
		const query = supabase.rpc('read_compile_draft', { p_client_id: clientId, p_job_id: jobId });
		const result = await (signal ? query.abortSignal(signal) : query);
		if (signal?.aborted) return { kind: 'unavailable' };
		if (result.error) {
			const message = result.error.message.toLowerCase();
			return { kind: message.includes('authority') ? 'denied' : message.includes('not found') ? 'missing' : 'unavailable' };
		}
		if (!Array.isArray(result.data) || result.data.length > 1) return { kind: 'unavailable' };
        if (result.data.length === 0) return { kind: 'missing' };
		const row = result.data[0];
        if (!row || typeof row !== 'object' || Object.keys(row).length !== 2 || !('job' in row) || !('content_hash' in row)) return { kind: 'unavailable' };
        const job = parseCompileJobReceipt(row.job, clientId, { jobId });
        if (job.status === 'compiled' ? typeof row.content_hash !== 'string' : row.content_hash !== null) return { kind: 'unavailable' };
        return { kind: 'ready', job, contentHash: row.content_hash };
	} catch {
		return { kind: 'unavailable' };
	}
}

async function dispatch(entrypoint: CompileEntrypoint | undefined, jobId: string): Promise<'accepted' | 'unavailable' | 'unknown'> {
	if (!entrypoint) return 'unavailable';
	try {
		const result = await entrypoint.start({ jobId });
		const response = CompileWorkflowStartReceiptSchema.safeParse(result);
		return response.success && response.data.jobId === jobId && response.data.instanceId === jobId ? 'accepted' : 'unknown';
	} catch { return 'unknown'; }
}

function statusFor(message: unknown): number {
	const value = String(message).toLowerCase();
	if (value.includes('authority') || value.includes('not found')) return 403;
	if (value.includes('stale') || value.includes('current') || value.includes('conflict')) return 409;
	if (value.includes('invalid') || value.includes('required') || value.includes('empty')) return 422;
	return 503;
}

/** The console supplies only a source snapshot ID and idempotency key. Profile,
 * requester attribution, authority, and service identity remain database-owned. */
export async function handleCompileJobs(request: Request, clientId: string, supabase: SupabaseClient | undefined, entrypoint?: CompileEntrypoint): Promise<Response> {
	if (!clientId || clientId.includes('/')) return refusal(400, 'invalid_store');
	if (!supabase) return refusal(401, 'sign_in_required');
	if (request.method !== 'POST' && request.method !== 'GET') return refusal(405, 'method_not_allowed');
	try {
		if (request.method === 'POST') {
			if (request.headers.get('origin') !== new URL(request.url).origin) return refusal(403, 'invalid_origin');
			if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refusal(415, 'json_required');
			let body: unknown; try { body = await json(request); } catch (error) { return refusal(error instanceof Error && error.message === 'large' ? 413 : 400, 'invalid_request'); }
			const command = requestCommand(body); if (!command) return refusal(400, 'invalid_request');
			const result = await supabase.rpc('request_compile_job', { p_client_id: clientId, p_request_id: command.requestId, p_input_id: command.inputId });
			if (result.error) return refusal(statusFor(result.error.message), 'compile_job_refused');
			if (!Array.isArray(result.data) || result.data.length !== 1) return refusal(503, 'result_unknown_retry_same_request');
			const job = parseCompileJobReceipt(result.data[0], clientId, { requestId: command.requestId, inputId: command.inputId });
			return Response.json({ ok: true, kind: 'compile_job', job, dispatch: await dispatch(entrypoint, job.job_id) }, { headers });
		}
		const url = new URL(request.url); const jobId = url.searchParams.get('jobId');
		if ([...url.searchParams.keys()].length !== 1 || !jobId || !uuid.test(jobId)) return refusal(400, 'invalid_request');
        const result = await supabase.rpc('read_compile_job', { p_client_id: clientId, p_job_id: jobId });
        if (result.error) return refusal(statusFor(result.error.message), 'compile_job_read_refused');
        if (!Array.isArray(result.data) || result.data.length !== 1) return refusal(503, 'result_unknown_retry_same_request');
        const job = parseCompileJobReceipt(result.data[0], clientId, { jobId });
        return Response.json({ ok: true, kind: 'compile_job', job, ...(job.status === 'compiled' ? { reviewUrl: `/stores/${encodeURIComponent(clientId)}/drafts/${encodeURIComponent(job.job_id)}` } : {}) }, { headers });
	} catch { return refusal(503, 'result_unknown_retry_same_request'); }
}
