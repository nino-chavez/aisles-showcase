import { describe, expect, it, vi } from 'vitest';

import { hashLayoutTable } from '../src/compile/assemble.js';
import { RENDERED_EVIDENCE_LIMITS, verifyRenderedDraftEvidence, type RenderedEvidenceBucket, type RenderedEvidenceExpectation } from '../src/rendered-evidence.js';
import { buildSealedTable } from './fixtures/compile.js';

const encoder = new TextEncoder();
async function digest(value: Uint8Array): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(value).buffer))]
    .map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
function body(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(bytes)); controller.close(); } });
}
function bucket(objects: Map<string, Uint8Array>): RenderedEvidenceBucket {
  return { get: async (key) => {
    const bytes = objects.get(key);
    return bytes ? { size: bytes.length, body: body(bytes) } : null;
  } };
}
async function fixture(clientId = 'synthetic-client') {
  const tableVersion = 'rendered-review-1';
  const jobId = 'c0bd1cb5-66b7-4a36-a9a7-7aed154dd6c9';
  const compileJobId = 'a4f34765-c6ab-43c3-b456-0b265ab5da60';
  const sourceDigest = 'a'.repeat(64);
  const sealed = await buildSealedTable(tableVersion);
  const { contentHash: _old, ...table } = sealed;
  table.clientId = clientId;
  table.builtFrom.approvedCopySet = sourceDigest;
  table.rows.home!.deciding = structuredClone(table.rows.home!.focused!);
  const draft = { ...table, contentHash: hashLayoutTable(table) };
  const base = `clients/${clientId}/rendered-validation/${jobId}/`;
  const objects = new Map<string, Uint8Array>();
  const put = (key: string, value: unknown) => {
    const bytes = encoder.encode(JSON.stringify(value)); objects.set(key, bytes); return digest(bytes);
  };
  const artifactKey = `clients/${clientId}/drafts/${tableVersion}.json`;
  objects.set(artifactKey, encoder.encode(JSON.stringify(draft)));
  const checkedAt = '2026-10-05T15:55:33.547Z';
  const layouts = ['focused', 'deciding'].map(state => ({
    pageType: 'home', state, arm: 'table',
    zones: { hero: { shown: 'hero-a', copy: { headline: 'copy-a' }, isDefault: false } },
    fallbacks: [] as unknown[], axeViolations: [] as unknown[],
  }));
  const report = { tableVersion, contentHash: draft.contentHash, checkedAt, passed: true,
    renderedLayouts: layouts.length, layouts, unrenderable: [] as unknown[], limitations: ['unmeasured jsdom contrast'] };
  const index = { clientId, tableVersion, contentHash: draft.contentHash, renderedAt: checkedAt,
    pages: layouts.map(layout => ({ pageType: layout.pageType, state: layout.state, arm: layout.arm,
      path: `pages/home/${layout.state}/arm-dGFibGU.html`,
      zones: { hero: { ...layout.zones.hero, anchor: 'hero' } },
    })) };
  const previewPages = [];
  for (const page of index.pages) {
    const path = `previews/${page.path}`; const bytes = encoder.encode('<!doctype html>');
    objects.set(base + path, bytes); previewPages.push({ path, sha256: await digest(bytes) });
  }
  const evidence = { schemaVersion: 1, complete: true, kind: 'compiled-draft-render-validation', checkedAt,
    source: { clientId, tableVersion, contentHash: draft.contentHash, sha256: await digest(objects.get(artifactKey)!) },
    report: { path: 'rendered.json', sha256: await put(base + 'rendered.json', report) },
    index: { path: 'previews/index.json', sha256: await put(base + 'previews/index.json', index) },
    previewPages, limitations: report.limitations };
  const expected: RenderedEvidenceExpectation = { jobId, compileJobId, clientId, tableVersion, sourceDigest,
    contentHash: draft.contentHash, artifactKey, serviceOutcome: 'succeeded', validationStatus: 'passed',
    resultDigest: await put(base + 'evidence.json', evidence), resultReference: base + 'evidence.json' };
  // Re-sign only synthetic metadata so structural failures cannot hide behind an unrelated digest failure.
  const resign = async () => {
    evidence.report.sha256 = await put(base + 'rendered.json', report);
    evidence.index.sha256 = await put(base + 'previews/index.json', index);
    expected.resultDigest = await put(base + 'evidence.json', evidence);
  };
  return { objects, expected, base, draft, evidence, report, index, resign, put };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function refused(f: Fixture) {
  await expect(verifyRenderedDraftEvidence(bucket(f.objects), f.expected)).resolves.toMatchObject({ ok: false });
}

describe('rendered compiled-draft evidence', () => {
  it.each(['synthetic-client', 'shop_%'])('accepts exact bytes for %s once each, preserving source and limitations', async client => {
    const f = await fixture(client); const before = [...f.objects].map(([k, v]) => [k, [...v]]);
    const get = vi.fn(bucket(f.objects).get);
    await expect(verifyRenderedDraftEvidence({ get }, f.expected)).resolves.toMatchObject({ ok: true,
      artifact: { evidenceDigest: f.expected.resultDigest, compileJobId: f.expected.compileJobId,
        sourceDigest: f.expected.sourceDigest, limitations: f.evidence.limitations } });
    expect(new Set(get.mock.calls.map(([key]) => key)).size).toBe(get.mock.calls.length);
    expect([...f.objects].map(([k, v]) => [k, [...v]])).toEqual(before);
  });
  it('accepts the current producer zone checks and rejects either finding even with fresh hashes', async () => {
    for (const field of ['emptyZones', 'missingZones']) {
      const f = await fixture();
      for (const layout of f.report.layouts) Object.assign(layout, { emptyZones: [], missingZones: [] });
      await f.resign();
      await expect(verifyRenderedDraftEvidence(bucket(f.objects), f.expected)).resolves.toMatchObject({ ok: true });
      Object.assign(f.report.layouts[0]!, { [field]: ['hero'] });
      await f.resign(); await refused(f);
    }
  });
  it.each(['draft', 'evidence.json', 'rendered.json', 'previews/index.json', 'previews/pages/home/focused/arm-dGFibGU.html'])('refuses missing and changed %s', async suffix => {
    for (const mode of ['missing', 'changed']) {
      const f = await fixture(); const key = suffix === 'draft' ? f.expected.artifactKey : f.base + suffix;
      if (mode === 'missing') f.objects.delete(key); else f.objects.set(key, encoder.encode('changed'));
      await refused(f);
    }
  });
  it('rejects a fully rehashed substitute against the original completion', async () => {
    const f = await fixture(); f.draft.builtFrom.catalogSnapshot = 'substituted';
    const { contentHash: _old, ...value } = f.draft; f.draft.contentHash = hashLayoutTable(value);
    const bytes = encoder.encode(JSON.stringify(f.draft)); f.objects.set(f.expected.artifactKey, bytes);
    f.evidence.source.sha256 = await digest(bytes); f.evidence.source.contentHash = f.draft.contentHash;
    f.report.contentHash = f.draft.contentHash; f.index.contentHash = f.draft.contentHash;
    await f.resign(); await refused(f);
  });
  it('detects the protected digest guard being removed', async () => {
    const f = await fixture(); f.expected.resultDigest = 'b'.repeat(64); await refused(f);
  });
  it.each([
    ['serviceOutcome', 'failed'], ['serviceOutcome', 'unknown'], ['validationStatus', 'failed'],
    ['validationStatus', 'unavailable'], ['jobId', 'bad'], ['compileJobId', 'bad'],
    ['resultReference', 'clients/other/rendered-validation/job/evidence.json'],
    ['artifactKey', 'clients/other/drafts/table.json'], ['clientId', '../other'], ['tableVersion', 'a\\b'],
  ])('rejects request %s=%s before reading', async (key, value) => {
    const f = await fixture(); const get = vi.fn(bucket(f.objects).get);
    await expect(verifyRenderedDraftEvidence({ get }, { ...f.expected, [key]: value })).resolves.toEqual({ ok: false, reason: 'invalid_request' });
    expect(get).not.toHaveBeenCalled();
  });
  it.each(['sourceDigest', 'contentHash'])('rejects a different external %s', async key => {
    const f = await fixture(); await expect(verifyRenderedDraftEvidence(bucket(f.objects), { ...f.expected, [key]: 'b'.repeat(64) })).resolves.toMatchObject({ ok: false });
  });
  it.each([
    ['schema version', (f: Fixture) => { f.evidence.schemaVersion = 2; }],
    ['evidence kind', (f: Fixture) => { f.evidence.kind = 'other'; }],
    ['passed', (f: Fixture) => { f.report.passed = false; }],
    ['unrenderable', (f: Fixture) => { f.report.unrenderable.push('unsupported'); }],
    ['fallback', (f: Fixture) => { f.report.layouts[0]!.fallbacks.push('fallback'); }],
    ['axe', (f: Fixture) => { f.report.layouts[0]!.axeViolations.push('image-alt'); }],
    ['count', (f: Fixture) => { f.report.renderedLayouts++; }],
    ['report hash identity', (f: Fixture) => { f.report.contentHash = 'b'.repeat(64); }],
    ['report version', (f: Fixture) => { f.report.tableVersion = 'other'; }],
    ['report time', (f: Fixture) => { f.report.checkedAt = '2026-10-06T15:55:33.547Z'; }],
    ['index time', (f: Fixture) => { f.index.renderedAt = 'bad'; }],
    ['index client', (f: Fixture) => { f.index.clientId = 'other'; }],
    ['source identity', (f: Fixture) => { f.evidence.source.clientId = 'other'; }],
    ['source raw hash', (f: Fixture) => { f.evidence.source.sha256 = 'b'.repeat(64); }],
    ['completion marker', (f: Fixture) => { f.evidence.complete = false; }],
    ['timestamp', (f: Fixture) => { f.evidence.checkedAt = 'bad'; }],
    ['zone disagreement', (f: Fixture) => { f.report.layouts[0]!.zones.hero.isDefault = true; }],
    ['limitations disagreement', (f: Fixture) => { f.report.limitations = []; }],
    ['tuple disagreement', (f: Fixture) => { f.report.layouts[0]!.arm = 'another'; }],
    ['duplicate tuple', (f: Fixture) => { f.report.layouts[1] = f.report.layouts[0]!; }],
    ['duplicate index path', (f: Fixture) => { f.index.pages[1]!.path = f.index.pages[0]!.path; }],
    ['duplicate evidence path', (f: Fixture) => { f.evidence.previewPages[1] = f.evidence.previewPages[0]!; }],
    ['extra evidence page', (f: Fixture) => { f.evidence.previewPages.push({ ...f.evidence.previewPages[0]!, path: 'previews/pages/home/focused/arm-ZXh0cmE.html' }); }],
    ['missing evidence page', (f: Fixture) => { f.evidence.previewPages.pop(); }],
    ['missing table pair', (f: Fixture) => { f.report.layouts.pop(); f.report.renderedLayouts--; f.index.pages.pop(); f.evidence.previewPages.pop(); }],
    ['unexpected table pair', (f: Fixture) => { f.report.layouts[0]!.pageType = 'other'; f.index.pages[0]!.pageType = 'other'; f.index.pages[0]!.path = 'pages/other/focused/arm-dGFibGU.html'; f.evidence.previewPages[0]!.path = 'previews/' + f.index.pages[0]!.path; }],
    ['page limit', (f: Fixture) => { f.evidence.previewPages = Array.from({ length: 513 }, () => f.evidence.previewPages[0]!); }],
  ] as const)('refuses rehashed %s', async (_name, change) => {
    const f = await fixture(); change(f); await f.resign(); await refused(f);
  });
  it.each(['page', 'zone', 'source', 'report'])('rejects unknown fields in %s', async target => {
    const f = await fixture();
    const value = target === 'page' ? f.index.pages[0] : target === 'zone' ? f.index.pages[0]!.zones.hero : target === 'source' ? f.evidence.source : f.report;
    Object.assign(value!, { unexpectedIdentity: 'other' }); await f.resign(); await refused(f);
  });
  it.each(['../other', '/absolute', 'previews/../other', 'previews\\other', 'clients/other/job/page.html', 'previews//page', 'previews/pages/home/focused/arm-a.html\0'])('does not read malicious path %s', async path => {
    const f = await fixture(); f.evidence.previewPages[0]!.path = path; await f.resign();
    const get = vi.fn(bucket(f.objects).get);
    await expect(verifyRenderedDraftEvidence({ get }, f.expected)).resolves.toMatchObject({ ok: false });
    expect(get.mock.calls.map(([key]) => key)).toEqual([f.expected.artifactKey, f.expected.resultReference]);
  });
  it.each(['report', 'index'] as const)('rejects unexpected %s path before loading it', async target => {
    const f = await fixture(); f.evidence[target].path = 'other.json'; await f.resign();
    const get = vi.fn(bucket(f.objects).get); await expect(verifyRenderedDraftEvidence({ get }, f.expected)).resolves.toMatchObject({ ok: false });
    expect(get).toHaveBeenCalledTimes(2);
  });
  it.each(['evidence.json', 'rendered.json', 'previews/index.json'])('rejects rehashed malformed UTF8 and JSON in %s', async path => {
    for (const bytes of [new Uint8Array([0xff]), encoder.encode('{')]) {
      const f = await fixture(); f.objects.set(f.base + path, bytes);
      if (path === 'evidence.json') f.expected.resultDigest = await digest(bytes);
      else {
        (path === 'rendered.json' ? f.evidence.report : f.evidence.index).sha256 = await digest(bytes);
        f.expected.resultDigest = await f.put(f.expected.resultReference, f.evidence);
      }
      await refused(f);
    }
  });
  it('fails unavailable, truncated and oversized streams without unbounded allocation', async () => {
    const f = await fixture();
    await expect(verifyRenderedDraftEvidence({ get: async () => { throw Error('offline'); } }, f.expected)).resolves.toMatchObject({ ok: false, reason: 'unavailable' });
    for (const delta of [-1, 1]) {
      const bytes = f.objects.get(f.expected.artifactKey)!;
      await expect(verifyRenderedDraftEvidence({ get: async () => ({ size: bytes.length + delta, body: body(bytes) }) }, f.expected)).resolves.toMatchObject({ ok: false });
    }
    const cancel = vi.fn(); const pull = vi.fn();
    await expect(verifyRenderedDraftEvidence({ get: async () => ({ size: RENDERED_EVIDENCE_LIMITS.artifactBytes + 1,
      body: new ReadableStream({ pull, cancel }, { highWaterMark: 0 }) }) }, f.expected)).resolves.toMatchObject({ ok: false });
    expect(cancel).toHaveBeenCalledOnce(); expect(pull).not.toHaveBeenCalled();
  });
  it('enforces aggregate byte limits while reading sequentially', async () => {
    const f = await fixture();
    const bytes = new Uint8Array(1_900_000).fill(65);
    const sha256 = await digest(bytes);
    const template = f.report.layouts[0]!;
    f.report.layouts = Array.from({ length: 40 }, (_, number) => ({
      ...template, state: number % 2 ? 'deciding' : 'focused', arm: `arm-${number}`,
    }));
    f.report.renderedLayouts = 40;
    f.index.pages = f.report.layouts.map(layout => ({
      pageType: layout.pageType, state: layout.state, arm: layout.arm,
      path: `pages/home/${layout.state}/arm-${btoa(layout.arm).replace(/=+$/, '')}.html`,
      zones: { hero: { ...layout.zones.hero, anchor: 'hero' } },
    }));
    f.evidence.previewPages = f.index.pages.map(page => ({ path: `previews/${page.path}`, sha256 }));
    for (const page of f.evidence.previewPages) f.objects.set(f.base + page.path, bytes);
    await f.resign();
    let consumed = 0;
    const get = vi.fn(async (key: string) => {
      const value = f.objects.get(key)!;
      return { size: value.length, body: new ReadableStream<Uint8Array>({
        pull(controller) { consumed += value.length; controller.enqueue(value); controller.close(); },
      }, { highWaterMark: 0 }) };
    });
    await expect(verifyRenderedDraftEvidence({ get }, f.expected)).resolves.toMatchObject({ ok: false });
    expect(consumed).toBeLessThanOrEqual(RENDERED_EVIDENCE_LIMITS.totalBytes);
    expect(get.mock.calls.length).toBeLessThan(44);
  });

  it('refuses deeply nested unknown metadata without throwing', async () => {
    const f = await fixture();
    const json = JSON.stringify(f.index).replace(/}$/, ',"unknown":' + '['.repeat(20_000) + '0' + ']'.repeat(20_000) + '}');
    const bytes = encoder.encode(json);
    f.objects.set(f.base + 'previews/index.json', bytes);
    f.evidence.index.sha256 = await digest(bytes);
    f.expected.resultDigest = await f.put(f.expected.resultReference, f.evidence);
    await refused(f);
  });

  it('rejects non-progressing streams immediately', async () => {
    const f = await fixture(); let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(controller) {
      pulls++;
      if (pulls < 5) controller.enqueue(new Uint8Array(0)); else controller.close();
    } }, { highWaterMark: 0 });
    await expect(verifyRenderedDraftEvidence({ get: async () => ({ size: 1, body: stream }) }, f.expected)).resolves.toMatchObject({ ok: false });
    expect(pulls).toBe(1);
  });
  it('rejects duplicate JSON fields even when the protected digest matches', async () => {
    const f = await fixture();
    const bytes = encoder.encode(JSON.stringify(f.report).replace('"passed":true', '"passed":false,"passed":true'));
    f.objects.set(f.base + 'rendered.json', bytes); f.evidence.report.sha256 = await digest(bytes);
    f.expected.resultDigest = await f.put(f.expected.resultReference, f.evidence);
    await refused(f);
  });

  it('bounds stalled reads and does not await stalled cancellation', async () => {
    const f = await fixture(); const cancel = vi.fn(() => new Promise<void>(() => {}));
    const stream = new ReadableStream<Uint8Array>({ pull() {}, cancel });
    await expect(verifyRenderedDraftEvidence({ get: async () => ({ size: 1, body: stream }) }, f.expected, { timeoutMs: 20 }))
      .resolves.toEqual({ ok: false, reason: 'unavailable' });
    expect(cancel).toHaveBeenCalledOnce();
  });
  it('cancels on caller abort and refuses an already-aborted call before reading', async () => {
    const f = await fixture(); const controller = new AbortController(); const cancel = vi.fn();
    let entered!: () => void; const ready = new Promise<void>(resolve => { entered = resolve; });
    const get = vi.fn(async () => { entered(); return { size: 1, body: new ReadableStream<Uint8Array>({ pull() {}, cancel }) }; });
    const running = verifyRenderedDraftEvidence({ get }, f.expected, { signal: controller.signal });
    await ready; controller.abort();
    await expect(running).resolves.toEqual({ ok: false, reason: 'unavailable' });
    expect(cancel).toHaveBeenCalledOnce();
    get.mockClear();
    await expect(verifyRenderedDraftEvidence({ get }, f.expected, { signal: controller.signal })).resolves.toEqual({ ok: false, reason: 'unavailable' });
    expect(get).not.toHaveBeenCalled();
  });
  it('keeps admission bounded while timed-out storage gets remain unresolved, then recovers', async () => {
    const f = await fixture(); const settle: Array<(value: null) => void> = [];
    const get = vi.fn(() => new Promise<null>(resolve => { settle.push(resolve); }));
    const first = verifyRenderedDraftEvidence({ get }, f.expected, { timeoutMs: 20 });
    const second = verifyRenderedDraftEvidence({ get }, f.expected, { timeoutMs: 20 });
    await expect(first).resolves.toEqual({ ok: false, reason: 'unavailable' });
    await expect(second).resolves.toEqual({ ok: false, reason: 'unavailable' });
    await expect(verifyRenderedDraftEvidence({ get }, f.expected)).resolves.toEqual({ ok: false, reason: 'unavailable' });
    expect(get).toHaveBeenCalledTimes(RENDERED_EVIDENCE_LIMITS.concurrentPerInstance);
    settle.forEach(resolve => resolve(null));
    await new Promise(resolve => setTimeout(resolve, 0));
    await expect(verifyRenderedDraftEvidence(bucket(f.objects), f.expected)).resolves.toMatchObject({ ok: true });
  });
  it('cancels a body arriving after its get timed out', async () => {
    const f = await fixture(); const cancel = vi.fn();
    let settle!: (value: { size: number; body: ReadableStream<Uint8Array> }) => void;
    const pending = new Promise<{ size: number; body: ReadableStream<Uint8Array> }>(resolve => { settle = resolve; });
    await expect(verifyRenderedDraftEvidence({ get: () => pending }, f.expected, { timeoutMs: 20 })).resolves.toEqual({ ok: false, reason: 'unavailable' });
    settle({ size: 1, body: new ReadableStream({ cancel }, { highWaterMark: 0 }) });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(cancel).toHaveBeenCalledOnce();
    await expect(verifyRenderedDraftEvidence(bucket(f.objects), f.expected)).resolves.toMatchObject({ ok: true });
  });
  it.each([0, -1, 30_001, Infinity, NaN])('refuses invalid deadline %s', async timeoutMs => {
    const f = await fixture(); const get = vi.fn(bucket(f.objects).get);
    await expect(verifyRenderedDraftEvidence({ get }, f.expected, { timeoutMs })).resolves.toEqual({ ok: false, reason: 'invalid_request' });
    expect(get).not.toHaveBeenCalled();
  });
  it('bounds tiny-chunk streams as well as byte totals', async () => {
    const f = await fixture(); let pulls = 0; const size = RENDERED_EVIDENCE_LIMITS.chunksPerArtifact + 5;
    const stream = new ReadableStream<Uint8Array>({ pull(controller) {
      pulls++; if (pulls <= size) controller.enqueue(new Uint8Array([65])); else controller.close();
    } }, { highWaterMark: 0 });
    await expect(verifyRenderedDraftEvidence({ get: async () => ({ size, body: stream }) }, f.expected)).resolves.toMatchObject({ ok: false });
    expect(pulls).toBe(RENDERED_EVIDENCE_LIMITS.chunksPerArtifact + 1);
  });
  it.each(['draft', 'evidence', 'index', 'nested-escaped-key'])('rejects duplicate keys in %s', async target => {
    const f = await fixture();
    if (target === 'draft') {
      const text = JSON.stringify(f.draft).replace('"clientId":', '"clientId":"other","clientId":');
      const bytes = encoder.encode(text); f.objects.set(f.expected.artifactKey, bytes); f.evidence.source.sha256 = await digest(bytes);
    } else if (target === 'index' || target === 'nested-escaped-key') {
      const text = target === 'index'
        ? JSON.stringify(f.index).replace('"clientId":', '"clientId":"other","clientId":')
        : JSON.stringify(f.index).replace('"shown":"hero-a"', '"shown":"none","\\u0073hown":"hero-a"');
      const bytes = encoder.encode(text); f.objects.set(f.base + 'previews/index.json', bytes); f.evidence.index.sha256 = await digest(bytes);
    }
    const evidenceText = target === 'evidence'
      ? JSON.stringify(f.evidence).replace('"schemaVersion":1', '"schemaVersion":2,"schemaVersion":1') : JSON.stringify(f.evidence);
    const bytes = encoder.encode(evidenceText); f.objects.set(f.expected.resultReference, bytes); f.expected.resultDigest = await digest(bytes);
    await refused(f);
  });
  it('accepts escaped strings and repeated key names in separate objects', async () => {
    const f = await fixture(); f.report.limitations = ['{"passed":false,"passed":true}', 'quote: " and slash: \\'];
    f.evidence.limitations = f.report.limitations; await f.resign();
    await expect(verifyRenderedDraftEvidence(bucket(f.objects), f.expected)).resolves.toMatchObject({ ok: true });
  });

});
