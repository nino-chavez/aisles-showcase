import { createHash } from 'node:crypto';

import type { LayoutTable, Pointer, PointerPublicationIdentity, ZoneTestDef, ZoneTestRun } from '../contracts/layout-table-and-pointer.js';
import type { PointerOperationResult } from './operation-result.js';
import type { ProgramRun } from '../contracts/program-run.js';

export interface RenderedZoneTest {
  testId: string;
  definitionHash: string;
  armHashes: ZoneTestRun['armHashes'];
}

export interface StoredPointerTable {
  table: LayoutTable;
  renderedZoneTests: readonly RenderedZoneTest[];
}

export interface PointerOperationDependencies {
  tables: readonly StoredPointerTable[];
  runs: readonly ZoneTestRun[];
  publishedTableVersions: readonly string[];
}

export interface PointerWrite {
  snapshotId: string;
  updatedAt: string;
  updatedBy: string;
}

export type { PointerOperationResult } from './operation-result.js';

function canonicalSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalSerialize).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalSerialize(record[key])}`)
    .join(',')}}`;
}

export function hashZoneTestDefinition(definition: ZoneTestDef): string {
  return createHash('sha256').update(canonicalSerialize(definition)).digest('hex');
}

function storedTable(
  dependencies: PointerOperationDependencies,
  clientId: string,
  tableVersion: string,
): StoredPointerTable | undefined {
  return dependencies.tables.find(({ table }) => table.clientId === clientId && table.tableVersion === tableVersion);
}

function definitionFor(table: StoredPointerTable, testId: string): ZoneTestDef | undefined {
  return table.table.zoneTests.find((definition) => definition.testId === testId);
}

function renderedTestFor(table: StoredPointerTable, testId: string): RenderedZoneTest | undefined {
  return table.renderedZoneTests.find((rendered) => rendered.testId === testId);
}

function sameArmHashes(left: ZoneTestRun['armHashes'], right: ZoneTestRun['armHashes']): boolean {
  return canonicalSerialize(left) === canonicalSerialize(right);
}

function runningRuns(pointer: Pointer, dependencies: PointerOperationDependencies): ZoneTestRun[] {
  return pointer.zoneTests
    .map(({ runId }) => dependencies.runs.find((run) => run.runId === runId && run.clientId === pointer.clientId))
    .filter((run): run is ZoneTestRun => run?.status === 'running');
}

function pointerAfter(current: Pointer, write: PointerWrite, changes: Partial<Pointer>): PointerOperationResult {
  if (write.snapshotId === current.snapshotId) return { ok: false, reason: 'snapshot_not_new' };
  return {
    ok: true,
    pointer: {
      ...current,
      ...changes,
      generation: current.generation + 1,
      updatedAt: write.updatedAt,
      updatedBy: write.updatedBy,
      snapshotId: write.snapshotId,
    },
    zoneTestUpdates: [],
  };
}

function abort(runs: readonly ZoneTestRun[]): ZoneTestRun[] {
  return runs.map((run) => ({ ...run, status: 'aborted' }));
}

function removeRuns(pointer: Pointer, runIds: readonly string[]): Pointer {
  const removed = new Set(runIds);
  return { ...pointer, zoneTests: pointer.zoneTests.filter(({ runId }) => !removed.has(runId)) };
}

function runningTestMatchesTable(
  run: ZoneTestRun,
  nextTable: StoredPointerTable,
): boolean {
  const definition = definitionFor(nextTable, run.testId);
  const rendered = renderedTestFor(nextTable, run.testId);
  return definition !== undefined
    && rendered !== undefined
    && hashZoneTestDefinition(definition) === run.definitionHash
    && rendered.definitionHash === run.definitionHash
    && sameArmHashes(rendered.armHashes, run.armHashes);
}

function withUpdates(result: PointerOperationResult, zoneTestUpdates: ZoneTestRun[]): PointerOperationResult {
  return result.ok ? { ...result, zoneTestUpdates } : result;
}

export function publish(
  current: Pointer,
  tableVersion: string,
  dependencies: PointerOperationDependencies,
  write: PointerWrite,
  publication?: PointerPublicationIdentity,
): PointerOperationResult {
  if (publication === undefined) return { ok: false, reason: 'verified_control_required' };
  const nextTable = storedTable(dependencies, current.clientId, tableVersion);
  if (nextTable === undefined) return { ok: false, reason: 'unknown_table' };
  if (runningRuns(current, dependencies).some((run) => !runningTestMatchesTable(run, nextTable))) {
    return { ok: false, reason: 'running_test_changed' };
  }
  return pointerAfter(current, write, { tableVersion, publication });
}

export function rollback(
  current: Pointer,
  tableVersion: string,
  dependencies: PointerOperationDependencies,
  write: PointerWrite,
  publication?: PointerPublicationIdentity,
): PointerOperationResult {
  if (publication === undefined) return { ok: false, reason: 'verified_control_required' };
  const nextTable = storedTable(dependencies, current.clientId, tableVersion);
  if (nextTable === undefined) return { ok: false, reason: 'unknown_table' };
  const runs = dependencies.runs.filter(run => run.clientId === current.clientId && run.status === 'running');
  return withUpdates(
    pointerAfter(current, write, { tableVersion, publication, zoneTests: [] }),
    abort(runs),
  );
}

