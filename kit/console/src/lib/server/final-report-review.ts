import type { SupabaseClient } from '@supabase/supabase-js';
import {readWithinDeadline, READ_DEADLINE_EXPIRED} from './read-deadline';

const MAX_BODY_BYTES = 2_048;
const headers = { 'Cache-Control': 'no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest = /^[0-9a-f]{64}$/;
const refusal = (status: number, reason: string) => Response.json({ ok: false, reason }, { status, headers });

type ReviewCommand = { requestId: string; expectedReportDigest: string; attestation: 'reviewed-entire-final-report' };
type ReviewReceipt = {
	review_id: string; client_id: string; report_id: string; run_id: string; report_digest: string; report_serialization: string;
	principal_user_id: string; principal_session_id: string; request_id: string; attestation: string; reviewed_at: string;
};

function command(value: unknown): ReviewCommand | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	if (Object.keys(record).length !== 3 || typeof record.requestId !== 'string' || record.requestId.length === 0 || record.requestId.length > 128 || record.requestId.trim() !== record.requestId || typeof record.expectedReportDigest !== 'string' || !digest.test(record.expectedReportDigest) || record.attestation !== 'reviewed-entire-final-report') return null;
	return { requestId: record.requestId, expectedReportDigest: record.expectedReportDigest, attestation: record.attestation };
}

