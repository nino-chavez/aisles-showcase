import { mkdtemp, readFile, readdir, writeFile, lstat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join, resolve, sep } from 'node:path';

// Plain Node cannot load TypeScript exports from node_modules. Bake the pinned
// Core values into the image through the same Vite loader used by local proofs.
const limitsFile = new URL('./renderer-core-limits.json', import.meta.url);
if (process.argv[2] === '--write-core-limits') {
 const { createServer } = await import('vite');
 const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false }, appType: 'custom' });
 try {
  const { RENDERED_EVIDENCE_LIMITS } = await vite.ssrLoadModule('aisles-core');
  const { COMPILE_SOURCE_MAX_BYTES } = await vite.ssrLoadModule('aisles-core/compile-jobs');
  await writeFile(limitsFile, JSON.stringify({ rendered: RENDERED_EVIDENCE_LIMITS, compileSourceBytes: COMPILE_SOURCE_MAX_BYTES }), { mode: 0o444 });
 } finally { await vite.close(); }
 process.exit(0);
}
const limits = JSON.parse(await readFile(limitsFile, 'utf8'));
const maxInput = limits.rendered.artifactBytes;
const maxSource = limits.compileSourceBytes;
const maxFile = limits.rendered.artifactBytes;
const maxTotal = limits.rendered.totalBytes;
const maxFiles = limits.rendered.pages + 3;
let entries = 0;
process.on('uncaughtException', error => { process.stderr.write(String(error.message).slice(-16_384)); process.exit(1); });
const input = await readStdin();
const request = JSON.parse(input);
if (!request || typeof request.table !== 'string' || typeof request.source !== 'string' || !request.identity || typeof request.identity !== 'object') throw new Error('invalid_renderer_request');
const table = decode(request.table), source = decode(request.source);
if (table.byteLength < 1 || source.byteLength < 1 || table.byteLength > maxInput || source.byteLength > maxSource) throw new Error('renderer_input_limit');
const root = await mkdtemp('/tmp/renderer-');
await writeFile(`${root}/table.json`, table, { mode: 0o400 }); await writeFile(`${root}/source.json`, source, { mode: 0o400 });
// The existing renderer command creates and owns its output directory.
const out = `${root}/out`;
const result = await run(['npm', 'run', 'validate:rendered', '--', '--testTimeout=300000'], {
 VALIDATE_MODE: 'saved-source', VALIDATE_TABLE: `${root}/table.json`, VALIDATE_SOURCE: `${root}/source.json`, VALIDATE_OUT: out,
 VALIDATE_CLIENT_ID: identity('clientId'), VALIDATE_COMPILE_JOB_ID: identity('compileJobId'), VALIDATE_TABLE_VERSION: identity('tableVersion'), VALIDATE_CONTENT_HASH: identity('contentHash'), VALIDATE_SOURCE_DIGEST: identity('sourceDigest'),
});
if (result !== 0) throw new Error('renderer_validation_failed');
let fileCount = 0, total = 0, evidence = false;
for await (const location of walk(resolve(out), resolve(out))) {
 const info = await lstat(location);
 if (fileCount >= maxFiles || info.size < 1 || info.size > maxFile || (total += info.size) > maxTotal) throw new Error(`renderer_output_limit:${info.size}:${total}`);
 const bytes = await readFile(location); if (bytes.byteLength !== info.size) throw new Error('renderer_output_changed');
 const path = location.slice(resolve(out).length + 1); evidence ||= path === 'evidence.json'; fileCount++;
 await output({ path, bytes: bytes.toString('base64') });
}
if (!evidence) throw new Error('renderer_output_incomplete');
await output({ complete: true, files: fileCount, total });
async function output(value) { if (!process.stdout.write(JSON.stringify(value) + '\n')) await once(process.stdout, 'drain'); }
function identity(key) { const value = request.identity[key]; if (typeof value !== 'string' || !value || value.length > 256) throw new Error('invalid_renderer_identity'); return value; }
function decode(value) { const bytes = Buffer.from(value, 'base64'); if (bytes.toString('base64') !== value) throw new Error('invalid_renderer_bytes'); return bytes; }
async function readStdin() { const chunks = []; let size = 0; for await (const chunk of process.stdin) { size += chunk.length; if (size > Math.ceil((maxInput + maxSource) * 4 / 3) + 4096) throw new Error('renderer_request_limit'); chunks.push(chunk); } return Buffer.concat(chunks).toString('utf8'); }
async function* walk(directory, root, depth = 0) { if (depth > 16) throw new Error('renderer_output_limit'); for (const entry of await readdir(directory, { withFileTypes: true })) { if (++entries > maxFiles * 4) throw new Error('renderer_output_limit'); const location = join(directory, entry.name), info = await lstat(location); if (info.isSymbolicLink()) throw new Error('unsafe_renderer_output'); if (entry.isDirectory()) yield* walk(location, root, depth + 1); else if (entry.isFile() && location.startsWith(`${root}${sep}`)) yield location; else throw new Error('unsafe_renderer_output'); } }
function run(command, env) { return new Promise((resolveRun, reject) => { const child = spawn(command[0], command.slice(1), { cwd: '/app', env: { PATH: process.env.PATH, HOME: '/tmp', ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); let diagnostics = ''; const collect = chunk => { diagnostics = (diagnostics + chunk.toString('utf8')).slice(-16_384); }; child.stderr.on('data', collect); child.stdout.on('data', collect); child.once('error', reject); child.once('close', code => code === 0 ? resolveRun(code) : reject(new Error(`renderer_validation_failed:${diagnostics}`))); }); }
