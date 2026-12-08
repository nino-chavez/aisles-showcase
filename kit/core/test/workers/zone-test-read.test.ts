import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { computeRead } from '../../src/analysis/read.js';

import type { Pointer, ZoneTestRun } from '../../src/contracts/layout-table-and-pointer.js';
import type { OperatorControlContext } from '../../src/contracts/operator-control.js';

function context(clientId: string, role: OperatorControlContext['role'] = 'operator'): OperatorControlContext {
  return { clientId, userId: `${role}-user`, sessionId: `${role}-session`, role };
}

function pointer(clientId: string, run: ZoneTestRun): Pointer {
  return {
    clientId,
    tableVersion: 'table-1',
    generation: 1,
    program: 'on',
    programRun: null,
    zones: {},
    zoneTests: [{ runId: run.runId, testId: run.testId, definitionHash: run.definitionHash }],
    updatedAt: '2026-10-01T00:00:00.000Z',
    updatedBy: 'operator-user',
    snapshotId: 'snapshot-1',
  };
}

function run(clientId: string, runId: string, horizon: string): ZoneTestRun {
  return {
    runId,
    clientId,
    testId: 'hero-test',
    definitionHash: 'definition',
    armHashes: {},
    saltRef: 'synthetic-salt',
    startedAt: '2026-10-01T00:00:00.000Z',
    horizon,
    status: 'running',
  };
}

async function seed(clientId: string, storedRun: ZoneTestRun) {
  const stub = env.POINTER.getByName(clientId);
  const current = pointer(clientId, storedRun);
  await expect(stub.compareAndSet(null, current)).resolves.toMatchObject({ ok: true });
  await runInDurableObject(stub, (_instance, state) => {
    state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', storedRun.runId, JSON.stringify(storedRun));
  });
  return { stub, current };
}

