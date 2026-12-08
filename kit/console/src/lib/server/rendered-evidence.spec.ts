import { describe, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { BrandConfigSchema, CopyVariantSchema, PageManifestSchema, compileDraft } from 'aisles-core';

import { copyImportFixture } from './db/copy-import-fixture';
import { handleRenderedEvidence, loadRenderedEvidence } from './rendered-evidence';
import * as endpoint from '../../routes/api/stores/[clientId]/rendered-validation/[jobId]/+server';
// @ts-expect-error SvelteKit's internal dispatcher has no public declaration file.
import { render_endpoint } from '../../../node_modules/@sveltejs/kit/src/runtime/server/endpoint.js';

const clientId = 'kibble-and-co';
const renderJobId = '41000000-0000-4000-8000-000000000001';
const compileJobId = '41000000-0000-4000-8000-000000000002';
const tableVersion = '41000000-0000-4000-8000-000000000003';
const digest = 'a'.repeat(64);
const encoder = new TextEncoder();
const hex = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer as ArrayBuffer))].map(byte => byte.toString(16).padStart(2, '0')).join('');
const stream = (bytes: Uint8Array) => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } });

function renderedJob(contentHash: string, changes: Record<string, unknown> = {}) {
	return { job_id: renderJobId, compile_job_id: compileJobId, client_id: clientId, request_id: 'render-1', table_version: tableVersion, source_digest: digest, content_hash: contentHash, artifact_key: `clients/${clientId}/drafts/${tableVersion}.json`, status: 'passed', requested_at: '2026-10-05T18:00:00.123456+00:00', result: { serviceOutcome: 'succeeded', validationStatus: 'passed', resultDigest: digest, resultReference: `clients/${clientId}/rendered-validation/${renderJobId}/evidence.json`, rendererVersion: 'renderer-1', capabilityReference: 'layouts-1', completedAt: '2026-10-05T18:01:00.123456+00:00', evidenceClass: 'service-attested' }, ...changes };
}

function compileReceipt(contentHash: string, changes: Record<string, unknown> = {}) {
	return { job_id: compileJobId, table_version: tableVersion, client_id: clientId, request_id: 'compile-1', input_id: '41000000-0000-4000-8000-000000000004', source_import_id: '41000000-0000-4000-8000-000000000005', source_hash: digest, source_digest: digest, profile_id: '41000000-0000-4000-8000-000000000006', profile_digest: digest, requested_at: '2026-10-05T17:00:00.000Z', status: 'compiled', failed_at: null, failure_code: null, reserved_units: 0, ...changes };
}

