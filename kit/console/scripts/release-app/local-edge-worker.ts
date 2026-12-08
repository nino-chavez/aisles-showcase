// Local-only service worker for the authenticated app harness. It exports the
// installed Core entrypoint and local Durable Object; it has no remote bindings.
import { seedSectionStore } from './section-seed';
import reportFixture from '../fixtures/monthly-program-report-worker';
import core, { OperatorEntrypoint, PointerObject as CorePointerObject, ReplayGuardObject, SessionStateObject, SpendCounterObject, createEdgeWorker, servicesFromEnv } from '../../node_modules/aisles-core/src/edge/worker.js';
import { programRunKey, programRunStatusKey } from '../../node_modules/aisles-core/src/edge/operator.js';
import { measurementInputKey } from '../../node_modules/aisles-core/src/edge/sample-calculation.js';
import { BrandConfigSchema } from '../../node_modules/aisles-core/src/contracts/brand-config.js';
import { ReportSourceProfileSchema } from '../../node_modules/aisles-core/src/analysis/program-report-computation.js';
import { reportSourceProfileKey } from '../../node_modules/aisles-core/src/edge/program-report.js';
import { publishedTableKey } from '../../node_modules/aisles-core/src/publication/published-table.js';

import { CompileEntrypoint, CompileWorkflow } from '../../node_modules/aisles-core/src/edge/compile-workflow.js';
import { createPostgresCompileJobStore } from '../../node_modules/aisles-core/src/edge/compile-job-store.js';
import type { DecisionProvider } from '../../node_modules/aisles-core/src/contracts/decision-provider.js';

export { CompileEntrypoint, OperatorEntrypoint, ReplayGuardObject, SessionStateObject, SpendCounterObject };
const TERMINAL_FAULT_MODES = ['close-status-ack-readback', 'end-status-ack-readback'] as const;
type TerminalFaultMode = typeof TERMINAL_FAULT_MODES[number];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// The served journey admits this explicit synthetic program ID through Core.
function terminalFaultRunId(value: string) { return value === 'program-served' || UUID.test(value); }

type TerminalFaultPhase = 'armed' | 'write_applied_readback_blocked' | 'readback_unavailable_observed' | 'released';
type TerminalFault = {
	mode: TerminalFaultMode;
	clientId: string;
	runId: string;
	statusKey: string;
	phase: TerminalFaultPhase;
	hits: { conditionalStatusWrites: number; acknowledgementLosses: number; readbackUnavailable: number };
	armedAt: string;
	releasedAt?: string;
};

