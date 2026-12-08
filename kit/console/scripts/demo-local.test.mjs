import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import test from 'node:test';

const SCRIPT = new URL('./demo-local.mjs', import.meta.url).pathname;
const root = mkdtempSync(join(tmpdir(), 'aisles-demo-local-'));
function shell(path, text) { writeFileSync(path, `#!/bin/sh\n${text}\n`); chmodSync(path, 0o755); }
function exec(command, args, options = {}) { return spawnSync(command, args, { encoding: 'utf8', input: '', timeout: 20_000, ...options }); }
function repo(name, extraBytes = 0) {
	const path = join(root, name); mkdirSync(path, { recursive: true }); exec('git', ['init', '-q', path]); exec('git', ['-C', path, 'config', 'user.email', 'test@example.test']); exec('git', ['-C', path, 'config', 'user.name', 'Test']);
	mkdirSync(join(path, 'vendor'), { recursive: true }); writeFileSync(join(path, 'vendor', 'aisles-core-test.tgz'), 'core');
	writeFileSync(join(path, 'package.json'), JSON.stringify({ name, type: 'module', dependencies: { 'aisles-core': 'file:vendor/aisles-core-test.tgz' }, scripts: { check: 'true', test: 'true', build: 'true' } }));
	writeFileSync(join(path, 'package-lock.json'), JSON.stringify({ name, lockfileVersion: 3 }));
	if (name.includes('storefront')) { mkdirSync(join(path, 'src/lib/brands/kibble'), { recursive: true }); writeFileSync(join(path, 'src/lib/brands/kibble/brand.server.ts'), "export const kibbleBrand = {\n\tid: 'kibble',\n\tclientId: 'kibble-and-co',\n};\n"); }
	else { mkdirSync(join(path, 'supabase/migrations'), { recursive: true }); mkdirSync(join(path, '.artifacts'), { recursive: true }); writeFileSync(join(path, '.artifacts/dependencies-ready'), 'test'); writeFileSync(join(path, 'supabase/migrations/001.sql'), 'select 1;'); }
	if (extraBytes) writeFileSync(join(path, 'large.bin'), Buffer.alloc(extraBytes, 7));
	exec('git', ['-C', path, 'add', '.']); exec('git', ['-C', path, 'commit', '-qm', 'fixture']); return path;
}
function binDir() {
	const path = join(root, 'bin'); mkdirSync(path, { recursive: true });
	shell(join(path, 'docker'), 'printf "sha256:6a0a51576d6ee7d35f53f4cb87b266e7c566e06afbe9e05af87cfd2784e47cd7\\n"');
	shell(join(path, 'npm'), 'mkdir -p node_modules .svelte-kit/cloudflare; if [ "$1" = run ] && [ "$2" = build ]; then printf "export default {}\\n" > .svelte-kit/cloudflare/_worker.js; fi; exit 0');
	shell(join(path, 'lsof'), 'printf "n%s\\n" "$AISLES_TEST_CWD"');
	shell(join(path, 'ps'), 'printf "node scripts/release-app-run.mjs\\n"');
	shell(join(path, 'supabase'), 'if [ "$1" = start ]; then exit 0; fi; if [ "$1" = status ]; then printf "API_URL=http://127.0.0.1:55482\\nDB_URL=postgres://postgres:local@127.0.0.1:55481/postgres\\nSERVICE_ROLE_KEY=private\\nPUBLISHABLE_KEY=public\\n"; fi; exit 0');
	return path;
}
function call(args, env = {}) { return exec(process.execPath, [SCRIPT, ...args], { env: { ...process.env, ...env } }); }

test('prepare streams a >1MB archive, creates independent dependencies, and is idempotent', () => {
	const consoleRepo = repo('aisles-console', 1_200_000); const storefrontRepo = repo('aisles-storefront'); const output = join(root, 'output'); const bins = binDir();
	const env = { AISLES_DEMO_LOCAL_BIN_DIR: bins };
	const args = ['prepare', '--console-source', consoleRepo, '--storefront-source', storefrontRepo, '--output-root', output];
	const first = call(args, env); assert.equal(first.status, 0, first.stderr);
	const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'))); assert.deepEqual(manifest.console, { url: 'http://127.0.0.1:18797', port: 18797 }); assert.equal(manifest.auth.url, 'http://127.0.0.1:55482'); assert.ok(manifest.evidencePaths.length > 0); assert.equal(manifest.runtimeStatusFile, 'runtime/local-status.json');
	assert.equal(statSync(join(output, 'runtime/local-status.json')).mode & 0o777, 0o600); assert.equal(statSync(join(output, 'console/node_modules')).isSymbolicLink(), false); assert.equal(readFileSync(join(output, 'storefront/src/lib/brands/kibble/brand.server.ts'), 'utf8').match(/clientId/g).length, 1);
	const second = call(args, env); assert.equal(second.status, 0, second.stderr);
});