async function fixture() {
	const source: any = copyImportFixture(clientId);
	source.brandConfig.intentStates = [{ id: 'focused', label: 'Focused', testSentence: 'A synthetic focused visit.' }];
	source.brandConfig.barredTags = { focused: [] };
	const result = await compileDraft({ manifest: PageManifestSchema.parse(source.manifest), brandConfig: BrandConfigSchema.parse(source.brandConfig), copyVariants: source.variants.map((value: unknown) => CopyVariantSchema.parse({ ...(value as object), status: 'approved', approval: { by: 'synthetic-merchant', at: '2026-01-01', reviewBy: '2999-01-01' } })), bucket: { put: async () => ({}), get: async () => null }, route: { clientId }, tableVersion, catalogSnapshot: 'synthetic', approvedCopySet: digest, asOf: '2026-10-05', timeoutMs: 100, budget: { reserve: async () => true }, provider: { id: 'synthetic', version: '1', classify: async () => { throw new Error('unused'); }, choose: async questions => questions.map(question => ({ id: question.id, choice: question.options[0]!.id, probabilities: {} })), score: async questions => questions.map(question => ({ id: question.id, level: question.levels[0]!, probabilities: {} })) } });
	if (!result.ok) throw new Error(JSON.stringify(result));
	const objects = new Map<string, Uint8Array>();
	const put = async (key: string, value: unknown) => { const bytes = encoder.encode(JSON.stringify(value)); objects.set(key, bytes); return hex(bytes); };
	const base = `clients/${clientId}/rendered-validation/${renderJobId}/`;
	const draftKey = `clients/${clientId}/drafts/${tableVersion}.json`;
	const draftBytes = encoder.encode(JSON.stringify(result.draft)); objects.set(draftKey, draftBytes);
	const layouts = Object.entries(result.draft.rows).flatMap(([pageType, states]) => Object.entries(states).map(([state, row]) => ({ pageType, state, arm: 'table', zones: Object.fromEntries(Object.entries(row.zones).map(([zoneId, zone]) => [zoneId, { shown: zone.show, copy: Object.fromEntries(Object.entries(zone.copy ?? {}).map(([slot, copy]) => [slot, copy.show])), isDefault: false }])), fallbacks: [], axeViolations: [] })));
	if (layouts.length === 0) throw new Error('synthetic compiled draft has no pages');
	const checkedAt = '2026-10-05T19:00:00.000Z';
	const report = { tableVersion, contentHash: result.draft.contentHash, checkedAt, passed: true, renderedLayouts: layouts.length, layouts, unrenderable: [], limitations: ['synthetic bytes only'] };
	const index = { clientId, tableVersion, contentHash: result.draft.contentHash, renderedAt: checkedAt, pages: layouts.map(layout => ({ pageType: layout.pageType, state: layout.state, arm: layout.arm, path: `pages/${layout.pageType}/${layout.state}/arm-dGFibGU.html`, zones: Object.fromEntries(Object.entries(layout.zones).map(([zoneId, zone]) => [zoneId, { ...zone, anchor: 'zone' }])) })) };
	const previewPages = await Promise.all(index.pages.map(async page => { const path = `previews/${page.path}`; const bytes = encoder.encode('<!doctype html>'); objects.set(base + path, bytes); return { path, sha256: await hex(bytes) }; }));
	const evidence = { schemaVersion: 1, complete: true, kind: 'compiled-draft-render-validation', checkedAt, source: { clientId, tableVersion, contentHash: result.draft.contentHash, sha256: await hex(draftBytes) }, report: { path: 'rendered.json', sha256: await put(base + 'rendered.json', report) }, index: { path: 'previews/index.json', sha256: await put(base + 'previews/index.json', index) }, previewPages, limitations: report.limitations };
	const resultDigest = await put(base + 'evidence.json', evidence);
	const job = renderedJob(result.draft.contentHash, { result: { ...renderedJob(result.draft.contentHash).result, resultDigest } });
	const calls: Array<[string, Record<string, unknown>]> = [];
	let reads: unknown[] = [job, job];
	const rpc = vi.fn(async (name: string, parameters: Record<string, unknown>): Promise<{ data: unknown; error: { message: string } | null }> => { calls.push([name, parameters]); if (name === 'read_rendered_validation_job') return { data: [reads.shift() ?? job], error: null }; if (name === 'read_compile_draft') return { data: [{ job: compileReceipt(result.draft.contentHash), content_hash: result.draft.contentHash }], error: null }; throw new Error('unexpected RPC'); });
	const get = vi.fn(async (key: string) => { const bytes = objects.get(key); return bytes ? { size: bytes.byteLength, body: stream(bytes) } : null; });
	const signals: AbortSignal[] = [];
	const supabase = { rpc: (name: string, parameters: Record<string, unknown>) => {
		const pending = rpc(name, parameters);
		return Object.assign(pending, { abortSignal: (signal: AbortSignal) => { signals.push(signal); return pending; } });
	} };
	return { job, objects, calls, rpc, get, signals, locals: { supabase } as never, env: { EDGE_R2: { get } } as never, setReads: (value: unknown[]) => { reads = value; } };
}

