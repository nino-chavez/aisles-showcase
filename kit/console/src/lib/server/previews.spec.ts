import { describe, expect, it } from 'vitest';

import { copySetKey, manifestKey, previewPrefix } from 'aisles-core/drafts';
import { ApprovedCopySetSchema, BrandConfigSchema, PageManifestSchema } from 'aisles-core/drafts';

import storedManifest from '$lib/fixtures/kibble-reference-3.manifest.json';
import storedConfig from '$lib/fixtures/kibble-reference-2.config.json';
import storedCopySet from '$lib/fixtures/synthetic-copy-1.copy-set.json';
import conceptData from '$lib/fixtures/preview-kibble-preview.concept.json';
import fixtureIndex from '$lib/fixtures/preview-kibble-draft-2.index.json';

// The exact inputs the stored Kibble tables were built from (R2 and KV, 2026-09-28), not aisles-core's live fixtures,
// which move on to newer versions.
const kibblePageManifest = PageManifestSchema.parse(storedManifest);
const kibbleBrandConfig = BrandConfigSchema.parse(storedConfig);
const kibbleCopyVariants = ApprovedCopySetSchema.parse(storedCopySet).variants;

import { GET as snapshotGET } from '../../routes/stores/[clientId]/preview/[tableVersion]/pages/[...path]/+server';
import { loadStoredBrandConfig, loadPreview, loadPreviewPage } from './previews';

const clientId = 'kibble-and-co';

class FakeR2 {
	objects = new Map<string, Uint8Array>();
	reads: string[] = [];

	async get(key: string) {
		this.reads.push(`get:${key}`);
		const bytes = this.objects.get(key);
		return bytes === undefined ? null : {
			text: async () => new TextDecoder().decode(bytes),
			arrayBuffer: async () => bytes.slice().buffer
		};
	}

	async list({ prefix }: { prefix?: string }) {
		this.reads.push(`list:${prefix ?? ''}`);
		return {
			objects: [...this.objects.keys()]
				.filter((key) => key.startsWith(prefix ?? ''))
				.map((key, index) => ({ key, uploaded: new Date(1_000 + index) }))
		};
	}

	put(key: string, value: string) {
		this.objects.set(key, new TextEncoder().encode(value));
	}
}

class FakeKV {
	values = new Map<string, string>();
	reads: string[] = [];
	async get(key: string) { this.reads.push(key); return this.values.get(key) ?? null; }
}

class FakeOperator {
	reads: string[] = [];
	pointer: object | null = null;
	async readPointer(id: string) { this.reads.push(id); return this.pointer; }
}

function table(version = 'kibble-draft-2') {
	return {
		...conceptData.table,
		clientId,
		tableVersion: version,
		builtFrom: {
			...conceptData.table.builtFrom,
			manifestVersion: kibblePageManifest.manifestVersion,
			configVersion: kibbleBrandConfig.configVersion
		},
		contentHash: fixtureIndex.contentHash,
		review: null,
		productOrder: {},
		zoneTests: [],
		validation: {
			...conceptData.table.validation,
			rendered: { passedAt: fixtureIndex.renderedAt, renderedLayouts: 2, reportRef: 'rendered.json' }
		}
	};
}

function index(version: string, changes: Record<string, unknown> = {}) {
	return {
		...fixtureIndex,
		tableVersion: version,
		pages: fixtureIndex.pages.slice(0, 2),
		...changes
	};
}

