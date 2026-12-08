import type { ImmutableObjectStore, RenderedFile, RendererInput, RendererJobStore, RendererProcess } from '../coordinator.js';
import { RenderAttemptObject } from '../cloudflare-coordinator.js';
import { RendererEntrypoint, RendererWorkflow, type RendererWorkflowBinding, type RendererWorkflowStart } from '../cloudflare-workflow.js';
import { PostgresRendererJobStore, type RendererPrivateQuery } from '../postgres-jobs.js';
import { R2ImmutableObjectStore } from '../r2-object-store.js';
export { RenderAttemptObject };

const claimId = '22222222-2222-4222-8222-222222222222';
const compileJobId = '33333333-3333-4333-8333-333333333333';
const attemptId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const digest = 'a'.repeat(64);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type FixtureMode = 'fresh-crash' | 'promotion-ack-crash' | 'ready' | 'ready-not-committed' | 'frozen' | 'exhausted' | 'expired' | 'unconfirmed';
type CounterRow = { value: number };
type ModeRow = { value: string };
type ArtifactPayload = { input: RendererInput; draft: number[]; files: { path: string; bytes: number[] }[] };
type SyntheticBindings = Cloudflare.Env & { RENDER_BUCKET: R2Bucket };
const safeArtifactPath = (path: string) => path.length > 0 && !path.includes('\\') && !path.split('/').some(part => !part || part === '.' || part === '..');

function syntheticInput(jobId: string): RendererInput {
	return {
		job_id: jobId,
		claim_id: claimId,
		compile_job_id: compileJobId,
		client_id: 'synthetic-runtime',
		table_version: 'runtime-table',
		source_digest: digest,
		content_hash: digest,
		artifact_key: 'clients/synthetic-runtime/drafts/runtime-table.json',
		renderer_version: 'synthetic-runtime',
		capability_reference: 'synthetic-only',
		claimed_at: '2026-10-11T12:00:00Z',
		status: 'held',
	};
}

