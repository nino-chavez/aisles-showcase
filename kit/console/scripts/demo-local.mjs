#!/usr/bin/env node
/** Owns the disposable, synthetic local recording rehearsal. Never points at hosted data. */
import { createHash, randomUUID } from 'node:crypto';
import { access, chmod, cp, lstat, mkdir, open, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { existsSync, realpathSync } from 'node:fs';
import { frozenBuildFingerprints, sha256 } from './demo-integrity.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_DEFAULT = resolve(process.env.XDG_STATE_HOME ?? resolve(homedir(), '.local/state'), 'aisles-local-demo', sha(ROOT).slice(0, 16));
const PORTS = { database: 55481, auth: 55482, mailpit: 55483, console: 18797 };
const IMAGE_REF = 'aisles-renderer:acceptance-4eff52c';
const IMAGE_ID = 'sha256:6a0a51576d6ee7d35f53f4cb87b266e7c566e06afbe9e05af87cfd2784e47cd7';
const MAX_HOLD_MS = 3_600_000;
const [command, ...argv] = process.argv.slice(2);
const value = name => { const index = argv.indexOf(name); return index < 0 ? undefined : argv[index + 1]; };
const outputRoot = resolve(value('--output-root') ?? OUTPUT_DEFAULT);
const consoleSource = resolve(value('--console-source') ?? ROOT);
const runtimeRoot = resolve(outputRoot, 'runtime');
const statusPath = resolve(outputRoot, 'live-demo.status.json');
const manifestPath = resolve(outputRoot, 'manifest.json');
const runtimeStatusPath = resolve(runtimeRoot, 'local-status.json');
const leasePath = resolve(outputRoot, 'replay.lease.json');

function fail(message) { throw new Error(message); }
function bin(name) { return process.env.AISLES_DEMO_LOCAL_BIN_DIR ? resolve(process.env.AISLES_DEMO_LOCAL_BIN_DIR, name) : name; }
function run(commandName, args, options = {}) { return execFileSync(bin(commandName), args, { cwd: options.cwd, encoding: 'utf8', stdio: options.stdio ?? 'pipe', timeout: options.timeout ?? 600_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, ...options.env } }); }
function git(root, ...args) { return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim(); }
function sha(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function json(value) { return `${JSON.stringify(value, null, 2)}\n`; }
async function exists(path) { return access(path).then(() => true, () => false); }
async function writeJson(path, body, mode = 0o600) { await mkdir(dirname(path), { recursive: true, mode: 0o700 }); await writeFile(path, json(body), { mode }); await chmod(path, mode); }
async function createJson(path, body, mode = 0o600) { const handle = await open(path, 'wx', mode); try { await handle.writeFile(json(body)); } finally { await handle.close(); } await chmod(path, mode); }
async function readJson(path) { return JSON.parse(await readFile(path, 'utf8')); }
function underOutput(path) { const item = relative(outputRoot, path); if (!item || item.startsWith('..') || isAbsolute(item)) fail(`path must stay under output root: ${path}`); return item; }
function sourceCommit(source, requested, label) {
	let dirty = false;
	try { execFileSync('git', ['-C', source, 'diff-index', '--quiet', 'HEAD', '--'], { stdio: 'ignore' }); } catch { dirty = true; }
	if (!requested && !dirty) return git(source, 'rev-parse', 'HEAD');
	if (!requested) fail(`${label} has dirty tracked input; pass --${label}-commit to freeze a named commit`);
	return git(source, 'rev-parse', '--verify', `${requested}^{commit}`);
}
function repoRoot(source) { return git(source, 'rev-parse', '--path-format=absolute', '--show-toplevel'); }
function siblingStorefront(source) {
	const common = git(source, 'rev-parse', '--path-format=absolute', '--git-common-dir');
	const sibling = resolve(dirname(dirname(common)), 'aisles-storefront');
	try { return repoRoot(sibling); } catch { fail(`could not discover sibling Storefront repository from git common directory: ${common}`); }
}
function requestedStorefront() { return value('--storefront-source') ? repoRoot(resolve(value('--storefront-source'))) : siblingStorefront(consoleSource); }
async function waitChild(child, label) {
	return new Promise((resolveWait, reject) => {
		child.once('error', error => reject(error));
		child.once('exit', (code, signal) => code === 0 ? resolveWait() : reject(new Error(`${label} failed (${code ?? signal ?? 'unknown'})`)));
	});
}
async function freezeSource(source, commit, destination) {
	const receiptPath = resolve(destination, '.frozen-source.json');
	if (await exists(receiptPath)) {
		const receipt = await readJson(receiptPath);
		if (receipt.sourceRepo !== repoRoot(source) || receipt.commit !== commit) fail(`frozen copy receipt does not match requested source and commit: ${destination}`);
		return receipt;
	}
	if (await exists(destination) && (await readdir(destination)).length) fail(`refusing to overwrite non-frozen output: ${destination}`);
	await mkdir(destination, { recursive: true, mode: 0o700 });
	const archive = spawn('git', ['-C', source, 'archive', '--format=tar', commit], { stdio: ['ignore', 'pipe', 'pipe'] });
	const unpack = spawn('tar', ['-xf', '-', '-C', destination], { stdio: ['pipe', 'ignore', 'pipe'] });
	archive.stdout.pipe(unpack.stdin);
	let stderr = '';
	archive.stderr.on('data', chunk => { stderr += chunk; }); unpack.stderr.on('data', chunk => { stderr += chunk; });
	try { await Promise.all([waitChild(archive, 'git archive'), waitChild(unpack, 'tar extraction')]); }
	catch (error) { await rm(destination, { recursive: true, force: true }); throw new Error(`${error.message}${stderr ? `: ${stderr.trim()}` : ''}`); }
	const receipt = { schemaVersion: 1, sourceRepo: repoRoot(source), commit, frozenAt: new Date().toISOString() };
	await writeJson(receiptPath, receipt);
	return receipt;
}
async function packageReceipt(root) {
	const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
	const archive = pkg.dependencies?.['aisles-core'];
	if (typeof archive !== 'string' || !archive.startsWith('file:')) fail(`frozen source has no file-pinned aisles-core archive: ${root}`);
	const archivePath = resolve(root, archive.slice(5));
	return { packageLockSha256: sha(await readFile(resolve(root, 'package-lock.json'))), coreArchive: relative(root, archivePath), coreArchiveSha256: sha(await readFile(archivePath)) };
}
async function installAndVerify(root, commit, label) {
	const receiptPath = resolve(root, '.local-demo-build.json');
	const packageInfo = await packageReceipt(root);
	if (await exists(receiptPath)) {
		const receipt = await readJson(receiptPath);
		if (receipt.commit !== commit || receipt.packageLockSha256 !== packageInfo.packageLockSha256 || receipt.coreArchiveSha256 !== packageInfo.coreArchiveSha256) fail(`dependency receipt does not match frozen ${label} source: ${root}`);
		if (!receipt.frozenBuild) fail(`frozen ${label} build receipt has no integrity fingerprint; prepare a fresh output`);
		if (await exists(resolve(root, 'node_modules'))) {
			const actual = await frozenBuildFingerprints(root);
			if (JSON.stringify(actual) !== JSON.stringify(receipt.frozenBuild)) fail(`frozen ${label} source, installed dependencies, or served build no longer matches preparation: ${root}`);
			return receipt;
		}
	}
	if (await exists(resolve(root, 'node_modules'))) {
		const nodeModules = await lstat(resolve(root, 'node_modules'));
		if (nodeModules.isSymbolicLink()) fail(`frozen ${label} source must not use a shared node_modules symlink`);
	}
	for (const args of [['ci'], ['run', 'check'], ['test', '--', '--maxWorkers=2'], ['run', 'build']]) run('npm', args, { cwd: root, stdio: 'inherit' });
	const receipt = { schemaVersion: 2, label, commit, ...packageInfo, frozenBuild: await frozenBuildFingerprints(root), installedAt: new Date().toISOString(), checks: ['npm ci', 'npm run check', 'npm test', 'npm run build'] };
	await writeJson(receiptPath, receipt);
	return receipt;
}
async function patchSyntheticKibble(storefront) {
	const file = resolve(storefront, 'src/lib/brands/kibble/brand.server.ts');
	const before = await readFile(file, 'utf8');
	const property = "\tclientId: 'kibble-and-co',";
	const replacement = "\t// TEST-ONLY mapping injected into this frozen local copy.\n\tget clientId() { return (globalThis as { __AISLES_BRAND_CLIENT_ID?: string }).__AISLES_BRAND_CLIENT_ID ?? 'kibble-and-co'; },";
	if (before.includes(replacement)) return { path: underOutput(file), beforeSha256: null, afterSha256: sha(before), testOnly: true, reused: true };
	if ((before.match(/\bclientId\s*:/g) ?? []).length !== 1 || !before.includes(property)) fail(`expected exactly one Kibble clientId property to replace: ${file}`);
	const after = before.replace(property, replacement);
	await writeFile(file, after, { mode: 0o600 });
	return { path: underOutput(file), beforeSha256: sha(before), afterSha256: sha(after), testOnly: true, replacedExactProperty: true };
}
function verifyRenderer() {
	let id;
	try { id = run('docker', ['image', 'inspect', '--format', '{{.Id}}', IMAGE_REF]).trim(); }
	catch {
		const archive = value('--renderer-archive');
		if (!archive || !existsSync(resolve(archive))) fail('The pinned local renderer is missing; supply --renderer-archive with its retained Docker image archive');
		run('docker', ['image', 'load', '--input', resolve(archive)]);
		id = run('docker', ['image', 'inspect', '--format', '{{.Id}}', IMAGE_REF]).trim();
	}
	if (id !== IMAGE_ID) fail(`renderer image is absent or is not the accepted immutable image: expected ${IMAGE_REF} -> ${IMAGE_ID}, got ${id || 'none'}`);
	return { imageRef: IMAGE_REF, imageId: IMAGE_ID, cached: true };
}
async function assertPortsAvailable() {
	for (const port of [PORTS.database, PORTS.auth, PORTS.mailpit]) await new Promise((resolveListen, reject) => {
		const server = createServer();
		server.once('error', () => reject(new Error(`required local port ${port} is already busy; refusing to take over another runtime`)));
		server.listen(port, '127.0.0.1', () => server.close(resolveListen));
	});
}
function runtimeConfig(projectId) { return `project_id = "${projectId}"\n\n[api]\nenabled = true\nport = ${PORTS.auth}\nschemas = ["public", "graphql_public"]\nextra_search_path = ["public", "extensions"]\n\n[db]\nport = ${PORTS.database}\nshadow_port = 55480\nmajor_version = 17\n\n[studio]\nenabled = false\nport = 55484\n\n[inbucket]\nenabled = true\nport = ${PORTS.mailpit}\n\n[storage]\nenabled = false\n\n[realtime]\nenabled = false\n\n[auth]\nenabled = true\nsite_url = "http://127.0.0.1:${PORTS.console}"\nadditional_redirect_urls = ["http://127.0.0.1:${PORTS.console}/**", "http://aisles-release-harness.localhost:${PORTS.console}/**"]\nenable_signup = true\n\n[auth.email]\nenable_signup = true\n`;
}
function runtimeProjectId() { return `aisles-local-${sha(outputRoot).slice(0, 16)}`; }
function parseEnv(output) { return Object.fromEntries(output.split(/\r?\n/).flatMap(line => { const index = line.indexOf('='); if (index <= 0) return []; let value = line.slice(index + 1); if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1); return [[line.slice(0, index), value]]; })); }
function assertLocalRuntime(env) {
	const api = new URL(env.API_URL), database = new URL(env.DB_URL);
	if (api.protocol !== 'http:' || api.hostname !== '127.0.0.1' || Number(api.port) !== PORTS.auth || api.username || api.password || api.search || api.hash
		|| !['postgres:', 'postgresql:'].includes(database.protocol) || database.hostname !== '127.0.0.1' || Number(database.port) !== PORTS.database) fail('runtime endpoints are not the owned local Auth and database');
}
async function startRuntime(consoleFrozen, consoleCommit) {
	let saved = null;
	if (await exists(runtimeStatusPath)) {
		saved = await readJson(runtimeStatusPath);
		if (saved.owner?.outputRoot !== outputRoot || saved.owner?.consoleCommit !== consoleCommit || saved.owner?.projectId !== runtimeProjectId()) fail('runtime receipt is not owned by this output root and frozen Console commit');
		assertLocalRuntime(saved);
		try { const current = parseEnv(run('supabase', ['status', '--output', 'env'], { cwd: runtimeRoot })); assertLocalRuntime(current); return saved; } catch { /* The same owned stopped stack resumes without a reset. */ }
	}
	await assertPortsAvailable();
	const supabase = resolve(runtimeRoot, 'supabase');
	await mkdir(supabase, { recursive: true, mode: 0o700 });
	if (!saved) {
		await cp(resolve(consoleFrozen, 'supabase/migrations'), resolve(supabase, 'migrations'), { recursive: true, errorOnExist: true });
		await writeFile(resolve(supabase, 'config.toml'), runtimeConfig(runtimeProjectId()), { mode: 0o600 });
	}
	try {
		// Supabase prints generated local keys on startup; retain that output only
		// in this private runtime directory, never in the command's public output.
		await writeFile(resolve(runtimeRoot, 'start.log'), run('supabase', ['start', '--exclude', 'analytics,vector,realtime,storage,imgproxy,studio,meta,edge-runtime'], { cwd: runtimeRoot }), { mode: 0o600 });
		const env = parseEnv(run('supabase', ['status', '--output', 'env'], { cwd: runtimeRoot }));
		for (const key of ['API_URL', 'DB_URL', 'SERVICE_ROLE_KEY']) if (!env[key]) fail(`Supabase status did not provide ${key}`);
		assertLocalRuntime(env);
		const status = { schemaVersion: 1, owner: { outputRoot, consoleCommit, projectId: runtimeProjectId() }, ...env, MAILPIT_URL: `http://127.0.0.1:${PORTS.mailpit}`, createdAt: new Date().toISOString() };
		await writeJson(runtimeStatusPath, status, 0o600);
		return status;
	} catch (error) { try { run('supabase', ['stop'], { cwd: runtimeRoot, stdio: 'ignore' }); } catch {} throw error; }
}
async function writeManifest({ consoleCommit, storefrontCommit, renderer, fixtureMapping, consoleBuild, storefrontBuild }) {
	const manifest = {
		schemaVersion: 1, synthetic: true, production: false, outputRoot,
		sourceCommits: { console: consoleCommit, storefront: storefrontCommit },
		console: { url: `http://127.0.0.1:${PORTS.console}`, port: PORTS.console }, auth: { url: `http://127.0.0.1:${PORTS.auth}` }, mailpit: { url: `http://127.0.0.1:${PORTS.mailpit}`, port: PORTS.mailpit },
		statusFile: underOutput(statusPath), runtimeStatusFile: underOutput(runtimeStatusPath),
		evidencePaths: [underOutput(resolve(outputRoot, 'evidence'))],
		frozenBuilds: { console: consoleBuild.frozenBuild, storefront: storefrontBuild.frozenBuild },
		preparedIntegritySha256: sha(JSON.stringify({ console: consoleBuild.frozenBuild, storefront: storefrontBuild.frozenBuild })),
		fixtureMapping, renderer, provenance: { consoleBuild, storefrontBuild, executionKind: process.env.AISLES_DEMO_LOCAL_BIN_DIR ? 'mocked-cli' : 'real-cli' }, disclosures: ['Mock — synthetic data', 'accelerated local test clock', 'local provider stand-ins only']
	};
	await writeJson(manifestPath, manifest, 0o644);
	return manifest;
}
async function prepareUnlocked() {
	const storefrontSource = requestedStorefront();
	const consoleCommit = sourceCommit(consoleSource, value('--console-commit'), 'console');
	const storefrontCommit = sourceCommit(storefrontSource, value('--storefront-commit'), 'storefront');
	const consoleFrozen = resolve(outputRoot, 'console'); const storefrontFrozen = resolve(outputRoot, 'storefront');
	await freezeSource(consoleSource, consoleCommit, consoleFrozen); await freezeSource(storefrontSource, storefrontCommit, storefrontFrozen);
	const fixtureMapping = await patchSyntheticKibble(storefrontFrozen);
	const renderer = verifyRenderer();
	const consoleBuild = await installAndVerify(consoleFrozen, consoleCommit, 'Console');
	const storefrontBuild = await installAndVerify(storefrontFrozen, storefrontCommit, 'Storefront');
	await mkdir(resolve(consoleFrozen, '.artifacts'), { recursive: true, mode: 0o700 });
	const servedBridge = resolve(consoleFrozen, '.artifacts/storefront-copy');
	if (await exists(servedBridge)) {
		if (!(await lstat(servedBridge)).isSymbolicLink() || await realpath(servedBridge) !== await realpath(storefrontFrozen)) fail('served Storefront bridge belongs to another source copy');
	} else await symlink(storefrontFrozen, servedBridge, 'dir');
	const runtime = await startRuntime(consoleFrozen, consoleCommit);
	await writeFile(resolve(consoleFrozen, '.artifacts/db-lease-ready'), `${json({ outputRoot, runtimeStatusFile: underOutput(runtimeStatusPath), projectId: runtime.owner.projectId })}`, { mode: 0o600 });
	await mkdir(resolve(outputRoot, 'evidence'), { recursive: true, mode: 0o700 });
	const manifest = await writeManifest({ consoleCommit, storefrontCommit, renderer, fixtureMapping, consoleBuild, storefrontBuild });
	await writeJson(statusPath, { schemaVersion: 1, state: 'prepared', synthetic: true, production: false, outputRoot, manifest: underOutput(manifestPath), runtimeStatus: underOutput(runtimeStatusPath), updatedAt: new Date().toISOString() });
	process.stdout.write(`${JSON.stringify({ prepared: true, manifest: manifestPath, statusFile: statusPath })}\n`);
	return manifest;
}
async function prepare() {
	await mkdir(outputRoot, { recursive: true, mode: 0o700 });
	await acquireLease('prepare');
	try { return await prepareUnlocked(); } finally { await releaseLease(); }
}
async function acquireLease(kind) {
	try { const handle = await open(leasePath, 'wx', 0o600); await handle.writeFile(json({ schemaVersion: 1, outputRoot, kind, pid: process.pid, startedAt: new Date().toISOString() })); await handle.close(); }
	catch (error) { if (error.code === 'EEXIST') fail('an owned replay lease already exists; refuse concurrent replay or rebuild'); throw error; }
}
async function releaseLease() { await rm(leasePath, { force: true }); }
function childOwnership(pid, expectedCwd) {
	try {
		const commandLine = run('ps', ['-p', String(pid), '-o', 'command=']).trim();
		const cwd = run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']).split(/\r?\n/).find(line => line.startsWith('n'))?.slice(1);
		return commandLine.includes('scripts/release-app-run.mjs') && cwd && realpathSync(cwd) === realpathSync(expectedCwd);
	} catch { return false; }
}
async function waitForExit(pid, timeoutMs = 15_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try { process.kill(pid, 0); } catch { return; }
		await new Promise(resolveDelay => setTimeout(resolveDelay, 100));
	}
	fail(`owned runner ${pid} did not exit after its graceful-stop window`);
}
async function replay() {
	const holdMs = value('--hold-ms') === undefined ? 0 : Number(value('--hold-ms'));
	if (!Number.isSafeInteger(holdMs) || holdMs < 0 || holdMs > MAX_HOLD_MS) fail('--hold-ms must be an integer from 0 through 3600000');
	if (!await exists(manifestPath)) await prepare();
	const state = await readJson(statusPath); if (state.state === 'starting' || state.state === 'serving') fail('demo is already replaying or serving; use demo:local stop first');
	const manifest = await readJson(manifestPath); const runtime = await readJson(runtimeStatusPath);
	if (runtime.owner?.outputRoot !== outputRoot || !runtime.API_URL?.includes(`127.0.0.1:${PORTS.auth}`)) fail('runtime status is not the owned local Auth runtime');
	assertLocalRuntime(runtime);
	for (const [label, root] of [['Console', resolve(outputRoot, 'console')], ['Storefront', resolve(outputRoot, 'storefront')]]) {
		const actual = await frozenBuildFingerprints(root);
		const expected = manifest.frozenBuilds?.[label.toLowerCase()];
		if (!expected || JSON.stringify(actual) !== JSON.stringify(expected)) fail(`frozen ${label} source, installed dependencies, or served build no longer matches preparation`);
	}
	await acquireLease('replay');
	const evidence = resolve(outputRoot, 'evidence', `run-${randomUUID()}`); await mkdir(evidence, { recursive: true, mode: 0o700 });
	const consoleFrozen = resolve(outputRoot, 'console'); const storefrontFrozen = resolve(outputRoot, 'storefront');
	const log = resolve(evidence, 'runner.log');
	try {
		const evidencePaths = [underOutput(resolve(evidence, 'live-demo.json')), underOutput(resolve(evidence, 'serving-ready.json'))];
		await writeJson(manifestPath, { ...manifest, evidencePaths, finalReceiptPath: underOutput(resolve(evidence, 'receipt.json')) }, 0o644);
		await createJson(resolve(evidence, 'manifest.json'), await readJson(manifestPath), 0o600);
		await startRuntime(consoleFrozen, manifest.sourceCommits.console);
		await writeJson(statusPath, { ...state, state: 'starting', result: null, liveDemoReady: false, stopRequestedAt: null, evidence: underOutput(evidence), updatedAt: new Date().toISOString() });
		const child = spawn(process.execPath, ['scripts/release-app-run.mjs'], { cwd: consoleFrozen, env: { ...process.env, AISLES_ACCEPTANCE_SCOPE: 'section', AISLES_TERMINAL_CASE: 'restore', AISLES_PRIOR_TERMINAL_STATE: 'read', AISLES_ACCEPTANCE_STATUS: runtimeStatusPath, AISLES_ACCEPTANCE_OUTPUT: evidence, AISLES_RENDERER_JOURNEY_ROOT: storefrontFrozen, AISLES_RENDERER_IMAGE_ID: IMAGE_ID, AISLES_DEMO_CAPTURE: '1', AISLES_DEMO_HOLD_MS: String(holdMs), AISLES_FROZEN_BUILDS: JSON.stringify(manifest.frozenBuilds), AISLES_PREPARED_INTEGRITY_SHA256: manifest.preparedIntegritySha256 }, stdio: ['ignore', 'pipe', 'pipe'] });
		// Observe termination before any file write can yield; an immediate spawn
		// failure or fast exit must still release the lease and retain a receipt.
		const exited = new Promise(resolveExit => {
			child.once('error', error => resolveExit({ code: null, signal: null, error: error.message }));
			child.once('exit', (code, signal) => resolveExit({ code, signal }));
		});
		const logChunks = []; child.stdout.on('data', chunk => logChunks.push(chunk)); child.stderr.on('data', chunk => logChunks.push(chunk));
		await writeJson(statusPath, { ...state, state: 'starting', result: null, liveDemoReady: false, stopRequestedAt: null, runner: { pid: child.pid, cwd: consoleFrozen, command: 'scripts/release-app-run.mjs' }, evidence: underOutput(evidence), updatedAt: new Date().toISOString() });
		let markedServing = false;
		let readinessTask = Promise.resolve();
		const readiness = setInterval(() => { readinessTask = readinessTask.then(async () => {
			if (!markedServing && await exists(resolve(evidence, 'live-demo.json'))) {
				const liveDemoPath = resolve(evidence, 'live-demo.json'); const liveDemo = await readJson(liveDemoPath);
				const consoleWorkerSha256 = sha(await readFile(resolve(consoleFrozen, '.svelte-kit/cloudflare/_worker.js')));
				const storefrontWorkerSha256 = sha(await readFile(resolve(storefrontFrozen, '.svelte-kit/cloudflare/_worker.js')));
				if (JSON.stringify(liveDemo.sources?.frozenBuilds) !== JSON.stringify(manifest.frozenBuilds) || liveDemo.sources?.consoleWorkerSha256 !== consoleWorkerSha256 || liveDemo.sources?.storefrontWorkerSha256 !== storefrontWorkerSha256 || liveDemo.sources?.preparedIntegritySha256 !== manifest.preparedIntegritySha256) fail('live runner source or served-worker binding differs from the prepared frozen build');
				await createJson(resolve(evidence, 'serving-ready.json'), { schemaVersion: 1, kind: 'aisles-local-serving-ready', synthetic: true, production: false, runId: liveDemo.runId, clientId: liveDemo.demo?.store, manifestSha256: sha(await readFile(manifestPath)), liveDemoSha256: sha(await readFile(liveDemoPath)), sourceCommits: manifest.sourceCommits, frozenBuilds: manifest.frozenBuilds, servedSources: { consoleWorkerSha256, storefrontWorkerSha256 }, preparedIntegritySha256: manifest.preparedIntegritySha256 });
				markedServing = true; await writeJson(statusPath, { ...state, state: 'serving', result: null, liveDemoReady: true, stopRequestedAt: null, runner: { pid: child.pid, cwd: consoleFrozen, command: 'scripts/release-app-run.mjs' }, evidence: underOutput(evidence), updatedAt: new Date().toISOString() });
			}
		}).catch(error => { child.kill('SIGTERM'); logChunks.push(Buffer.from(`readiness failed: ${error.message}\n`)); }); }, 250);
		const interrupt = () => { if (childOwnership(child.pid, consoleFrozen)) child.kill('SIGUSR2'); };
		process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
		const result = await exited;
		clearInterval(readiness); process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
		await readinessTask;
		await writeFile(log, Buffer.concat(logChunks), { mode: 0o600 });
		if (!await exists(resolve(evidence, 'receipt.json'))) await writeJson(resolve(evidence, 'receipt.json'), { schemaVersion: 1, outcome: 'failed', failureClass: 'runner-exited-before-final-receipt', result, synthetic: true, production: false, finishedAt: new Date().toISOString() });
		const live = await exists(resolve(evidence, 'live-demo.json'));
		await writeJson(statusPath, { ...state, state: result.code === 0 ? 'stopped' : 'failed', result, liveDemoReady: live, evidence: underOutput(evidence), updatedAt: new Date().toISOString() });
		if (result.code !== 0) process.exitCode = 1;
	} finally { await releaseLease(); }
}
async function status() {
	if (!await exists(manifestPath) || !await exists(statusPath)) fail(`no local demo is prepared under ${outputRoot}`);
	const manifest = await readJson(manifestPath); const state = await readJson(statusPath);
	process.stdout.write(`${JSON.stringify({ manifest: { ...manifest, runtimeStatusFile: manifest.runtimeStatusFile }, lifecycle: state })}\n`);
}
async function stop() {
	if (!await exists(statusPath)) fail(`no local demo status exists under ${outputRoot}`);
	const state = await readJson(statusPath); const consoleFrozen = resolve(outputRoot, 'console');
	if (state.runner?.pid) {
		let alive = true; try { process.kill(state.runner.pid, 0); } catch { alive = false; }
		if (alive) {
			if (!childOwnership(state.runner.pid, consoleFrozen)) fail('refusing to signal a runner this output root cannot prove it owns');
			process.kill(state.runner.pid, 'SIGUSR2');
			await waitForExit(state.runner.pid);
		}
	}
	if (await exists(runtimeStatusPath)) {
		const runtime = await readJson(runtimeStatusPath);
		if (runtime.owner?.outputRoot !== outputRoot || runtime.owner?.projectId !== runtimeProjectId()) fail('refusing to stop a Supabase runtime not owned by this output root');
		run('supabase', ['stop'], { cwd: runtimeRoot, stdio: 'inherit' });
	}
	await writeJson(statusPath, { ...await readJson(statusPath), runner: null, state: 'stopped', stopRequestedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
	if (await exists(leasePath)) {
		const lease = await readJson(leasePath);
		if (lease.outputRoot === outputRoot && Number.isInteger(lease.pid)) {
			let alive = true; try { process.kill(lease.pid, 0); } catch { alive = false; }
			if (!alive) await releaseLease();
		}
	}
	process.stdout.write(`${JSON.stringify({ stopped: true, statusFile: statusPath })}\n`);
}

if (!['prepare', 'replay', 'status', 'stop'].includes(command)) fail('usage: node scripts/demo-local.mjs prepare|replay|status|stop [--output-root PATH] [--console-commit SHA] [--storefront-commit SHA]');
await ({ prepare, replay, status, stop }[command])();
