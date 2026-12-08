import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { createTableHolder } from '../../src/adapter/table-holder.js';
import type { AdapterClock, AdapterPointer } from '../../src/adapter/pointer-holder.js';
import type { LayoutTable } from '../../src/contracts/layout-table-and-pointer.js';

class FakeClock implements AdapterClock {
  private time = 0;
  private nextId = 1;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();
  now(): number { return this.time; }
  setTimeout(callback: () => void, delayMs: number): unknown {
    const id = this.nextId++;
    this.timers.set(id, { at: this.time + delayMs, callback });
    return id;
  }
  clearTimeout(handle: unknown): void { this.timers.delete(handle as number); }
  advance(ms: number): void {
    this.time += ms;
    for (const [id, timer] of [...this.timers].sort(([, left], [, right]) => left.at - right.at)) {
      if (timer.at <= this.time && this.timers.delete(id)) timer.callback();
    }
  }
}

function pointer(overrides: Partial<AdapterPointer> = {}): AdapterPointer {
  return { clientId: 'client-1', tableVersion: 'table-1', generation: 1, program: 'on', zones: {}, zoneTests: [], snapshotId: 'snapshot-1', ...overrides, programRun: overrides.programRun ?? null };
}

function table(overrides: Partial<LayoutTable> = {}): LayoutTable {
  return {
    clientId: 'client-1', tableVersion: 'table-1', contentHash: 'table',
    builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog', provider: { id: 'provider', version: '1' }, approvedCopySet: 'copy' },
    review: { by: 'reviewer', at: '2026-09-27T00:00:00.000Z' }, rows: {}, productOrder: {}, zoneTests: [],
    validation: { structural: { passedAt: '2026-09-27T00:00:00.000Z', reportRef: 'report' }, rendered: { passedAt: '2026-09-27T00:00:00.000Z', renderedLayouts: 0, reportRef: 'report' } },
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

describe('table holder', () => {
  let logged: MockInstance<typeof console.error>;
  beforeEach(() => { logged = vi.spyOn(console, 'error').mockImplementation(() => undefined); });
  afterEach(() => { logged.mockRestore(); });
  const failureLogs = () => logged.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);

  it('loads one requested version and makes it synchronously available', async () => {
    const clock = new FakeClock();
    const holder = createTableHolder({ clock, pointerTtlMs: 100, loadTimeoutMs: 50, fetchTable: async () => table() });
    expect(holder.tableFor(pointer())).toBeNull();
    await expect(holder.load(pointer())).resolves.toBeUndefined();
    expect(holder.tableFor(pointer())).toMatchObject({ tableVersion: 'table-1' });
  });

  it('uses one in-flight load for concurrent requests of a version', async () => {
    const clock = new FakeClock(); const pending = deferred<LayoutTable>(); let calls = 0;
    const holder = createTableHolder({ clock, pointerTtlMs: 100, loadTimeoutMs: 50, fetchTable: async () => { calls += 1; return pending.promise; } });
    const first = holder.load(pointer()); const second = holder.load(pointer());
    expect(first).toBe(second); expect(calls).toBe(1);
    pending.resolve(table()); await first;
  });

  it('never uses a table whose client or version differs from the pointer', async () => {
    const clock = new FakeClock();
    const holder = createTableHolder({ clock, pointerTtlMs: 100, loadTimeoutMs: 50, fetchTable: async () => table({ clientId: 'other' }) });
    await expect(holder.load(pointer())).rejects.toThrow('identity');
    expect(holder.tableFor(pointer())).toBeNull();
    expect(failureLogs()).toEqual([{ message: 'aisles table load failed', reasonCode: 'identity_mismatch', tableVersion: 'table-1', cause: 'loaded table identity does not match pointer' }]);
  });

  it('fails a read at its deadline, aborts it, and drops a result that arrives later', async () => {
    const clock = new FakeClock(); const late = deferred<LayoutTable>(); let signal: AbortSignal | null = null;
    const holder = createTableHolder({ clock, pointerTtlMs: 100, loadTimeoutMs: 50, fetchTable: async (_clientId, _version, abort) => { signal = abort; return late.promise; } });
    const load = holder.load(pointer());
    clock.advance(50);
    await expect(load).rejects.toThrow('deadline');
    expect(signal!.aborted).toBe(true);
    expect(failureLogs()).toEqual([{ message: 'aisles table load failed', reasonCode: 'load_timeout', tableVersion: 'table-1', cause: 'table table-1 read missed its 50 ms deadline' }]);
    late.resolve(table());
    await late.promise;
    expect(holder.tableFor(pointer())).toBeNull();
    await expect(holder.load(pointer())).resolves.toBeUndefined();
  });

  it('does not retry a failed load until the pointer TTL has elapsed', async () => {
    const clock = new FakeClock(); let calls = 0;
    const holder = createTableHolder({ clock, pointerTtlMs: 100, loadTimeoutMs: 50, fetchTable: async () => { calls += 1; throw new Error('offline'); } });
    await expect(holder.load(pointer())).rejects.toThrow('offline');
    await expect(holder.load(pointer())).resolves.toBeUndefined();
    expect(calls).toBe(1);
    expect(failureLogs()).toEqual([{ message: 'aisles table load failed', reasonCode: 'load_failed', tableVersion: 'table-1', cause: 'offline' }]);
    clock.advance(100);
    await expect(holder.load(pointer())).rejects.toThrow('offline');
    expect(calls).toBe(2);
  });

  it('keeps only the current and immediately previous versions for a rollback', async () => {
    const clock = new FakeClock();
    const holder = createTableHolder({ clock, pointerTtlMs: 100, loadTimeoutMs: 50, fetchTable: async (_clientId, version) => table({ tableVersion: version }) });
    const first = pointer({ tableVersion: 'table-1' }); const second = pointer({ tableVersion: 'table-2' }); const third = pointer({ tableVersion: 'table-3' });
    await holder.load(first); await holder.load(second); await holder.load(third);
    expect(holder.tableFor(second)).toMatchObject({ tableVersion: 'table-2' });
    expect(holder.tableFor(third)).toMatchObject({ tableVersion: 'table-3' });
  });
});
