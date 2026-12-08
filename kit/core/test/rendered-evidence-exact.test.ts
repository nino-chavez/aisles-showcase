import { describe, expect, it } from 'vitest';

import { hashLayoutTable } from '../src/compile/assemble.js';
import {
  enumerateExactRenderedCoverage,
  exactRenderedCoverageKey,
  exactRenderedPagePath,
  type ExactRenderedCoverageTuple,
} from '../src/contracts/rendered-coverage.js';
import { hashZoneTestDefinition } from '../src/pointer/operations.js';
import {
  RENDERED_EVIDENCE_LIMITS,
  verifyExactRenderedDraftEvidence,
  type ExactRenderedEvidenceExpectation,
  type RenderedEvidenceBucket,
} from '../src/rendered-evidence.js';
import { buildSealedTable } from './fixtures/compile.js';

const encoder = new TextEncoder();
async function digest(bytes: Uint8Array): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer))]
    .map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
function stream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(bytes)); controller.close(); } });
}
function bucket(objects: Map<string, Uint8Array>): RenderedEvidenceBucket {
  return { get: async (key) => {
    const bytes = objects.get(key);
    return bytes ? { size: bytes.length, body: stream(bytes) } : null;
  } };
}

async function fixture() {
  const clientId = 'synthetic-client';
  const tableVersion = 'table-exact-1';
  const compileJobId = '50000000-0000-4000-8000-000000000001';
  const renderRequestId = '60000000-0000-4000-8000-000000000001';
  const sourceDigest = 'a'.repeat(64);
  const sealed = await buildSealedTable(tableVersion);
  const { contentHash: _oldHash, ...withoutHash } = sealed;
  withoutHash.clientId = clientId;
  withoutHash.builtFrom.approvedCopySet = sourceDigest;
  withoutHash.rows.home!.unclear = structuredClone(withoutHash.rows.home!.focused!);
  withoutHash.rows.search = { focused: structuredClone(withoutHash.rows.home!.focused!) };
  withoutHash.rows.search.unclear = structuredClone(withoutHash.rows.home!.focused!);
  withoutHash.zoneTests = [
    { testId: 'home-hero', pageType: 'home', zoneId: 'hero', treatmentByState: { focused: 'hero-a' } },
    { testId: 'search-hero', pageType: 'search', zoneId: 'hero', treatmentByState: { focused: 'hero-a' } },
  ];
  const draft = { ...withoutHash, contentHash: hashLayoutTable(withoutHash) };
  const artifactKey = `clients/${clientId}/drafts/${tableVersion}.json`;
  const sourceBytes = encoder.encode(JSON.stringify(draft));
  const source = {
    clientId, compileJobId, tableVersion, contentHash: draft.contentHash, sourceDigest, artifactKey,
    rawSourceSha256: await digest(sourceBytes),
  };
  const base = `clients/${clientId}/rendered-validation/${renderRequestId}/`;
  const objects = new Map<string, Uint8Array>([[artifactKey, sourceBytes]]);
  const tuples = enumerateExactRenderedCoverage(draft);
  const zones = { hero: { shown: 'hero-a', copy: { headline: 'copy-a' }, isDefault: false } };
  const layouts: any[] = [];
  const pages: any[] = [];
  const previewPages: any[] = [];
  for (const tuple of tuples) {
    const path = exactRenderedPagePath(tuple);
    const html = encoder.encode(`<!doctype html><main>${exactRenderedCoverageKey(tuple)}</main>`);
    objects.set(base + path, html);
    layouts.push({ tuple, zones, fallbacks: [], axeViolations: [], emptyZones: [], missingZones: [] });
    pages.push({ tuple, path, zones: { hero: { ...zones.hero, anchor: 'hero' } } });
    previewPages.push({ tuple, path, sha256: await digest(html) });
  }
  const checkedAt = '2026-10-06T14:00:00.000Z';
  const limitations = ['synthetic exact renderer fixture'];
  const report: any = { schemaVersion: 1, source, checkedAt, passed: true, renderedLayouts: layouts.length,
    layouts, unrenderable: [], limitations };
  const index: any = { schemaVersion: 1, source, renderedAt: checkedAt, pages };
  const evidence: any = { schemaVersion: 2, complete: true, kind: 'exact-compiled-draft-render-validation',
    checkedAt, source, report: { path: 'rendered.json', sha256: '' },
    index: { path: 'previews/index.json', sha256: '' }, previewPages, limitations };
  const put = async (key: string, value: unknown) => {
    const bytes = encoder.encode(JSON.stringify(value)); objects.set(key, bytes); return digest(bytes);
  };
  const expected: ExactRenderedEvidenceExpectation = {
    render: { source, renderRequestId, evidenceDigest: '0'.repeat(64) },
    serviceOutcome: 'succeeded', validationStatus: 'passed', resultReference: base + 'evidence.json',
  };
  const resign = async () => {
    report.renderedLayouts = report.layouts.length;
    evidence.report.sha256 = await put(base + 'rendered.json', report);
    evidence.index.sha256 = await put(base + 'previews/index.json', index);
    expected.render.evidenceDigest = await put(expected.resultReference, evidence);
  };
  await resign();
  return { objects, expected, sourceBytes, draft, base, tuples, report, index, evidence, resign, put };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function refuses(f: Fixture) {
  await expect(verifyExactRenderedDraftEvidence(bucket(f.objects), f.expected)).resolves.toMatchObject({ ok: false });
}
function removeTuple(f: Fixture, tuple: ExactRenderedCoverageTuple) {
  const key = exactRenderedCoverageKey(tuple);
  f.report.layouts = f.report.layouts.filter((entry: any) => exactRenderedCoverageKey(entry.tuple) !== key);
  f.index.pages = f.index.pages.filter((entry: any) => exactRenderedCoverageKey(entry.tuple) !== key);
  f.evidence.previewPages = f.evidence.previewPages.filter((entry: any) => exactRenderedCoverageKey(entry.tuple) !== key);
}

describe('exact rendered evidence qualification', () => {
  it('verifies all ordinary and test/search tuples and derives Core-owned arm hashes from actual HTML', async () => {
    const f = await fixture();
    const result = await verifyExactRenderedDraftEvidence(bucket(f.objects), f.expected);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.artifact.render.source).toEqual(f.expected.render.source);
    expect(result.artifact.coverage).toEqual(f.tuples);
    expect(result.artifact.renderedZoneTests).toHaveLength(2);
    expect(result.artifact.renderedZoneTests.map(({ testId, definitionHash }) => ({ testId, definitionHash }))).toEqual(
      f.draft.zoneTests.map((definition) => ({ testId: definition.testId, definitionHash: hashZoneTestDefinition(definition) })),
    );
    for (const rendered of result.artifact.renderedZoneTests) {
      expect(rendered.armHashes.focused!.candidate).toMatch(/^[0-9a-f]{64}$/);
      expect(rendered.armHashes.focused!.candidate).not.toBe(rendered.armHashes.focused!.default);
    }
  });

  it.each(['missing', 'extra', 'duplicate'] as const)('rejects %s tuples across the exact evidence graph', async mode => {
    const f = await fixture();
    if (mode === 'missing') {
      removeTuple(f, f.tuples[0]!);
    } else if (mode === 'duplicate') {
      f.report.layouts.push(structuredClone(f.report.layouts[0]!));
    } else {
      const tuple = { coverageVersion: 1, kind: 'ordinary', pageType: 'extra', state: 'focused', variant: 'page' } as const;
      const path = exactRenderedPagePath(tuple); const html = encoder.encode('<!doctype html>extra');
      f.objects.set(f.base + path, html);
      f.report.layouts.push({ tuple, zones: f.report.layouts[0]!.zones, fallbacks: [], axeViolations: [] });
      f.index.pages.push({ tuple, path, zones: f.index.pages[0]!.zones });
      f.evidence.previewPages.push({ tuple, path, sha256: await digest(html) });
    }
    await f.resign(); await refuses(f);
  });

  it('requires both results and empty variants for every search test arm', async () => {
    const f = await fixture();
    const missing = f.tuples.find((tuple) => tuple.kind === 'zone-test' && tuple.pageType === 'search'
      && tuple.arm === 'candidate' && tuple.variant === 'empty')!;
    removeTuple(f, missing); await f.resign(); await refuses(f);
  });

  it('rejects an ambiguous tuple that mixes ordinary and zone-test identity', async () => {
    const f = await fixture();
    const ordinary = f.report.layouts.find((layout: any) => layout.tuple.kind === 'ordinary')!;
    Object.assign(ordinary.tuple, { testId: 'home-hero', arm: 'candidate' });
    await f.resign(); await refuses(f);
  });

  it('rejects changed HTML even when every metadata tuple still matches', async () => {
    const f = await fixture(); const page = f.evidence.previewPages[0]!;
    f.objects.set(f.base + page.path, encoder.encode('<!doctype html>changed'));
    await refuses(f);
  });

  it('rejects a whitespace-only replacement of immutable source bytes', async () => {
    const f = await fixture();
    f.objects.set(f.expected.render.source.artifactKey, encoder.encode(JSON.stringify(f.draft, null, 2)));
    await refuses(f);
  });

  it('rejects a different protected logical identity before qualifying the same evidence', async () => {
    const f = await fixture();
    f.expected.render.source.compileJobId = '50000000-0000-4000-8000-000000000099';
    await refuses(f);
  });

  it('rejects v1/host-shaped evidence, injected schema fields, and over-bound manifests', async () => {
    for (const change of [
      (f: Fixture) => { f.evidence.schemaVersion = 1; f.evidence.kind = 'compiled-draft-render-validation'; },
      (f: Fixture) => { f.report.injectedAuthority = { armHashes: { forged: true } }; },
      (f: Fixture) => { f.evidence.previewPages = Array.from({ length: RENDERED_EVIDENCE_LIMITS.pages + 1 }, () => f.evidence.previewPages[0]); },
    ]) {
      const f = await fixture(); change(f); await f.resign(); await refuses(f);
    }
  });
});
