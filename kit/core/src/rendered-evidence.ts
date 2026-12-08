import { z } from 'zod';

import { canonicalSerialize } from './compile/canonical-serialization.js';
import { PreviewIndexSchema } from './contracts/preview.js';
import {
  ExactPreviewIndexSchema,
  ExactRenderedEvidenceManifestSchema,
  ExactRenderedReportSchema,
  enumerateExactRenderedCoverage,
  exactRenderedCoverageKey,
  exactRenderedPagePath,
  type ExactRenderedCoverageTuple,
} from './contracts/rendered-coverage.js';
import { PassedRenderIdentitySchema, samePublicationSource, type PassedRenderIdentity } from './contracts/publication.js';
import { validateReviewTable } from './draft-review.js';
import type { RenderedZoneTest } from './pointer/operations.js';

/** R2-compatible, read-only objects. Sizes are checked before consuming bounded streams. */
export interface RenderedEvidenceBucket {
  get(key: string): Promise<{ size: number; body: ReadableStream<Uint8Array> } | null>;
}

/** Obtained from the protected job/result by a trusted caller, never an uploaded assertion. */
export interface RenderedEvidenceExpectation {
  jobId: string;
  compileJobId: string;
  clientId: string;
  tableVersion: string;
  sourceDigest: string;
  contentHash: string;
  artifactKey: string;
  serviceOutcome: 'succeeded' | 'failed' | 'unknown';
  validationStatus: 'passed' | 'failed' | 'unavailable';
  resultDigest: string;
  resultReference: string;
}

export type RenderedEvidenceResult =
  | { ok: true; artifact: {
    clientId: string; jobId: string; compileJobId: string; tableVersion: string;
    sourceDigest: string; contentHash: string; evidenceDigest: string;
    checkedAt: string; limitations: string[];
  } }
  | { ok: false; reason: 'invalid_request' | 'missing' | 'unavailable' | 'invalid' };

export interface ExactRenderedEvidenceExpectation {
  render: PassedRenderIdentity;
  serviceOutcome: 'succeeded' | 'failed' | 'unknown';
  validationStatus: 'passed' | 'failed' | 'unavailable';
  resultReference: string;
}

export type ExactRenderedEvidenceResult =
  | { ok: true; artifact: {
    render: PassedRenderIdentity;
    checkedAt: string;
    limitations: string[];
    coverage: ExactRenderedCoverageTuple[];
    renderedZoneTests: RenderedZoneTest[];
  } }
  | { ok: false; reason: 'invalid_request' | 'missing' | 'unavailable' | 'invalid' };

// Technical verifier bounds, not product limits. Reads are sequential; page buffers are discarded.
export const RENDERED_EVIDENCE_LIMITS = {
  artifactBytes: 2_000_000,
  totalBytes: 64_000_000,
  pages: 512,
  chunksPerArtifact: 65_536,
  timeoutMs: 30_000,
  concurrentPerInstance: 2,
  jsonDepth: 128,
} as const;
const hex = z.string().regex(/^[0-9a-f]{64}$/);
const segment = z.string().min(1).max(256).refine((value) =>
  value !== '.' && value !== '..' && !/[\/\\\u0000-\u001f\u007f]/.test(value));
const expectedSchema = z.object({
  jobId: z.uuid(), compileJobId: z.uuid(), clientId: segment, tableVersion: segment,
  sourceDigest: hex, contentHash: hex, artifactKey: z.string().max(1024),
  serviceOutcome: z.enum(['succeeded', 'failed', 'unknown']),
  validationStatus: z.enum(['passed', 'failed', 'unavailable']),
  resultDigest: hex, resultReference: z.string().max(1024),
}).strict();
const exactExpectedSchema = z.object({
  render: PassedRenderIdentitySchema,
  serviceOutcome: z.enum(['succeeded', 'failed', 'unknown']),
  validationStatus: z.enum(['passed', 'failed', 'unavailable']),
  resultReference: z.string().min(1).max(1024),
}).strict();
const digestPath = z.object({ path: z.string().min(1).max(1024), sha256: hex }).strict();
const limitations = z.array(z.string().min(1).max(2048)).max(64);
const evidenceSchema = z.object({
  schemaVersion: z.literal(1), complete: z.literal(true),
  kind: z.literal('compiled-draft-render-validation'), checkedAt: z.iso.datetime(),
  source: z.object({ clientId: segment, tableVersion: segment, contentHash: hex, sha256: hex }).strict(),
  report: digestPath, index: digestPath,
  previewPages: z.array(digestPath).min(1).max(RENDERED_EVIDENCE_LIMITS.pages), limitations,
}).strict();
const zoneSchema = PreviewIndexSchema.shape.pages.element.shape.zones.valueType.omit({ anchor: true }).strict();
const reportSchema = z.object({
  tableVersion: segment, contentHash: hex, checkedAt: z.iso.datetime(), passed: z.literal(true),
  renderedLayouts: z.number().int().positive().max(RENDERED_EVIDENCE_LIMITS.pages),
  layouts: z.array(z.object({
    pageType: segment, state: segment, arm: segment,
    zones: z.record(z.string(), zoneSchema),
    fallbacks: z.array(z.unknown()).max(0), axeViolations: z.array(z.unknown()).max(0),
    // Older immutable reports predate zone-content checks; present findings must be empty.
    emptyZones: z.array(z.string()).max(0).optional(), missingZones: z.array(z.string()).max(0).optional(),
  }).strict()).min(1).max(RENDERED_EVIDENCE_LIMITS.pages),
  unrenderable: z.array(z.unknown()).max(0), limitations,
}).strict();

