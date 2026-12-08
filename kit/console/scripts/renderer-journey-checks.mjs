// Optional local acceptance seam for the saved-job -> Docker renderer journey.
// The parent disposable-PostgreSQL harness supplies only its database lifecycle;
// the journey module owns every synthetic identity and saved-job fixture.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import { runRendererJourneyFixture } from './renderer-journey-fixture.mjs';

const decoder = new TextDecoder('utf-8', { fatal: true });

function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function safeKey(key) {
	assert.equal(typeof key, 'string', 'Object key must be a string.');
	assert.ok(key.length > 0 && key.length <= 1024 && !key.includes('\\') && !key.includes('\0'), 'Unsafe object key.');
	assert.ok(key.split('/').every((part) => part && part !== '.' && part !== '..'), 'Unsafe object key.');
}
function child(rootDir, key) {
	safeKey(key);
	const location = resolve(rootDir, key);
	assert.ok(location.startsWith(`${rootDir}${sep}`), 'Object key escaped its store root.');
	return location;
}

/** Local-only immutable object store. A successful create never overwrites bytes. */
export function createConditionalFileStore(rootDir) {
	assert.ok(isAbsolute(rootDir), 'The local object-store root must be absolute.');
	return {
		async get(key) {
			try { return new Uint8Array(await readFile(child(rootDir, key))); }
			catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
		},
		async create(key, bytes) {
			const location = child(rootDir, key);
			await mkdir(dirname(location), { recursive: true, mode: 0o700 });
			let file;
			try {
				file = await open(location, 'wx', 0o600);
				await file.writeFile(bytes);
				return true;
			} catch (error) {
				if (error?.code === 'EEXIST') return false;
				throw error;
			} finally { await file?.close(); }
		},
	};
}

/** Atomic state persistence lets a fresh coordinator resume a frozen promotion. */
export function createFileStateStore(file) {
	assert.ok(isAbsolute(file), 'The renderer state path must be absolute.');
	return {
		async read() {
			try { return JSON.parse(decoder.decode(await readFile(file))); }
			catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
		},
		async write(state) {
			await mkdir(dirname(file), { recursive: true, mode: 0o700 });
			const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
			try { await writeFile(temp, JSON.stringify(state), { encoding: 'utf8', flag: 'wx', mode: 0o600 }); await rename(temp, file); }
			catch (error) { throw error; }
		},
	};
}

export function rendererJourneyConfiguration(env = process.env) {
	const values = {
		storefrontRoot: env.AISLES_RENDERER_JOURNEY_ROOT,
		imageId: env.AISLES_RENDERER_IMAGE_ID,
		output: env.AISLES_RENDERER_JOURNEY_OUTPUT,
	};
	const supplied = Object.values(values).filter(Boolean).length;
	if (supplied === 0) return { enabled: false };
	assert.equal(supplied, 3, 'AISLES_RENDERER_JOURNEY_ROOT, AISLES_RENDERER_IMAGE_ID, and AISLES_RENDERER_JOURNEY_OUTPUT must be supplied together.');
	for (const [name, value] of Object.entries({ storefrontRoot: values.storefrontRoot, output: values.output })) assert.ok(isAbsolute(value), `${name} must be an absolute path.`);
	assert.match(values.imageId, /^sha256:[a-f0-9]{64}$/, 'AISLES_RENDERER_IMAGE_ID must be an immutable sha256 image ID.');
	return { enabled: true, ...values };
}

async function emptyDirectory(path) {
	await mkdir(path, { recursive: true, mode: 0o700 });
	assert.ok((await stat(path)).isDirectory(), 'Journey output must be a directory.');
	assert.deepEqual(await readdir(path), [], 'Journey output must be task-owned and empty; this check never deletes an existing directory.');
}

async function loadRenderer(config) {
	const { createServer } = await import('vite');
	// The Storefront checkout is an input to this Console-owned proof.  Keep Vite's
	// optimized-dependency cache with the task-owned evidence instead of mutating
	// that checkout's node_modules/.vite directory.
	const server = await createServer({ root: config.storefrontRoot, cacheDir: resolve(config.output, 'vite-cache'), configFile: false, appType: 'custom', server: { middlewareMode: true, watch: null }, ssr: { noExternal: ['aisles-core'] } });
	try {
		const coordinator = await server.ssrLoadModule(resolve(config.storefrontRoot, 'renderer/coordinator.ts'));
		const jobs = await server.ssrLoadModule(resolve(config.storefrontRoot, 'renderer/postgres-jobs.ts'));
		const process = await server.ssrLoadModule(resolve(config.storefrontRoot, 'renderer/local-process.ts'));
		return { server, ...coordinator, ...jobs, ...process };
	} catch (error) { await server.close(); throw error; }
}

/** Runs only with all explicit local proof inputs against the harness database. */
export async function rendererJourneyChecks(harness) {
	const { receipt } = harness;
	const config = rendererJourneyConfiguration();
	receipt.rendererJourney = { enabled: config.enabled, exercised: false, provider: 'owned deterministic baseline; no paid provider call' };
	if (!config.enabled) { receipt.rendererJourney.status = 'skipped'; receipt.rendererJourney.reason = 'renderer journey environment was not supplied'; return; }
	await emptyDirectory(config.output);
	const loaded = await loadRenderer(config);
	try {
		const objects = createConditionalFileStore(resolve(config.output, 'objects'));
		const stateFile = resolve(config.output, 'state.json');
		const evidence = await runRendererJourneyFixture({ ...harness, config, objects, state: createFileStateStore(stateFile), makeStateStore: createFileStateStore, renderer: loaded });
		assert.ok(evidence && typeof evidence === 'object', 'The real journey fixture returned no evidence.');
		assert.equal(evidence.renderInvocations, 1, 'A lost completion acknowledgement must recover without a second physical render.');
		assert.ok(typeof evidence.resultDigest === 'string' && /^[a-f0-9]{64}$/.test(evidence.resultDigest), 'The final renderer digest is missing.');
		assert.equal(evidence.resultDigest, evidence.sqlResultDigest, 'Persisted SQL completion does not match renderer evidence.');
		assert.equal(evidence.totalRenderInvocations, 2, 'Exactly two separately authorized render requests must run.');
		assert.equal(evidence.historyStayedPinnedAfterNewerRender, true);
		assert.equal(evidence.newerRenderHasNoInheritedReview, true);
		assert.equal(evidence.restarted, true, 'A fresh coordinator did not load persisted state.');
		assert.equal(evidence.staleControlRefused, true, 'The stale-source control did not refuse before Docker execution.');
		assert.equal(evidence.publicationJourney?.passed, true, 'The joined Console/Core publication path did not complete.');
		assert.equal(evidence.publicationJourney?.distinctSameVersionReceipts, true, 'Same-version publication receipts were not distinct.');
		assert.equal(evidence.publicationJourney?.lostReplyRenewedSessionReplay, true, 'Lost private reply replay was not reconciled under a renewed session.');
		assert.equal(evidence.publicationJourney?.originalActorFactsPreserved, true, 'Joined replay did not preserve original actor facts.');
		assert.deepEqual(evidence.publicationJourney?.refusals, { invalid: true, merchant: true, foreign: true, revoked: true });
		const record = { ...evidence, imageId: config.imageId, stateSha256: sha256(await readFile(stateFile)) };
		await writeFile(resolve(config.output, 'receipt.json'), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
		receipt.rendererJourney = { ...receipt.rendererJourney, status: 'passed', exercised: true, receipt: resolve(config.output, 'receipt.json'), evidence: record };
	} finally { await loaded.server.close(); }
}
