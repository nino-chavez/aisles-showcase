/// <reference types="node" />
import { describe, expect, it, vi } from 'vitest';

import { compileDraft, hashLayoutTable, createMemoryBucket, BrandConfigSchema, PageManifestSchema, CopyVariantSchema } from 'aisles-core';
import { copyImportFixture } from './db/copy-import-fixture';
import { loadDraftReview } from './draft-review';

const jobId = '71000000-0000-4000-8000-000000000012';
const store = 'kibble-and-co';
const digest = 'a'.repeat(64);

function receipt(status: 'pending' | 'held' | 'failed' | 'compiled' = 'compiled', clientId = store) {
	return { job_id: jobId, table_version: jobId, client_id: clientId, request_id: 'request-1', input_id: '71000000-0000-4000-8000-000000000014', source_import_id: '71000000-0000-4000-8000-000000000015', source_hash: digest, source_digest: digest, profile_id: '71000000-0000-4000-8000-000000000013', profile_digest: digest, requested_at: '2026-10-04T12:00:00.000Z', status, failed_at: status === 'failed' ? '2026-10-04T12:01:00.000Z' : null, failure_code: status === 'failed' ? 'compile_refused' : null, reserved_units: 0 };
}

function fixture(status: 'pending' | 'held' | 'failed' | 'compiled' = 'compiled', clientId = store) {
	const rpc = vi.fn(async (_name: string, _parameters?: unknown) => ({ data: [{ job: receipt(status, clientId), content_hash: status === 'compiled' ? digest : null }], error: null }));
	const r2get = vi.fn(async () => null);
	const pointer = vi.fn(async () => null);
	return {
		locals: { supabase: { rpc } } as never,
		env: { EDGE_R2: { get: r2get }, OPERATOR: { readPointer: pointer } } as never,
		rpc, r2get, pointer,
	};
}

describe('loadDraftReview', () => {
	it.each(['pending', 'held', 'failed'] as const)('does not read artifacts or start a provider for a %s job', async (status) => {
		const f = fixture(status);
		const result = await loadDraftReview(f.locals, f.env, store, jobId);
		expect(result).toMatchObject({ kind: 'unavailable', review: { kind: 'failure', failure: { detail: { state: status } } } });
		expect(f.r2get).not.toHaveBeenCalled();
		expect(f.pointer).not.toHaveBeenCalled();
	});

	it('rejects a foreign job receipt before storage access', async () => {
		const f = fixture('compiled', 'another-store');
		const result = await loadDraftReview(f.locals, f.env, store, jobId);
		expect(result).toMatchObject({ kind: 'unavailable', review: { kind: 'failure', failure: { detail: { state: 'unavailable' } } } });
		expect(f.r2get).not.toHaveBeenCalled();
		expect(f.pointer).not.toHaveBeenCalled();
	});

	it('does not fall back to a pointer when the immutable draft archive is missing', async () => {
		const f = fixture();
		const result = await loadDraftReview(f.locals, f.env, store, jobId);
		expect(result).toMatchObject({ kind: 'unavailable', review: { kind: 'failure', failure: { detail: { state: 'missing' } } } });
		expect(f.r2get).toHaveBeenCalledTimes(1);
		expect(f.pointer).not.toHaveBeenCalled();
	});
});

async function compiledFixture() {
    const source = copyImportFixture(store);
    const bucket = createMemoryBucket();
    const config = BrandConfigSchema.parse(source.brandConfig);
    const manifest = PageManifestSchema.parse(source.manifest);
    const variants = source.variants.map(v => CopyVariantSchema.parse({ ...v, status: 'approved', approval: { by: 'synthetic-merchant', at: '2026-01-01', reviewBy: '2999-01-01' } }));
    const result = await compileDraft({ manifest, brandConfig: config, copyVariants: variants, bucket, route: { clientId: store }, tableVersion: jobId, catalogSnapshot: 'synthetic', approvedCopySet: digest, asOf: '2026-10-04', timeoutMs: 100, budget: { reserve: async () => true }, provider: { id: 'synthetic', version: '1', classify: async () => { throw new Error('not used'); }, choose: async qs => qs.map(q => ({ id: q.id, choice: q.options[0]!.id, probabilities: {} })), score: async qs => qs.map(q => ({ id: q.id, level: q.levels[0]!, probabilities: {} })) } });
    if (!result.ok) throw new Error(JSON.stringify(result));
    await bucket.put(`clients/${store}/manifests/${manifest.manifestVersion}.json`, JSON.stringify(manifest));
    await bucket.put(`clients/${store}/configs/${config.configVersion}.json`, JSON.stringify(config));
    await bucket.put(`clients/${store}/copy-sets/${digest}.json`, JSON.stringify({ clientId: store, approvedCopySet: digest, variants }));
    const f = fixture();
    f.rpc.mockResolvedValue({ data: [{ job: receipt(), content_hash: result.draft.contentHash }], error: null });
    const env = { EDGE_R2: bucket, OPERATOR: { readPointer: async (): Promise<unknown> => null } };
    return { ...f, env, bucket, draft: result.draft };
}

