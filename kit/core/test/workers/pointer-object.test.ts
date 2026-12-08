import { env } from 'cloudflare:workers';
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

import { LayoutTableSchema, type LayoutTable, type Pointer, type ZoneTestRun } from '../../src/contracts/layout-table-and-pointer.js';
import { PointerObject } from '../../src/edge/workers/pointer-object.js';
import { DurableObjectPointerStore } from '../../src/pointer/durable-object-pointer-store.js';
import { publish, type PointerOperationDependencies, type StoredPointerTable } from '../../src/pointer/operations.js';
import { computeRead } from '../../src/analysis/read.js';
import { computeSampleSizeCheck } from '../../src/analysis/sample-size.js';
import { hashLayoutTable } from '../../src/compile/assemble.js';
import { sampleCalculationCheckId } from '../../src/contracts/sample-calculation.js';
import { kibbleBrandConfig } from '../../fixtures/reference/kibble/brand-config.js';
import { launchProgramAction } from '../../src/edge/program-launch.js';
import { checkKey, publishedTableKey } from '../../src/edge/operator.js';
import { measurementInputKey, sampleCalculationReceiptKey } from '../../src/edge/sample-calculation.js';
import { launch, publish as publishThroughOperator, storeCheck } from '../../src/edge/operator.js';
import { draftKey } from '../../src/store/draft-store.js';
import type { CoreControlCommand, OperatorControlContext } from '../../src/contracts/operator-control.js';

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function pointer(overrides: Partial<Pointer> = {}): Pointer {
  return {
    clientId: 'synthetic-client',
    tableVersion: 'table-1',
    generation: 1,
    program: 'on',
    programRun: { runId: 'synthetic-program-run', holdoutShare: 0.2 },
    zones: {},
    zoneTests: [],
    updatedAt: '2026-09-27T00:00:00.000Z',
    updatedBy: 'synthetic-operator',
    snapshotId: 'snapshot-1',
    ...overrides,
  };
}

function dependencies(clientId: string): PointerOperationDependencies {
  const table: LayoutTable = {
    clientId,
    tableVersion: 'table-2',
    contentHash: 'synthetic-table-2',
    builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog', provider: { id: 'provider', version: '1' }, approvedCopySet: 'copy' },
    review: { by: 'synthetic-reviewer', at: '2026-09-27T00:00:00.000Z' },
    rows: {},
    productOrder: {},
    zoneTests: [],
    validation: {
      structural: { passedAt: '2026-09-27T00:00:00.000Z', reportRef: 'synthetic-structural' },
      rendered: { passedAt: '2026-09-27T00:00:00.000Z', renderedLayouts: 0, reportRef: 'synthetic-rendered' },
    },
  };
  return { tables: [{ table, renderedZoneTests: [] }], runs: [], publishedTableVersions: [] };
}

function storedTable(clientId: string, tableVersion: string): StoredPointerTable {
  return {
    table: {
      clientId,
      tableVersion,
      contentHash: `synthetic-${tableVersion}`,
      builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog', provider: { id: 'provider', version: '1' }, approvedCopySet: 'copy' },
      review: { by: 'synthetic-reviewer', at: '2026-09-27T00:00:00.000Z' },
      rows: {},
      productOrder: {},
      zoneTests: [],
      validation: {
        structural: { passedAt: '2026-09-27T00:00:00.000Z', reportRef: 'synthetic-structural' },
        rendered: { passedAt: '2026-09-27T00:00:00.000Z', renderedLayouts: 0, reportRef: 'synthetic-rendered' },
      },
    },
    renderedZoneTests: [],
  };
}

function store(): DurableObjectPointerStore {
  return new DurableObjectPointerStore(env.POINTER);
}

