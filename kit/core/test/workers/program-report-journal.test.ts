import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { evictDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { Sql } from 'postgres';

import type { ProgramRun } from '../../src/contracts/program-run.js';
import { ProgramReportRequestSchema, sha256Utf8 } from '../../src/contracts/program-report.js';
import type { OperatorControlContext } from '../../src/contracts/operator-control.js';
import { computeProgramReport } from '../../src/analysis/program-report-computation.js';
import { canonicalSerialize } from '../../src/compile/canonical-serialization.js';
import type { BoundedReadRows } from '../../src/analysis/read-source.js';
import { generateProgramReport } from '../../src/edge/program-report.js';
import { finalCloseFixture } from '../fixtures/final-close.js';

type Journal = {
  compareAndSet(expected: string | null, pointer: unknown): Promise<unknown>;
  control(context: unknown, command: unknown): Promise<unknown>;
  reserveProgramReport(context: unknown, request: unknown): Promise<unknown>;
  refuseProgramReport(context: unknown, request: unknown, reason: unknown): Promise<unknown>;
  freezeProgramReport(context: unknown, request: unknown, material: unknown): Promise<unknown>;
  freezeProgramReportEnvelope(context: unknown, request: unknown, envelopeJSON: unknown): Promise<unknown>;
  readProgramReportWork(context: unknown, request: unknown): Promise<unknown>;
  markReportReconciling(requestId: unknown): Promise<unknown>;
  completeProgramReport(receipt: unknown): Promise<unknown>;
};

/** Synthetic only: these records exercise the real Miniflare Durable Object store. */
function config(clientId: string, conversionWindowDays: number, refundWindowDays: number) {
  return {
    clientId, configVersion: 'synthetic-config', intentStates: [{ id: 'unclear', label: 'Unclear', testSentence: 'Synthetic fixture.' }], unclearBelow: 0.3,
    signals: [], cueSets: [], landing: { timeZone: 'UTC', routes: [], referrerClasses: [], utmAllow: { source: [], medium: [], campaign: [] }, searchCategories: [] },
    barredTags: { unclear: [] }, policy: { agencyMaximum: { freedom: 'wide', capabilities: [] }, client: { freedom: 'wide', capabilities: [] }, pageTypes: {} },
    consent: { required: false, source: { kind: 'cookie' } },
    measurement: { holdoutShare: 0.2, saltRef: 'synthetic-salt', conversionWindowDays, refundWindowDays, horizon: '2020-01-01', plannedZoneTests: 0 }, policies: [],
  };
}

function profile(clientId: string) {
  return {
    clientId, profileId: 'synthetic-profile', currency: 'USD', createdAt: '2019-01-01T00:00:00.000Z', approvedAt: '2019-01-01T00:00:00.000Z', approvedBy: 'synthetic-reviewer', sourceReference: 'synthetic-source',
    limits: { maxRowsPerSource: 10, maxEncodedBytesPerSource: 10_000, maxTotalEncodedBytes: 20_000, statementTimeoutMs: 100, lockTimeoutMs: 100, transactionTimeoutMs: 200 },
  };
}

async function material(run: ProgramRun, currentWindows = { conversion: run.conversionWindowDays, refund: run.refundWindowDays }, observedAt = new Date().toISOString()) {
  const [runJSON, configJSON, profileJSON] = [JSON.stringify(run), JSON.stringify(config(run.clientId, currentWindows.conversion, currentWindows.refund)), JSON.stringify(profile(run.clientId))];
  return { runJSON, configJSON, profileJSON, runDigest: await sha256Utf8(runJSON), configDigest: await sha256Utf8(configJSON), profileDigest: await sha256Utf8(profileJSON), buildVersion: 'synthetic-build', observedAt };
}

function rows(): BoundedReadRows {
  return {
    kind: 'client', trafficCounted: ['shopper'], visitors: [
      { unitKey: 'control', unit: 'visitor', visitorHashes: ['control'], group: 'control', groupsSeen: 1, entryAt: '2019-12-20T00:00:00.000Z', cartLinks: 0 },
      { unitKey: 'kit', unit: 'visitor', visitorHashes: ['kit'], group: 'kit', groupsSeen: 1, entryAt: '2019-12-20T00:00:00.000Z', cartLinks: 1 },
    ],
    orders: [{ unitKey: 'kit', group: 'kit', placedAt: '2019-12-21T00:00:00.000Z', value: 10, currency: 'USD', status: 'matured', maturesAt: '2019-12-31T00:00:00.000Z' }],
    exposures: [], landings: [], reclassifications: [], multiDeviceVisitorHashes: [],
  };
}

async function envelopeFor(f: Awaited<ReturnType<typeof seeded>>, source: Awaited<ReturnType<typeof material>>, run: ProgramRun = f.run, request: { requestId: string; runId: string; target: 'final' } | { requestId: string; runId: string; target: 'monthly'; savedCutoff: string } = f.request) {
  const work = await f.stub.readProgramReportWork(f.context, request) as { context: OperatorControlContext; frozen: { admittedAt: string; jobId: string; reportId: string; runJSON: string; runDigest: string; configJSON: string; configDigest: string; profileJSON: string; profileDigest: string; asOf: string; cutoff: string; buildVersion: string } };
  const result = await computeProgramReport({
    sql: {} as Sql, run, runSnapshotBytes: new TextEncoder().encode(source.runJSON), configSnapshotBytes: new TextEncoder().encode(source.configJSON), profileSnapshotBytes: new TextEncoder().encode(source.profileJSON),
    expected: { clientId: f.clientId, runId: f.runId, runDigest: source.runDigest, configVersion: 'synthetic-config', configDigest: source.configDigest, profileId: 'synthetic-profile', profileDigest: source.profileDigest },
    coreVersion: source.buildVersion, observationNow: new Date().toISOString(), loadRows: async () => rows(),
    historyReader: async ({ clientId }) => ({ storeClientId: clientId, complete: true, records: [], approvedCopySet: { state: 'unavailable' } }),
  }, request.target === 'final' ? { target: 'final' } : { target: 'monthly', savedCutoff: request.savedCutoff });
  const { bodyDigest: _bodyDigest, ...body } = result;
  const computationJson = canonicalSerialize(body);
  const savedCutoff = request.target === 'monthly' ? request.savedCutoff : null;
  return JSON.stringify({ schemaVersion: 1, jobId: work.frozen.jobId, reportId: work.frozen.reportId, requestId: request.requestId, target: request.target, savedCutoff, slotId: request.target === 'final' ? 'final' : `monthly:${savedCutoff}`, requester: { userId: work.context.userId, sessionId: work.context.sessionId, role: work.context.role }, admittedAt: work.frozen.admittedAt, runSnapshot: run, runDigest: work.frozen.runDigest, runSnapshotJson: work.frozen.runJSON, computation: result, computationJson });
}

async function seeded() {
  const clientId = `synthetic-client-${crypto.randomUUID()}`, runId = `synthetic-run-${crypto.randomUUID()}`, userId = `synthetic-user-${crypto.randomUUID()}`;
  const run: ProgramRun = { clientId, runId, checkId: 'synthetic-check', holdoutShare: 0.2, conversionWindowDays: 7, refundWindowDays: 30, startedAt: '2019-01-01T00:00:00.000Z', horizon: '2020-01-01', plannedReports: 1, launchedBy: userId, status: 'running', endedAt: null };
  const context: OperatorControlContext = { clientId, userId, sessionId: 'synthetic-session', role: 'operator' };
  const stub = env.POINTER.getByName(clientId) as unknown as Journal;
  const snapshotId = crypto.randomUUID();
  await stub.compareAndSet(null, { clientId, tableVersion: 'synthetic-table', generation: 1, program: 'on', programRun: { runId, holdoutShare: 0.2 }, zones: {}, zoneTests: [], updatedAt: run.startedAt, updatedBy: userId, snapshotId });
  await env.EDGE_R2.put(`clients/${clientId}/runs/${runId}.json`, JSON.stringify(run));
  await env.EDGE_R2.put(`clients/${clientId}/runs/${runId}.status.json`, JSON.stringify({ status: 'running', at: run.startedAt, actor: userId }));
  return { clientId, runId, userId, run, context, stub, snapshotId, request: { requestId: `synthetic-request-${crypto.randomUUID()}`, runId, target: 'final' as const } };
}

describe('final program-report admission journal', () => {
  it('keeps the exact frozen request retryable after transport errors, including TypeError', async () => {
    const f = await seeded();
    await f.stub.reserveProgramReport(f.context, f.request);
    await f.stub.freezeProgramReport(f.context, f.request, await material(f.run));
    const service = { ...env, PROGRAM_READ_HYPERDRIVE: { connectionString: 'postgresql://synthetic@127.0.0.1:1/synthetic' } };
    for (const error of [new Error('synthetic connection reset'), new TypeError('synthetic transport failure')]) {
      await expect(generateProgramReport(service as Parameters<typeof generateProgramReport>[0], f.context, f.request, { compute: async () => { throw error; } }))
        .resolves.toEqual({ ok: false, reason: 'result_unknown_retry_same_request' });
      await expect(f.stub.readProgramReportWork(f.context, f.request)).resolves.toMatchObject({ state: 'frozen', frozen: { requestId: f.request.requestId, runId: f.runId } });
      await expect(f.stub.reserveProgramReport(f.context, f.request)).resolves.toMatchObject({ ok: true, state: 'frozen' });
    }
  });

  it('retains the frozen request when computation settles after the caller deadline', async () => {
    const f = await seeded(), source = await material(f.run);
    await f.stub.reserveProgramReport(f.context, f.request);
    await f.stub.freezeProgramReport(f.context, f.request, source);
    const computation = JSON.parse(await envelopeFor(f, source)).computation;
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const service = { ...env, PROGRAM_READ_HYPERDRIVE: { connectionString: 'postgresql://synthetic@127.0.0.1:1/synthetic' } };
    const pending = generateProgramReport(service as Parameters<typeof generateProgramReport>[0], f.context, f.request, { compute: async () => { entered(); await gate; return computation; } });
    await started;
    await expect(pending).resolves.toEqual({ ok: false, reason: 'result_unknown_retry_same_request' });
    release();
    await new Promise(resolve => setTimeout(resolve, 25));
    await expect(f.stub.reserveProgramReport(f.context, f.request)).resolves.toMatchObject({ ok: true, state: 'frozen' });
  }, 10_000);

  it.each(['2020-01-01','2020-01-01T06:00:00.000Z'])('admits one immutable monthly slot and final with horizon %s', async (horizon) => {
    const f = await seeded();
    const savedCutoff = '2019-06-01T00:00:00.000Z';
    const run = { ...f.run, horizon, plannedReports: 2, reportCalendar: { ruleVersion: 1 as const, timeZone: 'UTC', monthlyCutoffs: [savedCutoff] } };
    await env.EDGE_R2.put(`clients/${f.clientId}/runs/${f.runId}.json`, JSON.stringify(run));
    const request = { requestId: 'monthly-slot-a', runId: f.runId, target: 'monthly' as const, savedCutoff };
    const reserved = await f.stub.reserveProgramReport(f.context, request);
    expect(reserved).toMatchObject({ ok: true, state: 'reserved', target: 'monthly', savedCutoff, slotId: `monthly:${savedCutoff}` });
    await expect(f.stub.reserveProgramReport(f.context, { ...request, requestId: 'monthly-slot-b' }))
      .resolves.toEqual({ ok: false, reason: 'report_slot_unavailable' });
    await expect(f.stub.reserveProgramReport(f.context, f.request)).resolves.toMatchObject({ ok: true, target: 'final' });
    await expect(f.stub.freezeProgramReport(f.context, request, await material(run))).resolves.toMatchObject({
      ok: true, state: 'frozen', target: 'monthly', savedCutoff, cutoff: savedCutoff, asOf: '2019-07-01T00:00:00.000Z',
    });
  });

  it('refuses monthly admission when the saved calendar is absent or the cutoff is unscheduled', async () => {
    const f = await seeded();
    const missing = { requestId: 'monthly-legacy', runId: f.runId, target: 'monthly' as const, savedCutoff: '2019-06-01T00:00:00.000Z' };
    await f.stub.reserveProgramReport(f.context, missing);
    await expect(f.stub.freezeProgramReport(f.context, missing, await material(f.run))).resolves.toEqual({ ok: false, reason: 'planned_schedule_unresolved' });

    const g = await seeded();
    const scheduled = '2019-06-01T00:00:00.000Z';
    const run = { ...g.run, plannedReports: 2, reportCalendar: { ruleVersion: 1 as const, timeZone: 'UTC', monthlyCutoffs: [scheduled] } };
    const unscheduled = { requestId: 'monthly-unscheduled', runId: g.runId, target: 'monthly' as const, savedCutoff: '2019-07-01T00:00:00.000Z' };
    await g.stub.reserveProgramReport(g.context, unscheduled);
    await expect(g.stub.freezeProgramReport(g.context, unscheduled, await material(run))).resolves.toEqual({ ok: false, reason: 'report_slot_unavailable' });
  });

  it('preserves a monthly envelope through lost acknowledgement and stores only its exact slot receipt', async () => {
    const f = await seeded();
    const savedCutoff = '2019-06-01T00:00:00.000Z';
    const run: ProgramRun = { ...f.run, plannedReports: 2, reportCalendar: { ruleVersion: 1, timeZone: 'UTC', monthlyCutoffs: [savedCutoff] } };
    const request = { requestId: 'monthly-lost-ack', runId: f.runId, target: 'monthly' as const, savedCutoff };
    const source = await material(run);
    const reserved = await f.stub.reserveProgramReport(f.context, request) as { jobId: string; reportId: string; slotId: string };
    await f.stub.freezeProgramReport(f.context, request, source);
    const envelopeJSON = await envelopeFor(f, source, run, request);
    const mismatched = { ...JSON.parse(envelopeJSON), savedCutoff: '2019-07-01T00:00:00.000Z', slotId: 'monthly:2019-07-01T00:00:00.000Z' };
    await expect(f.stub.freezeProgramReportEnvelope(f.context, request, JSON.stringify(mismatched))).resolves.toEqual({ ok: false, reason: 'program_report_completion_conflict' });
    const computed = await f.stub.freezeProgramReportEnvelope(f.context, request, envelopeJSON) as { envelopeDigest: string };
    await expect(f.stub.markReportReconciling(request.requestId)).resolves.toMatchObject({ ok: true, state: 'reconciling', target: 'monthly', savedCutoff });
    await evictDurableObject(f.stub as never);
    await expect(f.stub.readProgramReportWork({ ...f.context, sessionId: 'renewed-session' }, request)).resolves.toMatchObject({ envelopeJSON, state: 'reconciling' });
    const receipt = { jobId: reserved.jobId, reportId: reserved.reportId, clientId: f.clientId, runId: f.runId, target: 'monthly' as const, savedCutoff, slotId: reserved.slotId, sqlRowId: reserved.reportId, envelopeDigest: computed.envelopeDigest, reportDigest: 'a'.repeat(64) };
    await expect(f.stub.completeProgramReport(receipt)).resolves.toMatchObject({ ok: true, state: 'stored', target: 'monthly', savedCutoff });
    await expect(f.stub.completeProgramReport({ ...receipt, savedCutoff: '2019-07-01T00:00:00.000Z', slotId: 'monthly:2019-07-01T00:00:00.000Z' })).resolves.toMatchObject({ ok: false });
  });

  it('refuses a future monthly cutoff before computation', async () => {
    const f = await seeded();
    const savedCutoff = '2099-06-01T00:00:00.000Z';
    const run: ProgramRun = { ...f.run, horizon: '2100-01-01', plannedReports: 2, reportCalendar: { ruleVersion: 1, timeZone: 'UTC', monthlyCutoffs: [savedCutoff] } };
    const request = { requestId: 'monthly-future', runId: f.runId, target: 'monthly' as const, savedCutoff };
    await f.stub.reserveProgramReport(f.context, request);
    await expect(f.stub.freezeProgramReport(f.context, request, await material(run))).resolves.toEqual({ ok: false, reason: 'program_report_not_mature' });
  });

  it('upgrades the final-only operation schema without losing stored, refused, or in-flight final records', async () => {
    const f = await seeded();
    await f.stub.reserveProgramReport(f.context, f.request);
    await runInDurableObject(f.stub as never, (_instance, state) => {
      state.storage.sql.exec('ALTER TABLE program_report_operations RENAME TO current_operations');
      state.storage.sql.exec(`CREATE TABLE program_report_operations (
        request_id TEXT PRIMARY KEY, client_id TEXT NOT NULL, run_id TEXT NOT NULL,
        target TEXT NOT NULL CHECK (target = 'final'), binding TEXT NOT NULL, payload TEXT NOT NULL,
        intent TEXT NOT NULL, state TEXT NOT NULL, envelope TEXT, envelope_digest TEXT, completion TEXT, outcome TEXT
      )`);
      state.storage.sql.exec(`INSERT INTO program_report_operations
        SELECT request_id,client_id,run_id,target,binding,payload,intent,'computed','{"saved":true}','${'a'.repeat(64)}',completion,outcome
        FROM current_operations`);
      state.storage.sql.exec(`INSERT INTO program_report_operations
        SELECT 'legacy-stored',client_id,run_id||'-stored',target,binding,json_set(payload,'$.requestId','legacy-stored'),json_set(json_set(intent,'$.requestId','legacy-stored'),'$.runId',run_id||'-stored'),'stored','{"stored":true}','${'b'.repeat(64)}','{"legacy":true}',NULL FROM current_operations`);
      state.storage.sql.exec(`INSERT INTO program_report_operations
        SELECT 'legacy-refused',client_id,run_id||'-refused',target,binding,json_set(payload,'$.requestId','legacy-refused'),json_set(json_set(intent,'$.requestId','legacy-refused'),'$.runId',run_id||'-refused'),'refused',NULL,NULL,NULL,'{"ok":false,"reason":"program_report_prerequisite_invalid"}' FROM current_operations`);
      state.storage.sql.exec('DROP TABLE current_operations');
    });
    await evictDurableObject(f.stub as never);
    const upgraded = await runInDurableObject(f.stub as never, (_instance, state) => state.storage.sql.exec<{ request_id: string; state: string; saved_cutoff: string | null; envelope: string | null }>(
      'SELECT request_id,state,saved_cutoff,envelope FROM program_report_operations ORDER BY request_id',
    ).toArray());
    expect(upgraded).toEqual([
      { request_id: 'legacy-refused', state: 'refused', saved_cutoff: null, envelope: null },
      { request_id: 'legacy-stored', state: 'stored', saved_cutoff: null, envelope: '{"stored":true}' },
      { request_id: f.request.requestId, state: 'computed', saved_cutoff: null, envelope: '{"saved":true}' },
    ]);
  });

  it.each(['configJSON', 'profileJSON'])('releases frozen work when a newer reader rejects saved %s before computation', async (field) => {
    const f = await seeded(); const source = await material(f.run);
    await f.stub.reserveProgramReport(f.context, f.request);
    await f.stub.freezeProgramReport(f.context, f.request, source);
    // Simulate bytes admitted by an older schema and rejected by this reader.
    // No report envelope or SQL write exists at this point.
    await runInDurableObject(env.POINTER.getByName(f.clientId), (_instance, state) => {
      const row = state.storage.sql.exec<{intent: string}>('SELECT intent FROM program_report_operations WHERE request_id=?', f.request.requestId).one();
      const intent = JSON.parse(row.intent); intent.frozen[field] = '{}';
      state.storage.sql.exec('UPDATE program_report_operations SET intent=? WHERE request_id=?', JSON.stringify(intent), f.request.requestId);
    });
    const service = { ...env, PROGRAM_READ_HYPERDRIVE: { connectionString: 'postgres://synthetic:unused@127.0.0.1:1/unused' } } as unknown as Parameters<typeof generateProgramReport>[0];
    expect(await generateProgramReport(service, f.context, f.request)).toEqual({ok:false,reason:'program_report_prerequisite_invalid'});
    expect(await f.stub.reserveProgramReport(f.context, {...f.request,requestId:`after-schema-${field}`})).toMatchObject({ok:true,state:'reserved'});
    expect(await f.stub.reserveProgramReport(f.context,f.request)).toEqual({ok:false,reason:'program_report_prerequisite_invalid'});
  });

  it('releases a failed frozen computation without discarding a computed envelope', async () => {
    const f = await seeded(); const source = await material(f.run);
    await f.stub.reserveProgramReport(f.context, f.request);
    await f.stub.freezeProgramReport(f.context, f.request, source);
    expect(await f.stub.refuseProgramReport(f.context, f.request, 'program_report_prerequisite_invalid')).toEqual({ok:false,reason:'program_report_prerequisite_invalid'});
    const next = {...f.request,requestId:'after-failed-computation'};
    expect(await f.stub.reserveProgramReport(f.context,next)).toMatchObject({ok:true,state:'reserved'});
    expect(await f.stub.reserveProgramReport(f.context,f.request)).toEqual({ok:false,reason:'program_report_prerequisite_invalid'});
  });

  it('compacts refused snapshots without exhausting admission or forgetting exact refusal replay', async () => {
    const f=await seeded();await f.stub.reserveProgramReport(f.context,f.request);
    await f.stub.refuseProgramReport(f.context,f.request,'program_report_prerequisite_invalid');
    await runInDurableObject(env.POINTER.getByName(f.clientId),(_instance,state)=>{
      state.storage.sql.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2048)
        INSERT INTO program_report_operations(request_id,client_id,run_id,target,binding,payload,intent,state,envelope,envelope_digest,completion,outcome)
        SELECT 'refused-'||n.i,client_id,run_id,target,binding,json_set(payload,'$.requestId','refused-'||n.i),json_set(intent,'$.requestId','refused-'||n.i),state,NULL,NULL,NULL,outcome
        FROM program_report_operations,n WHERE request_id=?`,f.request.requestId);
    });
    expect(await f.stub.reserveProgramReport(f.context,{...f.request,requestId:'after-compaction'})).toMatchObject({ok:true,state:'reserved'});
    expect(await f.stub.reserveProgramReport({...f.context,sessionId:'renewed'},f.request)).toEqual({ok:false,reason:'program_report_prerequisite_invalid'});
    expect(await f.stub.reserveProgramReport({...f.context,userId:'different-user'},f.request)).toEqual({ok:false,reason:'request_conflict'});
    expect(await runInDurableObject(env.POINTER.getByName(f.clientId),(_instance,state)=>state.storage.sql.exec<{n:number}>('SELECT COUNT(*) n FROM program_report_operations').one().n)).toBe(1);
  });

  it('records a definite missing source without letting a foreign caller release the reservation', async () => {
    const f = await seeded(); await f.stub.reserveProgramReport(f.context, f.request);
    await expect(f.stub.refuseProgramReport({ ...f.context, userId: 'foreign-user' }, f.request, 'program_report_prerequisite_invalid')).resolves.toMatchObject({ ok: false, reason: 'request_conflict' });
    await expect(f.stub.refuseProgramReport(f.context, f.request, 'program_report_prerequisite_invalid')).resolves.toMatchObject({ ok: false, reason: 'program_report_prerequisite_invalid' });
    await expect(f.stub.reserveProgramReport(f.context, { ...f.request, requestId: 'corrected-source' })).resolves.toMatchObject({ ok: true, state: 'reserved' });
  });

  it('keeps original audit context across a new session and refuses a foreign or changed request', async () => {
    const f = await seeded();
    const first = await f.stub.reserveProgramReport(f.context, f.request);
    expect(first).toMatchObject({ ok: true, state: 'reserved' });
    await expect(f.stub.reserveProgramReport({ ...f.context, sessionId: 'renewed-session' }, f.request)).resolves.toEqual(first);
    await expect(f.stub.reserveProgramReport({ ...f.context, userId: 'other-user' }, f.request)).resolves.toEqual({ ok: false, reason: 'request_conflict' });
    await expect(f.stub.reserveProgramReport(f.context, { ...f.request, runId: 'other-run' })).resolves.toEqual({ ok: false, reason: 'request_conflict' });
    await expect(f.stub.reserveProgramReport(f.context, { ...f.request, requestId: 'second-final-request' })).resolves.toEqual({ ok: false, reason: 'report_slot_unavailable' });
    await expect(f.stub.reserveProgramReport({ ...f.context, role: 'merchant' }, { ...f.request, requestId: 'merchant-request' })).resolves.toEqual({ ok: false, reason: 'operator_role_required' });
    expect(ProgramReportRequestSchema.safeParse({ ...f.request, requestId: 'malformed', actor: 'forged' }).success).toBe(false);
  });

  it('freezes a real computed envelope, recovers original context after eviction, and stores one exact completion', async () => {
    const f = await seeded();
    const reserved = await f.stub.reserveProgramReport(f.context, f.request);
    expect(reserved).toMatchObject({ ok: true, state: 'reserved' });
    const source = await material(f.run);
    const frozen = await f.stub.freezeProgramReport(f.context, f.request, source);
    expect(frozen).toMatchObject({ ok: true, state: 'frozen' });
    await expect(f.stub.freezeProgramReport(f.context, f.request, { ...source, buildVersion: 'different-build' })).resolves.toEqual({ ok: false, reason: 'request_conflict' });
    const envelopeJSON = await envelopeFor(f, source);
    const computed = await f.stub.freezeProgramReportEnvelope(f.context, f.request, envelopeJSON);
    expect(computed).toMatchObject({ ok: true, state: 'computed' });
    expect(await f.stub.refuseProgramReport(f.context, f.request, 'program_report_prerequisite_invalid')).toMatchObject({ok:true,state:'computed'});
    await expect(f.stub.readProgramReportWork({ ...f.context, sessionId: 'renewed-session' }, f.request)).resolves.toMatchObject({ context: f.context, envelopeJSON });
    await expect(f.stub.markReportReconciling(f.request.requestId)).resolves.toMatchObject({ ok: true, state: 'reconciling' });
    await evictDurableObject(f.stub as never);
    await expect(f.stub.control({ ...f.context, role: 'principal' }, { action: 'endRun', requestId: 'terminal-after-unknown', expectedSnapshotId: f.snapshotId, runId: f.runId }))
      .resolves.toMatchObject({ ok: false });
    const ids = frozen as { jobId: string; reportId: string };
    const receipt = { jobId: ids.jobId, reportId: ids.reportId, clientId: f.clientId, runId: f.runId, target: 'final' as const, sqlRowId: ids.reportId, envelopeDigest: (computed as { envelopeDigest: string }).envelopeDigest, reportDigest: 'a'.repeat(64) };
    await expect(f.stub.completeProgramReport(receipt)).resolves.toMatchObject({ ok: true, state: 'stored', envelopeDigest: receipt.envelopeDigest });
    await expect(f.stub.completeProgramReport({ ...receipt, sqlRowId: crypto.randomUUID() })).resolves.toEqual({ ok: false, reason: 'program_report_completion_conflict' });
    await expect(f.stub.completeProgramReport({ ...receipt, envelopeDigest: 'b'.repeat(64) })).resolves.toEqual({ ok: false, reason: 'program_report_completion_conflict' });
  });

  it('serializes report-first and terminal-first admission while emergency off remains callable', async () => {
    const f = await seeded();
    const reportFirst = await f.stub.reserveProgramReport(f.context, f.request);
    expect(reportFirst).toMatchObject({ ok: true, state: 'reserved' });
    await expect(f.stub.control({ ...f.context, role: 'principal' }, { action: 'endRun', requestId: 'end-after-report', expectedSnapshotId: f.snapshotId, runId: f.runId }))
      .resolves.toMatchObject({ ok: false });
    await expect(f.stub.control({ ...f.context, role: 'merchant' }, { action: 'programOff', requestId: 'emergency-off', expectedSnapshotId: null }))
      .resolves.toMatchObject({ ok: true });

    const g = await seeded();
    const ended = await g.stub.control({ ...g.context, role: 'principal' }, { action: 'endRun', requestId: 'end-first', expectedSnapshotId: g.snapshotId, runId: g.runId });
    expect(ended).toMatchObject({ ok: true });
    await expect(g.stub.reserveProgramReport(g.context, g.request)).resolves.toMatchObject({ ok: false });
  });

  it('serializes concurrent first final requests and terminal admission', async () => {
    const f = await seeded();
    const [first, second]: [{ ok: boolean; state?: string; reason?: string }, { ok: boolean; state?: string; reason?: string }] = await Promise.all([
      f.stub.reserveProgramReport(f.context, f.request),
      f.stub.reserveProgramReport(f.context, { ...f.request, requestId: 'concurrent-final-request' }),
    ]) as [{ ok: boolean; state?: string; reason?: string }, { ok: boolean; state?: string; reason?: string }];
    expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1);
    expect([first, second].find((result) => result.ok)).toMatchObject({ state: 'reserved' });

    const g = await seeded();
    const [report, terminal]: [{ ok: boolean }, { ok: boolean }] = await Promise.all([
      g.stub.reserveProgramReport(g.context, g.request),
      g.stub.control({ ...g.context, role: 'principal' }, { action: 'endRun', requestId: 'concurrent-terminal', expectedSnapshotId: g.snapshotId, runId: g.runId }),
    ]) as [{ ok: boolean }, { ok: boolean }];
    expect([report.ok, terminal.ok].filter(Boolean)).toHaveLength(1);
  });

  it('does not freeze malformed, wrong-digest, or early protected material', async () => {
    const f = await seeded();
    await f.stub.reserveProgramReport(f.context, f.request);
    const source = await material(f.run);
    await expect(f.stub.freezeProgramReport(f.context, f.request, { ...source, runDigest: '0'.repeat(64) }))
      .resolves.toEqual({ ok: false, reason: 'program_report_prerequisite_invalid' });
    const g = await seeded();
    await g.stub.reserveProgramReport(g.context, g.request);
    const early = { ...g.run, horizon: '2099-01-01' };
    const earlySource = await material(early);
    await expect(g.stub.freezeProgramReport(g.context, g.request, earlySource)).resolves.toEqual({ ok: false, reason: 'program_report_not_mature' });
    const h = await seeded();
    await h.stub.reserveProgramReport(h.context, h.request);
    await expect(h.stub.freezeProgramReport(h.context, h.request, { ...(await material(h.run)), profileJSON: 'x'.repeat(65_537) }))
      .resolves.toEqual({ ok: false, reason: 'program_report_prerequisite_invalid' });
  });

  it('releases a pre-freeze refusal for a new request but replays the original refusal', async () => {
    const f = await seeded();
    await f.stub.reserveProgramReport(f.context, f.request);
    const early = { ...f.run, horizon: '2099-01-01' };
    await expect(f.stub.freezeProgramReport(f.context, f.request, await material(early))).resolves.toEqual({ ok: false, reason: 'program_report_not_mature' });
    await expect(f.stub.reserveProgramReport(f.context, f.request)).resolves.toEqual({ ok: false, reason: 'program_report_not_mature' });
    await expect(f.stub.reserveProgramReport(f.context, { ...f.request, requestId: 'retry-after-prereq' })).resolves.toMatchObject({ ok: true, state: 'reserved' });
    f.request = { ...f.request, requestId: 'retry-after-prereq' };
    const source = await material(f.run);
    const frozen = await f.stub.freezeProgramReport(f.context, f.request, source) as { jobId: string; reportId: string };
    const computed = await f.stub.freezeProgramReportEnvelope(f.context, f.request, await envelopeFor(f, source)) as { envelopeDigest: string };
    await expect(f.stub.completeProgramReport({ jobId: frozen.jobId, reportId: frozen.reportId, clientId: f.clientId, runId: f.runId, target: 'final', sqlRowId: frozen.reportId, envelopeDigest: computed.envelopeDigest, reportDigest: 'a'.repeat(64) })).resolves.toMatchObject({ ok: true, state: 'stored' });

  });

  it('keeps run-owned windows when the current config changed and refuses future observation time', async () => {
    const f = await seeded();
    await f.stub.reserveProgramReport(f.context, f.request);
    await expect(f.stub.freezeProgramReport(f.context, f.request, await material(f.run, { conversion: 0, refund: 0 }))).resolves.toMatchObject({ ok: true, state: 'frozen', asOf: '2020-01-31T00:00:00.000Z', cutoff: '2020-01-01T00:00:00.000Z' });
    const g = await seeded();
    await g.stub.reserveProgramReport(g.context, g.request);
    await expect(g.stub.freezeProgramReport(g.context, g.request, await material(g.run, undefined, '2999-01-01T00:00:00.000Z'))).resolves.toEqual({ ok: false, reason: 'program_report_prerequisite_invalid' });
  });

  it('never reconciles or completes a reservation without an exact saved envelope', async () => {
    const f = await seeded();
    const reserved = await f.stub.reserveProgramReport(f.context, f.request) as { jobId: string; reportId: string };
    await expect(f.stub.markReportReconciling(f.request.requestId)).resolves.toMatchObject({ ok: false });
    await expect(f.stub.completeProgramReport({ jobId: reserved.jobId, reportId: reserved.reportId, clientId: f.clientId, runId: f.runId, target: 'final', sqlRowId: reserved.reportId, envelopeDigest: 'a'.repeat(64), reportDigest: 'b'.repeat(64) })).resolves.toMatchObject({ ok: false });
  });

  it('uses the same pending gate for final close in either ordering', async () => {
    const f = await finalCloseFixture();
    const stub = env.POINTER.getByName(f.clientId) as unknown as Journal;
    await stub.compareAndSet(null, { clientId: f.clientId, tableVersion: null, generation: 1, program: 'on', programRun: { runId: f.run.runId, holdoutShare: 0.5 }, zones: {}, zoneTests: [], updatedAt: f.now, updatedBy: f.userId, snapshotId: f.command.expectedSnapshotId });
    await env.EDGE_R2.put(`clients/${f.clientId}/runs/${f.run.runId}.json`, JSON.stringify(f.run));
    await env.EDGE_R2.put(`clients/${f.clientId}/runs/${f.run.runId}.status.json`, JSON.stringify({ status: 'running', at: f.run.startedAt, actor: f.userId }));
    const request = { requestId: 'report-before-final-close', runId: f.run.runId, target: 'final' as const };
    await expect(stub.reserveProgramReport(f.principal, request)).resolves.toMatchObject({ ok: true, state: 'reserved' });
    await expect(stub.control(f.principal, f.command)).resolves.toMatchObject({ ok: false });

    const g = await finalCloseFixture();
    const second = env.POINTER.getByName(g.clientId) as unknown as Journal;
    await second.compareAndSet(null, { clientId: g.clientId, tableVersion: null, generation: 1, program: 'on', programRun: { runId: g.run.runId, holdoutShare: 0.5 }, zones: {}, zoneTests: [], updatedAt: g.now, updatedBy: g.userId, snapshotId: g.command.expectedSnapshotId });
    await env.EDGE_R2.put(`clients/${g.clientId}/runs/${g.run.runId}.json`, JSON.stringify(g.run));
    await env.EDGE_R2.put(`clients/${g.clientId}/runs/${g.run.runId}.status.json`, JSON.stringify({ status: 'running', at: g.run.startedAt, actor: g.userId }));
    await runInDurableObject(env.POINTER.getByName(g.clientId), instance => { Object.assign(instance, { loadFinalCloseEvidenceForClaim: async () => g.command.evidence }); });
    await expect(second.control(g.principal, g.command)).resolves.toMatchObject({ ok: true });
    await expect(second.reserveProgramReport(g.principal, { requestId: 'report-after-final-close', runId: g.run.runId, target: 'final' })).resolves.toMatchObject({ ok: false });
  });
});