type ReadResult = { ok: true; bytes: Uint8Array } | { ok: false; reason: 'missing' | 'unavailable' | 'invalid' };
interface Operation { signal: AbortSignal; deadline: number }
function cancel(body: ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array>): void {
  // An underlying source can stall cancellation too. Never wait for its cleanup promise.
  try { void body.cancel().catch(() => {}); } catch { /* best-effort release */ }
}
async function read(bucket: RenderedEvidenceBucket, key: string, budget: { remaining: number }, operation: Operation): Promise<ReadResult> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const expired = () => operation.signal.aborted || Date.now() >= operation.deadline;
  const abort = () => { if (reader) cancel(reader); };
  try {
    if (expired()) return { ok: false, reason: 'unavailable' };
    // A get with no cancellation API retains its admission slot until it settles.
    const object = await bucket.get(key);
    if (expired()) {
      if (object) cancel(object.body);
      return { ok: false, reason: 'unavailable' };
    }
    if (!object) return { ok: false, reason: 'missing' };
    const limit = Math.min(RENDERED_EVIDENCE_LIMITS.artifactBytes, budget.remaining);
    if (!Number.isSafeInteger(object.size) || object.size <= 0 || object.size > limit) {
      cancel(object.body);
      return { ok: false, reason: 'invalid' };
    }
    reader = object.body.getReader();
    operation.signal.addEventListener('abort', abort, { once: true });
    const bytes = new Uint8Array(object.size);
    let offset = 0;
    let chunks = 0;
    while (true) {
      if (expired()) return { ok: false, reason: 'unavailable' };
      const chunk = await reader.read();
      if (expired()) return { ok: false, reason: 'unavailable' };
      if (chunk.done) break;
      if (!(chunk.value instanceof Uint8Array) || chunk.value.byteLength === 0
        || ++chunks > RENDERED_EVIDENCE_LIMITS.chunksPerArtifact
        || chunk.value.byteLength > object.size - offset) return { ok: false, reason: 'invalid' };
      bytes.set(chunk.value, offset);
      offset += chunk.value.byteLength;
    }
    if (offset !== object.size) return { ok: false, reason: 'invalid' };
    budget.remaining -= offset;
    return { ok: true, bytes };
  } catch {
    return { ok: false, reason: 'unavailable' };
  } finally {
    operation.signal.removeEventListener('abort', abort);
    if (reader) { cancel(reader); reader.releaseLock(); }
  }
}
async function sha(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
function json(bytes: Uint8Array): unknown {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // JSON.parse validates grammar but discards duplicate keys. Scan object keys first,
    // decoding escapes so "passed" and "\\u0070assed" are the same key.
    const stack: Array<Set<string> | null> = [];
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === '{' || char === '[') {
        stack.push(char === '{' ? new Set() : null);
        if (stack.length > RENDERED_EVIDENCE_LIMITS.jsonDepth) return null;
      } else if (char === '}' || char === ']') {
        stack.pop();
      } else if (char === '"') {
        const start = i++;
        while (i < text.length && text[i] !== '"') {
          if (text[i] === '\\') i++;
          i++;
        }
        if (i >= text.length) return null;
        let next = i + 1;
        while (next < text.length && /[\t\r\n ]/.test(text[next]!)) next++;
        const keys = stack.at(-1);
        if (keys && text[next] === ':') {
          const key: string = JSON.parse(text.slice(start, i + 1));
          if (keys.has(key)) return null;
          keys.add(key);
        }
      }
    }
    return JSON.parse(text);
  } catch { return null; }
}
function confined(path: string): boolean {
  return !/[\\\u0000-\u001f\u007f]/.test(path)
    && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}
