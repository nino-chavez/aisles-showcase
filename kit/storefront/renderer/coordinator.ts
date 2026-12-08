import { createHash, randomUUID } from 'node:crypto';
import { RENDERED_EVIDENCE_LIMITS, verifyExactRenderedDraftEvidence, type ExactRenderedEvidenceExpectation, type RenderedEvidenceBucket } from 'aisles-core';

import { parseRenderedValidationInput, type RenderedValidationInput } from 'aisles-core/rendered-validation-input';

export type RendererInput = RenderedValidationInput;
type FrozenInput = RendererInput;
export type RenderedFile = { path: string; bytes: Uint8Array };
export type Completion = { jobId: string; claimId: string; completionRequestId: string; serviceOutcome: 'succeeded'; validationStatus: 'passed'; resultDigest: string; resultReference: string; rawSourceSha256: string };
export type CompletionReconciliation = { status: 'matched' } | { status: 'conflict' } | { status: 'not-committed' };
export type FrozenRender = { attemptId: string; input: FrozenInput; files: Array<{ path: string; sha256: string; stageKey: string }>; completion: Completion; completionReady?: boolean };
/** Exact identity recorded before a process may be started. */
export type RenderAttempt = { attemptId: string; owner: string; image: string; rendererVersion: string; capabilityReference: string };

export interface RendererJobStore {
	claim(jobId: string, claimRequestId: string): Promise<{ claimId: string } | null>;
	load(jobId: string, claimId: string): Promise<RendererInput | null>;
	complete(input: Completion): Promise<{ resultDigest: string; resultReference: string; rawSourceSha256: string } | null>;
	/** Reads a saved exact terminal result; it cannot create or select one. */
	reconcile(input: Completion): Promise<CompletionReconciliation | null>;
}
export interface ImmutableObjectStore { get(key: string): Promise<Uint8Array | null>; /** Conditional create. */ create(key: string, bytes: Uint8Array): Promise<boolean>; }
export interface RendererProcess {
	/** Deterministic, bounded identity for one protected input and attempt. */
	describeAttempt(input: RendererInput, attemptId: string): RenderAttempt;
	/** Must stop work when signal aborts before resolving. */
	render(input: RendererInput, attemptId: string, signal: AbortSignal): Promise<readonly RenderedFile[]>;
	/** False means the process is uncertain, so retry and promotion are refused. */
	confirmedStopped(attempt?: RenderAttempt): Promise<boolean>;
}
export interface CoordinatorState { frozen?: FrozenRender; input?: FrozenInput; attempt?: RenderAttempt; renders: number; stopped: boolean; deadlineAt: number }
export interface CoordinatorStateStore { read(): Promise<CoordinatorState | null>; write(state: CoordinatorState): Promise<void> }

const fiveMinutes = 5 * 60_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const exact = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && a.every((value, index) => value === b[index]);
const canonical = (input: FrozenInput, path: string) => `clients/${input.client_id}/rendered-validation/${input.job_id}/${path}`;
const stage = (input: FrozenInput, attemptId: string, path: string) => `private/render-staging/${input.job_id}/${attemptId}/${path}`;
function relative(path: string): void { if (!path || path.includes('\\') || path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('unsafe_artifact_path'); }
function freezeInput(input: RendererInput): FrozenInput { return structuredClone(input); }
function sameInput(input: RendererInput, frozen: FrozenInput): boolean { const current = freezeInput(input); return Object.entries(frozen).every(([key, value]) => current[key as keyof FrozenInput] === value); }
function validInput(input: RendererInput): boolean { return parseRenderedValidationInput(input, { jobId: input.job_id, claimId: input.claim_id }) !== null; }
function stream(bytes: Uint8Array): ReadableStream<Uint8Array> { return new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(bytes)); controller.close(); } }); }

