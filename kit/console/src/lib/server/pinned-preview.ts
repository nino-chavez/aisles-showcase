import { ExactRenderedEvidenceManifestSchema, exactRenderedPagePath } from 'aisles-core';
import { RenderedValidationReadSchema, exactRenderedEvidenceExpectation, parseRenderedValidationJob } from 'aisles-core/rendered-validation-job';
import { verifyExactRenderedDraftEvidence, type RenderedEvidenceBucket, type ExactRenderedEvidenceResult } from 'aisles-core/rendered-evidence';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline';

type Artifact = Extract<ExactRenderedEvidenceResult, { ok: true }>['artifact'];
export type PinnedPreview = { kind: 'ready'; artifact: Artifact; requestSequence: string; selectedRenderRequestId: string | null }
	| { kind: 'unavailable' | 'denied' | 'not-ready' | 'invalid' };

async function protectedRecord(locals: App.Locals, clientId: string, jobId: string, signal?: AbortSignal) {
	if (!locals.supabase || !RenderedValidationReadSchema.safeParse({ clientId, jobId }).success) return null;
	const response = await readWithinDeadline(() => locals.supabase.rpc('read_render_preview_history', {
		p_client_id: clientId, p_render_request_id: jobId
	}), { signal });
	if (response === READ_DEADLINE_EXPIRED || response.error || !Array.isArray(response.data) || response.data.length !== 1) return null;
	const row = response.data[0] as Record<string, unknown>;
	const saved = Object.fromEntries(['job_id', 'compile_job_id', 'client_id', 'request_id', 'table_version', 'source_digest', 'content_hash', 'artifact_key', 'status', 'requested_at', 'result', 'raw_source_sha256']
		.filter(key => row[key] !== undefined && !(key === 'raw_source_sha256' && row[key] === null)).map(key => [key, row[key]]));
	const job = parseRenderedValidationJob(saved, { clientId, jobId });
	if (!job) return null;
	const sequence = String(row.request_sequence ?? '');
	if (!/^[1-9][0-9]*$/.test(sequence) || !Number.isSafeInteger(Number(sequence))) return null;
	const selected = row.selected_render_request_id;
	if (selected !== null && !RenderedValidationReadSchema.safeParse({ clientId, jobId: selected }).success) return null;
	return { job, sequence, selected: selected as string | null, availability: row.availability };
}

/** A historical request is resolved once; current selection changes never replace it. */
export async function loadPinnedPreview(locals: App.Locals, bucket: RenderedEvidenceBucket | undefined, clientId: string, jobId: string, signal?: AbortSignal): Promise<PinnedPreview> {
	try {
		const first = await protectedRecord(locals, clientId, jobId, signal);
		if (!first) return { kind: 'denied' };
		if (first.job.status !== 'passed') return { kind: 'not-ready' };
		if (first.availability !== 'selected-history' && first.availability !== 'selected') return { kind: 'unavailable' };
		const expected = exactRenderedEvidenceExpectation(first.job);
		if (!expected || !bucket) return { kind: 'unavailable' };
		const verified = await verifyExactRenderedDraftEvidence(bucket, expected, { signal });
		if (!verified.ok) return { kind: verified.reason === 'unavailable' ? 'unavailable' : 'invalid' };
		const second = await protectedRecord(locals, clientId, jobId, signal);
		if (!second) return { kind: 'denied' };
		if (JSON.stringify(first.job) !== JSON.stringify(second.job)) return { kind: 'invalid' };
		return { kind: 'ready', artifact: verified.artifact, requestSequence: first.sequence, selectedRenderRequestId: second.selected };
	} catch { return { kind: 'unavailable' }; }
}

export async function boundedPreviewInput(bucket: RenderedEvidenceBucket, key: string, signal?: AbortSignal): Promise<Uint8Array | null> {
	const object = await readWithinDeadline(() => bucket.get(key), { signal });
	if (object === READ_DEADLINE_EXPIRED || !object || object.size > 2_000_000 || object.size < 0) return null;
	const reader = object.body.getReader(); const chunks: Uint8Array[] = []; let count = 0; let length = 0;
	const cancel = () => { void reader.cancel().catch(() => {}); };
	const timer = setTimeout(cancel, 5_000); signal?.addEventListener('abort', cancel, { once: true });
	try {
		while (true) {
			const next = await reader.read(); if (next.done) break;
			length += next.value.byteLength; count++;
			if (signal?.aborted || length > 2_000_000 || count > 65_536) return null;
			chunks.push(next.value);
		}
		if (length !== object.size || signal?.aborted) return null;
		const bytes = new Uint8Array(length); let offset = 0;
		for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
		return bytes;
	} finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
const sha = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer))].map(b => b.toString(16).padStart(2, '0')).join('');

/** Recheck the returned buffer too: a storage replacement after graph verification must fail. */
export async function loadPinnedArtifact(locals: App.Locals, bucket: RenderedEvidenceBucket | undefined, clientId: string, jobId: string,
	part: { kind: 'page'; path: string } | { kind: 'report' } | { kind: 'source' } | { kind: 'index' }, signal?: AbortSignal): Promise<Uint8Array | null> {
	const preview = await loadPinnedPreview(locals, bucket, clientId, jobId, signal);
	if (preview.kind !== 'ready' || !bucket) return null;
	try {
		const { render, coverage } = preview.artifact; const prefix = `clients/${clientId}/rendered-validation/${jobId}/`;
		const evidenceBytes = await boundedPreviewInput(bucket, prefix + 'evidence.json', signal);
		if (!evidenceBytes || await sha(evidenceBytes) !== render.evidenceDigest) return null;
		const evidence = ExactRenderedEvidenceManifestSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(evidenceBytes)));
		let key: string; let digest: string;
		if (part.kind === 'source') { key = render.source.artifactKey; digest = render.source.rawSourceSha256; }
		else if (part.kind === 'report') { key = prefix + evidence.report.path; digest = evidence.report.sha256; }
		else if (part.kind === 'index') { key = prefix + evidence.index.path; digest = evidence.index.sha256; }
		else {
			if (!coverage.some(tuple => exactRenderedPagePath(tuple) === part.path)) return null;
			const page = evidence.previewPages.find(page => page.path === part.path); if (!page) return null;
			key = prefix + page.path; digest = page.sha256;
		}
		const bytes = await boundedPreviewInput(bucket, key, signal);
		if (!bytes || await sha(bytes) !== digest) return null;
		const current = await protectedRecord(locals, clientId, jobId, signal);
		const expected = current && exactRenderedEvidenceExpectation(current.job);
		return expected && JSON.stringify(expected.render) === JSON.stringify(render) ? bytes : null;
	} catch { return null; }
}

export async function currentPreviewRequest(locals: App.Locals, clientId: string, tableVersion: string): Promise<{ kind: 'selected'; jobId: string } | { kind: 'unavailable' | 'cutover-required' }> {
	try {
		const value = await readWithinDeadline(() => locals.supabase.rpc('read_current_render_preview', { p_client_id: clientId, p_table_version: tableVersion }));
		if (value === READ_DEADLINE_EXPIRED || value.error || !Array.isArray(value.data) || value.data.length !== 1) return { kind: 'unavailable' };
		const row = value.data[0];
		if (row.availability === 'cutover-required') return { kind: 'cutover-required' };
		if (row.availability !== 'selected' || row.client_id !== clientId || row.table_version !== tableVersion
			|| !RenderedValidationReadSchema.safeParse({ clientId, jobId: row.job_id }).success) return { kind: 'unavailable' };
		return { kind: 'selected', jobId: row.job_id };
	} catch { return { kind: 'unavailable' }; }
}