function pagePath(page: { pageType: string; state: string; arm: string }): string {
  const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(page.arm)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  return `previews/pages/${page.pageType}/${page.state}/arm-${encoded}.html`;
}
const tuple = (value: { pageType: string; state: string; arm: string }) => JSON.stringify([value.pageType, value.state, value.arm]);
const pair = (value: { pageType: string; state: string }) => JSON.stringify([value.pageType, value.state]);
const invalid = { ok: false, reason: 'invalid' } as const;

/**
 * Verifies bytes and identity only. This does not authenticate or execute a renderer,
 * independently inspect HTML, establish host-specific branch coverage, approve, or publish.
 */
async function verifyEvidence(
  bucket: RenderedEvidenceBucket,
  input: RenderedEvidenceExpectation,
  operation: Operation,
): Promise<RenderedEvidenceResult> {
  try {
    const request = expectedSchema.safeParse(input);
    if (!request.success || request.data.serviceOutcome !== 'succeeded' || request.data.validationStatus !== 'passed') {
      return { ok: false, reason: 'invalid_request' };
    }
    const expected = request.data;
    const prefix = `clients/${expected.clientId}/rendered-validation/${expected.jobId}/`;
    if (expected.resultReference !== `${prefix}evidence.json`
      || expected.artifactKey !== `clients/${expected.clientId}/drafts/${expected.tableVersion}.json`) {
      return { ok: false, reason: 'invalid_request' };
    }
    const budget = { remaining: RENDERED_EVIDENCE_LIMITS.totalBytes as number };
    const draftRead = await read(bucket, expected.artifactKey, budget, operation);
    if (!draftRead.ok) return draftRead;
    const draft = await validateReviewTable(json(draftRead.bytes), expected);
    if (!draft || draft.contentHash !== expected.contentHash || draft.builtFrom.approvedCopySet !== expected.sourceDigest) return invalid;
    const evidenceRead = await read(bucket, expected.resultReference, budget, operation);
    if (!evidenceRead.ok) return evidenceRead;
    if (await sha(evidenceRead.bytes) !== expected.resultDigest) return invalid;
    const evidence = evidenceSchema.safeParse(json(evidenceRead.bytes));
    if (!evidence.success || evidence.data.source.clientId !== expected.clientId
      || evidence.data.source.tableVersion !== expected.tableVersion
      || evidence.data.source.contentHash !== expected.contentHash
      || evidence.data.source.sha256 !== await sha(draftRead.bytes)) return invalid;
    const files = evidence.data;
    const paths = [files.report.path, files.index.path, ...files.previewPages.map((page) => page.path)];
    if (files.report.path !== 'rendered.json' || files.index.path !== 'previews/index.json'
      || paths.some((path) => !confined(path)) || new Set(paths).size !== paths.length
      || files.previewPages.some((page) => !/^previews\/pages\/[^/]+\/[^/]+\/arm-[A-Za-z0-9_-]+\.html$/.test(page.path))) return invalid;
  
    const reportRead = await read(bucket, prefix + files.report.path, budget, operation);
    if (!reportRead.ok) return reportRead;
    if (await sha(reportRead.bytes) !== files.report.sha256) return invalid;
    const report = reportSchema.safeParse(json(reportRead.bytes));
    if (!report.success || report.data.tableVersion !== expected.tableVersion || report.data.contentHash !== expected.contentHash
      || report.data.checkedAt !== files.checkedAt || report.data.renderedLayouts !== report.data.layouts.length
      || canonicalSerialize(report.data.limitations) !== canonicalSerialize(files.limitations)) return invalid;
    const indexRead = await read(bucket, prefix + files.index.path, budget, operation);
    if (!indexRead.ok) return indexRead;
    if (await sha(indexRead.bytes) !== files.index.sha256) return invalid;
    const indexRaw = json(indexRead.bytes);
    const index = PreviewIndexSchema.safeParse(indexRaw);
    if (!index.success || canonicalSerialize(indexRaw) !== canonicalSerialize(index.data)
      || index.data.clientId !== expected.clientId || index.data.tableVersion !== expected.tableVersion
      || index.data.contentHash !== expected.contentHash || index.data.renderedAt !== files.checkedAt
      || index.data.pages.length !== files.previewPages.length || index.data.pages.length !== report.data.layouts.length) return invalid;
  
    const reportTuples = new Map(report.data.layouts.map((layout) => [tuple(layout), layout]));
    const indexTuples = new Set(index.data.pages.map(tuple));
    const evidencePaths = new Set(files.previewPages.map((page) => page.path));
    const indexPaths = new Set(index.data.pages.map((page) => `previews/${page.path}`));
    if (reportTuples.size !== report.data.layouts.length || indexTuples.size !== index.data.pages.length
      || indexPaths.size !== index.data.pages.length) return invalid;
    const actualPairs = new Set<string>();
    for (const page of index.data.pages) {
      if (!segment.safeParse(page.pageType).success || !segment.safeParse(page.state).success || !segment.safeParse(page.arm).success) return invalid;
      const layout = reportTuples.get(tuple(page));
      const zones = Object.fromEntries(Object.entries(page.zones).map(([id, { anchor: _anchor, ...zone }]) => [id, zone]));
      if (!layout || canonicalSerialize(zones) !== canonicalSerialize(layout.zones)
        || !evidencePaths.has(`previews/${page.path}`) || pagePath(page) !== `previews/${page.path}`) return invalid;
      actualPairs.add(pair(page));
    }
    const expectedPairs = new Set(Object.entries(draft.rows).flatMap(([pageType, states]) =>
      Object.keys(states).map((state) => pair({ pageType, state }))));
    if (expectedPairs.size !== actualPairs.size || [...expectedPairs].some((value) => !actualPairs.has(value))) return invalid;
  
    // Read pages only after the entire metadata graph has passed; retain at most one page buffer.
    for (const page of files.previewPages) {
      const pageRead = await read(bucket, prefix + page.path, budget, operation);
      if (!pageRead.ok) return pageRead;
      if (await sha(pageRead.bytes) !== page.sha256) return invalid;
    }
    if (operation.signal.aborted || Date.now() >= operation.deadline) return { ok: false, reason: 'unavailable' };
    return { ok: true, artifact: {
      clientId: expected.clientId, jobId: expected.jobId, compileJobId: expected.compileJobId,
      tableVersion: expected.tableVersion, sourceDigest: expected.sourceDigest, contentHash: expected.contentHash,
      evidenceDigest: expected.resultDigest, checkedAt: files.checkedAt, limitations: [...files.limitations],
    } };
  } catch {
    return invalid;
  }
}