function fixture(version = 'kibble-draft-2', location: 'tables' | 'drafts' = 'tables') {
	const r2 = new FakeR2();
	const kv = new FakeKV();
	const operator = new FakeOperator();
	const currentTable = table(version);
	r2.put(`clients/${clientId}/${location}/${version}.json`, JSON.stringify(currentTable));
	r2.put(`${previewPrefix(clientId, version)}index.json`, JSON.stringify(index(version)));
	for (const page of index(version).pages) r2.put(`${previewPrefix(clientId, version)}${page.path}`, `<html>${page.path}</html>`);
	r2.put(manifestKey(clientId, kibblePageManifest.manifestVersion), JSON.stringify(kibblePageManifest));
	r2.put(copySetKey(clientId, currentTable.builtFrom.approvedCopySet), JSON.stringify({ clientId, approvedCopySet: currentTable.builtFrom.approvedCopySet, variants: kibbleCopyVariants }));
	kv.values.set(`clients/${clientId}/configs/${currentTable.builtFrom.configVersion}.json`, JSON.stringify(kibbleBrandConfig));
	return { env: { EDGE_R2: r2, EDGE_KV: kv, OPERATOR: operator } as unknown as Env, r2, kv, operator, currentTable };
}

const member = [{ clientId, role: 'operator' as const }];

