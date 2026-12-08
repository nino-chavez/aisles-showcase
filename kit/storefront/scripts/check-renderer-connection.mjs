// Requires an owned disposable loopback PostgreSQL database with the Console
// migrations loaded. It never starts, deploys, or changes production services.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { resolve, dirname, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [consoleRoot, connection, output] = process.argv.slice(2);
const stopOnly = process.argv[5] === '--stop-recovery-only';
assert.ok(process.argv.length === 5 || (process.argv.length === 6 && stopOnly), 'Only --stop-recovery-only is supported.');
assert.ok(consoleRoot && connection && output, 'Supply Console root, disposable PostgreSQL URL, and new absolute output directory.');
assert.ok(isAbsolute(consoleRoot) && isAbsolute(output));
assert.equal(new URL(connection).hostname, '127.0.0.1');
await mkdir(output, { mode: 0o700 });
const requireConsole = createRequire(resolve(consoleRoot, 'package.json'));
const postgres = requireConsole('postgres');
const { tsImport } = await import(pathToFileURL(requireConsole.resolve('tsx/esm/api')));
const { createConditionalFileStore } = await import(pathToFileURL(resolve(consoleRoot, 'scripts/renderer-journey-checks.mjs')));
const receipt = { schemaVersion: 1, runtime: 'disposable PostgreSQL + local Wrangler/workerd direct Container/Workflow/SQLite/R2', scope: stopOnly ? 'stop-recovery-only' : 'complete-connection-matrix', production: false, checks: {}, passed: false };
const clients = [];
const connect = target => { const sql = postgres(target, { max: 1, connect_timeout: 5, connection: { statement_timeout: 10_000 }, onnotice() {} }); clients.push(sql); return sql; };
const admin = connect(connection);
const objects = createConditionalFileStore(resolve(output, 'objects'));
const seeded = new Map();
const trackedObjects = { ...objects, create: async (key, bytes) => { const created = await objects.create(key, bytes); if (created) seeded.set(key, new Uint8Array(bytes)); return created; } };
let worker;
let log;
const port = 55932;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function request(path, body, expected = 200) {
	const response = await fetch(`http://127.0.0.1:${port}/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(path.startsWith('run/') ? 310_000 : 30_000) });
	const result = await response.json();
	assert.equal(response.status, expected, `${path}: ${JSON.stringify(result)}`);
	return result;
}
async function startWorker(rendererConnection, rendererRole) {
	const config = JSON.parse(await readFile(resolve(root, 'renderer/connection-fixture/wrangler.jsonc'), 'utf8'));
	config.main = resolve(root, 'renderer/connection-fixture/worker.ts');
	for (const name of Object.keys(config.containers[0].images)) config.containers[0].images[name] = { dockerfile: resolve(root, 'renderer/Dockerfile'), build_context: root };
	config.vars = { LOCAL_FIXTURE: 'disposable-loopback-only', DATABASE_URL: rendererConnection, DATABASE_LOGIN: rendererRole };
	const configPath = resolve(output, 'wrangler.json');
	await writeFile(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
	const { open } = await import('node:fs/promises'); log = await open(resolve(output, 'wrangler.log'), 'wx', 0o600);
	worker = spawn(process.execPath, [resolve(root, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--config', configPath, '--local', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', resolve(output, 'persistence'), '--log-level', 'info'], { cwd: root, stdio: ['ignore', log.fd, log.fd] });
	for (let index = 0; index < 240; index++) {
		if (worker.exitCode !== null) throw new Error('connection_fixture_worker_exited');
		try { if ((await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) })).status === 404) return; } catch {}
		await new Promise(done => setTimeout(done, 500));
	}
	throw new Error('connection_fixture_worker_start_timeout');
}
async function workflowStatus(jobId, terminal) {
	for (let index = 0; index < 600; index++) {
		const value = await request(`status/${jobId}`);
		if (value.status === terminal) return value;
		if (value.status === 'errored' && terminal !== 'errored') throw new Error(`workflow_failed:${JSON.stringify(value)}`);
		await new Promise(done => setTimeout(done, 250));
	}
	throw new Error('connection_fixture_workflow_timeout');
}
async function stored(key) {
	const response = await fetch(`http://127.0.0.1:${port}/object/${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(10_000) });
	assert.equal(response.status, 200); return new Uint8Array(await response.arrayBuffer());
}

async function runConnected(context) {
	const { rendererRole, rendererConnection, renderJob, people, store, compileJob, as } = context;
	await startWorker(rendererConnection, rendererRole);
	for (const [key, bytes] of seeded) assert.equal((await request('seed', { key, bytes: Buffer.from(bytes).toString('base64') })).created, true);
	receipt.sourceObjects = [...seeded].map(([key, bytes]) => ({ key, bytes: bytes.byteLength, sha256: digest(bytes) }));
	assert.deepEqual(await request('wrong-login/aisles_fixture_owner', undefined, 409), { error: 'restricted_renderer_login_required' });
	await admin.unsafe('create role aisles_local_wrong login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls');
	assert.deepEqual(await request('wrong-login/aisles_local_wrong', undefined, 409), { error: 'restricted_renderer_login_required' });
	await admin.unsafe('drop role aisles_local_wrong');
	receipt.checks.wrongLoginAndAdminRejectedByActualWorkerDatabaseConnection = true;
	await stopRecoveryCases(context);
	if (stopOnly) return { passed: true, scope: 'stop-recovery-only' };
	const jobId = renderJob.job_id;
	await request(`configure/${jobId}/lose-ack`);
	const active = await request(`seed-active/${jobId}`);
	const replayedSeed = await request(`seed-active/${jobId}`);
	assert.equal(replayedSeed.deadlineAt, active.deadlineAt); assert.deepEqual(replayedSeed.attempt, active.attempt);
	assert.equal(active.inspected.image, active.attempt.image);
	assert.equal(active.inspected.labels['ar.owner'], digest(active.attempt.owner));
	assert.deepEqual(await request('dispatch', { jobId, extra: 'refuse' }), { ok: false, reason: 'invalid_request' });
	assert.equal((await fetch(`http://127.0.0.1:${port}/start`, { method: 'POST' })).status, 404);
	const dispatches = await Promise.all([request('dispatch', { jobId }), request('dispatch', { jobId })]);
	for (const dispatch of dispatches) assert.equal(dispatch.instanceId, jobId);
	const terminal = await workflowStatus(jobId, 'errored');
	assert.match(JSON.stringify(terminal), /synthetic_lost_sql_completion_ack/);
	const first = await request(`inspect/${jobId}`);
	assert.equal(first.state.renders, 2); assert.equal(first.state.deadlineAt, active.deadlineAt); assert.equal(first.state.frozen.completionReady, true); assert.equal(first.container, null);
	assert.equal(first.audit.filter(event => event.kind === 'start').length, 2);
	assert.ok(first.audit.filter(event => event.kind === 'stop-after').every(event => event.value === null));
	assert.ok(first.audit.filter(event => event.kind === 'start').every(event => event.value.enableInternet === false && event.value.env === undefined));
	const [{ claims }] = await admin`select count(*)::int claims from private.render_validation_claims where job_id=${jobId}`;
	assert.equal(claims, 1);
	const [sqlResult] = await admin`select r.*,j.status from private.render_validation_results r join private.render_validation_jobs j using(job_id) where r.job_id=${jobId}`;
	assert.equal(sqlResult.status, 'passed'); assert.equal(sqlResult.result_digest, first.state.frozen.completion.resultDigest);
	await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${people.operator.session}`;
	try {
		const recovered = await request(`recover/${jobId}`);
		assert.deepEqual(recovered, first.state.frozen.completion);
		const after = await request(`inspect/${jobId}`); assert.equal(after.audit.filter(event => event.kind === 'start').length, 2); assert.equal(after.state.deadlineAt, active.deadlineAt);
		receipt.checks.lostCompletionAckReconciledAfterRequesterAndRenderDeadlineExpiry = true;
	} finally { await admin`update auth.sessions set not_after=null where id=${people.operator.session}`; }
	const artifacts = [];
	for (const file of first.state.frozen.files) {
		const stage = await stored(file.stageKey); const canonicalKey = `clients/${store}/rendered-validation/${jobId}/${file.path}`; const canonical = await stored(canonicalKey);
		assert.equal(digest(stage), file.sha256); assert.deepEqual(stage, canonical);
		await objects.create(file.stageKey, stage); await objects.create(canonicalKey, canonical);
		artifacts.push({ path: file.path, stageKey: file.stageKey, canonicalKey, bytes: stage.byteLength, sha256: file.sha256 });
	}
	receipt.artifacts = artifacts;
	receipt.sqlResult = sqlResult; receipt.firstState = first; receipt.activeState = active;
	receipt.checks.freshAdapterStoppedActualPriorContainerBeforeSecondAttempt = true;
	receipt.checks.originalDeadlineTwoAttemptsAndOneClaimPreserved = true;
	receipt.checks.actualR2FrozenAndCanonicalBytesMatch = true;
	receipt.checks.duplicatePrivateDispatchSharedSameWorkflowAndAttemptBudget = true;
	receipt.checks.replayedLocalSeedKeptOneStartAndOriginalIdentity = true;
	const [{ job_id: foreignJob }] = await as(people.operator, 'request_rendered_validation_job', [store, 'connection-foreign-process', compileJob.job_id]);
	await request(`configure/${foreignJob}/normal`); await request(`seed-active/${foreignJob}/foreign`);
	assert.deepEqual(await request(`run/${foreignJob}`, undefined, 409), { error: 'old_process_unconfirmed' });
	const foreign = await request(`inspect/${foreignJob}`); assert.equal(foreign.state.renders, 1); assert.ok(foreign.container); assert.equal(foreign.audit.filter(event => event.kind === 'stop-after').length, 0);
	receipt.checks.foreignOwnershipRefusedWithoutStoppingOrRetrying = true;
	await request(`cleanup/${foreignJob}`);
	const newJob = async name => (await as(people.operator, 'request_rendered_validation_job', [store, name, compileJob.job_id]))[0].job_id;
	const noStart = async job => { const value = await request(`inspect/${job}`); assert.equal(value.container, null); assert.equal(value.audit.filter(event => event.kind === 'start').length, 0); };
	const revokedRequester = await newJob('connection-requester-revoked'); await request(`configure/${revokedRequester}/normal`);
	await admin`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${people.operator.session}`;
	try { assert.match((await request(`run/${revokedRequester}`, undefined, 409)).error, /requester authority is no longer current/); await noStart(revokedRequester); }
	finally { await admin`update auth.sessions set not_after=null where id=${people.operator.session}`; }
	receipt.checks.revokedRequesterRefusedBeforeActualContainerStart = true;
	const revokedService = await newJob('connection-service-revoked'); await request(`configure/${revokedService}/normal`);
	await admin`update private.render_service_bindings set revoked_at=clock_timestamp() where connection_identity=${rendererRole}`;
	try { assert.match((await request(`run/${revokedService}`, undefined, 409)).error, /service identity is not bound/); await noStart(revokedService); }
	finally { await admin`update private.render_service_bindings set revoked_at=null where connection_identity=${rendererRole}`; }
	receipt.checks.revokedServiceBindingRefusedBeforeActualContainerStart = true;
	const wrongCapability = await newJob('connection-wrong-capability'); await request(`configure/${wrongCapability}/normal`);
	await admin`update private.render_service_bindings set capability_reference='synthetic mismatched capability' where connection_identity=${rendererRole}`;
	try { assert.deepEqual(await request(`run/${wrongCapability}`, undefined, 409), { error: 'invalid_renderer_attempt' }); await noStart(wrongCapability); }
	finally { await admin`update private.render_service_bindings set capability_reference='synthetic renderer capability' where connection_identity=${rendererRole}`; }
	receipt.checks.savedImageCapabilityMismatchRefusedBeforeActualContainerStart = true;
	const uncertain = await newJob('connection-uncertain-stop'); await request(`configure/${uncertain}/normal`);
	const uncertainActive = await request(`seed-active/${uncertain}`); await request(`inspection/${uncertain}/unavailable`);
	assert.deepEqual(await request(`run/${uncertain}`, undefined, 409), { error: 'old_process_unconfirmed' });
	const uncertainState = await request(`inspect/${uncertain}`); assert.ok(uncertainState.container); assert.equal(uncertainState.state.renders, 1); assert.equal(uncertainState.audit.filter(event => event.kind === 'stop-after').length, 0);
	await request(`inspection/${uncertain}/available`); await request(`run/${uncertain}`);
	const certain = await request(`inspect/${uncertain}`); assert.equal(certain.state.renders, 2); assert.equal(certain.state.deadlineAt, uncertainActive.deadlineAt); assert.equal(certain.container, null);
	receipt.checks.injectedInspectionFailureKeptRealOldContainerFencedUntilRestored = true;
	const partial = await newJob('connection-partial-promotion'); await request(`configure/${partial}/partial-promotion`);
	assert.deepEqual(await request(`run/${partial}`, undefined, 409), { error: 'synthetic_partial_promotion' });
	const frozen = await request(`inspect/${partial}`); assert.ok(frozen.state.frozen); assert.equal(frozen.state.frozen.completionReady, false); assert.equal(frozen.state.renders, 1);
	await request(`run/${partial}`);
	const promoted = await request(`inspect/${partial}`); assert.equal(promoted.state.renders, 1); assert.deepEqual(promoted.state.frozen.files, frozen.state.frozen.files); assert.equal(promoted.state.frozen.completionReady, true);
	receipt.checks.partialCanonicalUploadReplayedFrozenStageWithoutAnotherRender = true;
	receipt.additionalStates = { foreign, uncertain: certain, partial: promoted };
	return { passed: true, jobId, rendererRole, claimCount: claims, actualContainerStarts: 2, deadlineAt: active.deadlineAt, evidenceDigest: sqlResult.result_digest };
}

async function stopRecoveryCases({ people, store, compileJob, as }) {
	const cases = {};
	for (const mode of ['rebound', 'empty-image']) {
		const [{ job_id: jobId }] = await as(people.operator, 'request_rendered_validation_job', [store, `connection-stop-${mode}`, compileJob.job_id]);
		await request(`configure/${jobId}/normal`);
		const active = await request(`seed-active/${jobId}`);
		assert.equal(active.inspected.image, active.attempt.image);
		if (mode === 'empty-image') await request(`inspection/${jobId}/empty-image`);
		const stopped = await request(`stop-recorded/${jobId}/${mode}`);
		const observed = await request(`inspect/${jobId}`);
		const starts = observed.audit.filter(event => event.kind === 'start');
		assert.equal(starts.length, 1); assert.equal(observed.state.renders, 1); assert.equal(observed.state.deadlineAt, active.deadlineAt);
		if (mode === 'rebound') {
			const binding = observed.audit.find(event => event.kind === 'rebound-binding').value;
			assert.notEqual(binding.binding.image, active.attempt.image);
			assert.equal(binding.binding.image, binding.images.rebound);
			assert.equal(stopped.oldInputRefused, true);
		} else {
			const injected = observed.audit.find(event => event.kind === 'container-injected-empty-image').value;
			assert.equal(injected.nativeInfo.image, active.attempt.image);
			assert.equal(injected.observedInfo.image, '');
			assert.deepEqual(injected.observedInfo.labels, injected.nativeInfo.labels);
		}
		cases[mode] = { jobId, active, stopped, observed };
		// Collect both adverse cases even when the old source refuses the first.
		if (!stopped.confirmedStopped) await request(`cleanup/${jobId}`);
	}
	receipt.stopRecoveryCases = cases;
	for (const [mode, result] of Object.entries(cases)) {
		assert.equal(result.stopped.confirmedStopped, true, `saved exact-owner stop refused: ${mode}`);
		assert.equal(result.stopped.container, null);
		const before = result.observed.audit.filter(event => event.kind === 'stop-before');
		const after = result.observed.audit.filter(event => event.kind === 'stop-after');
		assert.equal(before.length, 1); assert.equal(before[0].value.image, result.active.attempt.image);
		assert.equal(after.length, 1); assert.equal(after[0].value, null);
	}
	receipt.checks.savedOwnerStoppedUnderActualReboundImageBindingWithoutOldInputStart = true;
	receipt.checks.injectedEmptyImageMetadataStoppedActualExactOwner = true;
}

try {
	// Reuse Console's canonical synthetic preparation and deterministic compiler.
	// Only its Docker journey seam is replaced by the real connected Worker.
	const path = resolve(consoleRoot, 'scripts/renderer-journey-fixture.mjs');
	let source = await readFile(path, 'utf8'); receipt.consoleFixtureSha256 = digest(source);
	const start = source.indexOf('  const jobs = new renderer.PostgresRendererJobStore(');
	const end = source.lastIndexOf(' } finally {');
	assert.ok(start > 0 && end > start, 'The canonical fixture seam changed; do not guess a replacement.');
	source = source.slice(0, start) + '  return await renderer.runConnected({ admin, connect, connection, rendererRole, rendererConnection: roleUrl(connection, rendererRole, password), people, store, compileJob, artifactKey, material, renderJob, as });\n' + source.slice(end);
	source = source.replace("import { publicationJourneyChecks } from './publication-journey-checks.mjs';", '');
	source = source.replace("'tsx/esm/api'", `'${requireConsole.resolve('tsx/esm/api')}'`);
	source = source.replaceAll("'../", `'${consoleRoot}/`);
	source = source.replace(/'aisles-core\/([^']+)'/g, (_, part) => `'${requireConsole.resolve(`aisles-core/${part}`)}'`);
	const preparedPath = resolve(output, 'canonical-preparation-seam.mjs'); await writeFile(preparedPath, source);
	receipt.preparationChange = 'Canonical preparation unchanged; replace Docker journey block with runConnected callback; resolve imports to explicit Console checkout.';
	receipt.preparedFixtureSha256 = digest(source);
	const { runRendererJourneyFixture } = await import(pathToFileURL(preparedPath));
	receipt.fixture = await runRendererJourneyFixture({ admin, connect, connection, config: { storefrontRoot: root, output }, objects: trackedObjects, renderer: { runConnected } });
	receipt.passed = true;
} catch (error) { receipt.failure = { message: error.message, code: error.code, stack: error.stack?.split('\n').slice(0, 12) }; process.exitCode = 1; }
finally {
	if (worker && worker.exitCode === null) { worker.kill('SIGTERM'); await Promise.race([new Promise(done => worker.once('exit', done)), new Promise(done => setTimeout(done, 5000))]); if (worker.exitCode === null) { worker.kill('SIGKILL'); await new Promise(done => worker.once('exit', done)); } }
	await log?.close();
	for (const client of clients) await client.end({ timeout: 5 }).catch(() => {});
	await writeFile(resolve(output, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
	console.log(JSON.stringify({ passed: receipt.passed, checks: receipt.checks, failure: receipt.failure, receipt: resolve(output, 'receipt.json') }));
}