function sameKeys(expected: ReadonlySet<string>, actual: ReadonlySet<string>): boolean {
  return expected.size === actual.size && [...expected].every((key) => actual.has(key));
}

async function hashCanonical(value: unknown): Promise<string> {
  return sha(new TextEncoder().encode(canonicalSerialize(value)));
}

/**
 * Publication-grade verifier for evidence schema v2. Unlike the legacy reader,
 * this derives every accepted tuple and zone-test arm hash from the exact table.
 */
async function verifyExactEvidence(
  bucket: RenderedEvidenceBucket,
  input: ExactRenderedEvidenceExpectation,
  operation: Operation,
): Promise<ExactRenderedEvidenceResult> {
  try {
    const request = exactExpectedSchema.safeParse(input);
    if (!request.success || request.data.serviceOutcome !== 'succeeded' || request.data.validationStatus !== 'passed') {
      return { ok: false, reason: 'invalid_request' };
    }
    const expected = request.data;
    const { source } = expected.render;
    const prefix = `clients/${source.clientId}/rendered-validation/${expected.render.renderRequestId}/`;
    if (expected.resultReference !== `${prefix}evidence.json`) return { ok: false, reason: 'invalid_request' };

    const budget = { remaining: RENDERED_EVIDENCE_LIMITS.totalBytes as number };
    const draftRead = await read(bucket, source.artifactKey, budget, operation);
    if (!draftRead.ok) return draftRead;
    if (await sha(draftRead.bytes) !== source.rawSourceSha256) return invalid;
    const draft = await validateReviewTable(json(draftRead.bytes), source);
    if (!draft || draft.contentHash !== source.contentHash || draft.builtFrom.approvedCopySet !== source.sourceDigest) return invalid;

    const evidenceRead = await read(bucket, expected.resultReference, budget, operation);
    if (!evidenceRead.ok) return evidenceRead;
    if (await sha(evidenceRead.bytes) !== expected.render.evidenceDigest) return invalid;
    const evidenceRaw = json(evidenceRead.bytes);
    const evidence = ExactRenderedEvidenceManifestSchema.safeParse(evidenceRaw);
    if (!evidence.success || canonicalSerialize(evidenceRaw) !== canonicalSerialize(evidence.data)
      || !samePublicationSource(evidence.data.source, source)) return invalid;
    const files = evidence.data;
    const allPaths = [files.report.path, files.index.path, ...files.previewPages.map((page) => page.path)];
    if (files.report.path !== 'rendered.json' || files.index.path !== 'previews/index.json'
      || allPaths.some((path) => !confined(path)) || new Set(allPaths).size !== allPaths.length) return invalid;

    const reportRead = await read(bucket, prefix + files.report.path, budget, operation);
    if (!reportRead.ok) return reportRead;
    if (await sha(reportRead.bytes) !== files.report.sha256) return invalid;
    const reportRaw = json(reportRead.bytes);
    const report = ExactRenderedReportSchema.safeParse(reportRaw);
    if (!report.success || canonicalSerialize(reportRaw) !== canonicalSerialize(report.data)
      || !samePublicationSource(report.data.source, source)
      || report.data.checkedAt !== files.checkedAt
      || report.data.renderedLayouts !== report.data.layouts.length
      || canonicalSerialize(report.data.limitations) !== canonicalSerialize(files.limitations)) return invalid;

    const indexRead = await read(bucket, prefix + files.index.path, budget, operation);
    if (!indexRead.ok) return indexRead;
    if (await sha(indexRead.bytes) !== files.index.sha256) return invalid;
    const indexRaw = json(indexRead.bytes);
    const index = ExactPreviewIndexSchema.safeParse(indexRaw);
    if (!index.success || canonicalSerialize(indexRaw) !== canonicalSerialize(index.data)
      || !samePublicationSource(index.data.source, source)
      || index.data.renderedAt !== files.checkedAt) return invalid;

    const expectedCoverage = enumerateExactRenderedCoverage(draft);
    const expectedKeys = new Set(expectedCoverage.map(exactRenderedCoverageKey));
    const reportByKey = new Map(report.data.layouts.map((layout) => [exactRenderedCoverageKey(layout.tuple), layout]));
    const indexByKey = new Map(index.data.pages.map((page) => [exactRenderedCoverageKey(page.tuple), page]));
    const evidenceByKey = new Map(files.previewPages.map((page) => [exactRenderedCoverageKey(page.tuple), page]));
    if (expectedKeys.size !== expectedCoverage.length
      || reportByKey.size !== report.data.layouts.length
      || indexByKey.size !== index.data.pages.length
      || evidenceByKey.size !== files.previewPages.length
      || !sameKeys(expectedKeys, new Set(reportByKey.keys()))
      || !sameKeys(expectedKeys, new Set(indexByKey.keys()))
      || !sameKeys(expectedKeys, new Set(evidenceByKey.keys()))) return invalid;

    for (const tuple of expectedCoverage) {
      const key = exactRenderedCoverageKey(tuple);
      const reportLayout = reportByKey.get(key);
      const indexPage = indexByKey.get(key);
      const evidencePage = evidenceByKey.get(key);
      if (!reportLayout || !indexPage || !evidencePage
        || indexPage.path !== evidencePage.path
        || evidencePage.path !== exactRenderedPagePath(tuple)) return invalid;
      const zones = Object.fromEntries(Object.entries(indexPage.zones)
        .map(([id, { anchor: _anchor, ...zone }]) => [id, zone]));
      if (canonicalSerialize(zones) !== canonicalSerialize(reportLayout.zones)) return invalid;
    }

    const actualPageDigests = new Map<string, string>();
    for (const tuple of expectedCoverage) {
      const key = exactRenderedCoverageKey(tuple);
      const page = evidenceByKey.get(key)!;
      const pageRead = await read(bucket, prefix + page.path, budget, operation);
      if (!pageRead.ok) return pageRead;
      const digest = await sha(pageRead.bytes);
      if (digest !== page.sha256) return invalid;
      actualPageDigests.set(key, digest);
    }

    const renderedZoneTests: RenderedZoneTest[] = [];
    for (const definition of draft.zoneTests) {
      const armHashes: Record<string, { candidate: string; default: string }> = {};
      const states = Object.keys(draft.rows[definition.pageType] ?? {});
      if (!states.includes('unclear')) return invalid;
      for (const state of states) {
        const hashes = {} as { candidate: string; default: string };
        for (const arm of ['candidate', 'default'] as const) {
          const entries = expectedCoverage
            .filter((tuple): tuple is Extract<ExactRenderedCoverageTuple, { kind: 'zone-test' }> =>
              tuple.kind === 'zone-test' && tuple.testId === definition.testId && tuple.state === state && tuple.arm === arm)
            .map((tuple) => ({ variant: tuple.variant, htmlSha256: actualPageDigests.get(exactRenderedCoverageKey(tuple))! }))
            .sort((left, right) => left.variant.localeCompare(right.variant));
          hashes[arm] = await hashCanonical(entries);
        }
        armHashes[state] = hashes;
      }
      renderedZoneTests.push({
        testId: definition.testId,
        definitionHash: await hashCanonical(definition),
        armHashes,
      });
    }
    if (operation.signal.aborted || Date.now() >= operation.deadline) return { ok: false, reason: 'unavailable' };
    return {
      ok: true,
      artifact: {
        render: expected.render,
        checkedAt: files.checkedAt,
        limitations: [...files.limitations],
        coverage: expectedCoverage,
        renderedZoneTests,
      },
    };
  } catch {
    return invalid;
  }
}


