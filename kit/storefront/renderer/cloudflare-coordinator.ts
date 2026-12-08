import { DurableObject } from 'cloudflare:workers';

import { parseRenderedValidationInput } from 'aisles-core/rendered-validation-input';

import {
	RenderCoordinator,
	type Completion,
	type CoordinatorState,
	type CoordinatorStateStore,
	type FrozenRender,
	type ImmutableObjectStore,
	type RendererInput,
	type RendererJobStore,
	type RendererProcess,
	type RenderAttempt,
} from './coordinator.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest = /^[0-9a-f]{64}$/;

type StoredStateRow = { state_json: string };
type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null;
}

function exactKeys(value: JsonRecord, keys: readonly string[]): boolean {
	const actual = Object.keys(value).sort();
	return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function input(value: unknown): RendererInput | null {
	const candidate = record(value);
	if (!candidate || typeof candidate.job_id !== 'string' || typeof candidate.claim_id !== 'string') return null;
	return parseRenderedValidationInput(candidate, { jobId: candidate.job_id, claimId: candidate.claim_id });
}

function sameInput(left: RendererInput, right: RendererInput): boolean {
	return Object.entries(left).every(([key, value]) => right[key as keyof RendererInput] === value);
}

function safePath(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && !value.includes('\\') && !value.split('/').some(part => !part || part === '.' || part === '..');
}

function attempt(value: unknown, savedInput: RendererInput): RenderAttempt | null {
	const candidate = record(value);
	if (!candidate || !exactKeys(candidate, ['attemptId', 'capabilityReference', 'image', 'owner', 'rendererVersion'])
		|| typeof candidate.attemptId !== 'string' || !uuid.test(candidate.attemptId)
		|| typeof candidate.owner !== 'string' || candidate.owner.length < 1 || candidate.owner.length > 512
		|| typeof candidate.image !== 'string' || candidate.image.length > 256
		|| !/^(?:sha256:[0-9a-f]{64}|registry\.cloudflare\.com\/[a-z0-9._/-]+@sha256:[0-9a-f]{64}|cloudflare-dev\/[a-z0-9._/-]+:[a-z0-9._-]+)$/.test(candidate.image)
		|| candidate.rendererVersion !== savedInput.renderer_version || candidate.capabilityReference !== savedInput.capability_reference) return null;
	const owner = `${savedInput.job_id}:${savedInput.claim_id}:${candidate.attemptId}`;
	if (candidate.owner !== owner && candidate.owner !== `docker:${owner}` && candidate.owner !== `test:${owner}`) return null;
	return { attemptId: candidate.attemptId, owner: candidate.owner, image: candidate.image, rendererVersion: candidate.rendererVersion, capabilityReference: candidate.capabilityReference };
}

function frozen(value: unknown, savedInput: RendererInput): FrozenRender | null {
	const candidate = record(value);
	const frozenKeys = Object.hasOwn(candidate ?? {}, 'completionReady')
		? ['attemptId', 'completion', 'completionReady', 'files', 'input']
		: ['attemptId', 'completion', 'files', 'input'];
	if (!candidate || !exactKeys(candidate, frozenKeys)) return null;
	if (typeof candidate.attemptId !== 'string' || !uuid.test(candidate.attemptId)
		|| (candidate.completionReady !== undefined && typeof candidate.completionReady !== 'boolean') || !Array.isArray(candidate.files)) return null;
	const frozenInput = input(candidate.input);
	if (!frozenInput || !sameInput(frozenInput, savedInput) || candidate.files.length === 0) return null;
	const stagePrefix = `private/render-staging/${savedInput.job_id}/${candidate.attemptId}/`;
	const paths = new Set<string>();
	const files: FrozenRender['files'] = [];
	for (const rawFile of candidate.files) {
		const file = record(rawFile);
		if (!file || !exactKeys(file, ['path', 'sha256', 'stageKey']) || !safePath(file.path) || typeof file.sha256 !== 'string' || !digest.test(file.sha256)
			|| typeof file.stageKey !== 'string' || file.stageKey !== `${stagePrefix}${file.path}` || paths.has(file.path)) return null;
		paths.add(file.path);
		files.push({ path: file.path, sha256: file.sha256, stageKey: file.stageKey });
	}
	if (!paths.has('evidence.json')) return null;
	const completion = record(candidate.completion);
	const resultReference = `clients/${savedInput.client_id}/rendered-validation/${savedInput.job_id}/evidence.json`;
	if (!completion || !exactKeys(completion, ['claimId', 'completionRequestId', 'jobId', 'rawSourceSha256', 'resultDigest', 'resultReference', 'serviceOutcome', 'validationStatus'])
		|| completion.jobId !== savedInput.job_id || completion.claimId !== savedInput.claim_id || completion.completionRequestId !== `render-${candidate.attemptId}`
		|| completion.serviceOutcome !== 'succeeded' || completion.validationStatus !== 'passed' || completion.resultReference !== resultReference
		|| typeof completion.resultDigest !== 'string' || !digest.test(completion.resultDigest)
		|| typeof completion.rawSourceSha256 !== 'string' || !digest.test(completion.rawSourceSha256)) return null;
	return {
		attemptId: candidate.attemptId,
		input: frozenInput,
		files,
		completion: {
			jobId: completion.jobId,
			claimId: completion.claimId,
			completionRequestId: completion.completionRequestId,
			serviceOutcome: 'succeeded',
			validationStatus: 'passed',
			resultDigest: completion.resultDigest,
			resultReference: completion.resultReference,
			rawSourceSha256: completion.rawSourceSha256,
		},
		completionReady: candidate.completionReady === true,
	};
}

function state(value: unknown): CoordinatorState | null {
	const candidate = record(value);
	const stateKeys = ['deadlineAt', 'input', 'renders', 'stopped'];
	if (Object.hasOwn(candidate ?? {}, 'frozen')) stateKeys.push('frozen');
	if (Object.hasOwn(candidate ?? {}, 'attempt')) stateKeys.push('attempt');
	stateKeys.sort();
	if (!candidate || !exactKeys(candidate, stateKeys)
		|| typeof candidate.renders !== 'number' || !Number.isSafeInteger(candidate.renders) || candidate.renders < 1 || candidate.renders > 2
		|| typeof candidate.stopped !== 'boolean' || typeof candidate.deadlineAt !== 'number' || !Number.isSafeInteger(candidate.deadlineAt) || candidate.deadlineAt <= 0) return null;
	const savedInput = input(candidate.input);
	if (!savedInput) return null;
	if (candidate.frozen === undefined || candidate.frozen === null) {
		const savedAttempt = candidate.attempt === undefined ? undefined : attempt(candidate.attempt, savedInput);
		// Keep historical stopped rows readable; an active historical row has no
		// target to inspect and RenderCoordinator will fence it.
		if (candidate.attempt !== undefined && !savedAttempt) return null;
		return { renders: candidate.renders, stopped: candidate.stopped, deadlineAt: candidate.deadlineAt, input: savedInput, attempt: savedAttempt ?? undefined };
	}
	const savedFrozen = frozen(candidate.frozen, savedInput);
	if (!savedFrozen || !candidate.stopped || candidate.renders === 0) return null;
	return { renders: candidate.renders, stopped: true, deadlineAt: candidate.deadlineAt, input: savedInput, frozen: savedFrozen };
}

/** SQLite state for one already-routed render job. Invalid rows are corruption, not a fresh coordinator. */
export class SqliteCoordinatorStateStore implements CoordinatorStateStore {
	constructor(private readonly durableState: DurableObjectState) {
		durableState.blockConcurrencyWhile(async () => {
			durableState.storage.transactionSync(() => {
				durableState.storage.sql.exec(`
					CREATE TABLE IF NOT EXISTS renderer_coordinator_state (
						singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
						state_json TEXT NOT NULL
					)
				`);
			});
		});
	}

	async read(): Promise<CoordinatorState | null> {
		const rows = this.durableState.storage.sql.exec<StoredStateRow>('SELECT state_json FROM renderer_coordinator_state WHERE singleton = 1').toArray();
		if (rows.length === 0) return null;
		if (rows.length !== 1) throw new Error('corrupt_durable_state');
		try {
			const decoded = state(JSON.parse(rows[0]!.state_json));
			if (!decoded) throw new Error('corrupt_durable_state');
			return decoded;
		} catch (error) {
			if (error instanceof Error && error.message === 'corrupt_durable_state') throw error;
			throw new Error('corrupt_durable_state');
		}
	}

	async write(next: CoordinatorState): Promise<void> {
		const decoded = state(next);
		if (!decoded) throw new Error('invalid_durable_state');
		const encoded = JSON.stringify({ ...decoded, frozen: decoded.frozen ?? null });
		this.durableState.storage.transactionSync(() => {
			this.durableState.storage.sql.exec(
				'INSERT INTO renderer_coordinator_state (singleton, state_json) VALUES (1, ?) ON CONFLICT(singleton) DO UPDATE SET state_json = excluded.state_json',
				encoded,
			);
		});
	}
}

/**
 * The pinned Worker types support the direct Durable Object Container API.
 * This class deliberately has no public fetch handler: Workflow/service
 * bindings invoke it privately after the job-store adapter is installed.
 */
export class RenderAttemptObject extends DurableObject {
	protected readonly coordinatorState: SqliteCoordinatorStateStore;
	private coordinator: RenderCoordinator | undefined;

	constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
		super(ctx, env);
		this.coordinatorState = new SqliteCoordinatorStateStore(ctx);
	}

	/** The approved service join supplies these dependencies in a later slice. */
	protected coordinatorDependencies(): { jobs: RendererJobStore; objects: ImmutableObjectStore; process: RendererProcess } {
		throw new Error('hosted_renderer_dependencies_unavailable');
	}

	/** Private binding/Workflow RPC only. The production Worker exports no HTTP trigger. */
	async run(jobId: string): Promise<Completion> {
		if (!this.coordinator) {
			const dependencies = this.coordinatorDependencies();
			this.coordinator = new RenderCoordinator(this.coordinatorState, dependencies.jobs, dependencies.objects, dependencies.process);
		}
		return this.coordinator.run(jobId);
	}

	async runPinnedImage(image: string): Promise<void> {
		void image;
		// ADR-0019 requires owner-approved spend, deployment-wide concurrency and
		// storage limits before hosted admission. No shared private job adapter
		// supplies those limits or the per-job durable join yet, so this typed
		// skeleton must refuse rather than start a billable process.
		throw new Error('hosted_start_refused_without_approved_limits_and_durable_join');
	}
}