test('negative control: dirty tracked input needs an explicit named commit', () => {
	const consoleRepo = repo('dirty-console'); const storefrontRepo = repo('dirty-storefront'); writeFileSync(join(consoleRepo, 'package.json'), '{}');
	const result = call(['prepare', '--console-source', consoleRepo, '--storefront-source', storefrontRepo, '--output-root', join(root, 'dirty-output')], { AISLES_DEMO_LOCAL_BIN_DIR: binDir() });
	assert.notEqual(result.status, 0); assert.match(result.stderr, /dirty tracked input/);
});

test('an early runner failure writes a failure receipt and releases its lease', () => {
	const consoleRepo = repo('early-console'); const storefrontRepo = repo('early-storefront'); const output = join(root, 'early-output');
	mkdirSync(join(consoleRepo, 'scripts'));
	writeFileSync(join(consoleRepo, 'scripts/release-app-run.mjs'), 'process.exit(23);\n');
	exec('git', ['-C', consoleRepo, 'add', '.']); exec('git', ['-C', consoleRepo, 'commit', '-qm', 'early failure fixture']);
	const env = { AISLES_DEMO_LOCAL_BIN_DIR: binDir() };
	const prepared = call(['prepare', '--console-source', consoleRepo, '--storefront-source', storefrontRepo, '--output-root', output], env);
	assert.equal(prepared.status, 0, prepared.stderr);
	const result = call(['replay', '--output-root', output], env);
	assert.equal(result.status, 1, result.stderr);
	assert.equal(existsSync(join(output, 'replay.lease.json')), false);
	assert.equal(JSON.parse(readFileSync(join(output, 'live-demo.status.json'))).state, 'failed');
	const run = readdirSync(join(output, 'evidence'))[0];
	const receipt = JSON.parse(readFileSync(join(output, 'evidence', run, 'receipt.json')));
	assert.equal(receipt.outcome, 'failed'); assert.equal(receipt.result.code, 23);
});

test('negative control: replay refuses a changed frozen source before it starts a runner', () => {
	const consoleRepo = repo('source-console'); const storefrontRepo = repo('source-storefront'); const output = join(root, 'source-output'); const env = { AISLES_DEMO_LOCAL_BIN_DIR: binDir() };
	const prepared = call(['prepare', '--console-source', consoleRepo, '--storefront-source', storefrontRepo, '--output-root', output], env); assert.equal(prepared.status, 0, prepared.stderr);
	writeFileSync(join(output, 'console', 'supabase/migrations/001.sql'), 'select 2;');
	const replay = call(['replay', '--output-root', output], env);
	assert.notEqual(replay.status, 0); assert.match(replay.stderr, /source, installed dependencies, or served build/);
	assert.equal(existsSync(join(output, 'replay.lease.json')), false);
});

test('negative control: replay refuses changed installed package code before it starts a runner', () => {
	const consoleRepo = repo('dependency-console'); const storefrontRepo = repo('dependency-storefront'); const output = join(root, 'dependency-output'); const env = { AISLES_DEMO_LOCAL_BIN_DIR: binDir() };
	const prepared = call(['prepare', '--console-source', consoleRepo, '--storefront-source', storefrontRepo, '--output-root', output], env); assert.equal(prepared.status, 0, prepared.stderr);
	writeFileSync(join(output, 'console', 'node_modules', 'tampered-package.js'), 'export default 2;');
	const replay = call(['replay', '--output-root', output], env);
	assert.notEqual(replay.status, 0); assert.match(replay.stderr, /source, installed dependencies, or served build/);
	assert.equal(existsSync(join(output, 'replay.lease.json')), false);
});

