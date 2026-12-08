import type { SupabaseClient } from '@supabase/supabase-js';
import { RenderedValidationReadSchema, parseRenderedValidationJob, renderedEvidenceExpectation } from 'aisles-core/rendered-validation-job';
import { verifyRenderedDraftEvidence } from 'aisles-core/rendered-evidence';

import { readCompileJobForDraft } from './compile-jobs';

const headers = { 'Cache-Control': 'no-store' };

type VerifiedArtifact = Extract<import('aisles-core/rendered-evidence').RenderedEvidenceResult, { ok: true }>['artifact'];

export type RenderedEvidenceLoad =
	| { kind: 'ready'; artifact: VerifiedArtifact }
	| { kind: 'denied' | 'missing' | 'unavailable' | 'not_ready' | 'invalid' | 'invalid_request'; state?: 'pending' | 'held' | 'failed' | 'unknown' };

function sameRecord(left: unknown, right: unknown): boolean {
	return JSON.stringify(left) === JSON.stringify(right);
}

function classify(error: { message?: string } | null): 'denied' | 'missing' | 'unavailable' {
	const message = error?.message?.toLowerCase() ?? '';
	if (message.includes('not found')) return 'missing';
	if (message.includes('authority') || message.includes('permission') || message.includes('session')) return 'denied';
	return 'unavailable';
}

async function readProtectedJob(
	supabase: SupabaseClient | undefined,
	identity: { clientId: string; jobId: string },
	signal?: AbortSignal,
): Promise<{ kind: 'ready'; raw: unknown; job: NonNullable<ReturnType<typeof parseRenderedValidationJob>> } | { kind: 'denied' | 'missing' | 'unavailable' | 'invalid' }> {
	if (!supabase) return { kind: 'denied' };
	if (signal?.aborted) return { kind: 'unavailable' };
	try {
		const query = supabase.rpc('read_rendered_validation_job', { p_client_id: identity.clientId, p_job_id: identity.jobId });
		const result = await (signal ? query.abortSignal(signal) : query);
		if (signal?.aborted) return { kind: 'unavailable' };
		if (result.error) return { kind: classify(result.error) };
		if (!Array.isArray(result.data) || result.data.length !== 1) return { kind: 'unavailable' };
		const raw = result.data[0];
		const job = parseRenderedValidationJob(raw, identity);
		return job ? { kind: 'ready', raw, job } : { kind: 'invalid' };
	} catch {
		return { kind: 'unavailable' };
	}
}

/**
 * Checks an immutable renderer result at read time. This neither executes the
 * renderer nor records approval, publication, or any durable review state.
 * Protected RPCs update the existing authority-serialization revision counter;
 * this is not a zero-write database operation. Aborting fetch is best effort
 * and does not promise rollback of a database transaction already underway.
 */
export async function loadRenderedEvidence(
	locals: App.Locals,
	env: Pick<Env, 'EDGE_R2'> | undefined,
	clientId: string,
	jobId: string,
	signal?: AbortSignal,
): Promise<RenderedEvidenceLoad> {
	const parsedIdentity = RenderedValidationReadSchema.safeParse({ clientId, jobId });
	if (!parsedIdentity.success) return { kind: 'invalid_request' };
	if (signal?.aborted) return { kind: 'unavailable' };
	const identity = parsedIdentity.data;
	const first = await readProtectedJob(locals.supabase, identity, signal);
	if (signal?.aborted) return { kind: 'unavailable' };
	if (first.kind !== 'ready') return first;
	if (first.job.status !== 'passed') return { kind: 'not_ready', state: first.job.status };
	if (!env?.EDGE_R2) return { kind: 'unavailable' };

	const compile = await readCompileJobForDraft(locals.supabase, identity.clientId, first.job.compile_job_id, signal);
	if (signal?.aborted) return { kind: 'unavailable' };
	if (compile.kind !== 'ready') return { kind: compile.kind };
	if (compile.job.status !== 'compiled' || compile.job.client_id !== identity.clientId
		|| compile.job.job_id !== first.job.compile_job_id || compile.job.table_version !== first.job.table_version
		|| compile.job.source_digest !== first.job.source_digest || compile.contentHash !== first.job.content_hash) return { kind: 'invalid' };

	const expectation = renderedEvidenceExpectation(first.job);
	if (!expectation) return { kind: 'invalid' };
	let verified;
	try { verified = await verifyRenderedDraftEvidence(env.EDGE_R2, expectation, { signal }); }
	catch { return { kind: 'unavailable' }; }
	if (signal?.aborted) return { kind: 'unavailable' };
	if (!verified.ok) return { kind: verified.reason === 'unavailable' ? 'unavailable' : verified.reason === 'missing' ? 'missing' : 'invalid' };

	const second = await readProtectedJob(locals.supabase, identity, signal);
	if (signal?.aborted) return { kind: 'unavailable' };
	if (second.kind !== 'ready') return second;
	if (!sameRecord(first.raw, second.raw)) return { kind: 'invalid' };
	return { kind: 'ready', artifact: verified.artifact };
}

const refusal = (status: number, reason: string) => Response.json({ ok: false, reason }, { status, headers });

export async function handleRenderedEvidence(
	request: Request,
	locals: App.Locals,
	env: Pick<Env, 'EDGE_R2'> | undefined,
	clientId: string,
	jobId: string,
): Promise<Response> {
	if (request.method !== 'GET') return Response.json({ ok: false, reason: 'method_not_allowed' }, { status: 405, headers: { ...headers, Allow: 'GET' } });
	const url = new URL(request.url);
	if ([...url.searchParams].length !== 0 || request.body || Number(request.headers.get('content-length') ?? '0') > 0) return refusal(400, 'invalid_request');
	const result = await loadRenderedEvidence(locals, env, clientId, jobId, request.signal);
	if (result.kind === 'invalid_request') return refusal(400, 'invalid_request');
	if (result.kind === 'ready') return Response.json({ ok: true, kind: 'rendered_validation', artifact: result.artifact }, { headers });
	if (result.kind === 'denied') return refusal(403, 'access_denied');
	if (result.kind === 'missing') return refusal(404, 'not_found');
	if (result.kind === 'not_ready') return Response.json({ ok: false, reason: 'not_ready', state: result.state }, { status: 409, headers });
	if (result.kind === 'unavailable') return refusal(503, 'unavailable');
	return refusal(503, 'invalid_result');
}
