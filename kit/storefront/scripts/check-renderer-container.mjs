import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputArgument = process.argv[2];
if (!outputArgument) {
	throw new Error('usage: node scripts/check-renderer-container.mjs /absolute/new-proof-directory');
}
if (!outputArgument.startsWith(sep)) throw new Error('proof output must be an absolute path');
const proofRoot = resolve(outputArgument);
await mkdir(dirname(proofRoot), { recursive: true });
try {
	await stat(proofRoot);
	throw new Error(`proof output already exists: ${proofRoot}`);
} catch (error) {
	if (error.code !== 'ENOENT') throw error;
}
await mkdir(proofRoot);
if (await realpath(proofRoot) !== proofRoot) throw new Error('proof output must use its real path');

const nonce = `${process.pid}-${randomBytes(6).toString('hex')}`;
const image = `aisles-renderer-proof:${nonce}`;
let imageId;
const ownedContainers = new Set();
const summary = { schemaVersion: 1, image, platform: 'linux/amd64', cases: [] };

function sha256(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}

function safeArtifactPath(base, artifact) {
	const path = resolve(base, artifact);
	if (path !== base && !path.startsWith(`${base}${sep}`)) throw new Error(`artifact escaped output: ${artifact}`);
	return path;
}

async function run(command, args, { timeout = 30_000, stdoutPath, stderrPath } = {}) {
	return await new Promise((resolveRun, rejectRun) => {
		const child = spawn(command, args, { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
		const stdout = [];
		const stderr = [];
		let timedOut = false;
		let killTimer;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill('SIGTERM');
			killTimer = setTimeout(() => child.kill('SIGKILL'), 2_000);
		}, timeout);
		child.stdout.on('data', (chunk) => stdout.push(chunk));
		child.stderr.on('data', (chunk) => stderr.push(chunk));
		child.on('error', (error) => {
			clearTimeout(timer);
			clearTimeout(killTimer);
			rejectRun(error);
		});
		child.on('close', async (code, signal) => {
			clearTimeout(timer);
			clearTimeout(killTimer);
			const out = Buffer.concat(stdout);
			const err = Buffer.concat(stderr);
			try {
				if (stdoutPath) await writeFile(stdoutPath, out);
				if (stderrPath) await writeFile(stderrPath, err);
			} catch (error) { rejectRun(error); return; }
			resolveRun({ code, signal, timedOut, stdout: out.toString('utf8'), stderr: err.toString('utf8') });
		});
	});
}

async function docker(args, options) {
	return run('docker', args, options);
}

async function removeOwnedContainer(name) {
	if (!ownedContainers.has(name)) return;
	const removed = await docker(['rm', '--force', name], { timeout: 15_000 });
	if (removed.code !== 0 || removed.timedOut) {
		const present = await docker(['ps', '--all', '--format', '{{.Names}}', '--filter', `name=^/${name}$`]);
		if (present.code !== 0 || present.timedOut || present.stdout.trim()) throw new Error(`cleanup could not confirm removal of ${name}`);
	}
	ownedContainers.delete(name);
}