describe('rendered evidence read boundary', () => {
	it('verifies a producer-shaped bundle with the real Core verifier, in protected-read / compile / protected-read order', async () => {
		const f = await fixture();
		await expect(loadRenderedEvidence(f.locals, f.env, clientId, renderJobId)).resolves.toMatchObject({ kind: 'ready', artifact: { clientId, jobId: renderJobId, compileJobId, sourceDigest: digest, limitations: ['synthetic bytes only'] } });
		expect(f.calls).toEqual([['read_rendered_validation_job', { p_client_id: clientId, p_job_id: renderJobId }], ['read_compile_draft', { p_client_id: clientId, p_job_id: compileJobId }], ['read_rendered_validation_job', { p_client_id: clientId, p_job_id: renderJobId }]]);
	});

	it.each(['pending', 'held', 'failed', 'unknown'] as const)('does not read R2 for %s protected results', async status => {
		const f = await fixture(); f.setReads([{ ...f.job, status, result: status === 'pending' || status === 'held' ? null : { ...f.job.result, serviceOutcome: status === 'failed' ? 'failed' : 'unknown', validationStatus: 'unavailable' } }]);
		await expect(loadRenderedEvidence(f.locals, f.env, clientId, renderJobId)).resolves.toMatchObject({ kind: 'not_ready', state: status }); expect(f.get).not.toHaveBeenCalled();
	});

	it.each(['denied', 'missing', 'malformed', 'extra', 'compile_mismatch', 'changed', 'unavailable_r2'] as const)('fails closed for %s', async mode => {
		const f = await fixture();
		if (mode === 'denied') f.rpc.mockResolvedValueOnce({ data: null, error: { message: 'authority revoked' } });
		if (mode === 'missing') f.rpc.mockResolvedValueOnce({ data: null, error: { message: 'not found' } });
		if (mode === 'malformed') f.rpc.mockResolvedValueOnce({ data: [{ job_id: renderJobId }], error: null });
		if (mode === 'extra') f.rpc.mockResolvedValueOnce({ data: [{ ...f.job, forged: true }], error: null });
		if (mode === 'compile_mismatch') f.rpc.mockImplementation(async (name: string) => name === 'read_rendered_validation_job' ? { data: [f.job], error: null } : { data: [{ job: compileReceipt(f.job.content_hash, { source_digest: 'b'.repeat(64) }), content_hash: f.job.content_hash }], error: null });
		if (mode === 'changed') f.setReads([f.job, { ...f.job, result: { ...f.job.result, rendererVersion: 'renderer-2' } }]);
		if (mode === 'unavailable_r2') f.get.mockRejectedValue(new Error('offline'));
		const result = await loadRenderedEvidence(f.locals, f.env, clientId, renderJobId);
		expect(result.kind).not.toBe('ready'); if (['denied', 'missing', 'malformed', 'extra'].includes(mode)) expect(f.get).not.toHaveBeenCalled();
	});

	it('keeps the HTTP endpoint route-owned, uncached, and query-injection resistant', async () => {
		const f = await fixture();
		for (const request of [new Request(`https://console.test/api/stores/${clientId}/rendered-validation/${renderJobId}?contentHash=forged`), new Request('https://console.test', { method: 'POST' })]) {
			const response = await handleRenderedEvidence(request, f.locals, f.env, clientId, renderJobId); expect(response.headers.get('cache-control')).toBe('no-store'); expect(response.status).toBe(request.method === 'GET' ? 400 : 405);
		}
		expect(f.rpc).not.toHaveBeenCalled();
	});

	it('keeps status distinctions and no-store on every response', async () => {
		const f = await fixture(); f.rpc.mockResolvedValueOnce({ data: null, error: { message: 'authority revoked' } });
		const denied = await handleRenderedEvidence(new Request('https://console.test'), f.locals, f.env, clientId, renderJobId);
		expect(denied.status).toBe(403); expect(denied.headers.get('cache-control')).toBe('no-store');
	});

	it('distinguishes malformed route identity from invalid saved evidence', async () => {
		const f = await fixture();
		const response = await handleRenderedEvidence(new Request('https://console.test'), f.locals, f.env, clientId, 'not-a-uuid');
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ ok: false, reason: 'invalid_request' });
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(f.rpc).not.toHaveBeenCalled(); expect(f.get).not.toHaveBeenCalled();
	});

	it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'])('refuses actual routed %s requests without caching or reading', async method => {
		const f = await fixture(); const request = new Request('https://console.test', { method });
		const response = await render_endpoint({ request, url: new URL(request.url), locals: f.locals, params: { clientId, jobId: renderJobId }, platform: { env: f.env } }, {}, endpoint, { prerender_default: false });
		expect(response.status).toBe(405); expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('allow')).toBe('GET'); expect(f.rpc).not.toHaveBeenCalled(); expect(f.get).not.toHaveBeenCalled();
	});

	it.each([0, 1, 2])('refuses cancellation during protected RPC %s and starts no later operation', async stopAt => {
		const f = await fixture(); const controller = new AbortController();
		let release!: () => void; let entered!: () => void; let count = 0;
		const reached = new Promise<void>(resolve => { entered = resolve; });
		const blocked = new Promise<void>(resolve => { release = resolve; });
		f.rpc.mockImplementation(async name => {
			if (count++ === stopAt) { entered(); await blocked; }
			return { data: name === 'read_compile_draft' ? [{ job: compileReceipt(f.job.content_hash), content_hash: f.job.content_hash }] : [f.job], error: null };
		});
		const result = loadRenderedEvidence(f.locals, f.env, clientId, renderJobId, controller.signal);
		await reached; controller.abort(); release();
		await expect(result).resolves.toEqual({ kind: 'unavailable' });
		expect(f.rpc).toHaveBeenCalledTimes(stopAt + 1);
		expect(f.signals).toEqual(Array(stopAt + 1).fill(controller.signal));
		if (stopAt < 2) expect(f.get).not.toHaveBeenCalled();
	});

	it('refuses an already-cancelled request before touching the database', async () => {
		const f = await fixture(); const controller = new AbortController(); controller.abort();
		await expect(loadRenderedEvidence(f.locals, f.env, clientId, renderJobId, controller.signal)).resolves.toEqual({ kind: 'unavailable' });
		expect(f.rpc).not.toHaveBeenCalled(); expect(f.get).not.toHaveBeenCalled();
	});

	it('passes the request signal through real Supabase query builders to each fetch', async () => {
		const f = await fixture(); const controller = new AbortController(); const signals: unknown[] = [];
		const supabase = createClient('https://synthetic-database.test', 'synthetic-test-key', {
			auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
			global: { fetch: async (input, init) => {
				signals.push(init?.signal);
				const name = new URL(String(input)).pathname.split('/').at(-1)!;
				const result = await f.rpc(name, JSON.parse(String(init?.body)));
				return Response.json(result.data);
			} },
		});
		await expect(loadRenderedEvidence({ supabase } as never, f.env, clientId, renderJobId, controller.signal)).resolves.toMatchObject({ kind: 'ready' });
		expect(signals).toEqual([controller.signal, controller.signal, controller.signal]);
	});

	it.each([
		['ready', 200, undefined], ['denied', 403, 'access_denied'], ['missing', 404, 'not_found'],
		['pending', 409, 'not_ready'], ['duplicate', 503, 'unavailable'], ['db_throw', 503, 'unavailable'],
		['cross_store', 503, 'invalid_result'], ['compile_hash', 503, 'invalid_result'],
		['changed_bytes', 503, 'invalid_result'], ['revoked_after_bytes', 403, 'access_denied'],
		['missing_binding', 503, 'unavailable'], ['missing_object', 404, 'not_found'],
	] as const)('returns uncached %s through the GET route', async (mode, status, reason) => {
		const f = await fixture(); const original = f.rpc.getMockImplementation()!;
		if (mode === 'denied') f.rpc.mockResolvedValueOnce({ data: null, error: { message: 'authority revoked' } });
		if (mode === 'missing') f.rpc.mockResolvedValueOnce({ data: null, error: { message: 'rendered validation job not found' } });
		if (mode === 'pending') f.setReads([{ ...f.job, status: 'pending', result: null }]);
		if (mode === 'duplicate') f.rpc.mockResolvedValueOnce({ data: [f.job, f.job], error: null });
		if (mode === 'db_throw') f.rpc.mockRejectedValueOnce(new Error('database offline'));
		if (mode === 'cross_store') f.setReads([{ ...f.job, client_id: 'other', artifact_key: `clients/other/drafts/${tableVersion}.json`, result: { ...f.job.result, resultReference: `clients/other/rendered-validation/${renderJobId}/evidence.json` } }]);
		if (mode === 'compile_hash') f.rpc.mockImplementation((name, params) => name === 'read_compile_draft'
			? Promise.resolve({ data: [{ job: compileReceipt(f.job.content_hash), content_hash: 'b'.repeat(64) }], error: null }) : original(name, params));
		if (mode === 'changed_bytes') f.objects.set([...f.objects.keys()].find(key => key.endsWith('.html'))!, encoder.encode('<!doctype html>changed'));
		if (mode === 'missing_object') f.objects.delete(f.job.artifact_key);
		if (mode === 'revoked_after_bytes') {
			let reads = 0;
			f.rpc.mockImplementation((name, params) => name === 'read_rendered_validation_job' && ++reads === 2
				? Promise.resolve({ data: null, error: { message: 'session authority revoked' } }) : original(name, params));
		}
		const request = new Request('https://console.test');
		const response = await render_endpoint({ request, url: new URL(request.url), locals: f.locals, params: { clientId, jobId: renderJobId }, platform: mode === 'missing_binding' ? undefined : { env: f.env } }, {}, endpoint, { prerender_default: false });
		expect(response.status).toBe(status); expect(response.headers.get('cache-control')).toBe('no-store');
		const body = await response.json();
		if (mode === 'ready') expect(body).toMatchObject({ ok: true, artifact: { clientId, jobId: renderJobId, compileJobId, contentHash: f.job.content_hash, evidenceDigest: f.job.result.resultDigest, limitations: ['synthetic bytes only'] } });
		else expect(body).toMatchObject({ ok: false, reason });
		if (['denied', 'missing', 'pending', 'duplicate', 'db_throw', 'cross_store', 'compile_hash', 'missing_binding'].includes(mode)) expect(f.get).not.toHaveBeenCalled();
		if (mode === 'revoked_after_bytes') expect(f.get).toHaveBeenCalled();
		expect(f.rpc.mock.calls.every(([name]) => ['read_rendered_validation_job', 'read_compile_draft'].includes(name))).toBe(true);
	});
});