export function setProgram(
  current: Pointer,
  program: Pointer['program'],
  dependencies: PointerOperationDependencies,
  write: PointerWrite,
): PointerOperationResult {
  if (program === 'on' && current.programRun === null) {
    return { ok: false, reason: 'program_run_not_running' };
  }
  const runs = program === 'off' ? runningRuns(current, dependencies) : [];
  return withUpdates(
    pointerAfter(removeRuns(current, runs.map(({ runId }) => runId)), write, { program }),
    abort(runs),
  );
}

export function launchProgram(current: Pointer, run: ProgramRun, write: PointerWrite): PointerOperationResult {
  if (current.programRun !== null) return { ok: false, reason: 'program_run_already_running' };
  return pointerAfter(current, write, { program: 'on', programRun: { runId: run.runId, holdoutShare: run.holdoutShare } });
}

export function endProgram(
  current: Pointer,
  runId: string,
  dependencies: PointerOperationDependencies,
  write: PointerWrite,
): PointerOperationResult {
  if (current.programRun?.runId !== runId) return { ok: false, reason: 'program_run_not_running' };
  // Program termination is store/run cleanup, not only pointer cleanup. Abort
  // orphan running records too; terminal records remain immutable history.
  const runs = dependencies.runs.filter((run) => run.clientId === current.clientId && run.status === 'running');
  // Ending a program retires every active pointer reference. Only still-running
  // test records transition; an already-terminal record is immutable history.
  return withUpdates(
    pointerAfter(current, write, { program: 'off', programRun: null, zoneTests: [] }),
    abort(runs),
  );
}

export function setZone(
  current: Pointer,
  zoneId: string,
  state: 'off' | 'current',
  dependencies: PointerOperationDependencies,
  write: PointerWrite,
): PointerOperationResult {
  const currentTable = current.tableVersion === null ? undefined : storedTable(dependencies, current.clientId, current.tableVersion);
  const separator = zoneId.indexOf('.');
  const pageType = separator === -1 ? null : zoneId.slice(0, separator);
  const localZoneId = separator === -1 ? zoneId : zoneId.slice(separator + 1);
  const runs = state === 'off' && currentTable !== undefined
    ? runningRuns(current, dependencies).filter((run) => {
      const definition = definitionFor(currentTable, run.testId);
      return definition?.zoneId === localZoneId && (pageType === null || definition.pageType === pageType);
    })
    : [];
  return withUpdates(
    pointerAfter(removeRuns(current, runs.map(({ runId }) => runId)), write, { zones: { ...current.zones, [zoneId]: state } }),
    abort(runs),
  );
}

export function startZoneTest(
  current: Pointer,
  testId: string,
  runId: string,
  saltRef: string,
  horizon: string,
  dependencies: PointerOperationDependencies,
  write: PointerWrite,
): PointerOperationResult {
  const currentTable = current.tableVersion === null ? undefined : storedTable(dependencies, current.clientId, current.tableVersion);
  if (currentTable === undefined) return { ok: false, reason: 'unknown_table' };
  const definition = definitionFor(currentTable, testId);
  const rendered = renderedTestFor(currentTable, testId);
  if (definition === undefined || rendered === undefined || rendered.definitionHash !== hashZoneTestDefinition(definition)) {
    return { ok: false, reason: 'unknown_test' };
  }
  if (dependencies.runs.some((run) => run.clientId === current.clientId && run.runId === runId)) {
    return { ok: false, reason: 'run_id_in_use' };
  }
  const hasRunningTestOnPage = runningRuns(current, dependencies).some((run) => {
    const activeDefinition = definitionFor(currentTable, run.testId);
    return activeDefinition?.pageType === definition.pageType;
  });
  if (hasRunningTestOnPage) return { ok: false, reason: 'page_type_test_running' };

  const run: ZoneTestRun = {
    runId,
    clientId: current.clientId,
    testId,
    definitionHash: rendered.definitionHash,
    armHashes: structuredClone(rendered.armHashes),
    saltRef,
    startedAt: write.updatedAt,
    horizon,
    status: 'running',
  };
  return withUpdates(
    pointerAfter(current, write, {
      zoneTests: [...current.zoneTests, {
        runId: run.runId,
        testId: run.testId,
        definitionHash: run.definitionHash,
      }],
    }),
    [run],
  );
}

export function stopZoneTest(
  current: Pointer,
  runId: string,
  dependencies: PointerOperationDependencies,
  write: PointerWrite,
): PointerOperationResult {
  const run = runningRuns(current, dependencies).find((candidate) => candidate.runId === runId);
  if (run === undefined) return { ok: false, reason: 'unknown_run' };
  const stoppedAt = Date.parse(write.updatedAt), horizon = Date.parse(run.horizon);
  if (!Number.isFinite(stoppedAt) || !Number.isFinite(horizon)) return { ok: false, reason: 'invalid_run_time' };
  const status = stoppedAt >= horizon ? 'read' : 'aborted';
  return withUpdates(
    pointerAfter(removeRuns(current, [runId]), write, {}),
    [{ ...run, status }],
  );
}