/** Per-job state must be a Durable Object in a hosted implementation. This local class is not a durable Workflow join. */
export class RenderCoordinator {
	private inflight: Promise<Completion> | undefined;
	private activeJobId: string | undefined;
	constructor(private readonly state: CoordinatorStateStore, private readonly jobs: RendererJobStore, private readonly objects: ImmutableObjectStore, private readonly process: RendererProcess, private readonly now = () => Date.now()) {}
	run(jobId: string): Promise<Completion> {
		if (this.inflight) return this.activeJobId === jobId ? this.inflight : Promise.reject(new Error('different_job_inflight'));
		this.activeJobId = jobId;
		this.inflight = this.runExclusive(jobId).finally(() => { this.inflight = undefined; this.activeJobId = undefined; });
		return this.inflight;
	}
	private before(deadlineAt: number): void { if (this.now() >= deadlineAt) throw new Error('attempt_deadline_exceeded'); }
	private async stopped(attempt: RenderAttempt): Promise<boolean> { return this.process.confirmedStopped(attempt); }
	private async runExclusive(jobId: string): Promise<Completion> {
		if (!uuid.test(jobId)) throw new Error('invalid_job');
		let saved = await this.state.read();
		if ((saved?.input && saved.input.job_id !== jobId) || (saved?.frozen && saved.frozen.input.job_id !== jobId)) throw new Error('different_job_state');
		if (saved?.frozen) return this.promote(saved.frozen, saved.deadlineAt);
		// A new adapter can report no active process without knowing the old one.
		// Persisted uncertainty stays fenced until explicit, authoritative recovery.
		// Legacy rows which say an attempt is active but did not record its identity
		// are permanently fenced: a recreated adapter cannot safely choose a target.
		if (saved && ((!saved.stopped && !saved.attempt) || (saved.attempt && !await this.stopped(saved.attempt)))) throw new Error('old_process_unconfirmed');
		if (saved && (saved.renders >= 2 || this.now() >= saved.deadlineAt)) throw new Error('retry_refused');
		let input: RendererInput;
		if (saved?.input) {
			const reloaded = await this.jobs.load(jobId, saved.input.claim_id);
			if (!reloaded || !validInput(reloaded) || !sameInput(reloaded, saved.input)) throw new Error('immutable_input_refused');
			input = reloaded;
		} else {
			const claim = await this.jobs.claim(jobId, jobId); if (!claim) throw new Error('claim_refused');
			const loaded = await this.jobs.load(jobId, claim.claimId);
			if (!loaded || loaded.job_id !== jobId || loaded.claim_id !== claim.claimId || !validInput(loaded)) throw new Error('immutable_input_refused');
			input = loaded; saved = { renders: 0, stopped: true, deadlineAt: this.now() + fiveMinutes, input: freezeInput(input) };
		}
		this.before(saved.deadlineAt);
		const attemptId = randomUUID(); const attempt = this.process.describeAttempt(input, attemptId);
		if (attempt.attemptId !== attemptId || !attempt.owner || !attempt.image || attempt.rendererVersion !== input.renderer_version || attempt.capabilityReference !== input.capability_reference) throw new Error('invalid_renderer_attempt_identity');
		const running: CoordinatorState = { ...saved, attempt, renders: saved.renders + 1, stopped: false, frozen: undefined };
		await this.state.write(running);
		const abort = new AbortController(); let timeout!: ReturnType<typeof setTimeout>;
		const expired = new Promise<never>((_resolve, reject) => { timeout = setTimeout(() => { abort.abort(); reject(new Error('attempt_deadline_exceeded')); }, Math.max(0, saved.deadlineAt - this.now())); });
		let files: readonly RenderedFile[]; let confirmedStopped = false;
		try { files = await Promise.race([this.process.render(input, attemptId, abort.signal), expired]); this.before(saved.deadlineAt); }
		finally {
			clearTimeout(timeout); confirmedStopped = await this.stopped(attempt);
			const current = await this.state.read();
			if (current?.attempt?.attemptId !== attemptId) throw new Error('state_changed');
			await this.state.write({ ...running, stopped: confirmedStopped });
		}
		if (!confirmedStopped) throw new Error('old_process_unconfirmed');
		const frozen = await this.freeze(input, attemptId, files!, saved.deadlineAt);
		await this.state.write({ renders: running.renders, stopped: true, deadlineAt: saved.deadlineAt, input: freezeInput(input), frozen });
		return this.promote(frozen, saved.deadlineAt);
	}
	private async freeze(input: RendererInput, attemptId: string, files: readonly RenderedFile[], deadlineAt: number): Promise<FrozenRender> {
		if (!files.length || !files.some(file => file.path === 'evidence.json')) throw new Error('incomplete_stage');
		if (files.length > RENDERED_EVIDENCE_LIMITS.pages + 3 || files.some(file => file.bytes.byteLength > RENDERED_EVIDENCE_LIMITS.artifactBytes) || files.reduce((total, file) => total + file.bytes.byteLength, 0) > RENDERED_EVIDENCE_LIMITS.totalBytes) throw new Error('stage_limit_exceeded');
		const paths = new Set<string>(), frozenInput = freezeInput(input), frozenFiles: FrozenRender['files'] = [];
		for (const file of files) {
			this.before(deadlineAt); relative(file.path); if (paths.has(file.path)) throw new Error('duplicate_stage_path'); paths.add(file.path);
			const stageKey = stage(frozenInput, attemptId, file.path), sha256 = digest(file.bytes);
			if (!await this.objects.create(stageKey, file.bytes)) { const existing = await this.objects.get(stageKey); if (!existing || !exact(existing, file.bytes)) throw new Error('stage_conflict'); }
			const staged = await this.objects.get(stageKey); if (!staged || digest(staged) !== sha256 || !exact(staged, file.bytes)) throw new Error('stage_verification_failed');
			frozenFiles.push({ path: file.path, sha256, stageKey });
		}
		const evidence = frozenFiles.find(file => file.path === 'evidence.json')!;
		const rawSource = await this.objects.get(input.artifact_key);
		if (!rawSource) throw new Error('raw_source_missing');
		const frozen: FrozenRender = { attemptId, input: frozenInput, files: frozenFiles, completion: { jobId: input.job_id, claimId: input.claim_id, completionRequestId: `render-${attemptId}`, serviceOutcome: 'succeeded', validationStatus: 'passed', resultDigest: evidence.sha256, resultReference: canonical(frozenInput, 'evidence.json'), rawSourceSha256: digest(rawSource) } };
		await this.verify(frozen, 'stage', deadlineAt); return frozen;
	}
	private expectation(frozen: FrozenRender): ExactRenderedEvidenceExpectation {
		const input = frozen.input;
		return {
			render: { source: { clientId: input.client_id, compileJobId: input.compile_job_id, tableVersion: input.table_version, contentHash: input.content_hash, sourceDigest: input.source_digest, artifactKey: input.artifact_key, rawSourceSha256: frozen.completion.rawSourceSha256 }, renderRequestId: input.job_id, evidenceDigest: frozen.completion.resultDigest },
			serviceOutcome: 'succeeded', validationStatus: 'passed', resultReference: frozen.completion.resultReference
		};
	}
	private async verify(frozen: FrozenRender, source: 'stage' | 'final', deadlineAt: number): Promise<void> {
		this.before(deadlineAt); const expectation = this.expectation(frozen);
		const bucket: RenderedEvidenceBucket = { get: async key => {
			const file = frozen.files.find(item => canonical(frozen.input, item.path) === key);
			const bytes = key === frozen.input.artifact_key ? await this.objects.get(key) : file ? await this.objects.get(source === 'stage' ? file.stageKey : key) : null;
			return bytes ? { size: bytes.byteLength, body: stream(bytes) } : null;
		} };
		const timeoutMs = Math.min(RENDERED_EVIDENCE_LIMITS.timeoutMs, deadlineAt - this.now());
		if (timeoutMs <= 0) throw new Error('attempt_deadline_exceeded');
		const result = await verifyExactRenderedDraftEvidence(bucket, expectation, { timeoutMs }); this.before(deadlineAt);
		if (!result.ok) throw new Error(`evidence_${result.reason}`);
	}
	private async promote(frozen: FrozenRender, deadlineAt: number): Promise<Completion> {
		// A persisted final-verification receipt may be recovered after the render
		// deadline, but only through the exact non-mutating reconciliation read.
		if (frozen.completionReady) return this.recoverFrozenCompletion(frozen, deadlineAt);
		this.before(deadlineAt);
		const input = await this.jobs.load(frozen.input.job_id, frozen.input.claim_id);
		if (!input || !validInput(input) || !sameInput(input, frozen.input)) throw new Error('authority_or_input_lost');
		for (const file of [...frozen.files.filter(file => file.path !== 'evidence.json'), ...frozen.files.filter(file => file.path === 'evidence.json')]) {
			this.before(deadlineAt); const staged = await this.objects.get(file.stageKey); if (!staged || digest(staged) !== file.sha256) throw new Error('frozen_stage_missing');
			const key = canonical(frozen.input, file.path);
			if (!await this.objects.create(key, staged)) { const existing = await this.objects.get(key); if (!existing || !exact(existing, staged)) throw new Error('canonical_conflict'); }
			const final = await this.objects.get(key); if (!final || !exact(final, staged)) throw new Error('final_verification_failed');
		}
		await this.verify(frozen, 'final', deadlineAt);
		const saved = await this.state.read();
		if (!saved?.frozen || saved.frozen.attemptId !== frozen.attemptId) throw new Error('state_changed');
		const ready = { ...frozen, completionReady: true };
		await this.state.write({ ...saved, frozen: ready });
		return this.completeFrozen(ready, deadlineAt);
	}
	private async completeFrozen(frozen: FrozenRender, deadlineAt: number): Promise<Completion> {
		this.before(deadlineAt);
		const result = await this.jobs.complete(frozen.completion);
		if (!result || result.resultDigest !== frozen.completion.resultDigest || result.resultReference !== frozen.completion.resultReference || result.rawSourceSha256 !== frozen.completion.rawSourceSha256) throw new Error('completion_unknown');
		return frozen.completion;
	}
	private async recoverFrozenCompletion(frozen: FrozenRender, deadlineAt: number): Promise<Completion> {
		const recovered = await this.jobs.reconcile(frozen.completion);
		if (!recovered) throw new Error('completion_reconciliation_unknown');
		if (recovered.status === 'matched') return frozen.completion;
		if (recovered.status === 'conflict') throw new Error('completion_reconciliation_conflict');
		// After expiry, exact matched recovery is allowed; new completion is not.
		this.before(deadlineAt);
		return this.completeFrozen(frozen, deadlineAt);
	}
}