describe('PointerObject', () => {
  const context = (clientId: string, role: OperatorControlContext['role'] = 'merchant', userId = `${role}-user`): OperatorControlContext => ({
    clientId, userId, sessionId: `${userId}-session`, role,
  });
  const command = (action: CoreControlCommand['action'], expectedSnapshotId: string | null, extra: Record<string, unknown> = {}): CoreControlCommand => ({
    requestId: crypto.randomUUID(), expectedSnapshotId, action, ...extra,
  } as CoreControlCommand);

  it('allows exactly one concurrent write from the same snapshot', async () => {
    const clientId = `synthetic-${crypto.randomUUID()}`;
    const pointers = store();
    await expect(pointers.compareAndSet(clientId, null, pointer({ clientId }))).resolves.toMatchObject({ ok: true });

    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => (
      pointers.compareAndSet(clientId, 'snapshot-1', pointer({ clientId, snapshotId: `snapshot-${index + 2}` }))
    )));

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toHaveLength(19);
  });

  it('refuses a stale expected snapshot', async () => {
    const clientId = `synthetic-${crypto.randomUUID()}`;
    const pointers = store();
    await pointers.compareAndSet(clientId, null, pointer({ clientId }));

    await expect(pointers.compareAndSet(clientId, 'stale-snapshot', pointer({ clientId, snapshotId: 'snapshot-2' })))
      .resolves.toEqual({ ok: false, reason: 'conflict' });
  });

  it('survives Durable Object eviction', async () => {
    const clientId = `synthetic-${crypto.randomUUID()}`;
    const pointers = store();
    const initial = pointer({ clientId });
    await pointers.compareAndSet(clientId, null, initial);
    await evictDurableObject(env.POINTER.getByName(clientId));

    await expect(pointers.read(clientId)).resolves.toEqual(initial);
  });

  it('publishes end to end against the Durable Object store', async () => {
    const clientId = `synthetic-${crypto.randomUUID()}`;
    const pointers = store();
    const current = pointer({ clientId });
    await pointers.compareAndSet(clientId, null, current);
    const next = publish(current, 'table-2', dependencies(clientId), {
      snapshotId: 'snapshot-2', updatedAt: '2026-09-27T01:00:00.000Z', updatedBy: 'synthetic-operator',
    }, { publicationId: '40000000-0000-4000-8000-000000000001', rawSourceSha256: 'a'.repeat(64) });
    if (!next.ok) throw new Error(`expected publish to succeed: ${next.reason}`);

    await expect(pointers.compareAndSet(clientId, current.snapshotId, next.pointer))
      .resolves.toEqual({ ok: true, pointer: next.pointer });
    await expect(pointers.read(clientId)).resolves.toEqual(next.pointer);
  });

  it('refuses a pointer written through another client identity', async () => {
    await expect(store().compareAndSet('another-client', null, pointer()))
      .resolves.toEqual({ ok: false, reason: 'conflict' });
  });

  it('refuses every legacy actor-string publish and rollback before changing pointer state', async () => {
    const clientId = `synthetic-${crypto.randomUUID()}`;
    const object = env.POINTER.getByName(clientId);
    const table1 = storedTable(clientId, 'table-1');
    await expect(publishThroughOperator(env, clientId, table1.table.tableVersion, 'operator-a'))
      .resolves.toEqual({ ok: false, reason: 'verified_control_required' });
    await expect(object.publish(clientId, table1, 'operator-a')).resolves.toEqual({ ok: false, reason: 'verified_control_required' });
    await expect(object.rollback(clientId, table1, 'operator-a')).resolves.toEqual({ ok: false, reason: 'verified_control_required' });
    await expect(object.read()).resolves.toBeNull();
  });

  it('keeps the pointer on non-publication refusals and records them', async () => {
    const clientId = `synthetic-${crypto.randomUUID()}`;
    const object = env.POINTER.getByName(clientId);
    const table1 = storedTable(clientId, 'table-1');
    const before = pointer({ clientId, tableVersion: table1.table.tableVersion });
    await object.compareAndSet(null, before);
    await expect(object.stopZoneTest(clientId, 'unknown-run', 'operator-a')).resolves.toEqual({ ok: false, reason: 'unknown_run' });
    await expect(object.read()).resolves.toEqual(before);
    const rows = await object.history(10);
    expect(rows[0]).toMatchObject({ action: 'stopZoneTest', outcome: 'unknown_run', fromSnapshotId: before.snapshotId, toSnapshotId: null });
  });

  it('persists merchant holds and idempotent receipts, rejects changed retries, and makes a newer off invalidate approval', async () => {
    const clientId = `control-${crypto.randomUUID()}`;
    const stub = env.POINTER.getByName(clientId);
    const merchant = context(clientId);
    const off = command('programOff', 'stale-emergency');
    const first = await stub.control(merchant, off);
    expect(first).toMatchObject({ ok: true, state: { pointer: { program: 'off' }, program: { state: 'held', approval: null } } });
    if (!first.ok || first.state.program.state !== 'held') throw new Error('merchant hold expected');
    const originalOffActionId = first.state.program.offActionId;

    await expect(stub.control(merchant, off)).resolves.toEqual(first);
    await expect(stub.control({ ...merchant, sessionId: 'changed-session' }, off)).resolves.toMatchObject({ ok: false, reason: 'request_conflict' });
    await expect(stub.control(context(clientId, 'principal'), command('approveProgram', first.state.pointer!.snapshotId, {
      offActionId: originalOffActionId,
      approval: { approvalId: 'agency-approval', clientId, userId: 'principal-user', scope: 'program', zoneId: null, offActionId: originalOffActionId },
    }))).resolves.toMatchObject({ ok: false, reason: 'merchant_role_required' });
    await expect(stub.control(merchant, command('approveProgram', first.state.pointer!.snapshotId, {
      offActionId: originalOffActionId,
      approval: { approvalId: 'cross-store', clientId: 'another-store', userId: merchant.userId, scope: 'program', zoneId: null, offActionId: originalOffActionId },
    }))).resolves.toMatchObject({ ok: false, reason: 'approval_mismatch' });

    const approved = await stub.control(merchant, command('approveProgram', first.state.pointer!.snapshotId, {
      offActionId: originalOffActionId,
      approval: { approvalId: 'approval-1', clientId, userId: merchant.userId, scope: 'program', zoneId: null, offActionId: originalOffActionId },
    }));
    expect(approved).toMatchObject({ ok: true, state: { program: { state: 'held', approval: { approvalId: 'approval-1' } } } });
    const newerOff = command('programOff', null);
    const racedApproval = command('approveProgram', first.state.pointer!.snapshotId, {
      offActionId: originalOffActionId,
      approval: { approvalId: 'approval-race', clientId, userId: merchant.userId, scope: 'program', zoneId: null, offActionId: originalOffActionId },
    });
    await Promise.all([stub.control(merchant, racedApproval), stub.control(merchant, newerOff)]);
    const newer = await stub.readControlState().then((state) => ({ ok: true as const, state }));
    expect(newer).toMatchObject({ ok: true, state: { program: { state: 'held', approval: null } } });
    if (!newer.ok || newer.state.program.state !== 'held') throw new Error('new merchant hold expected');
    expect(newer.state.program.offActionId).not.toBe(originalOffActionId);

    await evictDurableObject(stub);
    await expect(stub.readControlState()).resolves.toEqual(newer.state);
  });

  it('stops one zone test through verified control without reading a current table', async () => {
    const clientId = `protected-zone-stop-${crypto.randomUUID()}`;
    const stub = env.POINTER.getByName(clientId);
    const running: ZoneTestRun = {
      runId: 'zone-running', clientId, testId: 'hero-test', definitionHash: 'definition', armHashes: {},
      saltRef: 'synthetic-salt', startedAt: '2026-09-01T00:00:00.000Z', horizon: '2099-12-01T00:00:00.000Z', status: 'running',
    };
    const terminal: ZoneTestRun = { ...running, runId: 'zone-read', definitionHash: 'terminal-definition', status: 'read' };
    const current = pointer({
      clientId,
      // No table read is required for a safety stop. This references a table
      // whose R2 object below is intentionally malformed.
      tableVersion: 'malformed-current-table',
      zoneTests: [
        { runId: running.runId, testId: running.testId, definitionHash: running.definitionHash },
        { runId: terminal.runId, testId: terminal.testId, definitionHash: terminal.definitionHash },
      ],
    });
    await expect(stub.compareAndSet(null, current)).resolves.toMatchObject({ ok: true });
    await env.EDGE_R2.put(`clients/${clientId}/tables/${current.tableVersion}.json`, '{');
    await runInDurableObject(stub, (_instance, state) => {
      for (const run of [running, terminal]) {
        state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', run.runId, JSON.stringify(run));
      }
    });

    const stop = { action: 'stopZoneTest' as const, requestId: 'stop-zone', expectedSnapshotId: current.snapshotId, runId: running.runId };
    await expect(stub.control(context(clientId, 'merchant'), { ...stop, requestId: 'merchant-stop' })).resolves.toMatchObject({ ok: false, reason: 'operator_role_required' });
    await expect(stub.control(context(clientId, 'operator'), { ...stop, requestId: 'stale-stop', expectedSnapshotId: 'stale' }))
      .resolves.toMatchObject({ ok: false, reason: 'conflict' });
    await expect(stub.control(context('different-store', 'operator'), { ...stop, requestId: 'wrong-store' }))
      .resolves.toMatchObject({ ok: false, reason: 'conflict' });

    const stopped = await stub.control(context(clientId, 'operator'), stop);
    expect(stopped).toMatchObject({ ok: true, state: { pointer: { zoneTests: [{ runId: terminal.runId }] } } });
    await expect(stub.control(context(clientId, 'operator'), stop)).resolves.toEqual(stopped);
    await expect(stub.control(context(clientId, 'operator'), { ...stop, runId: terminal.runId }))
      .resolves.toMatchObject({ ok: false, reason: 'request_conflict' });
    const storedRuns = await runInDurableObject(stub, (_instance, state) => (
      state.storage.sql.exec<{ run: string }>('SELECT run FROM zone_test_runs ORDER BY run_id').toArray()
        .map(({ run }) => JSON.parse(run) as ZoneTestRun)
    ));
    expect(storedRuns).toEqual([terminal, { ...running, status: 'aborted' }]);
  });

  it('journals protected end-run, blocks resurrection, and recovers terminal cleanup after restart', async () => {
    const clientId = `protected-end-run-${crypto.randomUUID()}`;
    const stub = env.POINTER.getByName(clientId);
    const current = pointer({ clientId, programRun: { runId: 'active-run', holdoutShare: 0.2 } });
    await expect(stub.compareAndSet(null, current)).resolves.toMatchObject({ ok: true });
    await env.EDGE_R2.put(`clients/${clientId}/runs/active-run.json`, JSON.stringify({
      clientId, runId: 'active-run', checkId: 'check', holdoutShare: 0.2,
      conversionWindowDays: 7, refundWindowDays: 30,
      startedAt: '2026-09-01T00:00:00.000Z', horizon: '2026-12-01T00:00:00.000Z',
      plannedReports: 1, launchedBy: 'principal-user', status: 'running', endedAt: null,
    }));
    const running: ZoneTestRun = {
      runId: 'referenced-running', clientId, testId: 'hero-test', definitionHash: 'running', armHashes: {},
      saltRef: 'salt', startedAt: '2026-09-01T00:00:00.000Z', horizon: '2026-12-01T00:00:00.000Z', status: 'running',
    };
    const orphan: ZoneTestRun = { ...running, runId: 'orphan-running', definitionHash: 'orphan' };
    const terminal: ZoneTestRun = { ...running, runId: 'already-read', definitionHash: 'read', status: 'read' };
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec('UPDATE pointer SET pointer = ? WHERE singleton = 1', JSON.stringify({
        ...current,
        zoneTests: [{ runId: running.runId, testId: running.testId, definitionHash: running.definitionHash }],
      }));
      for (const run of [running, orphan, terminal]) {
        state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', run.runId, JSON.stringify(run));
      }
    });
    const end = { action: 'endRun' as const, requestId: 'end-run', expectedSnapshotId: current.snapshotId, runId: 'active-run' };

    await expect(stub.control(context(clientId, 'operator'), { ...end, requestId: 'operator-end' })).resolves.toMatchObject({ ok: false, reason: 'principal_role_required' });
    await expect(stub.control(context(clientId, 'merchant'), { ...end, requestId: 'merchant-end' })).resolves.toMatchObject({ ok: false, reason: 'principal_role_required' });
    await expect(stub.control(context(clientId, 'principal'), { ...end, requestId: 'stale-end', expectedSnapshotId: 'stale' }))
      .resolves.toMatchObject({ ok: false, reason: 'conflict' });
    await expect(stub.control(context(clientId, 'principal'), { ...end, requestId: 'wrong-run', runId: 'another-run' }))
      .resolves.toMatchObject({ ok: false, reason: 'program_run_not_running' });
    await expect(stub.control(context('another-store', 'principal'), { ...end, requestId: 'wrong-store' }))
      .resolves.toMatchObject({ ok: false, reason: 'program_run_not_running' });
    await expect(runInDurableObject(stub, (_instance, state) => ({
      operations: state.storage.sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM end_run_operations').one().count,
      requests: state.storage.sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM control_requests').one().count,
    }))).resolves.toEqual({ operations: 0, requests: 0 });
    const renewed = { ...context(clientId, 'principal'), sessionId: 'renewed-principal-session' };
    const pending = await stub.control(context(clientId, 'principal'), end);
    expect(pending).toMatchObject({ ok: false, reason: 'end_run_coordination_unavailable' });
    await expect(stub.control(renewed, end)).resolves.toMatchObject({ ok: false, reason: 'end_run_coordination_unavailable' });
    await expect(runInDurableObject(stub, (_instance, state) => state.storage.getAlarm())).resolves.not.toBeNull();
    await expect(stub.control(context(clientId, 'principal'), { action: 'programOff', requestId: end.requestId, expectedSnapshotId: null }))
      .resolves.toMatchObject({ ok: false, reason: 'request_conflict' });
    await env.EDGE_R2.put(`clients/${clientId}/runs/active-run.status.json`, '{');
    await expect(stub.control(context(clientId, 'principal'), end)).resolves.toMatchObject({ ok: false, reason: 'end_run_coordination_unavailable' });
    await expect(stub.control(context(clientId, 'principal'), { ...end, runId: 'old-run' }))
      .resolves.toMatchObject({ ok: false, reason: 'request_conflict' });
    const [off, resume] = await Promise.all([
      stub.control(context(clientId), command('programOff', null)),
      stub.control(context(clientId, 'principal'), command('programOn', current.snapshotId)),
    ]);
    expect(off).toMatchObject({ ok: true, state: { pointer: { program: 'off' } } });
    expect(resume).toMatchObject({ ok: false, reason: 'end_run_coordination_unavailable' });

    const firstTerminal = { status: 'read', endedAt: '2026-10-05T12:00:00.000Z', actor: 'report-reader' };
    await env.EDGE_R2.put(`clients/${clientId}/runs/active-run.status.json`, JSON.stringify(firstTerminal));
    await evictDurableObject(stub);
    await runInDurableObject(stub, instance => instance.alarm());
    await expect(stub.read()).resolves.toMatchObject({ program: 'off', programRun: null });
    const ended = await stub.control(renewed, end);
    expect(ended).toMatchObject({ ok: true, state: { pointer: { program: 'off', programRun: null, zoneTests: [] } } });
    await expect(stub.control(context(clientId, 'principal'), end)).resolves.toEqual(ended);
    await expect(env.EDGE_R2.get(`clients/${clientId}/runs/active-run.status.json`).then((object) => object?.json()))
      .resolves.toEqual(firstTerminal);
    const storedRuns = await runInDurableObject(stub, (_instance, state) => (
      state.storage.sql.exec<{ run: string }>('SELECT run FROM zone_test_runs ORDER BY run_id').toArray()
        .map(({ run }) => JSON.parse(run) as ZoneTestRun)
    ));
    expect(storedRuns).toEqual([
      terminal,
      { ...orphan, status: 'aborted' },
      { ...running, status: 'aborted' },
    ]);
  });

  it('admits final close only from an exact reviewed final report and preserves its read terminal status', async () => {
    const clientId = `final-close-${crypto.randomUUID()}`;
    const userId = '33333333-3333-4333-8333-333333333333';
    const stub = env.POINTER.getByName(clientId);
    const current = pointer({ clientId, programRun: { runId: 'final-run', holdoutShare: 0.5 } });
    await stub.compareAndSet(null, current);
    const run = {
      clientId, runId: 'final-run', checkId: 'check', holdoutShare: 0.5,
      conversionWindowDays: 1, refundWindowDays: 2, startedAt: '2026-01-01T00:00:00.000Z', horizon: '2026-01-10',
      plannedReports: 1, launchedBy: userId, status: 'running', endedAt: null,
    };
    await env.EDGE_R2.put(`clients/${clientId}/runs/final-run.json`, JSON.stringify(run));
    await env.EDGE_R2.put(`clients/${clientId}/runs/final-run.status.json`, JSON.stringify({ status: 'running', at: run.startedAt, actor: userId }));
    const asOf = '2026-01-12T00:00:00.000Z';
    const report = computeRead({
      asOf, config: { holdoutShare: 0.5, conversionWindowDays: 1, refundWindowDays: 2, horizon: run.horizon }, currency: 'USD', plannedReports: 1,
      visitors: [
        { unitKey: 'control', unit: 'visitor', visitorHashes: ['control'], group: 'control', groupsSeen: 1, entryAt: '2026-01-08T00:00:00.000Z', cartLinks: 0 },
        ...Array.from({ length: 100 }, (_, index) => ({ unitKey: `kit-${index}`, unit: 'visitor' as const, visitorHashes: [`kit-${index}`], group: 'kit' as const, groupsSeen: 1, entryAt: '2026-01-08T00:00:00.000Z', cartLinks: 0 })),
      ], orders: [],
    });
    const reportId = '22222222-2222-4222-8222-222222222222';
    const row = { id: reportId, client_id: clientId, run_id: run.runId, kind: 'read' as const, as_of: asOf, status: report.status,
      config_version: 'config', planned_reports: 1, core_version: 'core', report, computed_at: asOf, computed_by: 'reporter' };
    const reportSerialization = JSON.stringify(row);
    const evidence = { review: {
      review_id: '11111111-1111-4111-8111-111111111111', client_id: clientId, report_id: reportId, run_id: run.runId,
      report_digest: await sha256(reportSerialization), report_serialization: reportSerialization, principal_user_id: userId,
      principal_session_id: '44444444-4444-4444-8444-444444444444', request_id: 'separate-review-request', attestation: 'reviewed-entire-final-report' as const,
      reviewed_at: '2026-01-12T00:00:00.000Z',
    }, reports: [row] };
    const principal = { clientId, userId, sessionId: 'renewed-current-session', role: 'principal' as const };
    const command = { action: 'finalClose' as const, requestId: 'final-close', expectedSnapshotId: current.snapshotId, runId: run.runId, reportId, reviewId: evidence.review.review_id, evidence };

    await expect(stub.control(principal, { ...command, requestId: 'wrong-principal', evidence: { ...evidence, review: { ...evidence.review, request_id: 'wrong-principal', principal_user_id: '55555555-5555-4555-8555-555555555555' } } }))
      .resolves.toMatchObject({ ok: false, reason: 'final_report_review_mismatch' });
    await expect(stub.control(principal, { ...command, requestId: 'bad-digest', evidence: { ...evidence, review: { ...evidence.review, request_id: 'bad-digest', report_digest: '0'.repeat(64) } } }))
      .resolves.toMatchObject({ ok: false, reason: 'final_report_digest_mismatch' });
    await runInDurableObject(stub, instance => { Object.assign(instance, { loadFinalCloseEvidenceForClaim: async () => evidence }); });
    const closed = await stub.control(principal, command);
    expect(closed).toMatchObject({ ok: true, state: { pointer: { program: 'off', programRun: null } } });
    await expect(stub.control({ ...principal, sessionId: 'later-session' }, command)).resolves.toEqual(closed);
    await expect(env.EDGE_R2.get(`clients/${clientId}/runs/final-run.status.json`).then((object) => object?.json()))
      .resolves.toMatchObject({ status: 'read', actor: userId });
    await expect(stub.history(1)).resolves.toMatchObject([{ action: 'finalClose', actor: userId, args: { reviewId: evidence.review.review_id, reportId, reportDigest: evidence.review.report_digest } }]);
  });

  it.each(['legacy', 'exact'] as const)('%s publication validates ordinary section controls without test-arm evidence', async (publicationMode) => {
    const clientId = `legacy-control-${crypto.randomUUID()}`;
    const stub = env.POINTER.getByName(clientId);
    const legacy = pointer({ clientId, snapshotId: 'legacy-snapshot', tableVersion: 'published-table' });
    await env.EDGE_R2.put(`clients/${clientId}/runs/synthetic-program-run.json`, JSON.stringify({
      clientId, runId: 'synthetic-program-run', checkId: 'check', holdoutShare: 0.2, conversionWindowDays: 1, refundWindowDays: 1,
      startedAt: '2026-10-01T00:00:00Z', horizon: '2026-11-01T00:00:00Z', plannedReports: 1, launchedBy: 'principal', status: 'running', endedAt: null,
    }));
    await env.EDGE_R2.put(`clients/${clientId}/runs/synthetic-program-run.status.json`, JSON.stringify({ status: 'running', at: '2026-10-01T00:00:00Z', actor: 'principal' }));
    const published = storedTable(clientId, 'published-table');
    published.table.rows = { home: { restocking: { zones: { hero: { offered: [], show: 'none', reason: 'synthetic' } } } } };
    LayoutTableSchema.parse(published.table);
    const publishedBody = JSON.stringify(published.table);
    if (publicationMode === 'exact') legacy.publication = { publicationId: '40000000-0000-4000-8000-000000000001', rawSourceSha256: await sha256(publishedBody) };
    await stub.compareAndSet(null, legacy);
    await env.EDGE_KV.put(`clients/${clientId}/tables/published-table.json`, publishedBody);
    await env.EDGE_R2.put(`clients/${clientId}/tables/published-table.json`, publishedBody);
    await expect(stub.readControlState()).resolves.toMatchObject({ program: { state: 'unknown' } });
    await expect(stub.control(context(clientId, 'operator'), command('programOn', legacy.snapshotId)))
      .resolves.toMatchObject({ ok: false, reason: 'merchant_approval_required' });
    await expect(stub.control(context(clientId), command('zoneOff', legacy.snapshotId, { zoneId: 'home.missing' })))
      .resolves.toMatchObject({ ok: false, reason: 'unknown_zone' });

    const zoneOff = await stub.control(context(clientId), command('zoneOff', legacy.snapshotId, { zoneId: 'home.hero' }));
    expect(zoneOff).toMatchObject({ ok: true, state: { program: { state: 'unknown' }, zones: { 'home.hero': { state: 'held', approval: null } } } });
    if (!zoneOff.ok) throw new Error('zone off expected');
    await expect(stub.control(context(clientId, 'operator'), command('zoneCurrent', legacy.snapshotId, { zoneId: 'home.hero' })))
      .resolves.toMatchObject({ ok: false, reason: 'conflict' });

    const merchant = context(clientId);
    const programOff = await stub.control(merchant, command('programOff', null));
    if (!programOff.ok || programOff.state.program.state !== 'held') throw new Error('program hold expected');
    const programApproved = await stub.control(merchant, command('approveProgram', programOff.state.pointer!.snapshotId, {
      offActionId: programOff.state.program.offActionId,
      approval: { approvalId: 'program-approval', clientId, userId: merchant.userId, scope: 'program', zoneId: null, offActionId: programOff.state.program.offActionId },
    }));
    if (!programApproved.ok) throw new Error('program approval expected');
    const programOn = await stub.control(merchant, command('programOn', programApproved.state.pointer!.snapshotId));
    expect(programOn).toMatchObject({ ok: true, state: { pointer: { program: 'on' }, zones: { 'home.hero': { state: 'held', approval: null } } } });
    if (!programOn.ok || programOn.state.zones['home.hero']?.state !== 'held') throw new Error('independent zone hold expected');
    const zoneHold = programOn.state.zones['home.hero'];
    const zoneApproved = await stub.control(merchant, command('approveZone', programOn.state.pointer!.snapshotId, {
      zoneId: 'home.hero', offActionId: zoneHold.offActionId,
      approval: { approvalId: 'zone-approval', clientId, userId: merchant.userId, scope: 'zone', zoneId: 'home.hero', offActionId: zoneHold.offActionId },
    }));
    if (!zoneApproved.ok) throw new Error('zone approval expected');
    await expect(stub.control(merchant, command('zoneCurrent', zoneApproved.state.pointer!.snapshotId, { zoneId: 'home.hero' })))
      .resolves.toMatchObject({ ok: true, state: { pointer: { program: 'on', zones: { 'home.hero': 'current' } }, program: { state: 'held', approval: { approvalId: 'program-approval' } } } });
    if (publicationMode === 'exact') {
      const current = await stub.read();
      await env.EDGE_R2.put(`clients/${clientId}/tables/published-table.json`, publishedBody + ' ');
      await env.EDGE_KV.put(`clients/${clientId}/tables/published-table.json`, publishedBody + ' ');
      await expect(stub.control(merchant, command('zoneOff', current!.snapshotId, { zoneId: 'home.hero' }))).resolves.toMatchObject({ ok: false });
    }
  });

  it.each(['stop', 'markRead'] as const)('%s clears active test references, aborts running tests, and preserves terminal tests', async (action) => {
    const clientId = `${action}-tests-${crypto.randomUUID()}`;
    const stub = env.POINTER.getByName(clientId);
    const running: ZoneTestRun = {
      runId: 'zone-run-running', clientId, testId: 'hero-test', definitionHash: 'running-definition', armHashes: {},
      saltRef: 'synthetic-salt', startedAt: '2026-09-01T00:00:00.000Z', horizon: '2026-12-01T00:00:00.000Z', status: 'running',
    };
    const alreadyRead: ZoneTestRun = { ...running, runId: 'zone-run-read', definitionHash: 'read-definition', status: 'read' };
    const programRunId = 'program-run';
    const current = pointer({
      clientId,
      programRun: { runId: programRunId, holdoutShare: 0.2 },
      zoneTests: [
        { runId: running.runId, testId: running.testId, definitionHash: running.definitionHash },
        { runId: alreadyRead.runId, testId: alreadyRead.testId, definitionHash: alreadyRead.definitionHash },
      ],
    });
    await expect(stub.compareAndSet(null, current)).resolves.toMatchObject({ ok: true });
    await runInDurableObject(stub, (_instance, state) => {
      for (const run of [running, alreadyRead]) {
        state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', run.runId, JSON.stringify(run));
      }
    });

    const ended = action === 'stop'
      ? await stub.stop(clientId, programRunId, 'principal')
      : await stub.markRead(clientId, programRunId, 'principal');
    expect(ended).toMatchObject({ ok: true, pointer: { program: 'off', programRun: null, zoneTests: [] } });
    const storedRuns = await runInDurableObject(stub, (_instance, state) => (
      state.storage.sql.exec<{ run: string }>('SELECT run FROM zone_test_runs ORDER BY run_id').toArray()
        .map(({ run }) => JSON.parse(run) as ZoneTestRun)
    ));
    expect(storedRuns).toEqual([
      alreadyRead,
      { ...running, status: 'aborted' },
    ]);
  });
});