async function makeNegativeFixture(sourcePath, targetPath, mutation) {
	const helperPath = join(proofRoot, `.rehash-${basename(targetPath)}.mts`);
	await writeFile(helperPath, `
import { expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { hashLayoutTable } from 'aisles-core';
it('creates one deliberately changed and canonically rehashed proof input', async () => {
  const table = JSON.parse(await readFile('/input/source.json', 'utf8'));
  const mutation = process.env.REHASH_MUTATION;
  if (mutation === 'unknown-brand') {
    table.clientId = 'unsupported-host';
    table.builtFrom.manifestVersion = 'unsupported-manifest';
  } else if (mutation === 'unsupported-page') {
    table.rows['unsupported-page-type'] = table.rows.home;
  } else throw new Error('unknown mutation');
  const { contentHash: _oldHash, ...withoutHash } = table;
  table.contentHash = hashLayoutTable(withoutHash);
  expect(table.contentHash).toMatch(/^[0-9a-f]{64}$/);
  await writeFile('/proof/mutated.json', JSON.stringify(table, null, 2) + '\\n');
});
`);
	const container = `aisles-renderer-proof-${nonce}-rehash-${mutation}`;
	const helperOutput = join(proofRoot, `rehash-${mutation}`);
	await mkdir(helperOutput);
	await chmod(helperOutput, 0o777);
	ownedContainers.add(container);
	const create = await docker([
		'create', '--name', container, '--platform', 'linux/amd64', '--network', 'none', '--read-only', '--user', '1000:1000',
		'--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '1g', '--cpus', '2', '--pids-limit', '128',
		'--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777',
		'--mount', `type=bind,src=${helperOutput},dst=/proof`,
		'--tmpfs', '/app/.svelte-kit:rw,nosuid,nodev,size=64m,mode=1777',
		'--tmpfs', '/app/node_modules/.vite:rw,nosuid,nodev,size=32m,mode=1777',
		'--tmpfs', '/app/node_modules/.vite-temp:rw,nosuid,nodev,size=32m,mode=1777',
		'--mount', `type=bind,src=${helperPath},dst=/app/src/rehash.test.ts,readonly`,
		'--mount', `type=bind,src=${resolve(sourcePath)},dst=/input/source.json,readonly`,
		'--env', `REHASH_MUTATION=${mutation}`,
		'--entrypoint', 'sh', imageId, '-c',
		'cp -R /app/.svelte-kit-seed/. /app/.svelte-kit/ && exec /app/node_modules/.bin/vitest --run src/rehash.test.ts --testTimeout=120000 --maxWorkers=1'
	], { timeout: 30_000 });
	if (create.code !== 0) throw new Error(`could not create ${mutation} fixture container: ${create.stderr}`);
	try {
		const result = await docker(['start', '--attach', container], { timeout: 120_000, stdoutPath: join(helperOutput, 'stdout.log'), stderrPath: join(helperOutput, 'stderr.log') });
		await writeFile(join(helperOutput, 'execution.json'), JSON.stringify({ code: result.code, signal: result.signal, timedOut: result.timedOut }) + '\n');
		if (result.code !== 0 || result.timedOut) throw new Error(`could not create ${mutation} fixture (exit=${result.code}, timedOut=${result.timedOut}): ${result.stderr || result.stdout}`);
		await rename(join(helperOutput, 'mutated.json'), targetPath);
	} finally {
		await removeOwnedContainer(container);
		await rm(helperPath, { force: true });
	}
}

async function inspectSuccess(caseOutput, fixtureBytes, identity) {
	const evidence = JSON.parse(await readFile(join(caseOutput, 'evidence.json'), 'utf8'));
	const reportPath = safeArtifactPath(caseOutput, evidence.report.path);
	const indexPath = safeArtifactPath(caseOutput, evidence.index.path);
	const reportBytes = await readFile(reportPath);
	const indexBytes = await readFile(indexPath);
	const report = JSON.parse(reportBytes);
	const index = JSON.parse(indexBytes);
	const sourceIdentity = { clientId: identity.clientId, tableVersion: identity.tableVersion, contentHash: identity.contentHash };
	for (const [label, actual] of [['evidence source', evidence.source], ['index', index]]) {
		for (const [key, expected] of Object.entries(sourceIdentity)) {
			if (actual[key] !== expected) throw new Error(`${label} ${key} does not match source identity`);
		}
	}
	for (const key of ['tableVersion', 'contentHash']) {
		if (report[key] !== sourceIdentity[key]) throw new Error(`report ${key} does not match source identity`);
	}
	if (!evidence.complete || evidence.kind !== 'compiled-draft-render-validation' || !report.passed) {
		throw new Error('success evidence or rendered report is not complete');
	}
	if (evidence.source.sha256 !== sha256(fixtureBytes)) throw new Error('evidence source SHA-256 does not match exact input bytes');
	if (evidence.report.sha256 !== sha256(reportBytes)) throw new Error('evidence report SHA-256 mismatch');
	if (evidence.index.sha256 !== sha256(indexBytes)) throw new Error('evidence index SHA-256 mismatch');
	const indexedPages = new Set(index.pages.map((page) => safeArtifactPath(dirname(indexPath), page.path)));
	const evidencedPages = new Set();
	for (const page of evidence.previewPages) {
		const pagePath = safeArtifactPath(caseOutput, page.path);
		if (page.sha256 !== sha256(await readFile(pagePath))) throw new Error(`evidence page SHA-256 mismatch: ${page.path}`);
		evidencedPages.add(pagePath);
	}
	if (indexedPages.size !== index.pages.length || evidencedPages.size !== evidence.previewPages.length
		|| indexedPages.size !== evidencedPages.size || [...indexedPages].some((page) => !evidencedPages.has(page))) {
		throw new Error('report/index/evidence page sets do not match exactly');
	}
	const reportPages = new Set(report.layouts.map((layout) => `${layout.pageType}\0${layout.state}\0${layout.arm}`));
	const indexPages = new Set(index.pages.map((page) => `${page.pageType}\0${page.state}\0${page.arm}`));
	if (reportPages.size !== indexPages.size || [...reportPages].some((page) => !indexPages.has(page))) {
		throw new Error('rendered report and preview index layout sets do not match');
	}
	return { pages: indexedPages.size };
}