/** Test-only dependencies. They model no hosted database, bucket, identity, or container capability. */
export class SyntheticRenderAttemptObject extends RenderAttemptObject {
	constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => {
			ctx.storage.transactionSync(() => {
				ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS synthetic_renderer_counts (name TEXT PRIMARY KEY, value INTEGER NOT NULL)');
				ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS synthetic_renderer_mode (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), value TEXT NOT NULL)');
				ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS synthetic_renderer_artifacts (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
			});
		});
	}

	private increment(name: string): void {
		this.ctx.storage.sql.exec('INSERT INTO synthetic_renderer_counts (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1', name);
	}

	private count(name: string): number {
		const row = this.ctx.storage.sql.exec<CounterRow>('SELECT value FROM synthetic_renderer_counts WHERE name = ?', name).toArray();
		return row.length === 1 ? row[0]!.value : 0;
	}

	private mode(): string | null {
		const row = this.ctx.storage.sql.exec<ModeRow>('SELECT value FROM synthetic_renderer_mode WHERE singleton = 1').toArray();
		return row.length === 1 ? row[0]!.value : null;
	}

	private saved(name: string): string | null {
		return this.ctx.storage.sql.exec<ModeRow>('SELECT value FROM synthetic_renderer_artifacts WHERE name = ?', name).toArray()[0]?.value ?? null;
	}

	private save(name: string, value: string): void {
		this.ctx.storage.sql.exec('INSERT INTO synthetic_renderer_artifacts (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value', name, value);
	}

	private artifacts(): ArtifactPayload | null {
		const saved = this.saved('payload');
		return saved ? JSON.parse(saved) as ArtifactPayload : null;
	}

	private inputFor(jobId: string): RendererInput | null {
		const payload = this.artifacts();
		return payload ? payload.input.job_id === jobId ? payload.input : null : syntheticInput(jobId);
	}

	private readonly query: RendererPrivateQuery = async (statement, parameters) => {
		const [jobId, claim] = parameters;
		if (statement.startsWith('select * from private.claim_rendered_validation_job')) {
			this.increment('claim');
			return uuid.test(jobId ?? '') ? [{ job_id: jobId, claim_id: claimId }] : [];
		}
		if (statement.startsWith('select * from private.load_rendered_validation_job')) {
			const loaded = jobId && claim === claimId ? this.inputFor(jobId) : null;
			return loaded ? [loaded] : [];
		}
		if (statement.startsWith('select * from private.complete_exact_rendered_validation_job')) {
			this.increment('complete');
			const value = {
				jobId, claimId: claim, completionRequestId: parameters[2], serviceOutcome: parameters[3], validationStatus: parameters[4],
				resultDigest: parameters[5], resultReference: parameters[6], rawSourceSha256: parameters[7],
			};
			if (!this.artifacts()) return [];
			this.save('terminal', JSON.stringify(value));
			return [{ job_id: jobId, status: 'passed', result_digest: parameters[5], result_reference: parameters[6], raw_source_sha256: parameters[7] }];
		}
		if (statement.startsWith('select * from private.reconcile_exact_rendered_validation_completion')) {
			this.increment('reconcile');
			if (this.mode() === 'ready-not-committed') return [{
				job_id: jobId, status: 'held', reconciliation_status: 'not-committed', result_digest: null, result_reference: null,
				completed_at: null, raw_source_sha256: null, evidence_version: null,
			}];
			const value = {
				jobId, claimId: claim, completionRequestId: parameters[2], serviceOutcome: parameters[3], validationStatus: parameters[4],
				resultDigest: parameters[5], resultReference: parameters[6], rawSourceSha256: parameters[7],
			};
			const matches = !this.artifacts() || this.saved('terminal') === JSON.stringify(value);
			return [{
				job_id: jobId, status: 'passed', reconciliation_status: matches ? 'matched' : 'conflict', result_digest: parameters[5],
				result_reference: parameters[6], completed_at: '2026-10-11T12:05:00Z', raw_source_sha256: parameters[7], evidence_version: 'exact-render-v2',
			}];
		}
		throw new Error('unexpected_synthetic_sql');
	};

	protected coordinatorDependencies(): { jobs: RendererJobStore; objects: ImmutableObjectStore; process: RendererProcess } {
		const jobs = new PostgresRendererJobStore(this.query);
		const r2 = new R2ImmutableObjectStore((this.env as SyntheticBindings).RENDER_BUCKET);
		const objects: ImmutableObjectStore = {
			get: key => r2.get(key),
			create: async (key, bytes) => {
				const created = await r2.create(key, bytes);
				if (this.mode() === 'promotion-ack-crash' && key.startsWith('clients/') && key.endsWith('/rendered.json') && this.saved('promotion-ack-crashed') === null) {
					this.save('promotion-ack-crashed', 'true');
					throw new Error('synthetic_r2_ack_lost');
				}
				return created;
			},
		};
		const process: RendererProcess = {
			describeAttempt: (input, attemptId) => ({ attemptId, owner: `${input.job_id}:${input.claim_id}:${attemptId}`, image: 'sha256:' + 'a'.repeat(64), rendererVersion: input.renderer_version, capabilityReference: input.capability_reference }),
			render: async () => {
				this.increment('render');
				await new Promise(resolve => setTimeout(resolve, 20));
					const payload = this.artifacts();
					if (payload) return payload.files.map(file => ({ path: file.path, bytes: Uint8Array.from(file.bytes) })) satisfies RenderedFile[];
				throw new Error('synthetic_render_interrupted');
			},
			confirmedStopped: async () => this.mode() !== 'unconfirmed',
		};
		return { jobs, objects, process };
	}

	async configure(mode: FixtureMode, jobId: string): Promise<void> {
		if (!uuid.test(jobId)) throw new Error('invalid_fixture_job');
		this.ctx.storage.transactionSync(() => {
			this.ctx.storage.sql.exec('DELETE FROM renderer_coordinator_state');
			this.ctx.storage.sql.exec('DELETE FROM synthetic_renderer_counts');
			this.ctx.storage.sql.exec('DELETE FROM synthetic_renderer_artifacts');
			this.ctx.storage.sql.exec('INSERT INTO synthetic_renderer_mode (singleton, value) VALUES (1, ?) ON CONFLICT(singleton) DO UPDATE SET value = excluded.value', mode);
		});
		if (mode === 'fresh-crash' || mode === 'promotion-ack-crash') return;
		const input = syntheticInput(jobId);
		const deadlineAt = mode === 'expired' ? Date.now() - 1 : Date.now() + 60_000;
		if (mode === 'ready' || mode === 'ready-not-committed' || mode === 'frozen') {
			await this.coordinatorState.write({
				renders: 1,
				stopped: true,
				deadlineAt,
				input,
				frozen: {
					attemptId,
					input,
					files: [{ path: 'evidence.json', sha256: digest, stageKey: `private/render-staging/${jobId}/${attemptId}/evidence.json` }],
					completion: {
						jobId,
						claimId,
						completionRequestId: `render-${attemptId}`,
						serviceOutcome: 'succeeded',
						validationStatus: 'passed',
						resultDigest: digest,
						resultReference: `clients/synthetic-runtime/rendered-validation/${jobId}/evidence.json`,
						rawSourceSha256: digest,
					},
					...(mode !== 'frozen' ? { completionReady: true } : {}),
				},
			});
			return;
		}
		await this.coordinatorState.write({
			renders: mode === 'exhausted' ? 2 : 1,
			stopped: mode !== 'unconfirmed',
			deadlineAt,
			input,
		});
	}

	/** Synthetic artifacts generated by the same local helper as the coordinator tests. */
	async configureArtifacts(payload: ArtifactPayload, mode: FixtureMode = 'fresh-crash'): Promise<void> {
		await this.configure(mode, payload.input.job_id);
		this.save('payload', JSON.stringify(payload));
		const objects = new R2ImmutableObjectStore((this.env as SyntheticBindings).RENDER_BUCKET);
		const bytes = Uint8Array.from(payload.draft);
		if (!await objects.create(payload.input.artifact_key, bytes)) {
			const existing = await objects.get(payload.input.artifact_key);
			if (!existing || existing.byteLength !== bytes.byteLength || !existing.every((value, index) => value === bytes[index])) throw new Error('fixture_source_conflict');
		}
	}

	async seedCanonical(path: string, bytes: number[]): Promise<boolean> {
		const payload = this.artifacts();
		if (!payload || !safeArtifactPath(path)) throw new Error('invalid_fixture_object');
		return new R2ImmutableObjectStore((this.env as SyntheticBindings).RENDER_BUCKET).create(
			`clients/${payload.input.client_id}/rendered-validation/${payload.input.job_id}/${path}`,
			Uint8Array.from(bytes),
		);
	}

	async readCanonical(path: string): Promise<number[] | null> {
		const payload = this.artifacts();
		if (!payload || !safeArtifactPath(path)) throw new Error('invalid_fixture_object');
		const bytes = await new R2ImmutableObjectStore((this.env as SyntheticBindings).RENDER_BUCKET).get(
			`clients/${payload.input.client_id}/rendered-validation/${payload.input.job_id}/${path}`,
		);
		return bytes ? Array.from(bytes) : null;
	}

	async raceObject(key: string, first: number[], second: number[]): Promise<{ creates: boolean[]; bytes: number[] | null }> {
		if (!key.startsWith('private/runtime-fixture/')) throw new Error('invalid_fixture_object');
		const objects = new R2ImmutableObjectStore((this.env as SyntheticBindings).RENDER_BUCKET);
		const creates = await Promise.all([objects.create(key, Uint8Array.from(first)), objects.create(key, Uint8Array.from(second))]);
		const bytes = await objects.get(key);
		return { creates, bytes: bytes ? Array.from(bytes) : null };
	}

	async expireReadyResult(): Promise<void> {
		const saved = await this.coordinatorState.read();
		if (!saved?.frozen?.completionReady) throw new Error('fixture_not_ready');
		await this.coordinatorState.write({ ...saved, deadlineAt: Date.now() - 1 });
	}

	async corrupt(): Promise<void> {
		this.ctx.storage.sql.exec('INSERT INTO renderer_coordinator_state (singleton, state_json) VALUES (1, ?) ON CONFLICT(singleton) DO UPDATE SET state_json = excluded.state_json', '{"renders":"reset"}');
	}

	async corruptAllowance(): Promise<void> {
		this.ctx.storage.sql.exec("UPDATE renderer_coordinator_state SET state_json = json_set(state_json, '$.renders', 0, '$.frozen', NULL) WHERE singleton = 1");
	}

	async confirmFreshAdapter(): Promise<void> {
		this.ctx.storage.sql.exec("UPDATE synthetic_renderer_mode SET value = 'fresh-crash' WHERE singleton = 1");
	}

	async inspect(): Promise<Record<string, unknown>> {
		const saved = await this.coordinatorState.read();
		return {
			state: saved ? { jobId: saved.input?.job_id, renders: saved.renders, stopped: saved.stopped, deadlineAt: saved.deadlineAt, completionReady: saved.frozen?.completionReady ?? false } : null,
			renderCalls: this.count('render'),
			claimCalls: this.count('claim'),
			completeCalls: this.count('complete'),
			reconcileCalls: this.count('reconcile'),
		};
	}
}