describe('protected launch reservation', () => {
  const request = (snapshotId: string, suffix = crypto.randomUUID()) => ({
    requestId: `launch-${suffix}`,
    expectedSnapshotId: snapshotId,
    runId: `run-${suffix}`,
    sampleCalculationRequestId: `calculation-${suffix}`,
    expectedProfileId: `profile-${suffix}`,
    expectedProfileDigest: 'a'.repeat(64),
    expectedCheckId: `check-${suffix}`,
    expectedConfigVersion: `config-${suffix}`,
  });
  const principal = (clientId: string, sessionId = 'session-a') => ({ clientId, userId: 'principal-a', sessionId, role: 'principal' as const });
  const check = (clientId: string, checkId: string) => ({
    checkId, clientId, computedAt: '2026-10-05T12:00:00.000Z', computedBy: 'aisles-core/sample-calculation',
    baselineRate: 0.02, dailyEligibleVisitors: 1000, minimumDetectableLift: 0.1, alpha: 0.05, power: 0.8, maxDays: 60,
    options: [{ holdoutShare: 0.2, visitorsNeeded: 1000, days: 30 }], chosen: { holdoutShare: 0.2, visitorsNeeded: 1000, days: 30 },
  });
  const material = (clientId: string, input: ReturnType<typeof request>, tableVersion: string) => ({
    ok: true as const, observation: 'not_durable_launch_admission' as const, requestId: input.requestId, runId: input.runId,
    checkId: input.expectedCheckId, check: check(clientId, input.expectedCheckId), configVersion: input.expectedConfigVersion,
    profileId: input.expectedProfileId, profileDigest: input.expectedProfileDigest, windows: { conversionWindowDays: 7, refundWindowDays: 30 },
    calendar: { timeZone: 'UTC' },
    config: { clientId, configVersion: input.expectedConfigVersion, frozen: 'synthetic' }, configDigest: 'b'.repeat(64),
    joins: { token: true, cartKey: false }, orderSource: 'checkout' as const, observedAt: '2026-10-05T12:01:00.000Z',
    pointer: { snapshotId: input.expectedSnapshotId, tableVersion },
  });
  async function approvedPointer(object: ReturnType<typeof env.POINTER.getByName>, clientId: string, initial: Pointer) {
    await object.compareAndSet(null, initial);
    const merchant = { clientId, userId: 'merchant-a', sessionId: 'merchant-session', role: 'merchant' as const };
    const off = await object.control(merchant, { action: 'programOff', requestId: `off-${crypto.randomUUID()}`, expectedSnapshotId: null });
    if (!off.ok || off.state.program.state !== 'held' || off.state.program.approval !== null || off.state.pointer === null) throw new Error('merchant hold fixture failed');
    const approved = await object.control(merchant, { action: 'approveProgram', requestId: `approve-${crypto.randomUUID()}`, expectedSnapshotId: off.state.pointer.snapshotId, offActionId: off.state.program.offActionId, approval: { approvalId: `approval-${crypto.randomUUID()}`, clientId, userId: merchant.userId, scope: 'program', zoneId: null, offActionId: off.state.program.offActionId } });
    if (!approved.ok || approved.state.pointer === null) throw new Error('merchant approval fixture failed');
    return approved.state.pointer;
  }

  it('uses the real DO to reserve once, freeze actor/time/run, and apply one pointer transition', async () => {
    const clientId = `launch-${crypto.randomUUID()}`, object = env.POINTER.getByName(clientId);
    const initial = pointer({ clientId, program: 'off', programRun: null, tableVersion: 'launch-table', snapshotId: 'launch-snapshot' });
    const approved = await approvedPointer(object, clientId, initial);
    const input = request(approved.snapshotId);
    await expect(object.reserveLaunch(principal(clientId), input)).resolves.toEqual({ ok: true, state: 'reserved' });
    const frozen = await object.freezeLaunch(principal(clientId), input, material(clientId, input, approved.tableVersion!));
    expect(frozen).toMatchObject({ ok: true, state: 'frozen', run: { launchedBy: 'principal-a', startedAt: expect.any(String), runId: input.runId } });
    if (frozen.ok && frozen.state === 'frozen') {
      expect(JSON.parse(frozen.receipt)).toMatchObject({
        evidence: { checkId: input.expectedCheckId, check: { checkId: input.expectedCheckId }, configVersion: input.expectedConfigVersion, config: { clientId, configVersion: input.expectedConfigVersion }, configDigest: 'b'.repeat(64) },
      });
    }
    const applied = await object.completeLaunch(principal(clientId, 'renewed-session'), input);
    expect(applied).toMatchObject({ ok: true, state: 'applied', runId: input.runId });
    await expect(object.completeLaunch(principal(clientId, 'later-session'), input)).resolves.toEqual(applied);
    await expect(object.read()).resolves.toMatchObject({ program: 'on', programRun: { runId: input.runId } });
    expect((await object.history(10)).filter((row: { action: string }) => row.action === 'launch')).toHaveLength(1);
  });

  async function serviceFixture() {
    // Synthetic fixture only. The SQL join leaf is explicitly injected; all
    // prerequisite bytes, R2 writes, and the pointer transition are real.
    const clientId = `launch-service-${crypto.randomUUID()}`, object = env.POINTER.getByName(clientId);
    const tableVersion = `table-${crypto.randomUUID()}`;
    const initial = pointer({ clientId, program: 'off', programRun: null, tableVersion, snapshotId: `snapshot-${crypto.randomUUID()}` });
    const approved = await approvedPointer(object, clientId, initial);
    const profileId = `profile-${crypto.randomUUID()}`, calculationId = `calculation-${crypto.randomUUID()}`;
    const configVersion = `config-${crypto.randomUUID()}`, requestId = `request-${crypto.randomUUID()}`, runId = `run-${crypto.randomUUID()}`;
    const profile = { clientId, profileId, createdAt: '2026-10-05T12:00:00.000Z', approvedAt: '2026-10-05T12:05:00.000Z', approvedBy: 'synthetic', sourceReferences: { baselineRate: 'synthetic', dailyEligibleVisitors: 'synthetic' }, baselineRate: 0.025, dailyEligibleVisitors: 5_000, minimumDetectableLift: 0.1, alpha: 0.05, power: 0.8, maxDays: 60 };
    const profileBody = JSON.stringify(profile), profileDigest = await sha256(profileBody), checkId = await sampleCalculationCheckId(clientId, calculationId);
    const check = computeSampleSizeCheck({ checkId, clientId, computedAt: '2026-10-05T12:10:00.000Z', computedBy: 'aisles-core/sample-calculation', baselineRate: profile.baselineRate, dailyEligibleVisitors: profile.dailyEligibleVisitors, minimumDetectableLift: profile.minimumDetectableLift, alpha: profile.alpha, power: profile.power, maxDays: profile.maxDays });
    const config = { ...structuredClone(kibbleBrandConfig), clientId, configVersion };
    const tableDraft = { clientId, tableVersion, builtFrom: { manifestVersion: 'synthetic', configVersion, catalogSnapshot: 'synthetic', provider: { id: 'synthetic', version: '1' }, approvedCopySet: 'synthetic' }, review: { by: 'synthetic', at: '2026-10-05' }, rows: {}, productOrder: {}, zoneTests: [], validation: { structural: { passedAt: '2026-10-05', reportRef: 'synthetic' }, rendered: null } };
    const table = { ...tableDraft, contentHash: hashLayoutTable(tableDraft) };
    const context = { clientId, userId: 'principal-a', sessionId: 'session-a', role: 'principal' as const };
    const request = { requestId, expectedSnapshotId: approved.snapshotId, runId, sampleCalculationRequestId: calculationId, expectedProfileId: profileId, expectedProfileDigest: profileDigest, expectedCheckId: checkId, expectedConfigVersion: configVersion };
    const receipt = { schemaVersion: 1, request: { requestId: calculationId, profileId, expectedProfileDigest: profileDigest }, requester: context, computedAt: check.computedAt, profileDigest, check };
    await env.EDGE_R2.put(sampleCalculationReceiptKey(clientId, calculationId), JSON.stringify(receipt));
    await env.EDGE_R2.put(checkKey(clientId, checkId), JSON.stringify(check));
    await env.EDGE_R2.put(measurementInputKey(clientId, profileId), profileBody);
    await env.EDGE_R2.put(publishedTableKey(clientId, tableVersion), JSON.stringify(table));
    await env.EDGE_KV.put(`clients/${clientId}/measurement-inputs/active`, profileId);
    await env.EDGE_KV.put(`clients/${clientId}/config/active`, configVersion);
    await env.EDGE_KV.put(`clients/${clientId}/configs/${configVersion}.json`, JSON.stringify(config));
    const actionEnv = { ...env, PROGRAM_READ_HYPERDRIVE: { connectionString: 'synthetic' }, WAREHOUSE_ORDER_CLIENTS: JSON.stringify({ [clientId]: { storefrontChannel: 'feed', currency: 'USD', assignmentSalt: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } }) };
    const joins = { readJoinProof: async () => ({ token: true, cartKey: false }) };
    return { clientId, object, tableVersion, approved, profileId, calculationId, configVersion, requestId, runId, config, checkId, context, request, actionEnv, joins };
  }
  it('runs the protected service through real Miniflare R2 and DO state', async () => {
    const f = await serviceFixture();
    expect(await launchProgramAction(f.actionEnv, f.context, f.request, f.joins)).toMatchObject({ ok: true, state: 'applied', runId: f.runId });
    await expect(env.EDGE_R2.get(`clients/${f.clientId}/launches/${f.requestId}.json`).then(value => value?.json())).resolves.toMatchObject({ evidence: { checkId: f.checkId, check: { checkId: f.checkId }, configVersion: f.configVersion, config: f.config, configDigest: expect.stringMatching(/^[0-9a-f]{64}$/) } });
    await expect(f.object.read()).resolves.toMatchObject({ program: 'on', programRun: { runId: f.runId } });
  });

  it.each(['receipt', 'run', 'status'] as const)('recovers a lost %s write acknowledgement after DO eviction without changing actor or time', async phase => {
    const f = await serviceFixture(); let dropped = false;
    const key = phase === 'receipt' ? `clients/${f.clientId}/launches/${f.requestId}.json` : `clients/${f.clientId}/runs/${f.runId}${phase === 'status' ? '.status' : ''}.json`;
    const actionEnv = { ...f.actionEnv, EDGE_R2: {
      get: env.EDGE_R2.get.bind(env.EDGE_R2),
      put: async (...args: Parameters<typeof env.EDGE_R2.put>) => {
        const result = await env.EDGE_R2.put(...args);
        if (args[0] === key && !dropped) { dropped = true; throw Error('synthetic lost write ACK'); }
        return result;
      },
    } };
    expect(await launchProgramAction(actionEnv, f.context, f.request, f.joins)).toMatchObject({ ok: false, reason: 'storage_unavailable' });
    const frozen = await f.object.reserveLaunch(f.context, f.request);
    expect(frozen).toMatchObject({ ok: true, state: 'frozen' });
    await evictDurableObject(f.object);
    const applied = await launchProgramAction(f.actionEnv, { ...f.context, sessionId: 'renewed-session' }, f.request, f.joins);
    expect(applied).toMatchObject({ ok: true, state: 'applied' });
    expect(await launchProgramAction(f.actionEnv, f.context, f.request, f.joins)).toEqual(applied);
    const receipt = await env.EDGE_R2.get(`clients/${f.clientId}/launches/${f.requestId}.json`).then(v => v!.json()) as { requester: { sessionId: string }; run: unknown; savedAt: string };
    expect(receipt.requester.sessionId).toBe(f.context.sessionId);
    if (frozen.ok && frozen.state === 'frozen') expect(receipt.run).toEqual(frozen.run);
    expect((await f.object.history(30)).filter(row => row.action === 'launch' && row.outcome === 'applied')).toHaveLength(1);
  });

  it('reconciles a lost pointer completion response without a second audit', async () => {
    const f = await serviceFixture(); let dropped = false;
    const wrapped = {
      reserveLaunch: (...args: Parameters<typeof f.object.reserveLaunch>) => f.object.reserveLaunch(...args),
      freezeLaunch: (...args: Parameters<typeof f.object.freezeLaunch>) => f.object.freezeLaunch(...args),
      refuseLaunch: (...args: Parameters<typeof f.object.refuseLaunch>) => f.object.refuseLaunch(...args),
      readControlState: () => f.object.readControlState(),
      hasPendingTermination: () => f.object.hasPendingTermination(),
      completeLaunch: async (...args: Parameters<typeof f.object.completeLaunch>) => {
        const result = await f.object.completeLaunch(...args);
        if (!dropped) { dropped = true; throw Error('synthetic lost complete ACK'); }
        return result;
      },
    };
    expect(await launchProgramAction({ ...f.actionEnv, POINTER: { getByName: () => wrapped } }, f.context, f.request, f.joins)).toMatchObject({ ok: false, reason: 'read_unavailable' });
    await evictDurableObject(f.object);
    expect(await launchProgramAction(f.actionEnv, { ...f.context, sessionId: 'renewed-session' }, f.request, f.joins)).toMatchObject({ ok: true, state: 'applied' });
    expect((await f.object.history(30)).filter(row => row.action === 'launch' && row.outcome === 'applied')).toHaveLength(1);
  });

  it('admits only one of two competing first launch requests', async () => {
    const f = await serviceFixture();
    const second = { ...f.request, requestId: 'competing-request', runId: 'competing-run' };
    const results = await Promise.all([launchProgramAction(f.actionEnv, f.context, f.request, f.joins), launchProgramAction(f.actionEnv, f.context, second, f.joins)]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect((await f.object.history(30)).filter(row => row.action === 'launch' && row.outcome === 'applied')).toHaveLength(1);
  });

  it.each(['prerequisite', 'storage'] as const)('keeps emergency off effective during a pending %s call', async phase => {
    const f = await serviceFixture(); let release!: () => void, started!: () => void;
    const began = new Promise<void>(resolve => { started = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    let waited = false;
    const actionEnv = phase === 'storage' ? { ...f.actionEnv, EDGE_R2: {
      get: env.EDGE_R2.get.bind(env.EDGE_R2),
      put: async (...args: Parameters<typeof env.EDGE_R2.put>) => {
        if (!waited) { waited = true; started(); await gate; }
        return env.EDGE_R2.put(...args);
      },
    } } : f.actionEnv;
    const joins = phase === 'prerequisite' ? { readJoinProof: async () => { started(); await gate; return { token: true, cartKey: false }; } } : f.joins;
    const pending = launchProgramAction(actionEnv, f.context, f.request, joins);
    await began;
    try { expect(await f.object.control({ ...f.context, role: 'merchant', userId: 'merchant-off' }, { action: 'programOff', requestId: 'newer-off', expectedSnapshotId: null })).toMatchObject({ ok: true }); }
    finally { release(); }
    expect(await pending).toMatchObject({ ok: false, reason: 'stale' });
    expect(await f.object.read()).toMatchObject({ program: 'off', programRun: null });
    expect(await f.object.hasPendingLaunch()).toBe(false);
  });

  it('preserves an earlier terminal status and releases the refused launch', async () => {
    const f = await serviceFixture(); const key = `clients/${f.clientId}/runs/${f.runId}.status.json`;
    const terminal = JSON.stringify({ status: 'aborted', at: '2026-10-05T00:00:00.000Z', actor: 'first' });
    await env.EDGE_R2.put(key, terminal);
    expect(await launchProgramAction(f.actionEnv, f.context, f.request, f.joins)).toMatchObject({ ok: false, reason: 'conflict' });
    expect(await env.EDGE_R2.get(key).then(v => v!.text())).toBe(terminal);
    expect(await f.object.hasPendingLaunch()).toBe(false);
    expect(await f.object.read()).toMatchObject({ program: 'off', programRun: null });
  });

  it('does not let a conflicting caller terminalize frozen intent, and lets the owner retry', async () => {
    const clientId = `launch-${crypto.randomUUID()}`, object = env.POINTER.getByName(clientId);
    const initial = pointer({ clientId, program: 'off', programRun: null, tableVersion: 'launch-table', snapshotId: 'launch-snapshot' });
    const approved = await approvedPointer(object, clientId, initial);
    const input = request(approved.snapshotId);
    await object.reserveLaunch(principal(clientId), input);
    await expect(object.reserveLaunch({ ...principal(clientId), userId: 'other-principal' }, input)).resolves.toEqual({ ok: false, reason: 'request_conflict' });
    await expect(object.reserveLaunch(principal(clientId), { ...input, runId: 'different-run' })).resolves.toEqual({ ok: false, reason: 'request_conflict' });
    await expect(object.completeLaunch({ ...principal(clientId), userId: 'other-principal' }, input)).resolves.toEqual({ ok: false, reason: 'request_conflict' });
    await expect(object.reserveLaunch(principal(clientId), input)).resolves.toEqual({ ok: true, state: 'reserved' });
    await object.freezeLaunch(principal(clientId), input, material(clientId, input, approved.tableVersion!));
    await expect(object.completeLaunch({ ...principal(clientId), userId: 'other-principal' }, input)).resolves.toEqual({ ok: false, reason: 'request_conflict' });
    await expect(object.completeLaunch(principal(clientId, 'renewed-session'), input)).resolves.toMatchObject({ ok: true, runId: input.runId });
  });

  it('durably refuses a settled prerequisite and releases a corrected request', async () => {
    const clientId = `launch-${crypto.randomUUID()}`, object = env.POINTER.getByName(clientId);
    const initial = pointer({ clientId, program: 'off', programRun: null, tableVersion: 'launch-table', snapshotId: 'launch-snapshot' });
    const approved = await approvedPointer(object, clientId, initial);
    const rejected = request(approved.snapshotId), corrected = request(approved.snapshotId);
    await object.reserveLaunch(principal(clientId), rejected);
    await expect(object.refuseLaunch(principal(clientId), rejected, 'prerequisite_missing')).resolves.toEqual({ ok: false, reason: 'prerequisite_missing' });
    await expect(object.refuseLaunch(principal(clientId, 'later-session'), rejected, 'prerequisite_missing')).resolves.toEqual({ ok: false, reason: 'prerequisite_missing' });
    await expect(object.reserveLaunch(principal(clientId), corrected)).resolves.toEqual({ ok: true, state: 'reserved' });
    expect((await object.history(20)).filter((row) => row.action === 'launch' && row.args.requestId === rejected.requestId)).toHaveLength(1);
  });

  it('lets emergency off invalidate frozen activation', async () => {
    const clientId = `launch-${crypto.randomUUID()}`, object = env.POINTER.getByName(clientId);
    const initial = pointer({ clientId, program: 'off', programRun: null, tableVersion: 'launch-table', snapshotId: 'launch-snapshot' });
    const approved = await approvedPointer(object, clientId, initial);
    const input = request(approved.snapshotId);
    await object.reserveLaunch(principal(clientId), input);
    await object.freezeLaunch(principal(clientId), input, material(clientId, input, approved.tableVersion!));
    await expect(object.control({ ...principal(clientId), role: 'merchant', userId: 'merchant-a' }, { action: 'programOff', requestId: 'emergency-off', expectedSnapshotId: null })).resolves.toMatchObject({ ok: true });
    await expect(object.completeLaunch(principal(clientId), input)).resolves.toEqual({ ok: false, reason: 'stale' });
  });
});
