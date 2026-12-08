import type { SupabaseClient } from '@supabase/supabase-js';
import { CopyVariantSchema } from 'aisles-core/drafts';

const MAX_BODY_BYTES = 16_384;
const headers = { 'Cache-Control': 'no-store' };
const refusal = (status: number, reason: string) => Response.json({ ok: false, reason }, { status, headers });

type SubmitCommand = { action: 'submit'; requestId: string; expectedVersion: 0; variant: ReturnType<typeof CopyVariantSchema.parse> };
type DecisionCommand = { action: 'approve' | 'reject'; requestId: string; submissionId: string; expectedVersion: number; reviewBy?: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function submitCommand(value: unknown): SubmitCommand | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	if (Object.keys(record).length !== 4 || record.action !== 'submit' || typeof record.requestId !== 'string' || record.requestId.length === 0 || record.requestId.length > 128 || record.expectedVersion !== 0) return null;
	const variant = CopyVariantSchema.safeParse(record.variant);
	return variant.success ? { action: 'submit', requestId: record.requestId, expectedVersion: 0, variant: variant.data } : null;
}
function decisionCommand(value: unknown): DecisionCommand | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	if (Object.keys(record).some((key) => !['action', 'requestId', 'submissionId', 'expectedVersion', 'reviewBy'].includes(key)) || (record.action !== 'approve' && record.action !== 'reject') || typeof record.requestId !== 'string' || record.requestId.length === 0 || record.requestId.length > 128 || typeof record.submissionId !== 'string' || !uuid.test(record.submissionId) || !Number.isSafeInteger(record.expectedVersion) || (record.expectedVersion as number) < 1 || (record.reviewBy !== undefined && typeof record.reviewBy !== 'string')) return null;
	if ((record.action === 'approve') !== (typeof record.reviewBy === 'string')) return null;
	return { action: record.action, requestId: record.requestId, submissionId: record.submissionId, expectedVersion: record.expectedVersion as number, ...(typeof record.reviewBy === 'string' ? { reviewBy: record.reviewBy } : {}) };
}

async function boundedJson(request: Request): Promise<unknown> {
	if (!request.body) throw new Error('invalid_request');
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			length += chunk.value.byteLength;
			if (length > MAX_BODY_BYTES) { await reader.cancel(); throw new Error('request_too_large'); }
			chunks.push(chunk.value);
		}
	} finally { reader.releaseLock(); }
	const bytes = new Uint8Array(length);
	let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

function statusFor(error: unknown): number {
	const message = String(error ?? '').toLowerCase();
	if (message.includes('authority') || message.includes('not found')) return 403;
	if (message.includes('stale') || message.includes('replay conflict')) return 409;
	if (message.includes('invalid') || message.includes('current copy context') || message.includes('policy') || message.includes('review-by') || message.includes('validation required')) return 422;
	return 503;
}

/** Store routing and request identity are server-derived. RPCs independently recheck both. */
export async function handleCopyApproval(request: Request, clientId: string, supabase: SupabaseClient | undefined): Promise<Response> {
	if (!clientId || clientId.includes('/')) return refusal(400, 'invalid_store');
	if (request.method !== 'GET' && request.method !== 'POST') return refusal(405, 'method_not_allowed');
	if (!supabase) return refusal(401, 'sign_in_required');
	if (request.method === 'POST') {
		if (request.headers.get('origin') !== new URL(request.url).origin) return refusal(403, 'invalid_origin');
		if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refusal(415, 'json_required');
	}
	try {
		if (request.method === 'GET') {
			const result = await supabase.rpc('read_effective_copy_approvals', { p_client_id: clientId });
			if (result.error) return refusal(statusFor(result.error.message), 'copy_read_refused');
			return Response.json({ ok: true, submissions: result.data }, { headers });
		}
		let body: unknown;
		try { body = await boundedJson(request); } catch (cause) { return refusal(cause instanceof Error && cause.message === 'request_too_large' ? 413 : 400, 'invalid_request'); }
		const submit = submitCommand(body);
		const decision = submit ? null : decisionCommand(body);
		if (!submit && !decision) return refusal(400, 'invalid_request');
		const result = submit
			? await supabase.rpc('submit_copy_for_approval', { p_client_id: clientId, p_request_id: submit.requestId, p_expected_version: 0, p_variant: submit.variant })
			: await supabase.rpc('decide_copy_approval', { p_client_id: clientId, p_submission_id: decision!.submissionId, p_request_id: decision!.requestId, p_expected_version: decision!.expectedVersion, p_action: decision!.action, p_review_by: decision!.reviewBy ?? null });
		if (result.error) return refusal(statusFor(result.error.message), 'copy_write_refused');
		if (!Array.isArray(result.data) || result.data.length !== 1 || !CopyVariantSchema.safeParse(result.data[0]?.variant).success) return refusal(503, 'result_unknown_retry_same_request');
		return Response.json({ ok: true, receipt: result.data[0] }, { headers });
	} catch {
		return refusal(503, 'result_unknown_retry_same_request');
	}
}