it('reads the exact completed artifact and distinguishes no live table from unknown comparison', async () => {
    const f = await compiledFixture();
    const read = () => loadDraftReview(f.locals, f.env as never, store, jobId);
    expect(await read()).toMatchObject({ kind: 'ready', review: { draft: f.draft, comparison: 'first' }, facts: { rendered: 'Not recorded', reviewStatus: 'Not recorded' } });
    f.env.OPERATOR.readPointer = async () => { throw new Error('outage'); };
    expect(await read()).toMatchObject({ kind: 'ready', review: { comparison: 'unavailable', live: null } });
    f.env.OPERATOR.readPointer = async () => ({ clientId: store, tableVersion: 'live', program: 'off', zones: {}, generation: 1, activeZoneTests: {}, merchantHolds: { program: null, zones: {} } });
    // Even a malformed pointer must never turn into a first-draft claim.
    expect(await read()).toMatchObject({ kind: 'ready', review: { comparison: 'unavailable' } });
    expect(f.rpc.mock.calls.every(call => call[0] === 'read_compile_draft')).toBe(true);
});

it('rejects corrupt draft bytes instead of showing a successful compile receipt as proof', async () => {
    const f = await compiledFixture();
    await f.bucket.put(`clients/${store}/drafts/${jobId}.json`, JSON.stringify({ ...f.draft, builtFrom: { ...f.draft.builtFrom, catalogSnapshot: 'altered' } }));
    expect(await loadDraftReview(f.locals, f.env as never, store, jobId)).toMatchObject({ kind: 'unavailable', review: { failure: { detail: { state: 'invalid' } } } });
    const { contentHash, ...withoutHash } = f.draft;
    const changed = { ...withoutHash, builtFrom: { ...withoutHash.builtFrom, catalogSnapshot: 'substituted' } };
    await f.bucket.put(`clients/${store}/drafts/${jobId}.json`, JSON.stringify({ ...changed, contentHash: hashLayoutTable(changed) }));
    expect(await loadDraftReview(f.locals, f.env as never, store, jobId)).toMatchObject({ kind: 'unavailable' });
});


it('loads historical live labels and keeps missing live inputs explicit', async () => {
    const f = await compiledFixture();
    const oldDigest = 'b'.repeat(64);
    const { contentHash, ...withoutHash } = f.draft;
    const old = { ...withoutHash, tableVersion: 'old-live', builtFrom: { ...withoutHash.builtFrom, approvedCopySet: oldDigest } };
    const live = { ...old, contentHash: hashLayoutTable(old) };
    await f.bucket.put(`clients/${store}/tables/old-live.json`, JSON.stringify(live));
    const copy = JSON.parse(await (await f.bucket.get(`clients/${store}/copy-sets/${digest}.json`))!.text());
    copy.approvedCopySet = oldDigest;
    copy.variants[0].text = 'Historical saved text';
    await f.bucket.put(`clients/${store}/copy-sets/${oldDigest}.json`, JSON.stringify(copy));
    f.env.OPERATOR.readPointer = async () => ({ clientId: store, tableVersion: 'old-live', program: 'off', zones: {}, generation: 1, zoneTests: [], updatedAt: '2026-10-04', updatedBy: 'synthetic', snapshotId: 'snapshot' });
    expect(await loadDraftReview(f.locals, f.env as never, store, jobId)).toMatchObject({ kind: 'ready', review: { live }, liveInputs: { copySet: { variants: expect.arrayContaining([expect.objectContaining({ text: 'Historical saved text' })]) } } });
    const missing = { ...f.env, EDGE_R2: { get: async (key: string) => key.includes(oldDigest) ? null : f.bucket.get(key) } };
    expect(await loadDraftReview(f.locals, missing as never, store, jobId)).toMatchObject({ kind: 'ready', review: { live }, liveInputs: null });
});
