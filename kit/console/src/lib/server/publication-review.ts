import { PublicationClientIdSchema, PublicationReviewRequestSchema, PublicationReviewSchema, reviewQualifiesRender } from 'aisles-core';
import { exactRenderedEvidenceExpectation, parseRenderedValidationJob } from 'aisles-core/rendered-validation-job';
import { verifyExactRenderedDraftEvidence, type RenderedEvidenceBucket } from 'aisles-core/rendered-evidence';
import { resolveOperatorAuthority } from './operator-authority';
import { publicationStore, type PublicationStore } from './publication-store';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline';

export type PublicationEnvironment = { EDGE_R2?: RenderedEvidenceBucket; PUBLICATION_HYPERDRIVE?: { connectionString: string } };
const headers = { 'Cache-Control': 'no-store' };
const refusal = (status: number, reason: string) => Response.json({ ok: false, reason }, { status, headers });

async function body(request: Request): Promise<unknown> {
	if (!request.body) throw new Error('invalid_request');
	const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
	let expired = false;
	const timer = setTimeout(() => { expired = true; void reader.cancel().catch(() => {}); }, 5_000);
	try {
		while (true) {
			const read = await reader.read(); if (read.done) break;
			size += read.value.byteLength;
			if (size > 16_384) { await reader.cancel(); throw new Error('request_too_large'); }
			chunks.push(read.value);
		}
	} finally { clearTimeout(timer); reader.releaseLock(); }
	if (expired) throw new Error('request_timeout');
	const bytes = new Uint8Array(size); let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

/** Save an explicit whole-bundle human attestation after independently verifying its bytes. */
export async function handlePublicationReview(
	request: Request, locals: App.Locals, env: PublicationEnvironment | undefined, clientId: string,
	createStore: (connection: string) => PublicationStore = publicationStore
): Promise<Response> {
	if (!PublicationClientIdSchema.safeParse(clientId).success) return refusal(400, 'invalid_store');
	if (request.method !== 'POST') return refusal(405, 'method_not_allowed');
	if (request.headers.get('origin') !== new URL(request.url).origin) return refusal(403, 'invalid_origin');
	if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refusal(415, 'json_required');
	if (new URL(request.url).search) return refusal(400, 'invalid_request');
	if (!locals.supabase) return refusal(401, 'sign_in_required');
	if (!env?.EDGE_R2 || !env.PUBLICATION_HYPERDRIVE?.connectionString) return refusal(503, 'review_service_unavailable');
	let store: PublicationStore | undefined;
	let admissionStarted = false;
	try {
		const input = await readWithinDeadline(() => body(request), { signal: request.signal });
		if (input === READ_DEADLINE_EXPIRED) return refusal(400, 'invalid_request');
		const parsed = PublicationReviewRequestSchema.safeParse(input);
		if (!parsed.success || parsed.data.render.source.clientId !== clientId) return refusal(400, 'invalid_request');
		const intent = parsed.data;
		const authority = await resolveOperatorAuthority(locals.supabase, clientId, { signal: request.signal });
		if (!authority.ok || authority.authority.role === 'merchant') return refusal(403, 'review_not_allowed');
		const actor = authority.authority;
		store = createStore(env.PUBLICATION_HYPERDRIVE.connectionString);
		const raw = await store.readRender(actor, intent.render.renderRequestId);
		const job = parseRenderedValidationJob(raw, { clientId, jobId: intent.render.renderRequestId });
		const expected = job && exactRenderedEvidenceExpectation(job);
		if (!expected || JSON.stringify(expected.render) !== JSON.stringify(intent.render)) return refusal(409, 'render_identity_changed');
		const verified = await verifyExactRenderedDraftEvidence(env.EDGE_R2, expected, { signal: request.signal });
		if (!verified.ok) return refusal(503, verified.reason === 'unavailable' ? 'review_evidence_unavailable' : 'review_evidence_invalid');
		// The SQL commit repeats current session/membership checks under its authority lock.
		const current = await resolveOperatorAuthority(locals.supabase, clientId, { signal: request.signal });
		if (!current.ok || current.authority.role === 'merchant' || current.authority.userId !== actor.userId
			|| current.authority.sessionId !== actor.sessionId || request.signal.aborted) return refusal(403, 'review_not_allowed');
		admissionStarted = true;
		const saved = PublicationReviewSchema.safeParse(await store.recordReview(current.authority, intent));
		if (!saved.success || saved.data.requestId !== intent.requestId || saved.data.reviewerUserId !== actor.userId
			|| !reviewQualifiesRender(saved.data, intent.render)) return refusal(503, 'result_unknown_retry_same_request');
		return Response.json({ ok: true, review: saved.data, coverage: verified.artifact.coverage }, { headers });
	} catch {
		return refusal(503, admissionStarted ? 'result_unknown_retry_same_request' : 'review_service_unavailable');
	} finally { if (store) await store.close().catch(() => {}); }
}