async function inspectFailure(caseOutput, expectedDiagnostic) {
	let evidencePresent = true;
	try { await stat(join(caseOutput, 'evidence.json')); } catch (error) {
		if (error.code === 'ENOENT') evidencePresent = false;
		else throw error;
	}
	if (evidencePresent) throw new Error('failed case wrote success evidence');
	const report = JSON.parse(await readFile(join(caseOutput, 'rendered.json'), 'utf8'));
	const diagnostic = report.failure ?? (report.unrenderable?.length ? `unrenderable: ${report.unrenderable.join(', ')}` : '');
	if (report.passed !== false || !diagnostic.includes(expectedDiagnostic)) {
		throw new Error(`failed case did not prove diagnostic ${JSON.stringify(expectedDiagnostic)}; got ${JSON.stringify(diagnostic)}`);
	}
}

async function runCase(testCase) {
	const caseRoot = join(proofRoot, testCase.name);
	const extracted = join(caseRoot, 'artifacts');
	await mkdir(caseRoot);
	await mkdir(extracted);
	await chmod(extracted, 0o777);
	const fixtureBytesBefore = await readFile(testCase.fixture);
	const identity = JSON.parse(fixtureBytesBefore.toString('utf8'));
	const expectedHash = testCase.expectedHash ?? identity.contentHash;
	const container = `aisles-renderer-proof-${nonce}-${testCase.name}`;
	ownedContainers.add(container);
	const create = await docker([
		'create', '--name', container, '--platform', 'linux/amd64',
		'--network', 'none', '--read-only', '--user', '1000:1000', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
		'--memory', '2g', '--cpus', '2', '--pids-limit', '256',
		'--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777',
		'--mount', `type=bind,src=${extracted},dst=/proof`,
		'--tmpfs', '/app/.svelte-kit:rw,nosuid,nodev,size=128m,mode=1777',
		'--tmpfs', '/app/node_modules/.vite:rw,nosuid,nodev,size=128m,mode=1777',
		'--tmpfs', '/app/node_modules/.vite-temp:rw,nosuid,nodev,size=128m,mode=1777',
		'--mount', `type=bind,src=${resolve(testCase.fixture)},dst=/input/table.json,readonly`,
		'--env', 'VALIDATE_MODE=compiled-draft', '--env', 'VALIDATE_TABLE=/input/table.json',
		'--env', 'VALIDATE_OUT=/proof/result', '--env', `VALIDATE_CLIENT_ID=${identity.clientId}`,
		'--env', `VALIDATE_TABLE_VERSION=${identity.tableVersion}`, '--env', `VALIDATE_CONTENT_HASH=${expectedHash}`,
		imageId
	], { timeout: 30_000 });
	if (create.code !== 0) throw new Error(`docker create failed for ${testCase.name}: ${create.stderr}`);
	let execution;
	try {
		execution = await docker(['start', '--attach', container], {
			timeout: 300_000,
			stdoutPath: join(caseRoot, 'stdout.log'),
			stderrPath: join(caseRoot, 'stderr.log')
		});
		if (execution.timedOut) await docker(['stop', '--time', '5', container], { timeout: 15_000 });

	} finally {
		await removeOwnedContainer(container);
	}
	const fixtureBytesAfter = await readFile(testCase.fixture);
	if (sha256(fixtureBytesBefore) !== sha256(fixtureBytesAfter)) throw new Error(`${testCase.name} changed its input bytes`);
	const caseOutput = join(extracted, 'result');
	if (execution.timedOut) throw new Error(`${testCase.name} exceeded the 300 second render limit`);
	if (testCase.success) {
		if (execution.code !== 0) throw new Error(`${testCase.name} exited ${execution.code}; inspect ${relative(proofRoot, caseRoot)}`);
		const checked = await inspectSuccess(caseOutput, fixtureBytesBefore, identity);
		summary.cases.push({ name: testCase.name, expected: 'success', exitCode: execution.code, sourceSha256: sha256(fixtureBytesBefore), ...checked });
	} else {
		if (execution.code === 0) throw new Error(`${testCase.name} unexpectedly exited zero`);
		await inspectFailure(caseOutput, testCase.diagnostic);
		summary.cases.push({ name: testCase.name, expected: 'failure', exitCode: execution.code, diagnostic: testCase.diagnostic });
	}
}

