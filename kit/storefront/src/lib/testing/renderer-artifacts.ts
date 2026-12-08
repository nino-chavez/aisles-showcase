import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { exactRenderedPagePath, hashLayoutTable } from 'aisles-core';
import type { RenderedFile, RendererInput } from '../../../renderer/coordinator.js';
import { renderExactLayouts } from '../validation/render-layouts.js';

const job = '11111111-1111-4111-8111-111111111111';
const claim = '22222222-2222-4222-8222-222222222222';
const compileJob = '33333333-3333-4333-8333-333333333333';
const encoder = new TextEncoder();
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown) => encoder.encode(JSON.stringify(value));

/** A real generated fixture, re-bound to the protected Core expectation fields. */
export function validRendererArtifacts(): { draft: Uint8Array; input: RendererInput; files: RenderedFile[] } {
	const sourceDigest = 'a'.repeat(64);
	const draft = JSON.parse(readFileSync('src/lib/testing/tables/kibble-draft-6.json', 'utf8'));
	draft.builtFrom.approvedCopySet = sourceDigest;
	const { contentHash: _discarded, ...unsigned } = draft;
	draft.contentHash = hashLayoutTable(unsigned);
	const draftBytes = json(draft);
	const source = { clientId: 'kibble-and-co', compileJobId: compileJob, tableVersion: 'kibble-draft-6', contentHash: draft.contentHash, sourceDigest, artifactKey: 'clients/kibble-and-co/drafts/kibble-draft-6.json', rawSourceSha256: sha(draftBytes) };
	const exact = renderExactLayouts(draft);
	const pages = exact.layouts.map((layout) => ({
		tuple: layout.tuple,
		path: exactRenderedPagePath(layout.tuple),
		zones: Object.fromEntries(Object.entries(layout.zones).map(([zoneId, zone]) => [zoneId, { shown: zone.shown, copy: zone.copy, isDefault: zone.isDefault, ...(layout.html.includes(`id=\"aisles-zone-${zoneId}\"`) ? { anchor: `aisles-zone-${zoneId}` } : {}) }]))
	}));
	const report = { schemaVersion: 1, source, checkedAt: '2026-10-05T12:00:00.000Z', passed: true, renderedLayouts: exact.layouts.length,
		layouts: exact.layouts.map((layout) => ({ tuple: layout.tuple, zones: Object.fromEntries(Object.entries(layout.zones).map(([id, zone]) => [id, { shown: zone.shown, copy: zone.copy, isDefault: zone.isDefault }])), fallbacks: [], axeViolations: [] })),
		unrenderable: [], limitations: ['test limitation'] };
	const index = { schemaVersion: 1, source, renderedAt: report.checkedAt, pages };
	const files: RenderedFile[] = [{ path: 'rendered.json', bytes: json(report) }, { path: 'previews/index.json', bytes: json(index) }];
	for (const page of pages) files.push({ path: page.path, bytes: json(`<!doctype html><title>${page.path}</title>`) });
	const evidence = { schemaVersion: 2, complete: true, kind: 'exact-compiled-draft-render-validation', checkedAt: report.checkedAt, source,
		report: { path: 'rendered.json', sha256: sha(files[0]!.bytes) }, index: { path: 'previews/index.json', sha256: sha(files[1]!.bytes) },
		previewPages: pages.map((page) => ({ tuple: page.tuple, path: page.path, sha256: sha(files.find((file) => file.path === page.path)!.bytes) })), limitations: report.limitations };
	files.push({ path: 'evidence.json', bytes: json(evidence) });
	return {
		draft: draftBytes,
		input: { job_id: job, claim_id: claim, compile_job_id: compileJob, client_id: 'kibble-and-co', table_version: 'kibble-draft-6', source_digest: sourceDigest,
			content_hash: draft.contentHash, artifact_key: 'clients/kibble-and-co/drafts/kibble-draft-6.json', renderer_version: 'linux', capability_reference: 'base', claimed_at: '2026-10-05T12:00:00Z', status: 'held' },
		files,
	};
}