type FixtureEnv = Cloudflare.Env & {
	RENDER_COORDINATOR: DurableObjectNamespace<SyntheticRenderAttemptObject>;
	PRODUCTION_RENDER_COORDINATOR: DurableObjectNamespace<RenderAttemptObject>;
	RENDER_BUCKET: R2Bucket;
	RENDER_WORKFLOW: RendererWorkflowBinding & Workflow<RendererWorkflowStart>;
	RENDERER_PRIVATE: Service<SyntheticRendererEntrypoint>;
};

export class SyntheticRendererEntrypoint extends RendererEntrypoint {}
export class SyntheticRendererWorkflow extends RendererWorkflow {
	protected override attempts() { return (this.env as unknown as FixtureEnv).RENDER_COORDINATOR; }
}

function fixture(env: FixtureEnv, name = 'synthetic-render-coordinator'): DurableObjectStub<SyntheticRenderAttemptObject> {
	return env.RENDER_COORDINATOR.get(env.RENDER_COORDINATOR.idFromName(name));
}

export default {
	async fetch(request: Request, env: FixtureEnv): Promise<Response> {
		const url = new URL(request.url);
		const [action, mode, jobId] = url.pathname.slice(1).split('/');
		try {
			if (request.method === 'POST' && action === 'service-http') return env.RENDERER_PRIVATE.fetch(new Request('https://synthetic.invalid/start', { method: 'POST' }));
			if (request.method === 'POST' && action === 'dispatch') {
				return Response.json(await env.RENDERER_PRIVATE.start(await request.json()));
			}
			if (request.method === 'POST' && action === 'inject-workflow' && mode && jobId) {
				const instance = await env.RENDER_WORKFLOW.create({ id: mode, params: { jobId } });
				return Response.json({ id: instance.id });
			}
			if (request.method === 'GET' && action === 'workflow-status' && mode) {
				const instance = await env.RENDER_WORKFLOW.get(mode);
				return Response.json({ id: instance.id, ...await instance.status() });
			}
			if (request.method === 'POST' && action === 'workflow-restart' && mode) {
				await (env.RENDER_WORKFLOW as Workflow<RendererWorkflowStart>).get(mode).then(instance => instance.restart({ from: { name: 'deliver saved renderer job' } }));
				return Response.json({ ok: true });
			}
			if (request.method === 'POST' && action === 'workflow-configure' && mode && jobId) {
				await fixture(env, jobId).configure(mode as FixtureMode, jobId);
				return Response.json({ ok: true });
			}
			if (request.method === 'POST' && action === 'workflow-artifacts') {
				const payload = await request.json() as ArtifactPayload & { mode?: FixtureMode };
				await fixture(env, payload.input.job_id).configureArtifacts(payload, payload.mode);
				return Response.json({ ok: true });
			}
			if (request.method === 'GET' && action === 'workflow-inspect' && mode) return Response.json(await fixture(env, mode).inspect());
			if (request.method === 'POST' && action === 'r2-race') {
				const body = await request.json() as { key: string; first: number[]; second: number[] };
				return Response.json(await fixture(env).raceObject(body.key, body.first, body.second));
			}
			if (request.method === 'POST' && action === 'seed-conflict') {
				const body = await request.json() as { path: string; bytes: number[] };
				return Response.json({ created: await fixture(env, mode).seedCanonical(body.path, body.bytes) });
			}
			if (request.method === 'GET' && action === 'read-canonical' && mode && jobId) return Response.json({ bytes: await fixture(env, mode).readCanonical(decodeURIComponent(jobId)) });
			if (request.method === 'POST' && action === 'corrupt-allowance') {
				await fixture(env).corruptAllowance();
				return Response.json({ ok: true });
			}
			if (request.method === 'POST' && action === 'confirm-fresh-adapter') {
				await fixture(env).confirmFreshAdapter();
				return Response.json({ ok: true });
			}
			if (request.method === 'POST' && action === 'production-run') {
				return Response.json({ completion: await env.PRODUCTION_RENDER_COORDINATOR.getByName('synthetic-production-refusal').run(mode ?? '') });
			}
			if (request.method === 'POST' && action === 'production-start') {
				await env.PRODUCTION_RENDER_COORDINATOR.getByName('synthetic-production-refusal').runPinnedImage('synthetic-image');
				return Response.json({ ok: true });
			}
			if (request.method === 'POST' && action === 'artifacts') {
				const payload = await request.json() as ArtifactPayload & { mode?: FixtureMode };
				await fixture(env).configureArtifacts(payload, payload.mode);
				return Response.json({ ok: true });
			}
			if (request.method === 'POST' && action === 'expire-ready-result') {
				await fixture(env).expireReadyResult();
				return Response.json({ ok: true });
			}
			if (request.method === 'POST' && action === 'configure' && mode && jobId) {
				await fixture(env).configure(mode as FixtureMode, jobId);
				return Response.json({ ok: true });
			}
			if (request.method === 'POST' && action === 'corrupt') {
				await fixture(env).corrupt();
				return Response.json({ ok: true });
			}
			if (request.method === 'POST' && action === 'run' && mode) return Response.json({ completion: await fixture(env).run(mode) });
			if (request.method === 'GET' && action === 'inspect') return Response.json(await fixture(env).inspect());
			return new Response('not found', { status: 404 });
		} catch (error) {
			return Response.json({ error: error instanceof Error ? error.message : 'unknown_error' }, { status: 409 });
		}
	},
};
