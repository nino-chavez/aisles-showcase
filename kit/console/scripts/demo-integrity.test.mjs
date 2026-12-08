import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const frozenBuilds = {
	console: { sourceSha256: 'a'.repeat(64), dependenciesSha256: 'b'.repeat(64), buildSha256: 'c'.repeat(64) },
	storefront: { sourceSha256: 'd'.repeat(64), dependenciesSha256: 'e'.repeat(64), buildSha256: 'f'.repeat(64) },
};

test('a successful frozen replay receipt binds the actual prepared builds once', async () => {
	const { bindPreparedSources } = await import('./demo-integrity.mjs');
	const receipt = { sources: { consoleWorkerSha256: 'worker' } };
	bindPreparedSources({ receipt, expectedBuilds: frozenBuilds, actualBuilds: structuredClone(frozenBuilds), preparedIntegritySha256: sha256(JSON.stringify(frozenBuilds)) });
	assert.deepEqual(receipt.sources.frozenBuilds, frozenBuilds);
	assert.equal(receipt.sources.preparedIntegritySha256, sha256(JSON.stringify(receipt.sources.frozenBuilds)));
	assert.equal(receipt.sources.consoleWorkerSha256, 'worker');
});

test('SIGUSR2 during a never-ready startup writes the stopped receipt after bounded cleanup', async () => {
	const root = mkdtempSync(join(tmpdir(), 'aisles-demo-stop-'));
	const receipt = join(root, 'receipt.json');
	const sentinel = join(root, 'cleanup-sentinel');
	const ready = join(root, 'startup-ready');
	const child = join(root, 'never-ready.mjs');
	const holdModule = new URL('./demo-hold.mjs', import.meta.url).href;
	writeFileSync(child, `import { createDemoHold, runDemoLifecycle } from ${JSON.stringify(holdModule)};
import { writeFile } from 'node:fs/promises';
const hold = createDemoHold();
process.on('SIGUSR2', () => hold.requestStop('SIGUSR2'));
const keepAlive = setInterval(() => {}, 1_000);
runDemoLifecycle({
  hold,
  start: async ({ signal }) => { await new Promise(resolve => setTimeout(resolve, 50)); await writeFile(${JSON.stringify(ready)}, 'ready'); return new Promise(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }); }); },
  cleanup: async () => { clearInterval(keepAlive); await writeFile(${JSON.stringify(sentinel)}, 'closed'); },
  writeReceipt: async result => { await writeFile(${JSON.stringify(receipt)}, JSON.stringify(result)); },
  cleanupTimeoutMs: 1_000,
}).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
`);
	chmodSync(child, 0o600);
	const childProcess = spawn(globalThis.process.execPath, [child], { stdio: 'ignore' });
	const exited = new Promise((resolveExit, reject) => { childProcess.once('error', reject); childProcess.once('exit', (code, signal) => resolveExit({ code, signal })); });
	const deadline = Date.now() + 2_000;
	while (!existsSync(ready) && Date.now() < deadline) await new Promise(resolveDelay => setTimeout(resolveDelay, 10));
	assert.equal(existsSync(ready), true, 'never-ready startup installed its SIGUSR2 handler');
	childProcess.kill('SIGUSR2');
	let timer;
	const result = await Promise.race([
		exited,
		new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('startup stop did not settle within 15 seconds')), 15_000); }),
	]);
	clearTimeout(timer);
	assert.deepEqual(result, { code: 0, signal: null });
	assert.equal(readFileSync(sentinel, 'utf8'), 'closed');
	assert.deepEqual(JSON.parse(readFileSync(receipt, 'utf8')), { outcome: 'stopped', stopSignal: 'SIGUSR2' });
});


test('local Wrangler state may change while source and dependency tampering remain detectable', async () => {
	const { frozenBuildFingerprints } = await import('./demo-integrity.mjs');
	const root = mkdtempSync(join(tmpdir(), 'aisles-integrity-state-'));
	for (const path of ['node_modules/dependency', '.svelte-kit/cloudflare', '.wrangler/state']) mkdirSync(join(root, path), { recursive: true });
	writeFileSync(join(root, 'source.mjs'), 'source');
	writeFileSync(join(root, 'node_modules/dependency/index.mjs'), 'dependency');
	writeFileSync(join(root, '.svelte-kit/cloudflare/_worker.js'), 'worker');
	const baseline = await frozenBuildFingerprints(root);
	writeFileSync(join(root, '.wrangler/state/runtime.json'), 'generated runtime state');
	assert.deepEqual(await frozenBuildFingerprints(root), baseline);
	writeFileSync(join(root, 'source.mjs'), 'changed source');
	assert.notEqual((await frozenBuildFingerprints(root)).sourceSha256, baseline.sourceSha256);
	writeFileSync(join(root, 'node_modules/dependency/index.mjs'), 'changed dependency');
	assert.notEqual((await frozenBuildFingerprints(root)).dependenciesSha256, baseline.dependenciesSha256);
});