describe('loadPreview', () => {
	it('opens historical session previews from current R2 configuration without a KV seed', async () => {
		const f = fixture();
		const key = `clients/${clientId}/configs/${f.currentTable.builtFrom.configVersion}.json`;
		f.r2.put(key, JSON.stringify(kibbleBrandConfig)); f.kv.values.clear();
		expect((await loadPreview(f.env, member, clientId, f.currentTable.tableVersion)).kind).toBe('ready');
		expect(f.kv.reads).not.toContain(key);
	});

	it('does not hide invalid current R2 configuration behind valid legacy KV configuration', async () => {
		const f = fixture();
		f.r2.put(`clients/${clientId}/configs/${f.currentTable.builtFrom.configVersion}.json`, '{}');
		expect(await loadPreview(f.env, member, clientId, f.currentTable.tableVersion)).toMatchObject({kind:'failure',configurationProblem:'invalid'});
	});

	it('does not read a store for a non-member', async () => {
		const { env, r2, kv, operator } = fixture();
		expect(await loadPreview(env, member, 'another-store')).toEqual({ kind: 'not-found' });
		expect(await loadPreviewPage(env, member, 'another-store', 'v1', 'pages/home/deciding/arm.html')).toEqual({ kind: 'not-found' });
		expect([...r2.reads, ...kv.reads, ...operator.reads]).toEqual([]);
	});

	it('returns empty only when there is no pointer and no requested table', async () => {
		const { env, operator } = fixture();
		operator.pointer = null;
		expect((await loadPreview(env, member, clientId)).kind).toBe('empty');
	});

	it.each([
		['no preview index', (f: ReturnType<typeof fixture>) => f.r2.objects.delete(`${previewPrefix(clientId, 'kibble-draft-2')}index.json`)],
		['invalid preview index', (f: ReturnType<typeof fixture>) => f.r2.put(`${previewPrefix(clientId, 'kibble-draft-2')}index.json`, '{}')],
		['wrong content hash', (f: ReturnType<typeof fixture>) => f.r2.put(`${previewPrefix(clientId, 'kibble-draft-2')}index.json`, JSON.stringify(index('kibble-draft-2', { contentHash: 'other' })) )],
		['wrong table version', (f: ReturnType<typeof fixture>) => f.r2.put(`${previewPrefix(clientId, 'kibble-draft-2')}index.json`, JSON.stringify(index('other-version')))],
		['missing configuration', (f: ReturnType<typeof fixture>) => f.kv.values.clear()],
		['missing manifest', (f: ReturnType<typeof fixture>) => f.r2.objects.delete(manifestKey(clientId, kibblePageManifest.manifestVersion))],
		['missing approved copy', (f: ReturnType<typeof fixture>) => f.r2.objects.delete(copySetKey(clientId, f.currentTable.builtFrom.approvedCopySet))],
		['a manifest filed under this store for another', (f: ReturnType<typeof fixture>) => f.r2.put(manifestKey(clientId, kibblePageManifest.manifestVersion), JSON.stringify({ ...kibblePageManifest, clientId: 'another-store' }))],
		['a manifest of another version', (f: ReturnType<typeof fixture>) => f.r2.put(manifestKey(clientId, kibblePageManifest.manifestVersion), JSON.stringify({ ...kibblePageManifest, manifestVersion: 'other' }))],
		['a malformed configuration', (f: ReturnType<typeof fixture>) => f.kv.values.set(`clients/${clientId}/configs/${f.currentTable.builtFrom.configVersion}.json`, JSON.stringify({ clientId }))],
		['an approved copy set for another store', (f: ReturnType<typeof fixture>) => f.r2.put(copySetKey(clientId, f.currentTable.builtFrom.approvedCopySet), JSON.stringify({ clientId: 'another-store', approvedCopySet: f.currentTable.builtFrom.approvedCopySet, variants: [] }))]
	])('reports %s in plain words', async (_, change) => {
		const f = fixture();
		change(f);
		const result = await loadPreview(f.env, member, clientId, 'kibble-draft-2');
		expect(result.kind).toBe('failure');
		if (result.kind === 'failure') expect(result.message).not.toMatch(/\b(?:R2|KV|JSON)\b/);
	});

	it('explains a table whose stored configuration fails a coherence rule added after it was stored', async () => {
		const f = fixture();
		// Duplicate intent-state IDs fail BrandConfigSchema's refinements but not the stored shape.
		const stale = { ...kibbleBrandConfig, intentStates: [...kibbleBrandConfig.intentStates, kibbleBrandConfig.intentStates[0]] };
		expect(BrandConfigSchema.safeParse(stale).success).toBe(false);
		f.kv.values.set(`clients/${clientId}/configs/${f.currentTable.builtFrom.configVersion}.json`, JSON.stringify(stale));
		expect((await loadPreview(f.env, member, clientId, 'kibble-draft-2')).kind).toBe('ready');
	});

	it('says which input failed and whether it cannot be read or is misfiled', async () => {
		const configKey = (f: ReturnType<typeof fixture>) => `clients/${clientId}/configs/${f.currentTable.builtFrom.configVersion}.json`;
		// Right store and version, but not a configuration's shape.
		const stale = fixture();
		stale.kv.values.set(configKey(stale), JSON.stringify({ ...kibbleBrandConfig, unclearBelow: 2 }));
		const staleResult = await loadPreview(stale.env, member, clientId, 'kibble-draft-2');
		expect(staleResult).toMatchObject({
			kind: 'failure',
			message: `The stored configuration ${stale.currentTable.builtFrom.configVersion} used to build this table cannot be read.`,
			configurationProblem: 'invalid'
		});

		const misfiled = fixture();
		misfiled.kv.values.set(configKey(misfiled), JSON.stringify({ ...kibbleBrandConfig, clientId: 'another-store' }));
		const misfiledResult = await loadPreview(misfiled.env, member, clientId, 'kibble-draft-2');
		expect(misfiledResult).toMatchObject({
			kind: 'failure',
			message: `The stored configuration filed as ${misfiled.currentTable.builtFrom.configVersion} names a different store or version.`,
			configurationProblem: 'invalid'
		});

		const missing = fixture();
		missing.kv.values.clear();
		expect(await loadPreview(missing.env, member, clientId, 'kibble-draft-2')).toMatchObject({ kind: 'failure', configurationProblem: 'missing' });

		const manifestless = fixture();
		manifestless.r2.objects.delete(manifestKey(clientId, kibblePageManifest.manifestVersion));
		expect(await loadPreview(manifestless.env, member, clientId, 'kibble-draft-2')).not.toHaveProperty('configurationProblem');
	});

	it('explains every page in a stored live table', async () => {
		const f = fixture();
		f.operator.pointer = { clientId, tableVersion: 'kibble-draft-2' };
		const result = await loadPreview(f.env, member, clientId);
		expect(result.kind).toBe('ready');
		if (result.kind === 'ready') {
			expect(result.status).toBe('live');
			expect(result.pages).toHaveLength(result.index.pages.length);
			expect(result.pages.map((page) => page.pageName)).toEqual(['Home', 'Home']);
		}
	});

	it('returns the stored status for live, published, and draft tables', async () => {
		const published = fixture('older-table');
		published.operator.pointer = { clientId, tableVersion: 'current-table' };
		const publishedResult = await loadPreview(published.env, member, clientId, 'older-table');
		expect(publishedResult.kind).toBe('ready');
		if (publishedResult.kind === 'ready') expect(publishedResult.status).toBe('published');
		const draft = fixture('draft-table', 'drafts');
		const draftResult = await loadPreview(draft.env, member, clientId, 'draft-table');
		expect(draftResult.kind).toBe('ready');
		if (draftResult.kind === 'ready') expect(draftResult.status).toBe('draft');
	});

	it('lists every stored version once, with the live table first', async () => {
		const f = fixture();
		f.operator.pointer = { clientId, tableVersion: 'kibble-draft-2' };
		f.r2.put(`clients/${clientId}/drafts/kibble-draft-2.json`, JSON.stringify(f.currentTable));
		f.r2.put(`clients/${clientId}/tables/older-table.json`, '{}');
		f.r2.put(`clients/${clientId}/drafts/draft-table.json`, '{}');
		const result = await loadPreview(f.env, member, clientId, 'kibble-draft-2');
		expect(result.kind).toBe('ready');
		if (result.kind === 'ready') {
			expect(result.tables.versions).toEqual([
				{ version: 'kibble-draft-2', status: 'live' },
				{ version: 'older-table', status: 'published' },
				{ version: 'draft-table', status: 'draft' }
			]);
		}
	});
});