describe('private zone test run read', () => {
  it('reads one running durable row without changing pointer or run history', async () => {
    const clientId = `zone-read-running-${crypto.randomUUID()}`;
    const storedRun = run(clientId, 'running-run', '2099-01-01T00:00:00.000Z');
    const { stub, current } = await seed(clientId, storedRun);

    await expect(stub.readZoneTestRun(context(clientId), { runId: storedRun.runId })).resolves.toEqual({
      ok: true,
      clientId,
      run: storedRun,
      result: { state: 'unavailable', reason: 'result_service_unavailable' },
    });
    await expect(stub.read()).resolves.toEqual(current);
    await expect(runInDurableObject(stub, (_instance, state) => (
      state.storage.sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM zone_test_runs').one().count
    ))).resolves.toBe(1);
  });

  it('reads an aborted terminal run after a before-horizon stop removes its pointer reference', async () => {
    const clientId = `zone-read-aborted-${crypto.randomUUID()}`;
    const storedRun = run(clientId, 'aborted-run', '2099-01-01T00:00:00.000Z');
    const { stub, current } = await seed(clientId, storedRun);
    const command = { action: 'stopZoneTest' as const, requestId: 'stop-aborted', expectedSnapshotId: current.snapshotId, runId: storedRun.runId };

    await expect(stub.control(context(clientId), command)).resolves.toMatchObject({ ok: true, state: { pointer: { zoneTests: [] } } });
    await expect(stub.readZoneTestRun(context(clientId), { runId: storedRun.runId })).resolves.toEqual({
      ok: true,
      clientId,
      run: { ...storedRun, status: 'aborted' },
      result: { state: 'unavailable', reason: 'result_service_unavailable' },
    });
  });

  it('reads a read terminal run after an at-or-after-horizon stop, without a computed result', async () => {
    const clientId = `zone-read-terminal-${crypto.randomUUID()}`;
    const storedRun = run(clientId, 'read-run', '2020-01-01T00:00:00.000Z');
    const { stub, current } = await seed(clientId, storedRun);
    const command = { action: 'stopZoneTest' as const, requestId: 'stop-read', expectedSnapshotId: current.snapshotId, runId: storedRun.runId };

    const stopped = await stub.control(context(clientId), command);
    await expect(stub.control(context(clientId), command)).resolves.toEqual(stopped);
    await expect(stub.readZoneTestRun(context(clientId), { runId: storedRun.runId })).resolves.toEqual({
      ok: true,
      clientId,
      run: { ...storedRun, status: 'read' },
      result: { state: 'unavailable', reason: 'result_service_unavailable' },
    });
  });

  it('never treats a Durable Object-local result as authoritative', async () => {
    const clientId = `zone-read-stored-${crypto.randomUUID()}`;
    const storedRun = run(clientId, 'stored-run', '2020-01-01T00:00:00.000Z');
    const { stub, current } = await seed(clientId, storedRun);
    await stub.control(context(clientId), { action: 'stopZoneTest', requestId: 'stop-stored', expectedSnapshotId: current.snapshotId, runId: storedRun.runId });
    const terminal = { ...storedRun, status: 'read' as const };
    const report = computeRead({
      asOf: '2020-01-02T00:00:00.000Z', currency: 'USD', plannedReports: 1, alpha: 0.05,
      config: { holdoutShare: 0.5, conversionWindowDays: 0, refundWindowDays: 0, horizon: '2020-01-01' },
      visitors: [
        { unitKey: 'control', unit: 'visitor', visitorHashes: ['control'], group: 'control', groupsSeen: 1, entryAt: '2019-12-31T00:00:00.000Z', cartLinks: 0 },
        { unitKey: 'kit', unit: 'visitor', visitorHashes: ['kit'], group: 'kit', groupsSeen: 1, entryAt: '2019-12-31T00:00:00.000Z', cartLinks: 0 },
      ], orders: [],
    });
    await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec(
      'INSERT INTO zone_test_results (run_id, result) VALUES (?, ?)', terminal.runId, JSON.stringify({
        schemaVersion: 1, clientId, run: terminal, sourceDigest: 'a'.repeat(64), computedAt: '2026-10-03T00:00:00.000Z', state: 'stored', report,
        admissionDigest: 'b'.repeat(64), resultDigest: 'c'.repeat(64),
      }),
    ));
    await expect(stub.readZoneTestRun(context(clientId), { runId: terminal.runId })).resolves.toMatchObject({
      ok: true, run: terminal, result: { state: 'unavailable', reason: 'result_service_unavailable' },
    });
  });

  it('refuses foreign, malformed, merchant, and unsafe requests without leaking a store', async () => {
    const clientId = `zone-read-boundary-${crypto.randomUUID()}`;
    const storedRun = run(clientId, 'known-run', '2099-01-01T00:00:00.000Z');
    const { stub } = await seed(clientId, storedRun);

    await expect(stub.readZoneTestRun(context(clientId, 'merchant'), { runId: storedRun.runId })).resolves.toEqual({ ok: false, reason: 'forbidden' });
    await expect(stub.readZoneTestRun(context(clientId), { runId: 'unknown-run' })).resolves.toEqual({ ok: false, reason: 'not_found' });
    await expect(stub.readZoneTestRun({ ...context(clientId), clientId: 'bad/store' }, { runId: storedRun.runId })).resolves.toEqual({ ok: false, reason: 'invalid_request' });
    await expect(stub.readZoneTestRun(context(clientId), { runId: 'bad/run' })).resolves.toEqual({ ok: false, reason: 'invalid_request' });

    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', 'foreign-run', JSON.stringify({ ...storedRun, runId: 'foreign-run', clientId: 'foreign-client' }));
      state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', 'malformed-run', '{');
    });
    await expect(stub.readZoneTestRun(context(clientId), { runId: 'foreign-run' })).resolves.toEqual({ ok: false, reason: 'unavailable' });
    await expect(stub.readZoneTestRun(context(clientId), { runId: 'malformed-run' })).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });

  it('fails closed when a persisted row would exceed the private binding result bound', async () => {
    const clientId = `zone-read-oversized-${crypto.randomUUID()}`;
    const storedRun = { ...run(clientId, 'oversized-run', '2099-01-01T00:00:00.000Z'), definitionHash: 'x'.repeat(64 * 1024) };
    const { stub } = await seed(clientId, storedRun);

    await expect(stub.readZoneTestRun(context(clientId), { runId: storedRun.runId })).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });

  it('bounds persisted raw JSON before unknown fields can be stripped', async () => {
    const clientId = `zone-read-hidden-oversize-${crypto.randomUUID()}`;
    const storedRun = { ...run(clientId, 'hidden-oversize', '2099-01-01T00:00:00.000Z'), padding: 'x'.repeat(65_536) };
    const { stub } = await seed(clientId, storedRun);
    await expect(stub.readZoneTestRun(context(clientId), { runId: storedRun.runId })).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });

  it('keeps an already-terminal row readable after program end clears active test references', async () => {
    const clientId = `zone-read-program-end-${crypto.randomUUID()}`;
    const terminal = { ...run(clientId, 'terminal-run', '2020-01-01T00:00:00.000Z'), status: 'read' as const };
    const active = run(clientId, 'active-run', '2099-01-01T00:00:00.000Z');
    const stub = env.POINTER.getByName(clientId);
    const current = { ...pointer(clientId, active), programRun: { runId: 'program-run', holdoutShare: 0.2 }, zoneTests: [
      { runId: terminal.runId, testId: terminal.testId, definitionHash: terminal.definitionHash },
      { runId: active.runId, testId: active.testId, definitionHash: active.definitionHash },
    ] };
    await expect(stub.compareAndSet(null, current)).resolves.toMatchObject({ ok: true });
    await runInDurableObject(stub, (_instance, state) => {
      for (const stored of [terminal, active]) state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', stored.runId, JSON.stringify(stored));
    });

    await expect(stub.stop(clientId, 'program-run', 'operator-user')).resolves.toMatchObject({ ok: true, pointer: { zoneTests: [] } });
    await expect(stub.readZoneTestRun(context(clientId), { runId: terminal.runId })).resolves.toMatchObject({ ok: true, run: terminal });
  });

  it('lists only the fixed 32 newest same-client saved runs and fails closed on a foreign or corrupt row', async () => {
    const clientId = `zone-history-${crypto.randomUUID()}`;
    const { stub } = await seed(clientId, run(clientId, 'seed-run', '2099-01-01T00:00:00.000Z'));
    await runInDurableObject(stub, (_instance, state) => {
      for (let i = 0; i < 33; i++) state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', `saved-${i}`, JSON.stringify({ ...run(clientId, `saved-${i}`, '2099-01-01T00:00:00.000Z'), status: i === 0 ? 'read' : 'running' }));
    });
    const saved = await stub.readSectionTestRuns();
    expect(saved).toHaveLength(32);
    expect(saved?.every(row => row.runId.startsWith('saved-') && row.testId === 'hero-test')).toBe(true);
    await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', 'foreign-saved', JSON.stringify(run('foreign-client', 'foreign-saved', '2099-01-01T00:00:00.000Z'))));
    await expect(stub.readSectionTestRuns()).resolves.toBeNull();
    await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec('INSERT INTO zone_test_runs (run_id, run) VALUES (?, ?)', 'corrupt-saved', '{'));
    await expect(stub.readSectionTestRuns()).resolves.toBeNull();
  });

  it('keeps the private entrypoint parsed and denies merchant access', async () => {
    const entrypoint = exports.OperatorEntrypoint as unknown as { readZoneTestRun(context: unknown, request: unknown): Promise<unknown> };
    await expect(entrypoint.readZoneTestRun({ clientId: 'client-a', userId: 'merchant', sessionId: 'session', role: 'merchant' }, { runId: 'run-a' }))
      .resolves.toEqual({ ok: false, reason: 'forbidden' });
    await expect(entrypoint.readZoneTestRun({ clientId: 'bad/store', userId: 'operator', sessionId: 'session', role: 'operator' }, { runId: 'run-a' }))
      .resolves.toEqual({ ok: false, reason: 'invalid_request' });
  });
});
