import { mkdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unstable_dev, type Unstable_DevWorker } from 'wrangler';
import ts from 'typescript';
import { validRendererArtifacts } from '../testing/renderer-artifacts.js';

const port = 55831;
const workflowPort = 55832;
const artifactRoot = resolve('.artifacts/hosted-renderer-join');
const persistenceRoot = resolve(artifactRoot, 'runtime-tests');
const fixture = resolve('renderer/runtime-fixture/worker.ts');
const config = resolve('renderer/runtime-fixture/wrangler.jsonc');
const job = '11111111-1111-4111-8111-111111111111';
const otherJob = '44444444-4444-4444-8444-444444444444';
const attempt = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const evidence: string[] = [];

async function start(name: string): Promise<Unstable_DevWorker> {
	return startAt(name, port);
}

async function startAt(name: string, selectedPort: number): Promise<Unstable_DevWorker> {
	return unstable_dev(fixture, {
		config,
		ip: '127.0.0.1',
		port: selectedPort,
		persistTo: resolve(persistenceRoot, name),
		local: true,
		logLevel: 'none',
		experimental: { disableDevRegistry: true, disableExperimentalWarning: true, watch: false },
	});
}

async function jsonRequest(worker: Unstable_DevWorker, path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
	const response = await worker.fetch(path, {
		method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
	});
	return { status: response.status, body: await response.json() as Record<string, unknown> };
}

async function workflowStatus(worker: Unstable_DevWorker, instanceId: string, terminal: 'complete' | 'errored'): Promise<Record<string, unknown>> {
	for (let attempt = 0; attempt < 100; attempt++) {
		const response = await request(worker, `/workflow-status/${instanceId}`, 'GET');
		if (response.status === 200 && response.body.status === terminal) return response.body;
		await new Promise(resolve => setTimeout(resolve, 25));
	}
	throw new Error(`workflow_${instanceId}_did_not_reach_${terminal}`);
}

async function request(worker: Unstable_DevWorker, path: string, method = 'POST'): Promise<{ status: number; body: Record<string, unknown> }> {
	const response = await worker.fetch(path, { method });
	return { status: response.status, body: await response.json() as Record<string, unknown> };
}

async function configure(worker: Unstable_DevWorker, mode: string, jobId = job): Promise<void> {
	expect(await request(worker, `/configure/${mode}/${jobId}`)).toMatchObject({ status: 200, body: { ok: true } });
}

