// Synthetic process-only smoke. The separate SQL journey proves job admission.
import { open, mkdir, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { createServer } from 'vite';
async function readBoundedRegularFile(path, limit) {
 const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
 try {
  const info = await file.stat();
  if (!info.isFile() || info.size < 1 || info.size > limit) throw new Error('saved replay input must be a bounded regular file');
  const buffer = Buffer.alloc(limit + 1);
  let length = 0;
  while (length < buffer.byteLength) {
   const { bytesRead } = await file.read(buffer, length, buffer.byteLength - length, null);
   if (bytesRead === 0) break;
   length += bytesRead;
  }
  if (length === 0 || length > limit) throw new Error('saved replay input exceeds the byte limit');
  return new Uint8Array(buffer.subarray(0, length));
 } finally { await file.close(); }
}
const output = process.env.AISLES_LOCAL_RENDERER_OUTPUT;
const immutableImageId = process.env.AISLES_RENDERER_IMAGE_ID;
if (!output || !/^sha256:[0-9a-f]{64}$/.test(immutableImageId ?? '')) throw new Error('Supply an empty AISLES_LOCAL_RENDERER_OUTPUT path and AISLES_RENDERER_IMAGE_ID');
const savedReplay = {
 tablePath: process.env.AISLES_LOCAL_RENDERER_TABLE_PATH,
 sourcePath: process.env.AISLES_LOCAL_RENDERER_SOURCE_PATH,
 compileJobId: process.env.AISLES_LOCAL_RENDERER_COMPILE_JOB_ID
};
const savedReplayValues = Object.values(savedReplay);
if (savedReplayValues.some(Boolean) && savedReplayValues.some(value => !value)) {
 throw new Error('AISLES_LOCAL_RENDERER_TABLE_PATH, AISLES_LOCAL_RENDERER_SOURCE_PATH, and AISLES_LOCAL_RENDERER_COMPILE_JOB_ID must be supplied together');
}
if (savedReplay.compileJobId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(savedReplay.compileJobId)) {
 throw new Error('AISLES_LOCAL_RENDERER_COMPILE_JOB_ID must be a UUID');
}
const proof = resolve(output);
await mkdir(proof, { mode: 0o700 });
const vite = await createServer({ root: process.cwd(), configFile: false, resolve: { alias: { $lib: resolve('src/lib') } }, server: { middlewareMode: true }, appType: 'custom' });
try {
 const { DockerRendererProcess } = await vite.ssrLoadModule('/renderer/local-process.ts');
 const { compileSourceKey, verifyCompileSource, COMPILE_SOURCE_MAX_BYTES } = await vite.ssrLoadModule('aisles-core/compile-jobs');
 const { LayoutTableSchema, hashLayoutTable, verifyExactRenderedDraftEvidence, RENDERED_EVIDENCE_LIMITS } = await vite.ssrLoadModule('aisles-core');
 const fixture = savedReplay.tablePath ? null : (await vite.ssrLoadModule('/src/lib/validation/fixtures/saved-source.ts')).savedSourceFixture(source => { for (const copy of source.copyVariants) if (copy.slot.pageType === 'home' && copy.slot.zoneId === 'hero' && copy.slot.slotId === 'headline') copy.text = 'SYNTHETIC SAVED COPY PROBE'; });
 const bytes = savedReplay.tablePath ? await readBoundedRegularFile(savedReplay.tablePath, RENDERED_EVIDENCE_LIMITS.artifactBytes) : fixture.draft;
 const snapshot = savedReplay.sourcePath ? await readBoundedRegularFile(savedReplay.sourcePath, COMPILE_SOURCE_MAX_BYTES) : fixture.snapshot;
 const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
 const draft = LayoutTableSchema.parse(raw);
 const { contentHash: _contentHash, ...withoutHash } = draft;
 if (hashLayoutTable(withoutHash) !== draft.contentHash) throw new Error('saved table contentHash does not match Core canonical content');
 const verifiedSource = await verifyCompileSource(snapshot, draft);
 if (!verifiedSource) throw new Error('saved source snapshot does not match the exact table identity');
 const job = randomUUID(), claim = randomUUID(), attempt = randomUUID();
 const key = `clients/${draft.clientId}/drafts/${draft.tableVersion}.json`;
 const sourceDigest = draft.builtFrom.approvedCopySet;
 const compileJobId = savedReplay.compileJobId ?? randomUUID();
 const input = { job_id: job, claim_id: claim, compile_job_id: compileJobId, client_id: draft.clientId, table_version: draft.tableVersion, source_digest: sourceDigest, content_hash: draft.contentHash, artifact_key: key, renderer_version: 'local-proof-v1', capability_reference: savedReplay.tablePath ? 'saved-file-direct-process-only' : 'synthetic-local-process-only', status: 'held', claimed_at: new Date().toISOString() };
 const renderer = new DockerRendererProcess(immutableImageId, proof, { get: async k => k === key ? bytes : k === compileSourceKey(draft.clientId, sourceDigest) ? snapshot : null });
 const started = Date.now();
 try {
  const files = await renderer.render(input, attempt, new AbortController().signal);
  const stopped = await renderer.confirmedStopped();
  const sourceCopyObserved = savedReplay.tablePath ? null : files.some(file => file.path.endsWith('.html') && new TextDecoder().decode(file.bytes).includes('SYNTHETIC SAVED COPY PROBE'));
  if (sourceCopyObserved === false) throw new Error('saved source copy was not rendered');
  let exactEvidence = null;
  let changedPageCheck = null;
  let changedPageRejected = null;
  if (savedReplay.tablePath) {
   const prefix = `clients/${draft.clientId}/rendered-validation/${job}/`;
   const stored = new Map([[key, bytes], ...files.map(file => [`${prefix}${file.path}`, file.bytes])]);
   const evidence = stored.get(`${prefix}evidence.json`);
   if (!evidence) throw new Error('renderer did not return exact evidence');
   const expectation = {
    render: { source: { clientId: draft.clientId, compileJobId, tableVersion: draft.tableVersion, contentHash: draft.contentHash, sourceDigest, artifactKey: key, rawSourceSha256: createHash('sha256').update(bytes).digest('hex') }, renderRequestId: job, evidenceDigest: createHash('sha256').update(evidence).digest('hex') },
    serviceOutcome: 'succeeded', validationStatus: 'passed', resultReference: `${prefix}evidence.json`
   };
   const bucket = { get: async path => {
    const value = stored.get(path);
    return value ? { size: value.byteLength, body: new ReadableStream({ start(controller) { controller.enqueue(value); controller.close(); } }) } : null;
   } };
   exactEvidence = await verifyExactRenderedDraftEvidence(bucket, expectation);
   if (!exactEvidence.ok) throw new Error(`Core exact evidence verification failed: ${exactEvidence.reason}`);
   const page = files.find(file => file.path.startsWith('previews/pages/'));
   if (!page) throw new Error('renderer returned no preview page for changed-page negative control');
   stored.set(`${prefix}${page.path}`, new Uint8Array([...page.bytes, 0x20]));
   changedPageCheck = await verifyExactRenderedDraftEvidence(bucket, expectation);
   changedPageRejected = !changedPageCheck.ok && changedPageCheck.reason === 'invalid';
   if (!changedPageRejected) throw new Error(`Core changed-page control did not prove rejection: ${changedPageCheck.ok ? 'accepted' : changedPageCheck.reason}`);
  }
  const receipt = { passed: stopped && sourceCopyObserved !== false && (exactEvidence?.ok ?? true) && (changedPageRejected ?? true), sourceCopyObserved, exactEvidence, changedPageCheck, changedPageRejected, sourceDigest, inputClass: savedReplay.tablePath ? 'exact saved-file direct process replay; no SQL admission or hosted acceptance' : 'synthetic direct process smoke; no SQL job claim', imageId: immutableImageId, jobId: job, compileJobId, attemptId: attempt, elapsedMs: Date.now()-started, confirmedStopped: stopped, files: files.map(f => ({ path: f.path, bytes: f.bytes.byteLength, sha256: createHash('sha256').update(f.bytes).digest('hex') })) };
  await writeFile(`${proof}/receipt.json`, JSON.stringify(receipt,null,2)+'\n');
  console.log(JSON.stringify({ passed: receipt.passed, inputClass: receipt.inputClass, exactEvidence: receipt.exactEvidence?.ok ?? null, changedPageRejected: receipt.changedPageRejected, files: files.length, elapsedMs: receipt.elapsedMs, confirmedStopped: stopped }));
  if (!stopped) process.exitCode = 1;
 } catch (error) {
  await writeFile(`${proof}/failure.txt`, String(error));
  throw error;
 }
} finally { await vite.close(); }
