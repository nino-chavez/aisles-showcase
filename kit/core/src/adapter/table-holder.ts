import type { LayoutTable } from '../contracts/layout-table-and-pointer.js';
import { describeFailure, type AdapterClock, type AdapterPointer } from './pointer-holder.js';

export interface TableHolderOptions {
  clock: AdapterClock;
  pointerTtlMs: number;
  /** Bound on one table read. A read past it fails like any other and waits out the pointer TTL before a retry. */
  loadTimeoutMs: number;
  fetchTable(clientId: string, tableVersion: string, signal: AbortSignal): Promise<LayoutTable>;
}

export type TableLoadFailureReason = 'load_timeout' | 'identity_mismatch' | 'load_failed';

export class TableLoadFailure extends Error {
  constructor(readonly reasonCode: 'load_timeout' | 'identity_mismatch', message: string) {
    super(message);
    this.name = 'TableLoadFailure';
  }
}

export interface TableHolder {
  tableFor(pointer: AdapterPointer): LayoutTable | null;
  load(pointer: AdapterPointer): Promise<void>;
}

function sameIdentity(table: LayoutTable, pointer: AdapterPointer): boolean {
  return table.clientId === pointer.clientId && table.tableVersion === pointer.tableVersion;
}

// Settles at the deadline whether or not the read honours its abort signal, so a hung read cannot hold the version's
// in-flight slot until the isolate dies; a result arriving after the deadline is dropped.
function boundedLoad(options: TableHolderOptions, pointer: AdapterPointer, version: string): Promise<LayoutTable> {
  const controller = new AbortController();
  return new Promise<LayoutTable>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      options.clock.clearTimeout(timer);
      callback();
    };
    const timer = options.clock.setTimeout(() => {
      controller.abort();
      finish(() => reject(new TableLoadFailure('load_timeout', `table ${version} read missed its ${options.loadTimeoutMs} ms deadline`)));
    }, options.loadTimeoutMs);
    let read: Promise<LayoutTable>;
    try {
      read = options.fetchTable(pointer.clientId, version, controller.signal);
    } catch (error) {
      finish(() => reject(error));
      return;
    }
    read.then((table) => finish(() => resolve(table)), (error: unknown) => finish(() => reject(error)));
  });
}

export function createTableHolder(options: TableHolderOptions): TableHolder {
  const tables = new Map<string, LayoutTable>();
  const failures = new Map<string, number>();
  const loading = new Map<string, Promise<void>>();
  let currentVersion: string | null = null;
  let previousVersion: string | null = null;

  const retain = (pointer: AdapterPointer): void => {
    const next = pointer.tableVersion;
    if (next === null) return;
    if (next !== currentVersion) {
      previousVersion = currentVersion;
      currentVersion = next;
    }
    const allowed = new Set([currentVersion, previousVersion].filter((version): version is string => version !== null));
    for (const version of tables.keys()) if (!allowed.has(version)) tables.delete(version);
    for (const version of failures.keys()) if (!allowed.has(version)) failures.delete(version);
  };

  const tableFor = (pointer: AdapterPointer): LayoutTable | null => {
    if (pointer.tableVersion === null) return null;
    retain(pointer);
    const table = tables.get(pointer.tableVersion);
    return table !== undefined && sameIdentity(table, pointer) ? table : null;
  };

  const load = (pointer: AdapterPointer): Promise<void> => {
    if (pointer.tableVersion === null) return Promise.resolve();
    retain(pointer);
    const version = pointer.tableVersion;
    if (tableFor(pointer) !== null) return Promise.resolve();
    const existing = loading.get(version);
    if (existing !== undefined) return existing;
    const failedAt = failures.get(version);
    if (failedAt !== undefined && options.clock.now() - failedAt < options.pointerTtlMs) return Promise.resolve();

    const pending = boundedLoad(options, pointer, version).then((table) => {
      if (!sameIdentity(table, pointer)) throw new TableLoadFailure('identity_mismatch', 'loaded table identity does not match pointer');
      if (currentVersion === version || previousVersion === version) tables.set(version, table);
      failures.delete(version);
    }).catch((error: unknown) => {
      failures.set(version, options.clock.now());
      const reasonCode: TableLoadFailureReason = error instanceof TableLoadFailure ? error.reasonCode : 'load_failed';
      console.error(JSON.stringify({ message: 'aisles table load failed', reasonCode, tableVersion: version, cause: describeFailure(error) }));
      throw error;
    }).finally(() => {
      loading.delete(version);
    });
    loading.set(version, pending);
    return pending;
  };

  return { tableFor, load };
}