function terminalFaultControlKey(clientId: string, runId: string) { return `__acceptance/terminal-recovery/${clientId}/${runId}.json`; }
function terminalFaultStatusKey(clientId: string, runId: string) { return programRunStatusKey(clientId, runId); }
function terminalFaultTarget(value: unknown): { clientId: string; runId: string; key: string } | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const input = value as Record<string, unknown>;
	if (!TERMINAL_FAULT_MODES.includes(input.mode as TerminalFaultMode) || typeof input.clientId !== 'string' || typeof input.runId !== 'string' || typeof input.key !== 'string') return null;
	if (!UUID.test(input.clientId) || !terminalFaultRunId(input.runId)) return null;
	const expected = terminalFaultStatusKey(input.clientId, input.runId);
	return input.key === expected ? { clientId: input.clientId, runId: input.runId, key: expected } : null;
}
function faultTargetFromStatusKey(key: string): { clientId: string; runId: string } | null {
	const matched = /^clients\/([0-9a-f-]{36})\/runs\/([^/]+)\.status\.json$/i.exec(key);
	return matched && UUID.test(matched[1]!) && terminalFaultRunId(matched[2]!) ? { clientId: matched[1]!, runId: matched[2]! } : null;
}
function parsedTerminalFault(value: unknown): TerminalFault | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const fault = value as Partial<TerminalFault>;
	if (!TERMINAL_FAULT_MODES.includes(fault.mode as TerminalFaultMode) || !UUID.test(String(fault.clientId)) || !terminalFaultRunId(String(fault.runId))
		|| fault.statusKey !== terminalFaultStatusKey(String(fault.clientId), String(fault.runId))
		|| !['armed', 'write_applied_readback_blocked', 'readback_unavailable_observed', 'released'].includes(String(fault.phase))
		|| !fault.hits || !Number.isInteger(fault.hits.conditionalStatusWrites) || !Number.isInteger(fault.hits.acknowledgementLosses) || !Number.isInteger(fault.hits.readbackUnavailable)) return null;
	return fault as TerminalFault;
}
async function readTerminalFault(bucket: R2Bucket, clientId: string, runId: string): Promise<TerminalFault | null> {
	const object = await bucket.get(terminalFaultControlKey(clientId, runId));
	if (object === null) return null;
	try { return parsedTerminalFault(JSON.parse(await object.text())); } catch { return null; }
}
async function writeTerminalFault(bucket: R2Bucket, fault: TerminalFault) {
	await bucket.put(terminalFaultControlKey(fault.clientId, fault.runId), JSON.stringify(fault), { httpMetadata: { contentType: 'application/json' } });
}
async function terminalStatusObservation(bucket: R2Bucket, key: string) {
	const object = await bucket.get(key);
	if (object === null) return { present: false, value: null };
	try {
		const value: unknown = JSON.parse(await object.text());
		return value && typeof value === 'object' && !Array.isArray(value) ? { present: true, value } : { present: true, value: null };
	} catch { return { present: true, value: null }; }
}
function conditionalStatusWrite(options: R2PutOptions | undefined) {
	const onlyIf = options?.onlyIf;
	return onlyIf instanceof Headers && onlyIf.has('If-Match');
}
/**
 * Fixture-only R2 adapter. It affects one exact program-status key, applies the
 * real conditional write, then loses that acknowledgement and blocks reads
 * until explicit release. No failures occur outside the armed key.
 */
function terminalFaultingR2(bucket: R2Bucket): R2Bucket {
	return new Proxy(bucket as object, {
		get(target, property) {
			if (property === 'put') return async (key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob, options?: R2PutOptions) => {
				const targetRun = faultTargetFromStatusKey(key);
				const fault = targetRun ? await readTerminalFault(bucket, targetRun.clientId, targetRun.runId) : null;
				if (!fault || fault.statusKey !== key || fault.phase !== 'armed' || !conditionalStatusWrite(options)) return bucket.put(key, value, options);
				const written = await bucket.put(key, value, options);
				if (written === null) return null; // A rejected conditional write did not apply.
				const next: TerminalFault = { ...fault, phase: 'write_applied_readback_blocked', hits: { ...fault.hits, conditionalStatusWrites: fault.hits.conditionalStatusWrites + 1, acknowledgementLosses: fault.hits.acknowledgementLosses + 1 } };
				await writeTerminalFault(bucket, next);
				throw new Error('acceptance: terminal R2 acknowledgement unavailable after conditional status write');
			};
			if (property === 'get') return async (key: string, options?: R2GetOptions) => {
				const targetRun = faultTargetFromStatusKey(key);
				const fault = targetRun ? await readTerminalFault(bucket, targetRun.clientId, targetRun.runId) : null;
				if (fault && fault.statusKey === key && ['write_applied_readback_blocked', 'readback_unavailable_observed'].includes(fault.phase)) {
					await writeTerminalFault(bucket, { ...fault, phase: 'readback_unavailable_observed', hits: { ...fault.hits, readbackUnavailable: fault.hits.readbackUnavailable + 1 } });
					throw new Error('acceptance: terminal R2 read-back unavailable after lost acknowledgement');
				}
				return bucket.get(key, options);
			};
			const value = Reflect.get(target, property, target);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	}) as R2Bucket;
}
// TEST-ONLY fault: the real publication path saves immutable bytes and its durable
// saved marker, then this one RPC fails before the live pointer is applied.
export class PointerObject extends CorePointerObject {
	private acceptanceStorage: DurableObjectStorage;
	constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
		super(ctx, env);
		this.acceptanceStorage = ctx.storage;
		// Core owns terminal reconciliation. The harness only swaps its local R2
		// binding for the narrowly scoped adapter above; no terminal record/pointer
		// is written or altered by this wrapper.
		(this as unknown as { bindings: Cloudflare.Env }).bindings = { ...env, EDGE_R2: terminalFaultingR2(env.EDGE_R2) };
	}
	async acceptanceTerminalOperation(clientId: string, runId: string, requestId: string) {
		// Read the real Core journal. Never insert, replay or repair an operation.
		const row = this.acceptanceStorage.sql.exec<{ intent: string; result: string | null }>('SELECT intent, result FROM end_run_operations WHERE request_id = ?', requestId).toArray()[0];
		if (!row) return { present: false };
		const intent = JSON.parse(row.intent) as { clientId: string; runId: string; requestId: string; endedAt: string; terminalStatus: string };
		if (intent.clientId !== clientId || intent.runId !== runId || intent.requestId !== requestId) return { present: false };
		const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(row.intent)));
		return { present: true, pending: row.result === null, requestId, endedAt: intent.endedAt, terminalStatus: intent.terminalStatus, intentSha256: Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('') };
	}
	async acceptanceTerminalOperations(clientId: string, runId: string) {
		// Read the real Core journal only. This is deliberately narrower than a
		// database export: the fresh-admission check must not create or recover an intent.
		const rows = this.acceptanceStorage.sql.exec<{ request_id: string; intent: string; result: string | null }>(
			"SELECT request_id, intent, result FROM end_run_operations WHERE json_extract(intent, '$.clientId') = ? AND json_extract(intent, '$.runId') = ? ORDER BY request_id",
			clientId, runId,
		).toArray();
		const operations = await Promise.all(rows.map(async row => {
			const intent = JSON.parse(row.intent) as { requestId: string; terminalStatus: string; endedAt: string };
			const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(row.intent)));
			return { requestId: row.request_id, terminalStatus: intent.terminalStatus, endedAt: intent.endedAt, pending: row.result === null, intentSha256: Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('') };
		}));
		return { count: operations.length, pending: operations.filter(operation => operation.pending).length, operations };
	}
 private failCompletionOnce = false;
 armPublicationFailure() { this.failCompletionOnce = true; }
 override completePublication(...args: Parameters<CorePointerObject['completePublication']>) {
  if (this.failCompletionOnce) { this.failCompletionOnce = false; throw new Error('acceptance: pointer completion unavailable after storage'); }
  return super.completePublication(...args);
 }
}