describe('loadPreviewPage', () => {
	it('serves listed bytes and rejects every unlisted or unsafe path', async () => {
		const { env } = fixture();
		const path = index('kibble-draft-2').pages[0]!.path;
		const ready = await loadPreviewPage(env, member, clientId, 'kibble-draft-2', path);
		expect(ready).toMatchObject({ kind: 'ready' });
		if (ready.kind === 'ready') expect(new TextDecoder().decode(ready.bytes)).toBe(`<html>${path}</html>`);
		for (const unsafe of ['pages/nope.html', '../pages/home.html', '%2e%2e/pages/home.html', 'pages\\home.html', '/pages/home.html']) {
			expect(await loadPreviewPage(env, member, clientId, 'kibble-draft-2', unsafe)).toEqual({ kind: 'not-found' });
		}
	});

	it('refuses an old table-prefix URL without a verified legacy freeze', async () => {
		const { env } = fixture();
		const path = index('kibble-draft-2').pages[0]!.path;
		const response = await snapshotGET({
			locals: { memberships: member },
			params: { clientId, tableVersion: 'kibble-draft-2', path },
			platform: { env }
		} as never);
		expect(Object.fromEntries(response.headers)).toEqual({
			'cache-control': 'private, no-store',
			'content-type': 'text/plain; charset=utf-8'
		});
		expect(response.status).toBe(409);
	});
});


describe('stored configuration location',()=>{
 it('reads compiled R2 configuration without requiring the legacy KV copy',async()=>{
  const f=fixture(); const key=`clients/${clientId}/configs/${kibbleBrandConfig.configVersion}.json`;
  f.r2.put(key,JSON.stringify(kibbleBrandConfig));f.kv.values.clear();
  expect(await loadStoredBrandConfig(f.env,member,clientId,kibbleBrandConfig.configVersion)).toMatchObject({kind:'ready',config:kibbleBrandConfig});
  expect(f.kv.reads).toEqual([]);
 });
 it('does not hide an invalid R2 configuration behind a valid legacy copy',async()=>{
  const f=fixture();f.r2.put(`clients/${clientId}/configs/${kibbleBrandConfig.configVersion}.json`,'{}');
  expect(await loadStoredBrandConfig(f.env,member,clientId,kibbleBrandConfig.configVersion)).toEqual({kind:'invalid'});
  expect(f.kv.reads).toEqual([]);
 });
});
