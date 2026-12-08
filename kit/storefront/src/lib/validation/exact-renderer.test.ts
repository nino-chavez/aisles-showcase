import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	enumerateExactRenderedCoverage,
	exactRenderedCoverageKey,
	exactRenderedPagePath,
	verifyExactRenderedDraftEvidence,
	type ExactRenderedEvidenceExpectation,
	type RenderedEvidenceBucket
} from 'aisles-core';

import { writeExactCompiledDraftValidation } from './command.js';
import { savedSourceFixture } from './fixtures/saved-source.js';
import { renderExactLayouts } from './render-layouts.js';

const compileJobId = '33333333-3333-4333-8333-333333333333';
const directories: string[] = [];
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

afterEach(async () => { await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

async function outputFixture() {
	const directory = await realpath(await mkdtemp(join(tmpdir(), 'aisles-exact-render-')));
	directories.push(directory);
	const fixture = savedSourceFixture((source) => {
		source.zoneTests = [{
			testId: 'synthetic-category-order', pageType: 'category-listing', zoneId: 'product-grid',
			treatmentByState: { deciding: 'category-product-grid', comparing: 'category-product-grid' }
		}];
	});
	const tablePath = join(directory, 'table.json');
	const sourcePath = join(directory, 'source.json');
	const output = join(directory, 'result');
	await Promise.all([writeFile(tablePath, fixture.draft), writeFile(sourcePath, fixture.snapshot)]);
	const result = await writeExactCompiledDraftValidation(tablePath, output, {
		clientId: fixture.table.clientId,
		tableVersion: fixture.table.tableVersion,
		contentHash: fixture.table.contentHash,
		compileJobId
	}, { sourcePath });
	if (!result.evidencePath) throw new Error('exact output did not complete');
	const evidence = JSON.parse(await readFile(result.evidencePath, 'utf8'));
	return { directory, fixture, tablePath, output, result, evidence };
}

function expectation(evidence: any): ExactRenderedEvidenceExpectation {
	return {
		render: { source: evidence.source, renderRequestId: '11111111-1111-4111-8111-111111111111', evidenceDigest: '' },
		serviceOutcome: 'succeeded', validationStatus: 'passed', resultReference: 'clients/kibble-and-co/rendered-validation/11111111-1111-4111-8111-111111111111/evidence.json'
	};
}

async function verifySaved({ fixture, output, evidence }: Awaited<ReturnType<typeof outputFixture>>) {
	const jobId = '11111111-1111-4111-8111-111111111111';
	const prefix = `clients/${fixture.table.clientId}/rendered-validation/${jobId}/`;
	const stored = new Map<string, Uint8Array>();
	stored.set(evidence.source.artifactKey, new Uint8Array(await readFile(join(output, '..', 'table.json'))));
	for (const path of ['evidence.json', 'rendered.json', 'previews/index.json', ...evidence.previewPages.map((page: { path: string }) => page.path)]) {
		stored.set(`${prefix}${path}`, new Uint8Array(await readFile(join(output, path))));
	}
	const evidenceBytes = stored.get(`${prefix}evidence.json`)!;
	const input = expectation(evidence);
	input.render.evidenceDigest = sha(evidenceBytes);
	const bucket: RenderedEvidenceBucket = { get: async (key) => {
		const bytes = stored.get(key);
		return bytes ? { size: bytes.byteLength, body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }) } : null;
	} };
	return verifyExactRenderedDraftEvidence(bucket, input);
}

describe('exact schema-v2 renderer', { timeout: 60_000 }, () => {
	it('writes Core-owned source identity and every exact ordinary and treated-arm tuple', async () => {
		const actual = await outputFixture();
		const expected = enumerateExactRenderedCoverage(actual.fixture.table);
		expect(actual.evidence).toMatchObject({ schemaVersion: 2, complete: true, kind: 'exact-compiled-draft-render-validation' });
		expect(actual.evidence.source).toMatchObject({ compileJobId, rawSourceSha256: sha(new Uint8Array(await readFile(actual.tablePath))) });
		expect(actual.evidence.previewPages.map((page: { tuple: unknown }) => exactRenderedCoverageKey(page.tuple as never))).toEqual(expected.map(exactRenderedCoverageKey));
		expect(actual.evidence.previewPages.every((page: { tuple: unknown; path: string }) => page.path === exactRenderedPagePath(page.tuple as never))).toBe(true);
		const treated = actual.evidence.previewPages.filter((page: { tuple: { kind: string } }) => page.tuple.kind === 'zone-test');
		expect(treated).toHaveLength(12);
		expect(new Set(treated.map((page: {tuple:{state:string}})=>page.tuple.state))).toEqual(new Set(Object.keys(actual.fixture.table.rows.home))); 
		expect(new Set(treated.map((page: { tuple: { arm: string } }) => page.tuple.arm))).toEqual(new Set(['candidate', 'default']));
		const search = actual.evidence.previewPages.filter((page: { tuple: { pageType: string } }) => page.tuple.pageType === 'search');
		expect(new Set(search.map((page: { tuple: { variant: string } }) => page.tuple.variant))).toEqual(new Set(['empty', 'results']));
		expect((await verifySaved(actual)).ok).toBe(true);
	});

	it('Core rejects a deliberately omitted or extra tuple after the saved bundle is mutated', async () => {
		const actual = await outputFixture();
		const evidencePath = join(actual.output, 'evidence.json');
		const missing = structuredClone(actual.evidence);
		missing.previewPages.pop();
		await writeFile(evidencePath, JSON.stringify(missing));
		expect((await verifySaved({ ...actual, evidence: missing })).ok).toBe(false);
		const extra = structuredClone(actual.evidence);
		extra.previewPages.push(structuredClone(extra.previewPages[0]));
		await writeFile(evidencePath, JSON.stringify(extra));
		expect((await verifySaved({ ...actual, evidence: extra })).ok).toBe(false);
	});

	it('Core rejects a changed saved source or rendered HTML after the bundle was written', async () => {
		const actual = await outputFixture();
		expect((await verifySaved(actual)).ok).toBe(true);
		const candidate = actual.evidence.previewPages.find((page: { tuple: { kind: string; arm?: string } }) => page.tuple.kind === 'zone-test' && page.tuple.arm === 'candidate');
		expect(candidate).toBeDefined();
		await writeFile(join(actual.output, candidate.path), '<!doctype html><p>changed test arm after render</p>');
		expect((await verifySaved(actual)).ok).toBe(false);
		await writeFile(actual.tablePath, '{}');
		expect((await verifySaved(actual)).ok).toBe(false);
	});

	it('uses the exact coverage renderer rather than the legacy arm convention', () => {
		const fixture = savedSourceFixture();
		const exact = renderExactLayouts(fixture.table, fixture.source);
		expect(exact.layouts.map((layout) => exactRenderedCoverageKey(layout.tuple))).toEqual(enumerateExactRenderedCoverage(fixture.table).map(exactRenderedCoverageKey));
	});
});