// ---- Served-section harness (scope `section`) -------------------------------------------------------------------
// TEST CLOCK: one explicit, labelled offset applied to Date in this isolate (edge worker, Durable Objects, Core consumer).
// It is installed only by the harness through /__acceptance/clock and never by an application path.
const RealDate = Date;
let clockOffsetMs = 0;
let clockInstalled = false;
// Fixture-only isolate marker. A harness configuration update must create a
// different marker without changing any domain binding or durable state.
let localWorkerInstanceId: string | null = null;
function setTestClock(offsetMs: number) {
	clockOffsetMs = offsetMs;
	if (clockInstalled) return;
	clockInstalled = true;
	class TestDate extends RealDate {
		constructor(...args: unknown[]) { if (args.length === 0) super(RealDate.now() + clockOffsetMs); else super(...(args as [string])); }
		static override now() { return RealDate.now() + clockOffsetMs; }
	}
	globalThis.Date = TestDate as unknown as DateConstructor;
}
// CONTROLLED PROVIDER: the only paid answer on the serving path is /classify. Every visitor is classified `comparing`
// with certainty 1 by this deterministic stand-in; nothing leaves localhost and no model is called.
const controlledProvider = {
	id: 'controlled-test-provider', version: 'v1',
	classify: async () => ({ state: 'comparing', probabilities: { comparing: 1 }, certainty: 1 }),
	choose: async () => { throw new Error('serving must not choose'); },
	score: async () => { throw new Error('serving must not score'); },
} as unknown as DecisionProvider;
const servedCore = createEdgeWorker((env: Cloudflare.Env) => { const services = servicesFromEnv(env); return services ? { ...services, provider: controlledProvider } : undefined; });
// IN-PROCESS QUEUE: /events and the warehouse puller enqueue here; each batch is handed straight to the REAL Core queue
// consumer, which writes through the restricted ingest role. A retried message fails the enqueue (a real queue would retry).
function inProcessQueue(env: Cloudflare.Env, counters: { messages: number; batches: number }): Cloudflare.Env {
	const full: Cloudflare.Env = Object.assign(Object.create(env), {
		EVENTS: {
			async sendBatch(items: Iterable<{ body: unknown }>) {
				const list = [...items]; let retried = 0;
				const messages = list.map(item => ({ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body: item.body, ack() {}, retry() { retried++; } }));
				counters.messages += messages.length; counters.batches++;
				await servedCore.queue({ queue: 'release-app-in-process', messages, retryAll() { retried += messages.length; }, ackAll() {} } as unknown as MessageBatch<unknown>, full);
				if (retried > 0) throw new Error(`measurement consumer retried ${retried} message(s)`);
			},
		},
	});
	return full;
}
const queueCounters = { messages: 0, batches: 0 };
function servedEnv(env: Cloudflare.Env): Cloudflare.Env { return inProcessQueue(env, queueCounters); }
// Real durable compile workflow and restricted SQL. Only the paid answer source
// is replaced by deterministic synthetic answers in this local-only harness.
export class AcceptanceCompileWorkflow extends CompileWorkflow {
 protected override services() {
  const env = this.env as Cloudflare.Env & { COMPILER_TEST_HYPERDRIVE: { connectionString: string }; AISLES_ACCEPTANCE_PROVIDER?: string };
  // Controlled synthetic answers for the real Kibble source. No paid call; labelled in every receipt.
  const kibble: DecisionProvider = {
   id: 'synthetic-deterministic-no-cost', version: 'v1',
   classify: async () => ({ state: 'unclear', probabilities: { unclear: 1 }, certainty: 1 }),
   choose: async questions => questions.map(q => ({ id: q.id, choice: q.options.at(-1)!.id, probabilities: Object.fromEntries(q.options.map(o => [o.id, o.id === q.options.at(-1)!.id ? 1 : 0])) })),
   score: async questions => {
    // The most relevant product per shopper state is the last subject for 'deciding', the first for 'comparing'.
    const subjects: Record<string, string[]> = {};
    for (const q of questions) if (q.context.kind === 'product-order') (subjects[q.context.state] ??= []).push(q.subject);
    const preferred = (state: string) => state === 'deciding' ? [...subjects[state]!].sort().at(-1) : [...(subjects[state] ?? [])].sort()[0];
    return questions.map(q => ({ id: q.id, level: q.context.kind === 'product-order' ? (q.subject === preferred(q.context.state) ? 'most-relevant' : 'least-relevant') : q.levels[0]!, probabilities: {} }));
   }
  };
  const synthetic: DecisionProvider = {
   id: 'synthetic-no-cost', version: 'v1',
   classify: async () => { throw new Error('compile must not classify'); },
   choose: async questions => questions.map(q => ({ id: q.id, choice: q.options[0]!.id, probabilities: {} })),
   score: async questions => questions.map(q => ({ id: q.id, level: q.levels.at(-1)!, probabilities: {} }))
  };
  const provider = env.AISLES_ACCEPTANCE_PROVIDER === 'kibble' ? kibble : synthetic;
  return { store: createPostgresCompileJobStore(env.COMPILER_TEST_HYPERDRIVE.connectionString), provider };
 }
}