try {
	const build = await docker([
		'build', '--pull=false', '--platform', 'linux/amd64', '--file', 'renderer/Dockerfile',
		'--tag', image, '--progress', 'plain', '.'
	], { timeout: 300_000, stdoutPath: join(proofRoot, 'build.stdout.log'), stderrPath: join(proofRoot, 'build.stderr.log') });
	if (build.code !== 0 || build.timedOut) throw new Error(`renderer image build failed${build.timedOut ? ' after 300 seconds' : ''}; inspect build logs`);

	const inspected = await docker(['image', 'inspect', image]);
	if (inspected.code !== 0 || inspected.timedOut) throw new Error('could not inspect the built renderer image');
	const built = JSON.parse(inspected.stdout)[0];
	if (built.Os !== 'linux' || built.Architecture !== 'amd64' || built.Config.User !== 'node') {
		throw new Error('built image must be Linux AMD64 with default nonroot node user');
	}
	imageId = built.Id;
	if (!/^sha256:[0-9a-f]{64}$/.test(imageId)) throw new Error('built image has no immutable ID');
	summary.imageId = imageId;
	summary.imageConfig = { os: built.Os, architecture: built.Architecture, user: built.Config.User, cmd: built.Config.Cmd };
	const pinnedCoreArchive = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).dependencies['aisles-core'].replace(/^file:/, '');
	if (!/^vendor\/aisles-core-[a-f0-9]{12}\.tgz$/.test(pinnedCoreArchive)) throw new Error('renderer requires the exact local Core archive');
	summary.selectedSourceSha256 = Object.fromEntries(await Promise.all([
		'renderer/Dockerfile', 'renderer/Dockerfile.dockerignore', 'scripts/check-renderer-container.mjs',
		'package.json', 'package-lock.json', 'vite.config.ts', pinnedCoreArchive,
		'src/lib/validation/command.ts', 'src/lib/validation/rendered.ts',
		'src/lib/validation/render-layouts.ts', 'src/lib/validation/validate.run.ts'
	].map(async (path) => [path, sha256(await readFile(join(root, path)))])));

	const fixtures = {
		kibble: join(root, 'src/lib/testing/tables/kibble-draft-6.json'),
		kettlewick: join(root, 'src/lib/testing/tables/kettlewick-draft-2.json'),
		openhour: join(root, 'src/lib/testing/tables/openhour-draft-2.json')
	};
	const unknownBrand = join(proofRoot, 'unknown-brand.json');
	const unsupportedPage = join(proofRoot, 'unsupported-page.json');
	await makeNegativeFixture(fixtures.kibble, unknownBrand, 'unknown-brand');
	await makeNegativeFixture(fixtures.kibble, unsupportedPage, 'unsupported-page');
	const kibbleIdentity = JSON.parse(await readFile(fixtures.kibble, 'utf8'));
	const wrongHash = `${kibbleIdentity.contentHash[0] === '0' ? '1' : '0'}${kibbleIdentity.contentHash.slice(1)}`;

	for (const testCase of [
		{ name: 'kibble', fixture: fixtures.kibble, success: true },
		{ name: 'kettlewick', fixture: fixtures.kettlewick, success: true },
		{ name: 'openhour', fixture: fixtures.openhour, success: true },
		{ name: 'wrong-hash', fixture: fixtures.kibble, expectedHash: wrongHash, success: false, diagnostic: 'table identity does not match the expected immutable completion' },
		{ name: 'unknown-brand', fixture: unknownBrand, success: false, diagnostic: 'Cannot render table for unknown brand' },
		{ name: 'unsupported-page', fixture: unsupportedPage, success: false, diagnostic: 'unrenderable: unsupported-page-type' }
	]) await runCase(testCase);

	summary.passed = true;
	await writeFile(join(proofRoot, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
	process.stdout.write(`renderer container proof passed; artifacts: ${proofRoot}\n`);
} catch (error) {
	summary.passed = false;
	summary.failure = error instanceof Error ? error.message : String(error);
	await writeFile(join(proofRoot, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
	throw error;
} finally {
	for (const container of [...ownedContainers]) await removeOwnedContainer(container);
}
