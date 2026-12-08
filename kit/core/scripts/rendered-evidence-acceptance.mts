/** Local synthetic producer compatibility; never a real compile/service/authorization receipt. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { verifyRenderedDraftEvidence, type RenderedEvidenceExpectation } from '../src/rendered-evidence.js';

const [metadataPath, bundlePath, outputPath] = process.argv.slice(2);
if (!metadataPath || !bundlePath || !outputPath) throw Error('Usage: tsx scripts/rendered-evidence-acceptance.mts <synthetic-input.json> <bundle-dir> <receipt.json>');
const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const jobId = '4f0c1ebc-9ce0-4ac4-9fd3-fb0a4c63e721';
const compileJobId = '84ed4928-1eb8-450b-9b73-a31719f9c343';
const base = `clients/${metadata.clientId}/rendered-validation/${jobId}/`;
const evidence = JSON.parse(readFileSync(resolve(bundlePath, 'evidence.json'), 'utf8'));
const source = readFileSync(metadata.draftPath);
const artifactKey = `clients/${metadata.clientId}/drafts/${metadata.tableVersion}.json`;
const original = new Map<string, Buffer>([[artifactKey, source]]);
for (const path of ['evidence.json', evidence.report.path, evidence.index.path, ...evidence.previewPages.map((page: { path: string }) => page.path)]) {
  const file = resolve(bundlePath, path);
  assert(file.startsWith(resolve(bundlePath) + '/'), 'fixture path escaped bundle');
  original.set(base + path, readFileSync(file));
}
const before = [...original].map(([key, bytes]) => [key, hash(bytes)]);
const results = [];
for (const mode of ['valid', 'changed-page', 'extra-evidence-page', 'missing-table-pair', 'mismatched-zone', 'unknown-index-field', 'duplicate-index-path', 'limitations-mismatch']) {
  const objects = new Map(original);
  const files = structuredClone(evidence);
  const report = JSON.parse(objects.get(base + 'rendered.json')!.toString());
  const index = JSON.parse(objects.get(base + 'previews/index.json')!.toString());
  if (mode === 'changed-page') objects.set(base + files.previewPages[0].path, Buffer.from('altered'));
  if (mode === 'extra-evidence-page') {
    const path = 'previews/pages/home/deciding/arm-ZXh0cmE.html'; const bytes = Buffer.from('<html>extra</html>');
    objects.set(base + path, bytes); files.previewPages.push({ path, sha256: hash(bytes) });
  }
  if (mode === 'missing-table-pair') {
    const page = index.pages.find((p: { pageType: string; state: string }) => index.pages.filter((q: { pageType: string; state: string }) => q.pageType === p.pageType && q.state === p.state).length === 1);
    assert(page, 'fixture needs a pair with one arm');
    index.pages = index.pages.filter((q: unknown) => q !== page);
    report.layouts = report.layouts.filter((q: { pageType: string; state: string }) => !(q.pageType === page.pageType && q.state === page.state));
    report.renderedLayouts = report.layouts.length;
    files.previewPages = files.previewPages.filter((q: { path: string }) => q.path !== `previews/${page.path}`);
  }
  if (mode === 'mismatched-zone') {
    const name = Object.keys(report.layouts[0].zones)[0]!;
    report.layouts[0].zones[name].isDefault = !report.layouts[0].zones[name].isDefault;
  }
  if (mode === 'unknown-index-field') index.pages[0].contentHash = 'injected';
  if (mode === 'duplicate-index-path') index.pages[1].path = index.pages[0].path;
  if (mode === 'limitations-mismatch') report.limitations = [];
  if (!['valid', 'changed-page'].includes(mode)) {
    const reportBytes = Buffer.from(JSON.stringify(report)); const indexBytes = Buffer.from(JSON.stringify(index));
    objects.set(base + 'rendered.json', reportBytes); objects.set(base + 'previews/index.json', indexBytes);
    files.report.sha256 = hash(reportBytes); files.index.sha256 = hash(indexBytes);
    objects.set(base + 'evidence.json', Buffer.from(JSON.stringify(files)));
  }
  const expected: RenderedEvidenceExpectation = {
    jobId, compileJobId, clientId: metadata.clientId, tableVersion: metadata.tableVersion,
    sourceDigest: metadata.sourceDigest, contentHash: metadata.contentHash, artifactKey,
    serviceOutcome: 'succeeded', validationStatus: 'passed', resultDigest: hash(objects.get(base + 'evidence.json')!),
    resultReference: base + 'evidence.json',
  };
  const reads: string[] = [];
  const result = await verifyRenderedDraftEvidence({ get: async key => {
    reads.push(key); const bytes = objects.get(key);
    return bytes ? { size: bytes.byteLength, body: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } }) } : null;
  } }, expected);
  assert.equal(result.ok, mode === 'valid', mode);
  assert.equal(new Set(reads).size, reads.length, 'an object was read twice');
  if (result.ok) assert.deepEqual(result.artifact.limitations, evidence.limitations);
  results.push({ case: mode, result, readCount: reads.length });
}
assert.equal(hash(readFileSync(metadata.draftPath)), hash(source));
assert.deepEqual([...original].map(([key, bytes]) => [key, hash(bytes)]), before);
writeFileSync(outputPath, JSON.stringify({
  kind: 'Synthetic producer compatibility only; no live job, authenticated renderer, visual acceptance or human review',
  metadataPath, bundlePath, sourceSha256: hash(source), sourceUnchanged: true, objectsUnchanged: true, results,
}, null, 2) + '\n');
console.log(`Passed real producer compatibility and ${results.length - 1} negative cases; source unchanged.`);
