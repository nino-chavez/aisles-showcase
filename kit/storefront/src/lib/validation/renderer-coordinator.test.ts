import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RenderCoordinator, type Completion, type CompletionReconciliation, type CoordinatorState, type ImmutableObjectStore, type RenderedFile, type RendererInput } from '../../../renderer/coordinator.js';
import { validRendererArtifacts } from '../testing/renderer-artifacts.js';

const job = '11111111-1111-4111-8111-111111111111';
const claim = '22222222-2222-4222-8222-222222222222';
const encoder = new TextEncoder();
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown) => encoder.encode(JSON.stringify(value));
const copy = <T>(value: T): T => structuredClone(value);


function fixture(options: { now?: () => number; onWrite?: (value: CoordinatorState) => void } = {}) {
	const artifact = validRendererArtifacts(); let state: CoordinatorState | null = null; let terminal = false; let renders = 0; let loads = 0; let completes = 0; let reconciles = 0;
	const map = new Map<string, Uint8Array>([[artifact.input.artifact_key, artifact.draft]]);
	let render = async (_input: RendererInput, _attempt: string, _signal: AbortSignal) => { renders++; return artifact.files; };
	let load = async () => { loads++; return terminal ? null : artifact.input; };
	let completeImpl: (value: Completion) => Promise<{ resultDigest: string; resultReference: string; rawSourceSha256: string } | null> = async value => { terminal = true; return { resultDigest: value.resultDigest, resultReference: value.resultReference, rawSourceSha256: value.rawSourceSha256 }; };
	const complete = async (value: Completion) => { completes++; return completeImpl(value); };
	let reconcileImpl: (value: Completion) => Promise<CompletionReconciliation | null> = async () => terminal ? { status: 'matched' } : { status: 'not-committed' };
	const reconcile = async (value: Completion) => { reconciles++; return reconcileImpl(value); };
	let create = async (key: string, bytes: Uint8Array) => { if (map.has(key)) return false; map.set(key, bytes); return true; };
	let confirmedStopped = async () => true;
	const objects: ImmutableObjectStore = { get: async key => map.get(key) ?? null, create: (key, bytes) => create(key, bytes) };
	const coordinator = new RenderCoordinator({ read: async () => state, write: async value => { state = value; options.onWrite?.(value); } }, {
		claim: async () => ({ claimId: claim }), load: () => load(), complete: value => complete(value), reconcile: value => reconcile(value),
	}, objects, { describeAttempt: (input, attemptId) => ({ attemptId, owner: `test:${input.job_id}:${input.claim_id}:${attemptId}`, image: 'sha256:' + 'a'.repeat(64), rendererVersion: input.renderer_version, capabilityReference: input.capability_reference }), render: (input, attempt, signal) => render(input, attempt, signal), confirmedStopped: () => confirmedStopped() }, options.now);
	return {
		coordinator, map, input: artifact.input, files: artifact.files,
		renders: () => renders, loads: () => loads, completes: () => completes, reconciles: () => reconciles, state: () => state,
		setRender: (value: typeof render) => { render = value; }, setLoad: (value: typeof load) => { load = value; }, setComplete: (value: typeof completeImpl) => { completeImpl = value; }, setReconcile: (value: typeof reconcileImpl) => { reconcileImpl = value; },
		setCreate: (value: typeof create) => { create = value; }, setStopped: (value: typeof confirmedStopped) => { confirmedStopped = value; }, setState: (value: CoordinatorState) => { state = value; },
	};
}