// The only mutable fixture ingress. It is not part of the application worker
// and is available solely in the local Wrangler harness under this binding.
export default {
	async fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext) {
		if (new URL(request.url).pathname === '/__acceptance/report-seed' && request.method === 'POST' && (env as any).AISLES_ACCEPTANCE_FIXTURE === 'domain') return reportFixture.fetch(request, env as never);
		if (new URL(request.url).pathname === '/__acceptance/section-seed' && request.method === 'POST' && (env as any).AISLES_ACCEPTANCE_FIXTURE === 'domain') return Response.json(await seedSectionStore(env, await request.json() as never));
		if (new URL(request.url).pathname === '/__acceptance/object') {
			// Harness-only transport for the exact Linux render bytes into the same local R2 the Console reads.
			if ((env as unknown as { AISLES_ACCEPTANCE_FIXTURE?: string }).AISLES_ACCEPTANCE_FIXTURE !== 'domain') return new Response('not found', { status: 404 });
			const key = new URL(request.url).searchParams.get('key') ?? '';
			if (!/^(clients|private\/render-staging)\/[A-Za-z0-9._\/-]{1,900}$/.test(key) || key.split('/').some(part => part === '..' || part === '')) return new Response('invalid key', { status: 400 });
			if (new URL(request.url).searchParams.get('store') === 'kv') {
				// Diagnostic read only. The harness no longer seeds KV for publication journeys.
				if (request.method === 'GET') { const value = await env.EDGE_KV.get(key); return value === null ? new Response('missing', { status: 404 }) : new Response(value); }
				return new Response('method not allowed', { status: 405 });
			}
						if (request.method === 'GET') { const object = await env.EDGE_R2.get(key); return object ? new Response(await object.arrayBuffer()) : new Response('missing', { status: 404 }); }
			if (request.method === 'PUT') { const written = await env.EDGE_R2.put(key, await request.arrayBuffer(), { onlyIf: new Headers({ 'If-None-Match': '*' }) }); return new Response(written ? 'created' : 'exists', { status: written ? 201 : 409 }); }
			return new Response('method not allowed', { status: 405 });
		}
		const fixtureEnabled = (env as unknown as { AISLES_ACCEPTANCE_FIXTURE?: string }).AISLES_ACCEPTANCE_FIXTURE === 'domain';
		const path = new URL(request.url).pathname;
		if (path === '/__acceptance/runtime-instance' && request.method === 'GET' && fixtureEnabled) {
			localWorkerInstanceId ??= crypto.randomUUID();
			return Response.json({
				instanceId: localWorkerInstanceId,
				reloadToken: (env as Cloudflare.Env & { AISLES_ACCEPTANCE_RELOAD_TOKEN?: string }).AISLES_ACCEPTANCE_RELOAD_TOKEN ?? null,
				clockOffsetMs,
			});
		}
		if (path === '/__acceptance/terminal-operation' && request.method === 'GET' && fixtureEnabled) {
			const params = new URL(request.url).searchParams;
			const clientId = params.get('clientId') ?? '', runId = params.get('runId') ?? '', requestId = params.get('requestId') ?? '';
			if (!UUID.test(clientId) || !terminalFaultRunId(runId) || !/^[\w-]{1,128}$/.test(requestId)) return Response.json({ reason: 'invalid_terminal_operation_target' }, { status: 400 });
			const pointer = env.POINTER.getByName(clientId) as unknown as { acceptanceTerminalOperation(clientId: string, runId: string, requestId: string): Promise<unknown> };
			return Response.json(await pointer.acceptanceTerminalOperation(clientId, runId, requestId));
		}
		if (path === '/__acceptance/terminal-operations' && request.method === 'GET' && fixtureEnabled) {
			const params = new URL(request.url).searchParams;
			const clientId = params.get('clientId') ?? '', runId = params.get('runId') ?? '';
			if (!UUID.test(clientId) || !terminalFaultRunId(runId)) return Response.json({ reason: 'invalid_terminal_operations_target' }, { status: 400 });
			const pointer = env.POINTER.getByName(clientId) as unknown as { acceptanceTerminalOperations(clientId: string, runId: string): Promise<unknown> };
			return Response.json(await pointer.acceptanceTerminalOperations(clientId, runId));
		}
		if (path === '/__acceptance/publication-failure' && request.method === 'POST' && fixtureEnabled) {
   const { clientId } = await request.json() as { clientId: string };
   await (env.POINTER.getByName(clientId) as unknown as { armPublicationFailure(): Promise<void> }).armPublicationFailure();
   return Response.json({ armed: true });
  }
		if (path === '/__acceptance/terminal-fault' && fixtureEnabled) {
			const body = request.method === 'GET' ? Object.fromEntries(new URL(request.url).searchParams) : await request.json().catch(() => null);
			const target = terminalFaultTarget(body);
			if (!target) return Response.json({ ok: false, reason: 'invalid_terminal_fault_target' }, { status: 400 });
			if (request.method === 'GET') {
				const fault = await readTerminalFault(env.EDGE_R2, target.clientId, target.runId);
				const status = await terminalStatusObservation(env.EDGE_R2, target.key);
				return fault === null ? Response.json({ ok: false, reason: 'terminal_fault_not_armed', status }, { status: 404 }) : Response.json({ ok: true, fault, status });
			}
			if (request.method !== 'POST' || !body || typeof body !== 'object' || Array.isArray(body)) return Response.json({ ok: false, reason: 'invalid_terminal_fault_request' }, { status: 400 });
			const action = (body as Record<string, unknown>).action;
			if (action === 'arm') {
				const status = await env.EDGE_R2.get(target.key);
				if (status === null) return Response.json({ ok: false, reason: 'terminal_status_missing' }, { status: 409 });
				const existing = await readTerminalFault(env.EDGE_R2, target.clientId, target.runId);
				if (existing && existing.phase !== 'released') return Response.json({ ok: false, reason: 'terminal_fault_already_armed' }, { status: 409 });
				const mode = (body as Record<string, unknown>).mode as TerminalFaultMode;
				const fault: TerminalFault = { mode, clientId: target.clientId, runId: target.runId, statusKey: target.key, phase: 'armed', hits: { conditionalStatusWrites: 0, acknowledgementLosses: 0, readbackUnavailable: 0 }, armedAt: new Date().toISOString() };
				await writeTerminalFault(env.EDGE_R2, fault);
				return Response.json({ ok: true, fault });
			}
			if (action === 'release') {
				const fault = await readTerminalFault(env.EDGE_R2, target.clientId, target.runId);
				if (fault === null) return Response.json({ ok: false, reason: 'terminal_fault_not_armed' }, { status: 409 });
				const released: TerminalFault = { ...fault, phase: 'released', releasedAt: new Date().toISOString() };
				await writeTerminalFault(env.EDGE_R2, released);
				return Response.json({ ok: true, fault: released });
			}
			return Response.json({ ok: false, reason: 'invalid_terminal_fault_action' }, { status: 400 });
		}
		if (path === '/__acceptance/clock' && request.method === 'POST' && fixtureEnabled) {
			const { offsetMs } = await request.json() as { offsetMs: number };
			setTestClock(offsetMs); return Response.json({ offsetMs: clockOffsetMs, now: new Date().toISOString(), real: new RealDate().toISOString() });
		}
		if (path === '/__acceptance/queue-counters' && fixtureEnabled) return Response.json({ ...queueCounters, offsetMs: clockOffsetMs, now: new Date().toISOString() });
		if (path === '/__acceptance/warehouse-pull' && request.method === 'POST' && fixtureEnabled) {
			// The scheduled warehouse puller is Core's; the harness only triggers it, as the cron would.
			await servedCore.scheduled({ cron: '23 * * * *', scheduledTime: Date.now(), noRetry() {} } as unknown as ScheduledController, servedEnv(env), ctx);
			return Response.json({ pulled: true });
		}
		if (path === '/__acceptance/program-precondition' && request.method === 'POST' && fixtureEnabled) {
			// SYNTHETIC PRECONDITION (not the launch journey): a running program run on the really published table. No section run,
			// exposure, order or outcome is written here.
			const input = await request.json() as { clientId: string; runId: string; startedAt: string; horizon?: string; config: Record<string, any>; profile: Record<string, unknown>; reportProfile: Record<string, unknown>; holdoutShare: number; conversionWindowDays: number; refundWindowDays: number };
			const { clientId } = input; const object = env.POINTER.getByName(clientId);
			const config = { ...input.config, clientId, measurement: { ...input.config.measurement, plannedZoneTests: 1, conversionWindowDays: input.conversionWindowDays, refundWindowDays: input.refundWindowDays } };
			const profile = { ...input.profile, clientId };
			const reportProfile = { ...input.reportProfile, clientId };
			const configCheck = BrandConfigSchema.safeParse(config), reportCheck = ReportSourceProfileSchema.safeParse(reportProfile);
			if (!configCheck.success || !reportCheck.success) return Response.json({ok: false, reason: 'fixture_schema_invalid', config: configCheck.success ? 'valid' : configCheck.error.issues, reportProfile: reportCheck.success ? 'valid' : reportCheck.error.issues}, {status: 400});

			await env.EDGE_KV.put(`clients/${clientId}/config/active`, config.configVersion);
			await env.EDGE_KV.put(`clients/${clientId}/configs/${config.configVersion}.json`, JSON.stringify(config));
			await env.EDGE_KV.put(`clients/${clientId}/measurement-inputs/active`, String(profile.profileId));
			await env.EDGE_R2.put(measurementInputKey(clientId, String(profile.profileId)), JSON.stringify(profile));
			await env.EDGE_KV.put(`clients/${clientId}/report-sources/active`, String(reportProfile.profileId));
			await env.EDGE_R2.put(reportSourceProfileKey(clientId, String(reportProfile.profileId)), JSON.stringify(reportProfile));
			const run = { clientId, runId: input.runId, checkId: 'check-served', holdoutShare: input.holdoutShare, conversionWindowDays: input.conversionWindowDays, refundWindowDays: input.refundWindowDays, startedAt: input.startedAt, horizon: input.horizon ?? '2099-01-01T00:00:00.000Z', plannedReports: 1, launchedBy: 'operator-served', status: 'running', endedAt: null };
			await env.EDGE_R2.put(programRunKey(clientId, run.runId), JSON.stringify(run));
			await env.EDGE_R2.put(programRunStatusKey(clientId, run.runId), JSON.stringify({ status: 'running', at: input.startedAt, actor: run.launchedBy }));
			const current = await object.read() as any;
			const seeded = await object.compareAndSet(current.snapshotId, { ...current, program: 'on', programRun: { runId: run.runId, holdoutShare: run.holdoutShare }, snapshotId: `program-served-${run.runId}`, generation: current.generation + 1 });
			if (!seeded.ok) return Response.json({ ok: false, reason: 'program precondition refused' }, { status: 409 });
			return Response.json({ ok: true, pointer: await object.read() });
		}
		// Real Core edge routes (/classify, /events, /tables, /.well-known) with the controlled provider and in-process queue.
		if (fixtureEnabled && (env as unknown as { EDGE_CLIENT_KEYS?: string }).EDGE_CLIENT_KEYS && path !== '/__acceptance/domain-seed') return servedCore.fetch(request, servedEnv(env), ctx);
		if (new URL(request.url).pathname !== '/__acceptance/domain-seed') return core.fetch(request, env, ctx);
		if (request.method !== 'POST' || (env as unknown as { AISLES_ACCEPTANCE_FIXTURE?: string }).AISLES_ACCEPTANCE_FIXTURE !== 'domain') return new Response('not found', { status: 404 });
		const body = await request.json() as { clientId: string; profile: unknown; config: unknown; table: unknown; pointer: unknown };
		if (!body?.clientId || !body.profile || !body.config || !body.table || !body.pointer) return new Response('invalid fixture', { status: 400 });
		const table = body.table as { tableVersion?: string }; const config = body.config as { configVersion?: string }; const profile = body.profile as { profileId?: string };
		if (!table.tableVersion || !config.configVersion || !profile.profileId) return new Response('invalid fixture', { status: 400 });
		await env.EDGE_R2.put(measurementInputKey(body.clientId, profile.profileId), JSON.stringify(body.profile));
		await env.EDGE_R2.put(publishedTableKey(body.clientId, table.tableVersion), JSON.stringify(body.table));
		await env.EDGE_KV.put(`clients/${body.clientId}/measurement-inputs/active`, profile.profileId);
		await env.EDGE_KV.put(`clients/${body.clientId}/config/active`, config.configVersion);
		await env.EDGE_KV.put(`clients/${body.clientId}/configs/${config.configVersion}.json`, JSON.stringify(body.config));
		const saved = await (env.POINTER.getByName(body.clientId) as unknown as { compareAndSet(expected: string | null, pointer: unknown): Promise<unknown> }).compareAndSet(null, body.pointer);
		return Response.json(saved);
	}
};
