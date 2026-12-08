// Loopback-only proof entrypoint. Never imported by a production Worker.
import { createHash, randomUUID } from 'node:crypto';
import { RenderAttemptObject } from '../cloudflare-coordinator.js';
import { RenderCoordinator, type RendererProcess, type Completion } from '../coordinator.js';
import { DirectContainerRendererProcess } from '../container-process.js';
import { createPostgresRendererJobStore } from '../postgres-jobs.js';
import { R2ImmutableObjectStore } from '../r2-object-store.js';
import { RendererEntrypoint, RendererWorkflow } from '../cloudflare-workflow.js';

type FixtureEnv = {
	DATABASE_URL: string; DATABASE_LOGIN: string; LOCAL_FIXTURE: string;
	RENDER_BUCKET: R2Bucket; RENDER_ATTEMPT: DurableObjectNamespace<ConnectedRenderAttemptObject>;
	RENDERER_PRIVATE: Service<RendererEntrypoint>; RENDER_WORKFLOW: Workflow;
};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export class ConnectedRenderAttemptObject extends RenderAttemptObject {
	private lastInspection: string | undefined;
	private fixtureEnv(): FixtureEnv {
		const env = this.env as unknown as FixtureEnv;
		if (env.LOCAL_FIXTURE !== 'disposable-loopback-only' || new URL(env.DATABASE_URL).hostname !== '127.0.0.1') throw new Error('local_fixture_required');
		return env;
	}
	private audit(kind: string, value: unknown): void {
		this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS connection_audit (sequence INTEGER PRIMARY KEY, kind TEXT NOT NULL, value_json TEXT NOT NULL)');
		this.ctx.storage.sql.exec('INSERT INTO connection_audit(kind,value_json) VALUES (?,?)', kind, JSON.stringify(value));
	}
	private containerDiagnostic(kind: string, value: unknown): void {
		if (kind === 'inspect') {
			const serialized = JSON.stringify(value);
			if (serialized === this.lastInspection) return;
			this.lastInspection = serialized;
		}
		const row = this.ctx.storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM connection_audit WHERE kind LIKE 'container-%'").toArray()[0]!;
		if (row.count < 64) this.audit(`container-${kind}`, value);
		else if (row.count === 64) this.audit('container-diagnostics-truncated', { limit: 64 });
	}
	private diagnosticError(error: unknown): { name: string; message: string } {
		return error instanceof Error ? { name: error.name, message: error.message.slice(0, 512) } : { name: typeof error, message: String(error).slice(0, 512) };
	}
	protected coordinatorDependencies(rebound = false) {
		const env = this.fixtureEnv();
		const base = createPostgresRendererJobStore(env.DATABASE_URL, env.DATABASE_LOGIN);
		const jobs = { ...base, complete: async (input: Completion) => {
			const result = await base.complete(input);
			if (result && this.ctx.storage.sql.exec<{ lose_ack: number }>('SELECT lose_ack FROM connection_fault LIMIT 1').toArray()[0]?.lose_ack === 1) {
				this.ctx.storage.sql.exec('UPDATE connection_fault SET lose_ack=0');
				throw new Error('synthetic_lost_sql_completion_ack');
			}
			return result;
		} };
		const baseObjects = new R2ImmutableObjectStore(env.RENDER_BUCKET);
		const objects = { get: baseObjects.get.bind(baseObjects), create: async (key: string, bytes: Uint8Array) => {
			const fault = this.ctx.storage.sql.exec<{ promotion: number }>('SELECT promotion FROM connection_fault LIMIT 1').toArray()[0]!;
			if (key.includes('/rendered-validation/') && fault.promotion > 0) {
				this.ctx.storage.sql.exec('UPDATE connection_fault SET promotion=promotion-1');
				if (fault.promotion === 1) throw new Error('synthetic_partial_promotion');
			}
			return baseObjects.create(key, bytes);
		} };
		const native = this.ctx.container!;
		const observed = new Proxy(native, { get: (target, key) => {
			if (key === 'inspect') return async () => {
				try {
					const mode = this.ctx.storage.sql.exec<{ inspection: number }>('SELECT inspection FROM connection_fault LIMIT 1').toArray()[0]?.inspection;
					if (mode === 1) throw new Error('synthetic_inspect_unavailable');
					const nativeInfo = await target.inspect();
					// Deliberately injected metadata; the raw native observation remains evidence.
					const info = mode === 2 && nativeInfo ? { ...nativeInfo, image: '' } : nativeInfo;
					if (mode === 2) this.containerDiagnostic('injected-empty-image', { nativeInfo, observedInfo: info });
					this.containerDiagnostic('inspect', info); return info;
				} catch (error) { this.containerDiagnostic('inspect-error', this.diagnosticError(error)); throw error; }
			};
			if (key === 'start') return (options: ContainerStartupOptions) => { this.audit('start', options); target.start(options); };
			if (key === 'monitor') return () => {
				this.containerDiagnostic('monitor-open', null);
				return target.monitor().then(
					value => { this.containerDiagnostic('monitor-resolved', null); return value; },
					error => { this.containerDiagnostic('monitor-rejected', this.diagnosticError(error)); throw error; },
				);
			};
			if (key === 'exec') return async (cmd: string[], options?: ContainerExecOptions) => {
				try {
					const process = await target.exec(cmd, options);
					this.containerDiagnostic('exec', { cmd, stdin: options?.stdin, stdout: options?.stdout, stderr: options?.stderr, signalAborted: options?.signal?.aborted ?? false });
					const aborted = () => this.containerDiagnostic('exec-aborted', null);
					options?.signal?.addEventListener('abort', aborted, { once: true });
					void process.exitCode.then(
						code => { options?.signal?.removeEventListener('abort', aborted); this.containerDiagnostic('exec-exit', { code }); },
						error => { options?.signal?.removeEventListener('abort', aborted); this.containerDiagnostic('exec-exit-error', this.diagnosticError(error)); },
					).catch(() => {});
					return process;
				} catch (error) { this.containerDiagnostic('exec-error', this.diagnosticError(error)); throw error; }
			};
			if (key === 'destroy') return async (error?: unknown) => {
				try {
					const before = await target.inspect(); this.audit('stop-before', before); this.containerDiagnostic('destroy-before', before);
					await target.destroy(error);
					const after = await target.inspect(); this.audit('stop-after', after); this.containerDiagnostic('destroy-after', after);
				} catch (failure) { this.containerDiagnostic('destroy-error', this.diagnosticError(failure)); throw failure; }
			};
			const value = Reflect.get(target, key, target);
			return typeof value === 'function' ? value.bind(target) : value;
		} });
		const binding = rebound
			? { image: native.images.rebound!, rendererVersion: 'local-kibble-renderer-v2', capabilityReference: 'synthetic rebound renderer capability' }
			: { image: native.images.renderer!, rendererVersion: 'local-kibble-renderer-v1', capabilityReference: 'synthetic renderer capability' };
		if (rebound) this.audit('rebound-binding', { binding, images: native.images });
		const process: RendererProcess = new DirectContainerRendererProcess(observed, binding, objects, { localFixture: true });
		return { jobs, objects, process };
	}
	async configure(loseAck: boolean, partialPromotion = false): Promise<void> {
		this.fixtureEnv();
		this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS connection_fault (lose_ack INTEGER NOT NULL, inspection INTEGER NOT NULL, promotion INTEGER NOT NULL)');
		if (this.ctx.storage.sql.exec('SELECT * FROM connection_fault').toArray().length) throw new Error('fixture_already_configured');
		this.ctx.storage.sql.exec('INSERT INTO connection_fault VALUES (?,0,?)', loseAck ? 1 : 0, partialPromotion ? 2 : 0);
		this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS connection_audit (sequence INTEGER PRIMARY KEY, kind TEXT NOT NULL, value_json TEXT NOT NULL)');
	}
	async inspectionMode(mode: string): Promise<void> {
		this.fixtureEnv();
		if (!['available', 'unavailable', 'empty-image'].includes(mode)) throw new Error('invalid_fixture_inspection_mode');
		this.ctx.storage.sql.exec('UPDATE connection_fault SET inspection=?', mode === 'unavailable' ? 1 : mode === 'empty-image' ? 2 : 0);
	}
	async stopRecorded(jobId: string, rebound: boolean): Promise<unknown> {
		const state = await this.coordinatorState.read();
		if (!state?.attempt || !state.input || state.input.job_id !== jobId) throw new Error('fixture_attempt_required');
		const { process } = this.coordinatorDependencies(rebound);
		let oldInputRefused = false;
		if (rebound) {
			try { process.describeAttempt(state.input, randomUUID()); }
			catch (error) { if (!(error instanceof Error) || error.message !== 'invalid_renderer_attempt') throw error; oldInputRefused = true; }
		}
		const confirmedStopped = await process.confirmedStopped(state.attempt);
		this.audit('recorded-stop-result', { confirmedStopped, oldInputRefused });
		return { confirmedStopped, oldInputRefused, container: await this.ctx.container!.inspect() };
	}
	async seedActive(jobId: string, foreign = false): Promise<unknown> {
		const { jobs, process } = this.coordinatorDependencies();
		const claim = await jobs.claim(jobId, jobId); if (!claim) throw new Error('claim_refused');
		const input = await jobs.load(jobId, claim.claimId); if (!input) throw new Error('input_refused');
		const prior = await this.coordinatorState.read();
		if (prior) {
			if (prior.input?.job_id !== jobId || prior.input.claim_id !== claim.claimId || !prior.attempt || prior.renders !== 1 || prior.stopped || prior.frozen) throw new Error('fixture_seed_conflict');
			const inspected = await this.ctx.container!.inspect();
			const labels = { 'ar.owner': hash(foreign ? 'owned-test-foreign-label' : prior.attempt.owner), 'ar.image': hash(prior.attempt.image), 'ar.attempt': hash(prior.attempt.attemptId) };
			if (!inspected || (inspected.image !== '' && inspected.image !== prior.attempt.image) || !Object.entries(labels).every(([key, value]) => inspected.labels[key] === value)) throw new Error('fixture_seed_unconfirmed');
			return { deadlineAt: prior.deadlineAt, attempt: prior.attempt, inspected };
		}
		const attempt = process.describeAttempt(input, randomUUID());
		const deadlineAt = Date.now() + 300_000;
		await this.coordinatorState.write({ input, attempt, deadlineAt, renders: 1, stopped: false });
		const options: ContainerStartupOptions = { image: attempt.image, entrypoint: ['sleep', 'infinity'], enableInternet: false, labels: { 'ar.owner': hash(foreign ? 'owned-test-foreign-label' : attempt.owner), 'ar.image': hash(attempt.image), 'ar.attempt': hash(attempt.attemptId) } };
		this.audit('start', options); this.ctx.container!.start(options);
		const inspected = await this.ctx.container!.inspect(); this.audit('seed-inspect', inspected);
		return { deadlineAt, attempt, inspected };
	}
	async recoverAfterDeadline(jobId: string): Promise<Completion> {
		const state = await this.coordinatorState.read(); if (!state?.frozen?.completionReady) throw new Error('completion_not_ready');
		const { jobs, objects, process } = this.coordinatorDependencies();
		return new RenderCoordinator(this.coordinatorState, jobs, objects, process, () => state.deadlineAt + 1).run(jobId);
	}
	async inspectFixture(): Promise<unknown> {
		const state = await this.coordinatorState.read();
		const audit = this.ctx.storage.sql.exec<{ sequence: number; kind: string; value_json: string }>('SELECT * FROM connection_audit ORDER BY sequence').toArray().map(row => ({ ...row, value: JSON.parse(row.value_json) }));
		return { state, audit, container: await this.ctx.container!.inspect() };
	}
	async cleanupOwnedTest(): Promise<void> {
		// This namespace and its containers are created by the disposable harness.
		this.fixtureEnv(); await this.ctx.container!.destroy();
	}
}
export { RendererEntrypoint, RendererWorkflow, RenderAttemptObject };