describe('RenderCoordinator', () => {
	it('verifies real evidence in stage and final locations before completion', async () => {
		const f = fixture(); await expect(f.coordinator.run(job)).resolves.toMatchObject({ resultReference: expect.stringMatching(/evidence\.json$/) });
		expect(f.completes()).toBe(1); expect(f.renders()).toBe(1);
	});
	it('refuses new completion when saving its receipt crosses the original deadline', async () => {
		let now = Date.now();
		const f = fixture({ now: () => now, onWrite: value => { if (value.frozen?.completionReady) now = value.deadlineAt + 1; } });
		await expect(f.coordinator.run(job)).rejects.toThrow('attempt_deadline_exceeded');
		expect(f.completes()).toBe(0); expect(f.state()?.frozen?.completionReady).toBe(true);
		f.setReconcile(async () => ({ status: 'matched' }));
		await expect(f.coordinator.run(job)).resolves.toBeDefined();
		expect(f.completes()).toBe(0); expect(f.renders()).toBe(1);
	});
	it('refuses corrupt evidence before promotion or completion', async () => {
		const f = fixture(); f.setRender(async () => f.files.map(file => file.path === 'evidence.json' ? { ...file, bytes: json({}) } : file));
		await expect(f.coordinator.run(job)).rejects.toThrow('evidence_invalid'); expect(f.completes()).toBe(0);
	});
	it('refuses a partial stage before completion', async () => {
		const f = fixture(); f.setRender(async () => f.files.filter(file => file.path !== 'evidence.json'));
		await expect(f.coordinator.run(job)).rejects.toThrow('incomplete_stage'); expect(f.completes()).toBe(0);
	});
	it('reconciles a committed exact completion after a lost ACK and requester expiry without rendering again', async () => {
		const f = fixture(); let first = true;
		f.setComplete(async value => { if (first) { first = false; await Promise.resolve(); throw new Error('lost_ack'); } return { resultDigest: value.resultDigest, resultReference: value.resultReference, rawSourceSha256: value.rawSourceSha256 }; });
		f.setReconcile(async () => ({ status: 'matched' }));
		await expect(f.coordinator.run(job)).rejects.toThrow('lost_ack'); const loadsAfterTerminal = f.loads(); f.setLoad(async () => null);
		await expect(f.coordinator.run(job)).resolves.toBeDefined(); expect(f.renders()).toBe(1); expect(f.loads()).toBe(loadsAfterTerminal); expect(f.completes()).toBe(1); expect(f.reconciles()).toBe(1);
	});
	it('reuses frozen output after a crash during promotion and accepts equal canonical bytes', async () => {
		const f = fixture(); let failed = false;
		f.setCreate(async (key, bytes) => { if (!failed && key.endsWith('/rendered.json') && key.startsWith('clients/')) { failed = true; throw new Error('promotion_crash'); } if (f.map.has(key)) return false; f.map.set(key, bytes); return true; });
		await expect(f.coordinator.run(job)).rejects.toThrow('promotion_crash'); await expect(f.coordinator.run(job)).resolves.toBeDefined(); expect(f.renders()).toBe(1);
	});
	it('refuses a different job against existing frozen state', async () => {
		const f = fixture(); await f.coordinator.run(job);
		await expect(f.coordinator.run('44444444-4444-4444-8444-444444444444')).rejects.toThrow('different_job_state');
	});
	it('rechecks original authority before resuming an incomplete promotion', async () => {
		const f = fixture(); let failed = false;
		f.setCreate(async (key, bytes) => { if (!failed && key.startsWith('clients/')) { failed = true; throw new Error('promotion_crash'); } if (f.map.has(key)) return false; f.map.set(key, bytes); return true; });
		await expect(f.coordinator.run(job)).rejects.toThrow('promotion_crash');
		f.setLoad(async () => null);
		await expect(f.coordinator.run(job)).rejects.toThrow('authority_or_input_lost');
	});
	it('replays a completion-ready result after its render deadline without storage reads', async () => {
		const f = fixture(); let attempts = 0;
		f.setComplete(async value => { if (++attempts === 1) throw new Error('lost_ack'); return { resultDigest: value.resultDigest, resultReference: value.resultReference, rawSourceSha256: value.rawSourceSha256 }; });
		f.setReconcile(async () => ({ status: 'matched' }));
		await expect(f.coordinator.run(job)).rejects.toThrow('lost_ack');
		const saved = f.state(); if (!saved) throw new Error('state missing');
		f.setState({ ...saved, deadlineAt: Date.now() - 1 }); f.setLoad(async () => null); f.map.clear();
		await expect(f.coordinator.run(job)).resolves.toBeDefined();
	});
	it('refuses a raw-source mismatch or a legacy result after frozen promotion', async () => {
		const rawChanged = fixture();
		rawChanged.setComplete(async () => { throw new Error('lost_ack'); });
		rawChanged.setReconcile(async value => {
			expect(value.rawSourceSha256).toBe(sha(rawChanged.input ? rawChanged.map.get(rawChanged.input.artifact_key)! : new Uint8Array()));
			return { status: 'conflict' };
		});
		await expect(rawChanged.coordinator.run(job)).rejects.toThrow('lost_ack');
		await expect(rawChanged.coordinator.run(job)).rejects.toThrow('completion_reconciliation_conflict');
		expect(rawChanged.renders()).toBe(1); expect(rawChanged.completes()).toBe(1);
		const legacy = fixture(); legacy.setComplete(async () => { throw new Error('lost_ack'); }); legacy.setReconcile(async () => ({ status: 'conflict' }));
		await expect(legacy.coordinator.run(job)).rejects.toThrow('lost_ack');
		await expect(legacy.coordinator.run(job)).rejects.toThrow('completion_reconciliation_conflict'); expect(legacy.renders()).toBe(1);
	});
	it('cannot complete or select a not-committed frozen result after requester revocation', async () => {
		const f = fixture(); let attempts = 0;
		f.setComplete(async value => ++attempts === 1 ? Promise.reject(new Error('lost_ack')) : null);
		f.setReconcile(async () => ({ status: 'not-committed' }));
		await expect(f.coordinator.run(job)).rejects.toThrow('lost_ack'); f.setLoad(async () => null);
		await expect(f.coordinator.run(job)).rejects.toThrow('completion_unknown');
		expect(f.renders()).toBe(1); expect(f.completes()).toBe(2); expect(f.reconciles()).toBe(1);
	});
	it('refuses recovery when renderer binding or claim is gone, or reconciliation is malformed', async () => {
		const bindingLost = fixture(); bindingLost.setComplete(async () => { throw new Error('lost_ack'); }); bindingLost.setReconcile(async () => { throw new Error('binding_lost'); });
		await expect(bindingLost.coordinator.run(job)).rejects.toThrow('lost_ack'); await expect(bindingLost.coordinator.run(job)).rejects.toThrow('binding_lost');
		expect(bindingLost.renders()).toBe(1); expect(bindingLost.completes()).toBe(1);
		const malformed = fixture(); malformed.setComplete(async () => { throw new Error('lost_ack'); }); malformed.setReconcile(async () => null);
		await expect(malformed.coordinator.run(job)).rejects.toThrow('lost_ack'); await expect(malformed.coordinator.run(job)).rejects.toThrow('completion_reconciliation_unknown');
		expect(malformed.renders()).toBe(1); expect(malformed.completes()).toBe(1);
	});
	it('rejects different canonical bytes rather than overwriting them', async () => {
		const f = fixture(); f.map.set(`clients/kibble-and-co/rendered-validation/${job}/rendered.json`, new Uint8Array([9]));
		await expect(f.coordinator.run(job)).rejects.toThrow('canonical_conflict'); expect(f.completes()).toBe(0);
	});
	it('rejects original-authority loss and an altered saved input tuple', async () => {
		const f = fixture(); let reads = 0; f.setLoad(async () => ++reads === 1 ? f.input : null);
		await expect(f.coordinator.run(job)).rejects.toThrow('authority_or_input_lost'); expect(f.completes()).toBe(0);
		const altered = { ...f.input, client_id: 'other-client', artifact_key: 'clients/other-client/drafts/kibble-draft-6.json' };
		f.setState({ renders: 1, stopped: true, deadlineAt: Date.now() + 10_000, input: { ...f.input } }); f.setLoad(async () => altered);
		await expect(f.coordinator.run(job)).rejects.toThrow('immutable_input_refused');
	});
	it('fences an uncertain stop, then allows exactly the saved attempt to recover after an authoritative stopped observation', async () => {
		const f = fixture(); let stopChecks = 0; f.setStopped(async () => ++stopChecks > 1);
		await expect(f.coordinator.run(job)).rejects.toThrow('old_process_unconfirmed');
		expect(f.state()?.stopped).toBe(false);
		await expect(f.coordinator.run(job)).resolves.toBeDefined();
		expect(stopChecks).toBe(3); expect(f.renders()).toBe(2);
		const g = fixture(); let release!: () => void; const waiting = new Promise<void>(resolve => { release = resolve; });
		g.setRender(async () => { await waiting; return g.files; }); const first = g.coordinator.run(job);
		await expect(g.coordinator.run('44444444-4444-4444-8444-444444444444')).rejects.toThrow('different_job_inflight'); release(); await expect(first).resolves.toBeDefined();
	});
});