describe.sequential('RenderAttemptObject Durable Object SQLite runtime fixture', () => {
	beforeAll(async () => {
		await rm(persistenceRoot, { recursive: true, force: true });
		await mkdir(persistenceRoot, { recursive: true });
	});

	afterAll(async () => {
		await writeFile(resolve(artifactRoot, 'runtime-evidence.json'), `${JSON.stringify({
			runtime: 'local Wrangler/Miniflare workerd',
			ports: [port, workflowPort],
			assertions: evidence,
		}, null, 2)}\n`);
	});

	it('type-checks the actual Durable Object and runtime fixture against the installed platform declarations', () => {
		const program = ts.createProgram([
			resolve('worker-configuration.d.ts'), resolve('renderer/cloudflare-coordinator.ts'), resolve('renderer/container-process.ts'), resolve('renderer/cloudflare-workflow.ts'), resolve('renderer/connection-fixture/worker.ts'),
			resolve('renderer/r2-object-store.ts'), fixture,
		], {
			noEmit: true, strict: true, skipLibCheck: true, types: ['node'],
			target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
		});
		const diagnostics = ts.getPreEmitDiagnostics(program).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
		expect(diagnostics).toEqual([]);
	});

	it('shares one claim and render attempt across simultaneous deliveries', async () => {
		const worker = await start('concurrent');
		try {
			await configure(worker, 'fresh-crash');
			const responses = await Promise.all([request(worker, `/run/${job}`), request(worker, `/run/${job}`)]);
			for (const response of responses) expect(response).toMatchObject({ status: 409, body: { error: 'synthetic_render_interrupted' } });
			expect(await request(worker, '/inspect', 'GET')).toMatchObject({ status: 200, body: { state: { renders: 1, stopped: true }, claimCalls: 1, renderCalls: 1 } });
			evidence.push('concurrent delivery: two simultaneous requests shared one claim and one persisted render attempt');
		} finally {
			await worker.stop();
		}
	});

	it('keeps production service admission and paid container starts refused', async () => {
		const worker = await start('production-refusal');
		try {
			expect(await request(worker, `/production-run/${job}`)).toMatchObject({ status: 409, body: { error: 'hosted_renderer_dependencies_unavailable' } });
			expect(await request(worker, '/production-start')).toMatchObject({ status: 409, body: { error: 'hosted_start_refused_without_approved_limits_and_durable_join' } });
			evidence.push('production refusal: the actual base Durable Object rejected service admission and paid image startup in workerd');
		} finally { await worker.stop(); }
	});

	it('keeps HTTP execution private and dispatches one stable Workflow to the job-named Durable Object', async () => {
		let worker = await startAt('workflow-delivery', workflowPort);
		let deadlineAt = 0;
		try {
			expect((await worker.fetch('/start', { method: 'POST' })).status).toBe(404);
			expect((await worker.fetch('/service-http', { method: 'POST' })).status).toBe(404);
			expect(await jsonRequest(worker, '/dispatch', { jobId: job, url: 'https://invalid.example' })).toEqual({
				status: 200, body: { ok: false, reason: 'invalid_request' },
			});
			expect(await request(worker, `/workflow-configure/fresh-crash/${job}`)).toMatchObject({ status: 200 });
			expect(await jsonRequest(worker, '/dispatch', { jobId: job })).toEqual({
				status: 200, body: { ok: true, jobId: job, instanceId: job, dispatchStatus: 'dispatched' },
			});
			await workflowStatus(worker, job, 'errored');
			const first = await request(worker, `/workflow-inspect/${job}`, 'GET');
			expect(first).toMatchObject({ status: 200, body: { state: { jobId: job, renders: 1, stopped: true }, claimCalls: 1, renderCalls: 1 } });
			deadlineAt = ((first.body.state as Record<string, unknown>).deadlineAt as number);
			expect(await jsonRequest(worker, '/dispatch', { jobId: job })).toEqual({
				status: 200, body: { ok: true, jobId: job, instanceId: job, dispatchStatus: 'reconciled', workflowStatus: 'errored' },
			});
			expect(await request(worker, `/workflow-inspect/${job}`, 'GET')).toMatchObject({
				status: 200, body: { state: { renders: 1, deadlineAt }, claimCalls: 1, renderCalls: 1 },
			});
		} finally { await worker.stop(); }

		worker = await startAt('workflow-delivery', workflowPort);
		try {
			expect(await jsonRequest(worker, '/dispatch', { jobId: job })).toEqual({
				status: 200, body: { ok: true, jobId: job, instanceId: job, dispatchStatus: 'reconciled', workflowStatus: 'errored' },
			});
			expect(await request(worker, `/workflow-inspect/${job}`, 'GET')).toMatchObject({
				status: 200, body: { state: { renders: 1, deadlineAt }, claimCalls: 1, renderCalls: 1 },
			});
			evidence.push('private delivery: public /start returned 404; exact private RPC dispatched instanceId=jobId; duplicate dispatch before and after restart observed errored without claiming a new delivery and reused the same Workflow and job-named Durable Object without resetting its counters or deadline');
		} finally { await worker.stop(); }
	});

	it('runs the coordinator call with no Workflow auto-retry and keeps the Durable Object attempt fence across explicit redelivery', async () => {
		const worker = await startAt('workflow-redelivery', workflowPort);
		try {
			expect(await request(worker, `/workflow-configure/fresh-crash/${job}`)).toMatchObject({ status: 200 });
			expect(await jsonRequest(worker, '/dispatch', { jobId: job })).toMatchObject({ status: 200, body: { ok: true, instanceId: job } });
			await workflowStatus(worker, job, 'errored');
			const first = await request(worker, `/workflow-inspect/${job}`, 'GET');
			const deadlineAt = ((first.body.state as Record<string, unknown>).deadlineAt as number);
			expect(first).toMatchObject({ body: { state: { renders: 1 }, renderCalls: 1 } });
			expect(await request(worker, `/workflow-restart/${job}`)).toMatchObject({ status: 200 });
			await workflowStatus(worker, job, 'errored');
			expect(await request(worker, `/workflow-inspect/${job}`, 'GET')).toMatchObject({ body: { state: { renders: 2, deadlineAt }, renderCalls: 2 } });
			expect(await request(worker, `/workflow-restart/${job}`)).toMatchObject({ status: 200 });
			await workflowStatus(worker, job, 'errored');
			expect(await request(worker, `/workflow-inspect/${job}`, 'GET')).toMatchObject({ body: { state: { renders: 2, deadlineAt }, renderCalls: 2 } });
			evidence.push('Workflow retry boundary: one failed delivery caused one render; explicit step redelivery retained the original deadline, consumed only attempt 2, and a further redelivery stayed fenced at renders=2');
		} finally { await worker.stop(); }
	});

	it('rejects a foreign Workflow instance identity before touching a Durable Object', async () => {
		const worker = await startAt('workflow-identity', workflowPort);
		try {
			expect(await request(worker, `/workflow-configure/fresh-crash/${job}`)).toMatchObject({ status: 200 });
			expect(await request(worker, `/inject-workflow/${otherJob}/${job}`)).toMatchObject({ status: 200, body: { id: otherJob } });
			const status = await workflowStatus(worker, otherJob, 'errored');
			expect(status).toMatchObject({ error: { message: expect.stringContaining('NonRetryableError') } });
			expect(await request(worker, `/workflow-inspect/${job}`, 'GET')).toMatchObject({ status: 200, body: { state: null, claimCalls: 0, renderCalls: 0 } });
			evidence.push('negative control, Workflow identity: a valid job payload under a foreign instance ID ended as a non-retryable Workflow error before claim or render');
		} finally { await worker.stop(); }
	});

	it('keeps dispatch and Workflow delivery separate from the authoritative completion', async () => {
		const artifacts = validRendererArtifacts();
		let worker = await startAt('workflow-completion-separation', workflowPort);
		try {
			expect(await jsonRequest(worker, '/workflow-artifacts', {
				input: artifacts.input, draft: Array.from(artifacts.draft), files: artifacts.files.map(file => ({ path: file.path, bytes: Array.from(file.bytes) })),
			})).toMatchObject({ status: 200 });
			const receipt = await jsonRequest(worker, '/dispatch', { jobId: job });
			expect(receipt).toEqual({ status: 200, body: { ok: true, jobId: job, instanceId: job, dispatchStatus: 'dispatched' } });
			expect(receipt.body).not.toHaveProperty('completion');
			const status = await workflowStatus(worker, job, 'complete');
			expect(status).toMatchObject({ output: { ok: true, jobId: job, delivery: 'returned' } });
			expect(status.output).not.toHaveProperty('completion');
			expect(await request(worker, `/workflow-inspect/${job}`, 'GET')).toMatchObject({
				body: { state: { renders: 1, completionReady: true }, claimCalls: 1, renderCalls: 1, completeCalls: 1 },
			});
			expect(await request(worker, `/read-canonical/${job}/evidence.json`, 'GET')).toEqual({ status: 200, body: { bytes: Array.from(artifacts.files.find(file => file.path === 'evidence.json')!.bytes) } });
		} finally { await worker.stop(); }
		worker = await startAt('workflow-completion-separation', workflowPort);
		try {
			expect(await jsonRequest(worker, '/dispatch', { jobId: job })).toEqual({ status: 200, body: { ok: true, jobId: job, instanceId: job, dispatchStatus: 'reconciled', workflowStatus: 'complete' } });
			expect(await request(worker, `/workflow-inspect/${job}`, 'GET')).toMatchObject({
				body: { state: { renders: 1, completionReady: true }, claimCalls: 1, renderCalls: 1, completeCalls: 1 },
			});
			evidence.push('state separation: start returned only dispatchStatus=dispatched; Workflow returned only a delivery marker; the job Durable Object independently held completionReady with one Postgres-adapter completion, and duplicate dispatch after restart did not repeat it');
		} finally { await worker.stop(); }
	});

	it('uses real local R2 conditional creates for duplicate races and preserves the winning bytes', async () => {
		const worker = await startAt('r2-race', workflowPort);
		try {
			const same = await jsonRequest(worker, '/r2-race', { key: 'private/runtime-fixture/same', first: [0, 1, 255], second: [0, 1, 255] });
			expect(same.status).toBe(200);
			expect((same.body.creates as boolean[]).toSorted()).toEqual([false, true]);
			expect(same.body.bytes).toEqual([0, 1, 255]);
			const conflict = await jsonRequest(worker, '/r2-race', { key: 'private/runtime-fixture/same', first: [9], second: [8] });
			expect(conflict).toEqual({ status: 200, body: { creates: [false, false], bytes: [0, 1, 255] } });
			evidence.push('R2 conditional create: simultaneous same-key writes produced one create and one precondition miss; later conflicting bytes produced two misses and the original 00 01 ff bytes remained exact');
		} finally { await worker.stop(); }
	});

	it('keeps conflicting canonical R2 bytes unchanged and never completes the job', async () => {
		const artifacts = validRendererArtifacts();
		const worker = await startAt('r2-conflict', workflowPort);
		try {
			expect(await jsonRequest(worker, '/artifacts', {
				input: artifacts.input, draft: Array.from(artifacts.draft), files: artifacts.files.map(file => ({ path: file.path, bytes: Array.from(file.bytes) })),
			})).toMatchObject({ status: 200 });
			expect(await jsonRequest(worker, '/seed-conflict', { path: 'rendered.json', bytes: [9, 8, 7] })).toEqual({ status: 200, body: { created: true } });
			expect(await request(worker, `/run/${job}`)).toMatchObject({ status: 409, body: { error: 'canonical_conflict' } });
			expect(await request(worker, '/read-canonical/synthetic-render-coordinator/rendered.json', 'GET')).toEqual({ status: 200, body: { bytes: [9, 8, 7] } });
			expect(await request(worker, '/inspect', 'GET')).toMatchObject({ body: { renderCalls: 1, completeCalls: 0 } });
			evidence.push('negative control, R2 conflict: preexisting different rendered.json bytes caused canonical_conflict, stayed byte-identical, and blocked database completion');
		} finally { await worker.stop(); }
	});

	it('resumes a partial R2 promotion from frozen bytes after restart and writes evidence.json last', async () => {
		const artifacts = validRendererArtifacts();
		const payload = {
			mode: 'promotion-ack-crash', input: artifacts.input, draft: Array.from(artifacts.draft),
			files: artifacts.files.map(file => ({ path: file.path, bytes: Array.from(file.bytes) })),
		};
		let worker = await startAt('r2-partial-promotion', workflowPort);
		try {
			expect(await jsonRequest(worker, '/artifacts', payload)).toMatchObject({ status: 200 });
			expect(await request(worker, `/run/${job}`)).toMatchObject({ status: 409, body: { error: 'synthetic_r2_ack_lost' } });
			expect(await request(worker, '/read-canonical/synthetic-render-coordinator/evidence.json', 'GET')).toEqual({ status: 200, body: { bytes: null } });
			expect(await request(worker, '/inspect', 'GET')).toMatchObject({ body: { state: { renders: 1, completionReady: false }, renderCalls: 1, completeCalls: 0 } });
		} finally { await worker.stop(); }
		worker = await startAt('r2-partial-promotion', workflowPort);
		try {
			expect(await request(worker, `/run/${job}`)).toMatchObject({ status: 200, body: { completion: { jobId: job } } });
			expect(await request(worker, '/inspect', 'GET')).toMatchObject({ body: { state: { renders: 1, completionReady: true }, renderCalls: 1, completeCalls: 1 } });
			for (const file of artifacts.files) {
				expect(await request(worker, `/read-canonical/synthetic-render-coordinator/${encodeURIComponent(file.path)}`, 'GET')).toEqual({
					status: 200, body: { bytes: Array.from(file.bytes) },
				});
			}
			evidence.push('R2 partial replay: an acknowledged canonical write followed by a synthetic lost ACK left evidence.json absent; restart promoted only the persisted frozen bytes, rendered once, completed once, and made every canonical object byte-exact');
		} finally { await worker.stop(); }
	});

	it('persists a newly verified render and recovers its exact completion after restart and deadline expiry', async () => {
		const artifacts = validRendererArtifacts();
		let worker = await start('new-result');
		let completed: Record<string, unknown>;
		try {
			const configured = await worker.fetch('/artifacts', {
				method: 'POST', headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ input: artifacts.input, draft: Array.from(artifacts.draft), files: artifacts.files.map(file => ({ path: file.path, bytes: Array.from(file.bytes) })) }),
			});
			expect(configured.status).toBe(200);
			const first = await request(worker, `/run/${job}`);
			expect(first).toMatchObject({ status: 200, body: { completion: { jobId: job, serviceOutcome: 'succeeded', validationStatus: 'passed' } } });
			completed = first.body.completion as Record<string, unknown>;
			expect(await request(worker, '/inspect', 'GET')).toMatchObject({ status: 200, body: { state: { renders: 1, completionReady: true }, claimCalls: 1, renderCalls: 1, completeCalls: 1 } });
			expect(await request(worker, '/expire-ready-result')).toMatchObject({ status: 200 });
		} finally { await worker.stop(); }
		worker = await start('new-result');
		try {
			expect(await request(worker, `/run/${job}`)).toEqual({ status: 200, body: { completion: completed! } });
			expect(await request(worker, '/inspect', 'GET')).toMatchObject({ status: 200, body: { state: { renders: 1, completionReady: true }, claimCalls: 1, renderCalls: 1, completeCalls: 1, reconcileCalls: 1 } });
			evidence.push('new result: Core verified staged and final synthetic artifacts; SQLite saved the frozen completion; recreation after deadline expiry reused its exact request with no additional claim, render or completion');
		} finally { await worker.stop(); }
	});

	it('recreates workerd on the same SQLite persistence without resetting a failed attempt allowance or deadline', async () => {
		let deadlineAt = 0;
		let worker = await start('restart');
		try {
			await configure(worker, 'fresh-crash');
			expect(await request(worker, `/run/${job}`)).toMatchObject({ status: 409, body: { error: 'synthetic_render_interrupted' } });
			const first = await request(worker, '/inspect', 'GET');
			expect(first).toMatchObject({ status: 200, body: { state: { jobId: job, renders: 1, stopped: true }, renderCalls: 1 } });
			const deadline = (first.body.state as Record<string, unknown>).deadlineAt;
			expect(typeof deadline).toBe('number');
			deadlineAt = deadline as number;
		} finally {
			await worker.stop();
		}

		worker = await start('restart');
		try {
			const recovered = await request(worker, '/inspect', 'GET');
			expect(recovered).toMatchObject({ status: 200, body: { state: { jobId: job, renders: 1, stopped: true, deadlineAt }, renderCalls: 1 } });
			expect(await request(worker, `/run/${job}`)).toMatchObject({ status: 409, body: { error: 'synthetic_render_interrupted' } });
			expect(await request(worker, `/run/${job}`)).toMatchObject({ status: 409, body: { error: 'retry_refused' } });
			expect(await request(worker, '/inspect', 'GET')).toMatchObject({ status: 200, body: { state: { renders: 2 }, renderCalls: 2 } });
			evidence.push('restart: renders=1, stopped=true, and deadline survived a workerd recreation; the second interrupted attempt consumed render 2 and a third delivery was retry_refused');
		} finally {
			await worker.stop();
		}
	});

	it('replays one frozen completion exactly after a runtime restart, without rendering or completing again, and pins its job identity', async () => {
		let worker = await start('ready');
		try {
			await configure(worker, 'ready');
			const first = await request(worker, `/run/${job}`);
			expect(first).toMatchObject({ status: 200, body: { completion: { jobId: job, claimId: '22222222-2222-4222-8222-222222222222', completionRequestId: `render-${attempt}` } } });
			expect(await request(worker, `/run/${otherJob}`)).toMatchObject({ status: 409, body: { error: 'different_job_state' } });
		} finally {
			await worker.stop();
		}

		worker = await start('ready');
		try {
			const replay = await request(worker, `/run/${job}`);
			expect(replay).toMatchObject({ status: 200, body: { completion: { jobId: job, completionRequestId: `render-${attempt}` } } });
			expect(await request(worker, '/inspect', 'GET')).toMatchObject({ status: 200, body: { state: { jobId: job, renders: 1, completionReady: true }, renderCalls: 0, completeCalls: 0, reconcileCalls: 2 } });
			evidence.push('duplicate delivery: the exact frozen completion recovered before and after recreation; renderCalls=0 and completeCalls=0 while reconcileCalls=2; another job was rejected');
		} finally {
			await worker.stop();
		}
	});

	it('refuses exhausted or expired state and refuses a retry while an old process is unconfirmed', async () => {
		const worker = await start('gates');
		try {
			await configure(worker, 'exhausted');
			expect(await request(worker, `/run/${job}`)).toMatchObject({ status: 409, body: { error: 'retry_refused' } });
			await configure(worker, 'expired');
			expect(await request(worker, `/run/${job}`)).toMatchObject({ status: 409, body: { error: 'retry_refused' } });
			await configure(worker, 'unconfirmed');
			expect(await request(worker, `/run/${job}`)).toMatchObject({ status: 409, body: { error: 'old_process_unconfirmed' } });
			expect(await request(worker, '/inspect', 'GET')).toMatchObject({ status: 200, body: { state: { renders: 1, stopped: false }, renderCalls: 0 } });
			expect(await request(worker, '/confirm-fresh-adapter')).toMatchObject({ status: 200 });
			expect(await request(worker, `/run/${job}`)).toMatchObject({ status: 409, body: { error: 'old_process_unconfirmed' } });
			expect(await request(worker, '/inspect', 'GET')).toMatchObject({ status: 200, body: { state: { stopped: false }, renderCalls: 0 } });
			await configure(worker, 'frozen');
			expect(await request(worker, '/inspect', 'GET')).toMatchObject({ status: 200, body: { state: { renders: 1, stopped: true, completionReady: false } } });
			evidence.push('replay gates: persisted exhausted and expired state returned retry_refused; stopped=false returned old_process_unconfirmed without a render');
		} finally {
			await worker.stop();
		}
	});

	it('refuses a new completion after expiry when exact reconciliation says it was never committed', async () => {
		let worker = await start('expired-not-committed');
		try {
			await configure(worker, 'ready-not-committed');
			expect(await request(worker, '/expire-ready-result')).toMatchObject({ status: 200 });
		} finally { await worker.stop(); }
		worker = await start('expired-not-committed');
		try {
			expect(await request(worker, `/run/${job}`)).toMatchObject({ status: 409, body: { error: 'attempt_deadline_exceeded' } });
			expect(await request(worker, '/inspect', 'GET')).toMatchObject({ status: 200, body: { renderCalls: 0, completeCalls: 0, reconcileCalls: 1 } });
			evidence.push('expired pending completion: recreation allowed the exact reconciliation read but refused a new completion mutation');
		} finally { await worker.stop(); }
	});

	it('rejects a well-typed corrupted row that would reset the persisted attempt counter to zero', async () => {
		const worker = await start('corrupt-allowance');
		try {
			await configure(worker, 'ready');
			expect(await request(worker, '/corrupt-allowance')).toMatchObject({ status: 200 });
			expect(await request(worker, `/run/${job}`)).toMatchObject({ status: 409, body: { error: 'corrupt_durable_state' } });
			evidence.push('semantic corruption: valid input plus renders=0 and no frozen result was rejected instead of granting a fresh attempt');
		} finally { await worker.stop(); }
	});

	it('fails closed on deliberately malformed SQLite state instead of restoring a fresh allowance', async () => {
		const worker = await start('corruption');
		try {
			await configure(worker, 'ready');
			expect(await request(worker, '/corrupt')).toMatchObject({ status: 200, body: { ok: true } });
			expect(await request(worker, `/run/${job}`)).toMatchObject({ status: 409, body: { error: 'corrupt_durable_state' } });
			expect(await request(worker, '/inspect', 'GET')).toMatchObject({ status: 409, body: { error: 'corrupt_durable_state' } });
			evidence.push('negative control: replacing state_json with {renders:"reset"} produced corrupt_durable_state, not a fresh claim or render');
		} finally {
			await worker.stop();
		}
	});
});