export default { async fetch(request: Request, rawEnv: unknown): Promise<Response> {
	const env = rawEnv as FixtureEnv;
	if (env.LOCAL_FIXTURE !== 'disposable-loopback-only') return new Response(null, { status: 404 });
	const url = new URL(request.url); const parts = url.pathname.split('/').filter(Boolean);
	const stub = () => env.RENDER_ATTEMPT.get(env.RENDER_ATTEMPT.idFromName(parts[1]!));
	try {
		if (parts[0] === 'seed' && request.method === 'POST') {
			const body = await request.json() as { key: string; bytes: string };
			const bytes = Uint8Array.from(atob(body.bytes), character => character.charCodeAt(0));
			return Response.json({ created: await new R2ImmutableObjectStore(env.RENDER_BUCKET).create(body.key, bytes) });
		}
		if (parts[0] === 'object') { const object = await env.RENDER_BUCKET.get(decodeURIComponent(parts[1]!)); return object ? new Response(object.body) : new Response(null, { status: 404 }); }
		if (parts[0] === 'configure') { await stub().configure(parts[2] === 'lose-ack', parts[2] === 'partial-promotion'); return Response.json({ ok: true }); }
		if (parts[0] === 'inspection') { await stub().inspectionMode(parts[2]!); return Response.json({ ok: true }); }
		if (parts[0] === 'stop-recorded') return Response.json(await stub().stopRecorded(parts[1]!, parts[2] === 'rebound'));
		if (parts[0] === 'seed-active') return Response.json(await stub().seedActive(parts[1]!, parts[2] === 'foreign'));
		if (parts[0] === 'dispatch') return Response.json(await env.RENDERER_PRIVATE.start(await request.json()));
		if (parts[0] === 'status') return Response.json(await (await env.RENDER_WORKFLOW.get(parts[1]!)).status());
		if (parts[0] === 'inspect') return Response.json(await stub().inspectFixture());
		if (parts[0] === 'recover') return Response.json(await stub().recoverAfterDeadline(parts[1]!));
		if (parts[0] === 'run') return Response.json(await stub().run(parts[1]!));
		if (parts[0] === 'cleanup') { await stub().cleanupOwnedTest(); return Response.json({ ok: true }); }
		if (parts[0] === 'wrong-login') {
			const connection = new URL(env.DATABASE_URL); connection.username = parts[1]!;
			await createPostgresRendererJobStore(connection.toString(), parts[1]!).claim('11111111-1111-4111-8111-111111111111', 'wrong-login-probe');
			return Response.json({ refused: false });
		}
		return new Response(null, { status: 404 });
	} catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'unknown' }, { status: 409 }); }
} };
