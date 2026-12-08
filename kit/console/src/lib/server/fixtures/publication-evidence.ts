import { vi } from 'vitest';
import { LayoutTableSchema, enumerateExactRenderedCoverage, exactRenderedPagePath } from 'aisles-core';
import { handlePublicationReview } from '../publication-review';
import tableJson from './publication-table.json';

export const clientId = 'synthetic-client';
export const userId = '10000000-0000-4000-8000-000000000001';
export const sessionId = '10000000-0000-4000-8000-000000000002';
const jobId = '10000000-0000-4000-8000-000000000003';
export const encoder = new TextEncoder();
const sha = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer))].map(b => b.toString(16).padStart(2, '0')).join('');

export async function fixture() {
	const table = LayoutTableSchema.parse(tableJson);
	const objects = new Map<string, Uint8Array>();
	const put = async (path: string, value: unknown) => { const bytes = encoder.encode(JSON.stringify(value)); objects.set(path, bytes); return sha(bytes); };
	const artifactKey = `clients/${clientId}/drafts/${table.tableVersion}.json`;
	const source = { clientId, compileJobId: '10000000-0000-4000-8000-000000000004', tableVersion: table.tableVersion,
		contentHash: table.contentHash, sourceDigest: table.builtFrom.approvedCopySet, artifactKey, rawSourceSha256: await put(artifactKey, table) };
	const base = `clients/${clientId}/rendered-validation/${jobId}/`;
	const coverage = enumerateExactRenderedCoverage(table);
	const checkedAt = '2026-10-06T14:00:00.000Z';
	const zones = Object.fromEntries(Object.entries(table.rows.home!.focused!.zones).map(([id, zone]) => [id, { shown: zone.show,
		copy: Object.fromEntries(Object.entries(zone.copy ?? {}).map(([slot, copy]) => [slot, copy.show])), isDefault: false }]));
	const previewPages = await Promise.all(coverage.map(async tuple => {
		const path = exactRenderedPagePath(tuple); const bytes = encoder.encode('<!doctype html><p>Mock — synthetic data</p>'); objects.set(base + path, bytes);
		return { tuple, path, sha256: await sha(bytes) };
	}));
	const limitations = ['Mock — synthetic data; this test does not prove human inspection.'];
	const report = { schemaVersion: 1, source, checkedAt, passed: true, renderedLayouts: coverage.length,
		layouts: coverage.map(tuple => ({ tuple, zones, fallbacks: [], axeViolations: [] })), unrenderable: [], limitations };
	const index = { schemaVersion: 1, source, renderedAt: checkedAt,
		pages: coverage.map(tuple => ({ tuple, path: exactRenderedPagePath(tuple), zones: Object.fromEntries(Object.entries(zones).map(([id, zone]) => [id, { ...zone, anchor: id }])) })) };
	const evidenceDigest = await put(base + 'evidence.json', { schemaVersion: 2, complete: true, kind: 'exact-compiled-draft-render-validation', checkedAt, source,
		report: { path: 'rendered.json', sha256: await put(base + 'rendered.json', report) },
		index: { path: 'previews/index.json', sha256: await put(base + 'previews/index.json', index) }, previewPages, limitations });
	const render = { source, renderRequestId: jobId, evidenceDigest };
	const intent = { requestId: 'synthetic-review-1', render, attestation: { scope: 'entire-exact-render-bundle', accepted: true } };
	const job = { job_id: jobId, compile_job_id: source.compileJobId, client_id: clientId, request_id: 'render-1', table_version: source.tableVersion,
		source_digest: source.sourceDigest, content_hash: source.contentHash, artifact_key: artifactKey, raw_source_sha256: source.rawSourceSha256,
		status: 'passed', requested_at: '2026-10-06T13:00:00.000Z', result: { serviceOutcome: 'succeeded', validationStatus: 'passed',
			resultDigest: evidenceDigest, resultReference: base + 'evidence.json', rendererVersion: 'test', capabilityReference: 'test', completedAt: checkedAt, evidenceClass: 'service-attested' } };
	const events: string[] = [];
	let role = 'operator'; let authorityReads = 0;
	const locals = { supabase: { auth: { getClaims: async () => ({ data: { claims: { sub: userId, session_id: sessionId } }, error: null }) },
		rpc: vi.fn(async () => { events.push('authority'); authorityReads++; return { data: [{ client_id: clientId, user_id: userId, session_id: sessionId, role }], error: null }; }) } };
	const review = { reviewId: '10000000-0000-4000-8000-000000000005', ...intent, reviewerUserId: userId, reviewerSessionId: sessionId, reviewedAt: checkedAt };
	const store = { readRender: vi.fn(async () => { events.push('load'); return job; }), readReview: vi.fn(),
		recordReview: vi.fn(async () => { events.push('record'); return review; }), close: vi.fn(async () => {}) };
	const get = vi.fn(async (key: string) => { events.push('bytes'); const bytes = objects.get(key); return bytes ? { size: bytes.byteLength, body: new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }) } : null; });
	const env = { EDGE_R2: { get }, PUBLICATION_HYPERDRIVE: { connectionString: 'synthetic-test-only' } };
	const request = (data: unknown = intent, origin = 'https://console.test') => new Request(`https://console.test/api/stores/${clientId}/publication-reviews`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(data) });
	const run = (req = request()) => handlePublicationReview(req, locals as never, env, clientId, () => store);
	return { intent, job, review, source, objects, events, env, get, store, locals, run, request, setRole: (value: string) => { role = value; }, authorityReads: () => authorityReads };
}


export { tableJson };
