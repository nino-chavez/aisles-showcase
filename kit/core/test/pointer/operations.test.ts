import { describe, expect, it } from 'vitest';

import type { LayoutTable, Pointer, ZoneTestRun } from '../../src/contracts/layout-table-and-pointer.js';
import type { ProgramRun } from '../../src/contracts/program-run.js';
import {
  hashZoneTestDefinition,
  endProgram,
  launchProgram,
  publish,
  rollback,
  setProgram,
  setZone,
  startZoneTest,
  stopZoneTest,
  type PointerOperationResult,
  type PointerOperationDependencies,
  type PointerWrite,
  type StoredPointerTable,
} from '../../src/pointer/operations.js';

function pointer(overrides: Partial<Pointer> = {}): Pointer {
  return {
    clientId: 'synthetic-client',
    tableVersion: 'table-1',
    generation: 4,
    program: 'on',
    programRun: { runId: 'program-run-1', holdoutShare: 0.2 },
    zones: {},
    zoneTests: [],
    updatedAt: '2026-09-27T00:00:00.000Z',
    updatedBy: 'synthetic-operator',
    snapshotId: 'snapshot-0',
    ...overrides,
  };
}

function write(id: string, at = '2026-09-27T01:00:00.000Z'): PointerWrite {
  return { snapshotId: id, updatedAt: at, updatedBy: 'synthetic-operator' };
}

const publication = (id = '40000000-0000-4000-8000-000000000001') => ({
  publicationId: id,
  rawSourceSha256: 'a'.repeat(64),
});

function storedTable(
  tableVersion: string,
  options: { rendered?: boolean; review?: boolean; heroCandidateHash?: string; includeProductTest?: boolean } = {},
): StoredPointerTable {
  const heroTest = { testId: 'hero-test', pageType: 'home', zoneId: 'hero', treatmentByState: { focused: 'hero-b' } };
  const productTest = { testId: 'banner-test', pageType: 'product', zoneId: 'banner', treatmentByState: { focused: 'banner-b' } };
  const table: LayoutTable = {
    clientId: 'synthetic-client',
    tableVersion,
    contentHash: `synthetic-${tableVersion}`,
    builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog', provider: { id: 'provider', version: '1' }, approvedCopySet: 'copy-set' },
    review: options.review === false ? null : { by: 'synthetic-reviewer', at: '2026-09-27T00:00:00.000Z' },
    rows: {
      home: { focused: { zones: { hero: { offered: ['hero-a', 'hero-b'], show: 'hero-a', reason: 'synthetic' } } } },
      ...(options.includeProductTest ? { product: { focused: { zones: { banner: { offered: ['banner-a', 'banner-b'], show: 'banner-a', reason: 'synthetic' } } } } } : {}),
    },
    productOrder: {},
    zoneTests: options.includeProductTest ? [heroTest, productTest] : [heroTest],
    validation: {
      structural: { passedAt: '2026-09-27T00:00:00.000Z', reportRef: `reports/${tableVersion}/structural` },
      rendered: options.rendered === false ? null : { passedAt: '2026-09-27T00:00:00.000Z', renderedLayouts: 2, reportRef: `reports/${tableVersion}/rendered` },
    },
  };
  return {
    table,
    renderedZoneTests: table.zoneTests.map((definition) => ({
      testId: definition.testId,
      definitionHash: hashZoneTestDefinition(definition),
      armHashes: definition.testId === 'hero-test'
        ? { focused: { candidate: options.heroCandidateHash ?? 'hero-candidate-a', default: 'hero-default-a' } }
        : { focused: { candidate: 'banner-candidate-a', default: 'banner-default-a' } },
    })),
  };
}

function dependencies(
  tables: readonly StoredPointerTable[],
  runs: readonly ZoneTestRun[] = [],
  publishedTableVersions: readonly string[] = tables.map(({ table }) => table.tableVersion),
): PointerOperationDependencies {
  return { tables, runs, publishedTableVersions };
}

