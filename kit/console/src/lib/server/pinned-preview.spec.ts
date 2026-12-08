import { describe, expect, it, vi } from 'vitest';
import { exactRenderedPagePath } from 'aisles-core';
import { fixture, clientId, encoder } from './fixtures/publication-evidence';
import { currentPreviewRequest, loadPinnedArtifact, loadPinnedPreview } from './pinned-preview';
import { loadRunPreview } from './previews';
import explanationInputs from './fixtures/publication-explanation-inputs.json';
import { GET as pageGET } from '../../routes/stores/[clientId]/renders/[jobId]/pages/[...path]/+server';

async function previewFixture() {
	const f = await fixture(); const jobId = f.job.job_id;
	let selected = jobId; let denied = false;
	const locals = { supabase: { rpc: vi.fn(async () => ({ error: denied ? new Error('authority') : null,
		data: [{ ...f.job, request_sequence: 1, availability: 'selected-history', selected_render_request_id: selected }] })) } };
	const load = () => loadPinnedPreview(locals as never, f.env.EDGE_R2, clientId, jobId);
	const artifact = (part: Parameters<typeof loadPinnedArtifact>[4]) => loadPinnedArtifact(locals as never, f.env.EDGE_R2, clientId, jobId, part);
	return { ...f, locals, load, artifact, selectNewer: () => { selected = '20000000-0000-4000-8000-000000000003'; }, deny: () => { denied = true; } };
}

describe('pinned preview graph and returned bytes', () => {
	it('keeps the existing explanation view on the same source and request', async () => {
		const f = await previewFixture();
		const inputs = explanationInputs;
		f.objects.set(`clients/${clientId}/manifests/${inputs.manifest.manifestVersion}.json`, encoder.encode(JSON.stringify(inputs.manifest)));
		f.objects.set(`clients/${clientId}/copy-sets/${f.source.sourceDigest}.json`, encoder.encode(JSON.stringify({ clientId, approvedCopySet: f.source.sourceDigest, variants: inputs.copyVariants })));
		f.objects.set(`clients/${clientId}/configs/${inputs.brandConfig.configVersion}.json`, encoder.encode(JSON.stringify(inputs.brandConfig)));
		const kvRead = vi.fn(async () => null);
		const env = { ...f.env, EDGE_KV: { get: kvRead }, OPERATOR: { readPointer: async () => null } };
		const preview = await loadRunPreview(env as never, f.locals as never, clientId, f.job.job_id);
		expect(preview).toMatchObject({ kind: 'ready', renderRequestId: f.job.job_id, status: 'rendered' });
		if (preview.kind === 'ready') expect(preview.pages).toHaveLength(preview.index.pages.length);
		expect(kvRead).not.toHaveBeenCalled();
	});
	it('serves the attested page with sandbox headers on the request-bound route', async () => {
		const f = await previewFixture(); const preview = await f.load(); expect(preview.kind).toBe('ready'); if (preview.kind !== 'ready') return;
		const path = exactRenderedPagePath(preview.artifact.coverage[0]!);
		const response = await pageGET({ locals: f.locals, params: { clientId, jobId: f.job.job_id, path }, platform: { env: f.env }, request: new Request('https://console.test') } as never);
		expect(response.status).toBe(200); expect(response.headers.get('content-security-policy')).toContain("sandbox; default-src 'none'");
		expect(response.headers.get('cache-control')).toBe('private, no-store'); expect(await response.text()).toContain('synthetic data');
	});
	it('keeps an old page and report pinned while a newer render becomes current', async () => {
		const f = await previewFixture(); f.selectNewer(); const loaded = await f.load();
		expect(loaded.kind).toBe('ready'); if (loaded.kind !== 'ready') return;
		expect(loaded.artifact.render.renderRequestId).toBe(f.job.job_id);
		expect(loaded.selectedRenderRequestId).not.toBe(f.job.job_id);
		const path = exactRenderedPagePath(loaded.artifact.coverage[0]!);
		expect(new TextDecoder().decode((await f.artifact({ kind: 'page', path }))!)).toContain('synthetic data');
		expect(JSON.parse(new TextDecoder().decode((await f.artifact({ kind: 'report' }))!)).source).toEqual(f.source);
		expect(await f.artifact({ kind: 'source' })).toEqual(f.objects.get(f.source.artifactKey));
	});
	it.each(['authority', 'foreign', 'path', 'missing', 'changed-html', 'changed-after-verify'] as const)('refuses %s without falling to another render or legacy prefix', async mode => {
		const f = await previewFixture(); const loaded = await f.load(); expect(loaded.kind).toBe('ready'); if (loaded.kind !== 'ready') return;
		let path = exactRenderedPagePath(loaded.artifact.coverage[0]!);
		if (mode === 'authority') f.deny();
		if (mode === 'foreign') f.job.client_id = 'foreign-store';
		if (mode === 'path') path = '../../unattested.html';
		const key = `clients/${clientId}/rendered-validation/${f.job.job_id}/${path}`;
		if (mode === 'missing') f.objects.delete(key);
		if (mode === 'changed-html') f.objects.set(key, encoder.encode('changed'));
		if (mode === 'changed-after-verify') {
			const original = f.get.getMockImplementation()!; let hits = 0;
			f.get.mockImplementation(async keyRead => {
				if (keyRead === key && ++hits === 2) f.objects.set(key, encoder.encode('replaced after graph check'));
				return original(keyRead);
			});
		}
		expect(await f.artifact({ kind: 'page', path })).toBeNull();
	});
	it('requires an explicit completed cutover before resolving current', async () => {
		const f = await previewFixture();
		f.locals.supabase.rpc.mockResolvedValue({ error: null, data: [{ ...f.job, request_sequence: 1, availability: 'cutover-required', selected_render_request_id: f.job.job_id }] });
		expect(await currentPreviewRequest(f.locals as never, clientId, f.source.tableVersion)).toEqual({ kind: 'cutover-required' });
	});
});