export interface RenderedEvidenceOptions { signal?: AbortSignal; timeoutMs?: number }
let activeVerifications = 0;

/**
 * Bounded, fail-closed entry point. Admission is per loaded module/isolate, not fleet-wide.
 * A timed-out uncancellable bucket.get keeps its slot until it settles; further admission
 * fails unavailable instead of accumulating detached storage operations.
 */
export async function verifyRenderedDraftEvidence(
  bucket: RenderedEvidenceBucket,
  input: RenderedEvidenceExpectation,
  options: RenderedEvidenceOptions = {},
): Promise<RenderedEvidenceResult> {
  const timeoutMs = options.timeoutMs ?? RENDERED_EVIDENCE_LIMITS.timeoutMs;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > RENDERED_EVIDENCE_LIMITS.timeoutMs) {
    return { ok: false, reason: 'invalid_request' };
  }
  if (options.signal?.aborted || activeVerifications >= RENDERED_EVIDENCE_LIMITS.concurrentPerInstance) {
    return { ok: false, reason: 'unavailable' };
  }
  activeVerifications++;
  const controller = new AbortController();
  const abort = () => controller.abort();
  const operation = { signal: controller.signal, deadline: Date.now() + timeoutMs };
  let onAbort: () => void = () => {};
  const interrupted = new Promise<RenderedEvidenceResult>((resolve) => {
    onAbort = () => resolve({ ok: false, reason: 'unavailable' });
    controller.signal.addEventListener('abort', onAbort, { once: true });
  });
  options.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  const work = verifyEvidence(bucket, input, operation).finally(() => { activeVerifications--; });
  try {
    return await Promise.race([work, interrupted]);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
    controller.signal.removeEventListener('abort', onAbort);
  }
}