async function boundedJson(request: Request, signal: AbortSignal): Promise<unknown> {
	if (!request.body) throw new Error('invalid_request');
	const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
	let cancellation:Promise<unknown>|undefined; const cancel=()=>{cancellation??=reader.cancel().catch(()=>{});}; signal.addEventListener('abort',cancel,{once:true});
	try { while (true) { if(signal.aborted)throw new Error('deadline'); const chunk = await reader.read(); if(signal.aborted)throw new Error('deadline'); if (chunk.done) break; if(!chunk.value.length||chunks.length>=256)throw new Error('request_too_large'); length += chunk.value.byteLength; if (length > MAX_BODY_BYTES) { await reader.cancel(); throw new Error('request_too_large'); } chunks.push(chunk.value); } }
	finally { signal.removeEventListener('abort',cancel);cancel();await cancellation;reader.releaseLock(); }
	const bytes = new Uint8Array(length); let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

async function sha256(value: string): Promise<string> {
	const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

function matchesReceipt(value: unknown, clientId: string, reportId: string, request: ReviewCommand): value is ReviewReceipt {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const row = value as Record<string, unknown>;
	return [row.review_id,row.client_id,row.report_id,row.run_id,row.report_digest,row.report_serialization,row.principal_user_id,row.principal_session_id,row.request_id,row.attestation,row.reviewed_at].every(value => typeof value === 'string')
		&& uuid.test(row.review_id as string) && row.client_id === clientId && row.report_id === reportId && row.request_id === request.requestId
		&& row.report_digest === request.expectedReportDigest && row.attestation === request.attestation;
}

async function verifiedReceipt(value: unknown, clientId: string, reportId: string, request: ReviewCommand): Promise<ReviewReceipt | null> {
	if (!matchesReceipt(value, clientId, reportId, request)) return null;
	try {
		if (value.report_serialization.length > 2_000_000 || !uuid.test(value.principal_user_id) || !uuid.test(value.principal_session_id) || !Number.isFinite(Date.parse(value.reviewed_at))) return null;
		const saved = JSON.parse(value.report_serialization) as Record<string, unknown>;
		if (saved.id !== reportId || saved.client_id !== clientId || saved.run_id !== value.run_id || saved.kind !== 'read' || !['read', 'blocked_srm', 'blocked_unjoined'].includes(String(saved.status))) return null;
		return await sha256(value.report_serialization) === value.report_digest ? value : null;
	} catch { return null; }
}

async function verifiedReportView(row: Record<string, unknown>, clientId: string, reportId: string, userId: string): Promise<boolean> {
	if (!row || row.client_id !== clientId || row.report_id !== reportId || typeof row.run_id !== 'string' || !row.run_id
		|| typeof row.report_digest !== 'string' || !digest.test(row.report_digest) || typeof row.report_serialization !== 'string'
		|| row.report_serialization.length > 2_000_000 || !Array.isArray(row.reviews) || row.reviews.length > 32) return false;
	try {
		const saved = JSON.parse(row.report_serialization);
		if (saved.id !== reportId || saved.client_id !== clientId || saved.run_id !== row.run_id || saved.kind !== 'read'
			|| !['read', 'blocked_srm', 'blocked_unjoined'].includes(saved.status) || await sha256(row.report_serialization) !== row.report_digest) return false;
		return row.reviews.every(review => review && typeof review === 'object' && !Array.isArray(review)
			&& typeof review.reviewId === 'string' && uuid.test(review.reviewId) && review.reportId === reportId && review.runId === row.run_id
			&& review.digest === row.report_digest && review.principalUserId === userId && typeof review.principalSessionId === 'string' && uuid.test(review.principalSessionId)
			&& typeof review.requestId === 'string' && review.requestId.length > 0 && review.requestId.length <= 128
			&& review.attestation === 'reviewed-entire-final-report' && typeof review.reviewedAt === 'string' && Number.isFinite(Date.parse(review.reviewedAt)));
	} catch { return false; }
}

function statusFor(message: string): number {
	const value = message.toLowerCase();
	if (value.includes('authority') || value.includes('not found')) return 403;
	if (value.includes('stale') || value.includes('replay conflict')) return 409;
	if (value.includes('invalid')) return 422;
	return 503;
}

/** Records a principal's attestation; it does not close or mutate a program run. */
async function performFinalReportReview(request: Request, clientId: string, reportId: string, supabase: SupabaseClient | undefined, signal: AbortSignal): Promise<Response> {
	if (!clientId || clientId.includes('/') || !uuid.test(reportId)) return refusal(400, 'invalid_report');
	if (request.method !== 'GET' && request.method !== 'POST') return refusal(405, 'method_not_allowed');
	if (!supabase) return refusal(401, 'sign_in_required');
	if (request.method === 'POST') {
		if (request.headers.get('origin') !== new URL(request.url).origin) return refusal(403, 'invalid_origin');
		if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refusal(415, 'json_required');
	}
	try {
		const claims = await supabase.auth.getClaims();
		const userId = claims.error ? null : claims.data?.claims.sub;
		const sessionId = claims.error ? null : claims.data?.claims.session_id;
		if (typeof userId !== 'string' || !uuid.test(userId) || typeof sessionId !== 'string' || !uuid.test(sessionId)) return refusal(401, 'sign_in_required');
		if (request.method === 'GET') {
			const query=supabase.rpc('read_my_final_report_reviews', { p_client_id: clientId, p_report_id: reportId }); const result=await(typeof query.abortSignal==='function'?query.abortSignal(signal):query);
			if (result.error || !Array.isArray(result.data) || result.data.length !== 1) return refusal(statusFor(result.error?.message ?? 'invalid response'), 'review_read_refused');
			const report = result.data[0] as Record<string, unknown>;
			if (!await verifiedReportView(report, clientId, reportId, userId)) return refusal(503, 'review_read_unavailable');
			return Response.json({ ok: true, report }, { headers });
		}
		let body: unknown;
		try { body = await boundedJson(request,signal); } catch (cause) { return signal.aborted?refusal(503,'result_unknown_retry_same_request'):refusal(cause instanceof Error && cause.message === 'request_too_large' ? 413 : 400, 'invalid_request'); }
		const review = command(body); if (!review) return refusal(400, 'invalid_request');
		if(signal.aborted)return refusal(503,'result_unknown_retry_same_request');
		const query=supabase.rpc('review_final_report', { p_client_id: clientId, p_report_id: reportId, p_request_id: review.requestId, p_expected_report_digest: review.expectedReportDigest, p_attestation: review.attestation }); const result=await(typeof query.abortSignal==='function'?query.abortSignal(signal):query);
		if (result.error) return refusal(statusFor(result.error.message), 'review_write_refused');
		if (!Array.isArray(result.data) || result.data.length !== 1) return refusal(503, 'result_unknown_retry_same_request');
		const receipt = await verifiedReceipt(result.data[0], clientId, reportId, review);
		return receipt && receipt.principal_user_id === userId ? Response.json({ ok: true, receipt }, { headers }) : refusal(503, 'result_unknown_retry_same_request');
	} catch { return refusal(503, 'result_unknown_retry_same_request'); }
}

/** Finite user-visible wait; unresolved work keeps its admission until it settles. */
export async function handleFinalReportReview(request:Request,clientId:string,reportId:string,supabase:SupabaseClient|undefined):Promise<Response>{
 const controller=new AbortController(),signal=AbortSignal.any([controller.signal,request.signal]);const timer=setTimeout(()=>controller.abort(),5000);
 try{const result=await readWithinDeadline(()=>performFinalReportReview(request,clientId,reportId,supabase,signal),{signal,timeoutMs:5000});return result===READ_DEADLINE_EXPIRED?refusal(503,'result_unknown_retry_same_request'):result;}
 finally{clearTimeout(timer);controller.abort();}
}