test('stop resolves cwd aliases, refuses a foreign cwd, and releases the owned child lease', async () => {
	const consoleRepo = repo('stopping-console'); const storefrontRepo = repo('stopping-storefront'); const output = join(root, 'stopping-output'); const alias = join(root, 'stopping-alias'); symlinkSync(output, alias, 'dir'); const env = { AISLES_DEMO_LOCAL_BIN_DIR: binDir(), AISLES_TEST_CWD: join(alias, 'console') };
	mkdirSync(join(consoleRepo, 'scripts'));
	writeFileSync(join(consoleRepo, 'scripts/release-app-run.mjs'), "import { writeFile } from 'node:fs/promises'; process.on('SIGUSR2', async () => { await writeFile(process.env.AISLES_ACCEPTANCE_OUTPUT + '/receipt.json', JSON.stringify({ outcome: 'stopped', cleanup: ['fixture cleanup'] })); process.exit(0); }); setInterval(() => {}, 1000);\n");
	exec('git', ['-C', consoleRepo, 'add', '.']); exec('git', ['-C', consoleRepo, 'commit', '-qm', 'startup stop fixture']);
	const prepared = call(['prepare', '--console-source', consoleRepo, '--storefront-source', storefrontRepo, '--output-root', output], env); assert.equal(prepared.status, 0, prepared.stderr);
	const replay = spawn(process.execPath, [SCRIPT, 'replay', '--output-root', output], { env: { ...process.env, ...env }, stdio: 'pipe' });
	const deadline = Date.now() + 2_000;
	while (Date.now() < deadline) {
		if (existsSync(join(output, 'live-demo.status.json')) && JSON.parse(readFileSync(join(output, 'live-demo.status.json'))).runner?.pid) break;
		await new Promise(resolveDelay => setTimeout(resolveDelay, 20));
	}
	assert.ok(JSON.parse(readFileSync(join(output, 'live-demo.status.json'))).runner?.pid, 'runner started before stop');
	const refused = call(['stop', '--output-root', output], { ...env, AISLES_TEST_CWD: storefrontRepo }); assert.notEqual(refused.status, 0); assert.match(refused.stderr, /cannot prove it owns/);
	const status = call(['stop', '--output-root', output], env); assert.equal(status.status, 0, status.stderr);
	await new Promise((resolveExit, reject) => { replay.once('error', reject); replay.once('exit', resolveExit); });
	assert.equal(existsSync(join(output, 'replay.lease.json')), false);
	assert.equal(JSON.parse(readFileSync(join(output, 'live-demo.status.json'))).state, 'stopped');
});

test('negative control: a held replay lease and over-limit hold are refused without a runtime', () => {
	const output = join(root, 'lease-output'); mkdirSync(join(output, 'runtime'), { recursive: true }); writeFileSync(join(output, 'replay.lease.json'), '{}');
	const projectId = `aisles-local-${(awaitableSha(output)).slice(0, 16)}`;
	writeFileSync(join(output, 'manifest.json'), JSON.stringify({ schemaVersion: 1 })); writeFileSync(join(output, 'live-demo.status.json'), JSON.stringify({ state: 'prepared' }));
	writeFileSync(join(output, 'runtime/local-status.json'), JSON.stringify({ owner: { outputRoot: output, projectId }, API_URL: 'http://127.0.0.1:55482', DB_URL: 'postgres://postgres:local@127.0.0.1:55481/postgres' }));
	let result = call(['replay', '--output-root', output, '--hold-ms', '3600001']); assert.notEqual(result.status, 0); assert.match(result.stderr, /3600000/);
	result = call(['replay', '--output-root', output]); assert.notEqual(result.status, 0); assert.match(result.stderr, /lease/);
});

function awaitableSha(value) { return createHash('sha256').update(value).digest('hex'); }

test('negative control: replay refuses a hosted runtime before launching a child', () => {
	const output = join(root, 'hosted-output'); mkdirSync(join(output, 'runtime'), { recursive: true });
	writeFileSync(join(output, 'manifest.json'), '{}'); writeFileSync(join(output, 'live-demo.status.json'), JSON.stringify({ state: 'prepared' }));
	writeFileSync(join(output, 'runtime/local-status.json'), JSON.stringify({ owner: { outputRoot: output }, API_URL: 'https://project.supabase.co' }));
	const result = call(['replay', '--output-root', output]); assert.notEqual(result.status, 0); assert.match(result.stderr, /owned local Auth runtime/);
});

test('negative control: prepare refuses a busy local runtime port', async () => {
	const consoleRepo = repo('busy-console'); const storefrontRepo = repo('busy-storefront'); const server = createServer();
	await new Promise(resolveListen => server.listen(55481, '127.0.0.1', resolveListen));
	try {
		const result = call(['prepare', '--console-source', consoleRepo, '--storefront-source', storefrontRepo, '--output-root', join(root, 'busy-output')], { AISLES_DEMO_LOCAL_BIN_DIR: binDir() });
		assert.notEqual(result.status, 0); assert.match(result.stderr, /already busy/);
	} finally { await new Promise(resolveClose => server.close(resolveClose)); }
});