/** Exact schema-v2 qualification entry point. Legacy schema-v1 evidence cannot pass it. */
export async function verifyExactRenderedDraftEvidence(
  bucket: RenderedEvidenceBucket,
  input: ExactRenderedEvidenceExpectation,
  options: RenderedEvidenceOptions = {},
): Promise<ExactRenderedEvidenceResult> {
  const timeoutMs = options.timeoutMs ?? RENDERED_EVIDENCE_LIMITS.timeoutMs;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > RENDERED_EVIDENCE_LIMITS.timeoutMs) {
    return { ok: false, reason: 'invalid_request' };
  }
  if (options.signal?.aborted || activeVerifications >= RENDERED_EVIDENCE_LIMITS.concurrentPerInstance) {
    return { ok: false, reason: 'unavailable' };
  }
  activeVerifications++;
  const controller = new AbortController();
  const abort = () => controller.abort();
  const operation = { signal: controller.signal, deadline: Date.now() + timeoutMs };
  let onAbort: () => void = () => {};
  const interrupted = new Promise<ExactRenderedEvidenceResult>((resolve) => {
    onAbort = () => resolve({ ok: false, reason: 'unavailable' });
    controller.signal.addEventListener('abort', onAbort, { once: true });
  });
  options.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  const work = verifyExactEvidence(bucket, input, operation).finally(() => { activeVerifications--; });
  try {
    return await Promise.race([work, interrupted]);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
    controller.signal.removeEventListener('abort', onAbort);
  }
}