function mustSucceed(result: PointerOperationResult): Extract<PointerOperationResult, { ok: true }> {
  if (!result.ok) throw new Error(`expected success, received ${result.reason}`);
  return result;
}

describe('pointer operations', () => {
  it('refuses turning the program on without a running run, but its kill switch leaves that run recorded', () => {
    const deps = dependencies([storedTable('table-1')]);
    expect(setProgram(pointer({ program: 'off', programRun: null }), 'on', deps, write('snapshot-on')))
      .toEqual({ ok: false, reason: 'program_run_not_running' });

    const stopped = mustSucceed(setProgram(pointer(), 'off', deps, write('snapshot-off')));
    expect(stopped.pointer).toMatchObject({ program: 'off', programRun: { runId: 'program-run-1', holdoutShare: 0.2 } });
  });

  it('ends a program by clearing every active test reference and aborting only running tests', () => {
    const running = { runId: 'run-running', clientId: 'synthetic-client', testId: 'hero-test', definitionHash: 'running-definition', armHashes: {}, saltRef: 'synthetic-salt', startedAt: '2026-09-01T00:00:00.000Z', horizon: '2026-12-01T00:00:00.000Z', status: 'running' as const };
    const alreadyRead = { ...running, runId: 'run-read', definitionHash: 'read-definition', status: 'read' as const };
    const current = pointer({
      zoneTests: [
        { runId: running.runId, testId: running.testId, definitionHash: running.definitionHash },
        { runId: alreadyRead.runId, testId: alreadyRead.testId, definitionHash: alreadyRead.definitionHash },
      ],
    });

    const ended = mustSucceed(endProgram(current, 'program-run-1', dependencies([], [running, alreadyRead]), write('snapshot-end')));

    expect(ended.pointer).toMatchObject({ program: 'off', programRun: null, zoneTests: [] });
    expect(ended.zoneTestUpdates).toEqual([{ ...running, status: 'aborted' }]);

    const nextRun: ProgramRun = {
      runId: 'program-run-2', clientId: current.clientId, checkId: 'check-2', holdoutShare: 0.2,
      conversionWindowDays: 7, refundWindowDays: 30, startedAt: '2026-10-01T00:00:00.000Z', horizon: '2026-12-01',
      plannedReports: 2, launchedBy: 'synthetic-operator', status: 'running', endedAt: null,
    };
    const relaunched = mustSucceed(launchProgram(ended.pointer, nextRun, write('snapshot-relaunch')));
    expect(relaunched.pointer.zoneTests).toEqual([]);
    expect(endProgram(relaunched.pointer, 'program-run-1', dependencies([], [running, alreadyRead]), write('snapshot-stale-end')))
      .toEqual({ ok: false, reason: 'program_run_not_running' });
  });
  it('requires qualified publication proof and does not use legacy table stamps', () => {
    const notRendered = storedTable('table-unrendered', { rendered: false });

    expect(publish(pointer(), 'missing-table', dependencies([notRendered]), write('snapshot-1')))
      .toEqual({ ok: false, reason: 'verified_control_required' });
    expect(publish(pointer(), 'missing-table', dependencies([notRendered]), write('snapshot-1'), publication()))
      .toEqual({ ok: false, reason: 'unknown_table' });
    expect(publish(pointer(), 'table-unrendered', dependencies([notRendered]), write('snapshot-1'), publication()).ok)
      .toBe(true);
  });

  it('publishes a reviewed rendered table with a new snapshot and generation', () => {
    const next = mustSucceed(publish(pointer(), 'table-2', dependencies([storedTable('table-2')]), write('snapshot-1'), publication()));

    expect(next.pointer).toMatchObject({ tableVersion: 'table-2', generation: 5, snapshotId: 'snapshot-1', updatedBy: 'synthetic-operator' });
  });

  it('preserves publication identity through ordinary pointer controls', () => {
    const identity = publication();
    const current = pointer({ publication: identity });
    const table = storedTable('table-1');
    const programOff = mustSucceed(setProgram(current, 'off', dependencies([table]), write('snapshot-program-off')));
    const zone = mustSucceed(setZone(current, 'hero', 'current', dependencies([table]), write('snapshot-zone')));
    const started = mustSucceed(startZoneTest(current, 'hero-test', 'run-identity', 'synthetic-salt', '2026-12-01T00:00:00.000Z', dependencies([table]), write('snapshot-start')));
    const stopped = mustSucceed(stopZoneTest(started.pointer, 'run-identity', dependencies([table], started.zoneTestUpdates), write('snapshot-stop')));

    for (const result of [programOff, zone, started, stopped]) expect(result.pointer.publication).toEqual(identity);
  });

  it('bumps generation and snapshot for switches, test start, test stop, and rollback', () => {
    const table1 = storedTable('table-1');
    const table0 = storedTable('table-0');
    const deps = dependencies([table1, table0], [], ['table-0', 'table-1']);
    const programOff = mustSucceed(setProgram(pointer(), 'off', deps, write('snapshot-1')));
    const zoneOff = mustSucceed(setZone(pointer(), 'hero', 'off', deps, write('snapshot-2')));
    const started = mustSucceed(startZoneTest(pointer(), 'hero-test', 'run-1', 'synthetic-salt', '2026-12-01T00:00:00.000Z', deps, write('snapshot-3')));
    const stopped = mustSucceed(stopZoneTest(started.pointer, 'run-1', dependencies([table1, table0], started.zoneTestUpdates, ['table-0', 'table-1']), write('snapshot-4')));
    const rolledBack = mustSucceed(rollback(pointer(), 'table-0', deps, write('snapshot-5'), publication()));

    for (const result of [programOff, zoneOff, started, rolledBack]) {
      expect(result.pointer.generation).toBe(5);
      expect(result.pointer.snapshotId).not.toBe('snapshot-0');
    }
    expect(stopped.pointer.generation).toBe(6);
  });

  it('refuses a second running test on one page type but allows one on another page type', () => {
    const table = storedTable('table-1', { includeProductTest: true });
    const first = mustSucceed(startZoneTest(pointer(), 'hero-test', 'run-hero', 'synthetic-salt', '2026-12-01T00:00:00.000Z', dependencies([table]), write('snapshot-1')));
    const active = dependencies([table], first.zoneTestUpdates);

    expect(startZoneTest(first.pointer, 'hero-test', 'run-hero-2', 'synthetic-salt', '2026-12-01T00:00:00.000Z', active, write('snapshot-2')))
      .toEqual({ ok: false, reason: 'page_type_test_running' });
    expect(startZoneTest(first.pointer, 'banner-test', 'run-banner', 'synthetic-salt', '2026-12-01T00:00:00.000Z', active, write('snapshot-3')).ok)
      .toBe(true);
  });

  it('copies the started run identity into the pointer and preserves it through unrelated writes', () => {
    const table = storedTable('table-1');
    const started = mustSucceed(startZoneTest(pointer(), 'hero-test', 'run-1', 'synthetic-salt', '2026-12-01T00:00:00.000Z', dependencies([table]), write('snapshot-start')));
    const active = started.pointer.zoneTests[0]!;
    expect(active).toEqual({ runId: 'run-1', testId: started.zoneTestUpdates[0]!.testId, definitionHash: started.zoneTestUpdates[0]!.definitionHash });
    expect(mustSucceed(setZone(started.pointer, 'other', 'current', dependencies([table], started.zoneTestUpdates), write('snapshot-switch'))).pointer.zoneTests).toEqual([active]);
    expect(mustSucceed(publish(started.pointer, 'table-1', dependencies([table], started.zoneTestUpdates), write('snapshot-publish'), publication())).pointer.zoneTests).toEqual([active]);
  });

  it.each([
    ['program kill switch', (active: Pointer, deps: PointerOperationDependencies) => setProgram(active, 'off', deps, write('snapshot-kill'))],
    ['tested zone off', (active: Pointer, deps: PointerOperationDependencies) => setZone(active, 'hero', 'off', deps, write('snapshot-zone'))],
    ['rollback', (active: Pointer, deps: PointerOperationDependencies) => rollback(active, 'table-0', deps, write('snapshot-rollback'), publication())],
    ['early stop', (active: Pointer, deps: PointerOperationDependencies) => stopZoneTest(active, 'run-1', deps, write('snapshot-stop'))],
  ])('allows the %s and aborts the running test', (_name, action) => {
    const table1 = storedTable('table-1');
    const table0 = storedTable('table-0');
    const started = mustSucceed(startZoneTest(pointer(), 'hero-test', 'run-1', 'synthetic-salt', '2026-12-01T00:00:00.000Z', dependencies([table1, table0], [], ['table-0', 'table-1']), write('snapshot-start')));
    const result = mustSucceed(action(started.pointer, dependencies([table1, table0], started.zoneTestUpdates, ['table-0', 'table-1'])));

    expect(result.zoneTestUpdates).toEqual([expect.objectContaining({ runId: 'run-1', status: 'aborted' })]);
  });

  it('marks a stopped test read at or after its fixed horizon', () => {
    const table = storedTable('table-1');
    const started = mustSucceed(startZoneTest(pointer(), 'hero-test', 'run-1', 'synthetic-salt', '2026-10-01T00:00:00.000Z', dependencies([table]), write('snapshot-start')));

    const stopped = mustSucceed(stopZoneTest(
      started.pointer,
      'run-1',
      dependencies([table], started.zoneTestUpdates),
      write('snapshot-stop', '2026-10-01T00:00:00.000Z'),
    ));

    expect(stopped.zoneTestUpdates).toEqual([expect.objectContaining({ status: 'read' })]);
  });

  it.each([
    ['2026-10-01T01:00:00+02:00', '2026-10-01T00:00:00Z', 'read'],
    ['2026-10-01T00:00:00-02:00', '2026-10-01T01:00:00Z', 'aborted'],
  ])('stops against the instant of horizon %s', (horizon, stoppedAt, expected) => {
    const table = storedTable('table-1');
    const started = mustSucceed(startZoneTest(pointer(), 'hero-test', 'run-1', 'synthetic-salt', horizon, dependencies([table]), write('snapshot-start')));
    const stopped = mustSucceed(stopZoneTest(started.pointer, 'run-1', dependencies([table], started.zoneTestUpdates), write('snapshot-stop', stoppedAt)));
    expect(stopped.zoneTestUpdates[0]?.status).toBe(expected);
  });

  it('refuses an unreadable test horizon instead of guessing its terminal outcome', () => {
    const table = storedTable('table-1');
    const started = mustSucceed(startZoneTest(pointer(), 'hero-test', 'run-1', 'synthetic-salt', '2026-12-01T00:00:00Z', dependencies([table]), write('snapshot-start')));
    const malformed = started.zoneTestUpdates.map(run => ({ ...run, horizon: 'unknown' }));
    expect(stopZoneTest(started.pointer, 'run-1', dependencies([table], malformed), write('snapshot-stop'))).toEqual({ ok: false, reason: 'invalid_run_time' });
  });

  it('refuses a publish that changes a running test arm', () => {
    const table1 = storedTable('table-1');
    const table2 = storedTable('table-2', { heroCandidateHash: 'hero-candidate-b' });
    const started = mustSucceed(startZoneTest(pointer(), 'hero-test', 'run-1', 'synthetic-salt', '2026-12-01T00:00:00.000Z', dependencies([table1]), write('snapshot-start')));

    expect(publish(started.pointer, 'table-2', dependencies([table1, table2], started.zoneTestUpdates), write('snapshot-publish'), publication()))
      .toEqual({ ok: false, reason: 'running_test_changed' });
  });
});
