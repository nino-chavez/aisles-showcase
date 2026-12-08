import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import {
  createPointerHolder,
  type AdapterClock,
  type AdapterPointer,
} from '../../src/adapter/pointer-holder.js';

class FakeClock implements AdapterClock {
  private time = 0;
  private nextId = 1;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();

  now(): number {
    return this.time;
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    const id = this.nextId++;
    this.timers.set(id, { at: this.time + delayMs, callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  advance(ms: number): void {
    this.time += ms;
    const due = [...this.timers.entries()]
      .filter(([, timer]) => timer.at <= this.time)
      .sort(([, left], [, right]) => left.at - right.at);
    for (const [id, timer] of due) {
      if (!this.timers.delete(id)) continue;
      timer.callback();
    }
  }
}

function pointer(overrides: Partial<AdapterPointer> = {}): AdapterPointer {
  return {
    clientId: 'client-1',
    tableVersion: 'table-1',
    generation: 3,
    program: 'on',
    zones: { hero: 'current' },
    zoneTests: [],
    snapshotId: 'snapshot-1',
    ...overrides,
    programRun: overrides.programRun ?? null,
  };
}

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

describe('pointer holder', () => {
  let logged: MockInstance<typeof console.error>;
  beforeEach(() => { logged = vi.spyOn(console, 'error').mockImplementation(() => undefined); });
  afterEach(() => { logged.mockRestore(); });
  const failureLogs = () => logged.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);

  it('returns the cold-start default at once and starts one refresh', async () => {
    const clock = new FakeClock();
    const first = deferred<AdapterPointer>();
    const holder = createPointerHolder({ clock, pointerTtlMs: 1_000, pointerRefreshTimeoutMs: 100, fetchPointer: () => first.promise });

    expect(holder.current()).toEqual({ ready: false, reason: 'cold_start' });
    const refreshing = holder.refreshIfDue();
    expect(holder.current()).toEqual({ ready: false, reason: 'cold_start' });
    first.resolve(pointer());

    await expect(refreshing).resolves.toBeUndefined();
    expect(holder.current()).toEqual({ ready: true, pointer: pointer() });
  });

  it('uses a stale pointer while its due refresh is pending, then defaults at the bound', async () => {
    const clock = new FakeClock();
    const next = deferred<AdapterPointer>();
    let calls = 0;
    const holder = createPointerHolder({
      clock, pointerTtlMs: 1_000, pointerRefreshTimeoutMs: 100,
      fetchPointer: () => ++calls === 1 ? Promise.resolve(pointer()) : next.promise,
    });

    await holder.refreshIfDue();
    clock.advance(1_001);
    void holder.refreshIfDue();
    expect(holder.current()).toMatchObject({ ready: true });
    expect(calls).toBe(2);
    clock.advance(98);
    expect(holder.current()).toMatchObject({ ready: true });
    clock.advance(1);
    expect(holder.current()).toEqual({ ready: false, reason: 'stale_pointer' });
  });

  it('does not let a hung refresh delay current and retries only once concurrently', async () => {
    const clock = new FakeClock();
    let calls = 0;
    const holder = createPointerHolder({ clock, pointerTtlMs: 1_000, pointerRefreshTimeoutMs: 100, fetchPointer: () => { calls += 1; return new Promise<AdapterPointer>(() => undefined); } });

    const first = holder.refreshIfDue();
    const second = holder.refreshIfDue();
    expect(holder.current()).toEqual({ ready: false, reason: 'cold_start' });
    expect(calls).toBe(1);
    clock.advance(100);
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
    expect(holder.current()).toEqual({ ready: false, reason: 'refresh_timeout', lastFailure: 'refresh_timeout' });
    expect(failureLogs()).toEqual([{ message: 'aisles pointer refresh failed', reasonCode: 'refresh_timeout' }]);
  });

  it('marks a stale read with the failed refresh behind it, and clears the mark when one succeeds', async () => {
    const clock = new FakeClock();
    const responses = [Promise.resolve(pointer()), Promise.reject(new Error('edge table read failed: 503')), Promise.resolve(pointer({ generation: 4 }))];
    const holder = createPointerHolder({ clock, pointerTtlMs: 1_000, pointerRefreshTimeoutMs: 100, fetchPointer: () => responses.shift()! });

    await holder.refreshIfDue();
    clock.advance(1_000);
    await holder.refreshIfDue();
    clock.advance(100);
    expect(holder.current()).toEqual({ ready: false, reason: 'stale_pointer', lastFailure: 'refresh_failed' });
    expect(failureLogs()).toEqual([{ message: 'aisles pointer refresh failed', reasonCode: 'refresh_failed', cause: 'edge table read failed: 503' }]);

    await holder.refreshIfDue();
    expect(holder.current()).toEqual({ ready: true, pointer: pointer({ generation: 4 }) });
    clock.advance(1_100);
    expect(holder.current()).toEqual({ ready: false, reason: 'stale_pointer' });
  });

  it('replaces the pointer when a later refresh succeeds', async () => {
    const clock = new FakeClock();
    const responses = [Promise.resolve(pointer()), Promise.resolve(pointer({ generation: 4, snapshotId: 'snapshot-4' }))];
    const holder = createPointerHolder({ clock, pointerTtlMs: 1_000, pointerRefreshTimeoutMs: 100, fetchPointer: () => responses.shift()! });

    await holder.refreshIfDue();
    clock.advance(1_000);
    await holder.refreshIfDue();
    expect(holder.current()).toEqual({ ready: true, pointer: pointer({ generation: 4, snapshotId: 'snapshot-4' }) });
  });

  it('keeps an older snapshot through a failed refresh only until the bound', async () => {
    const clock = new FakeClock();
    const responses = [Promise.resolve(pointer()), Promise.reject(new Error('offline')), Promise.resolve(pointer({ generation: 4 }))];
    const holder = createPointerHolder({
      clock,
      pointerTtlMs: 1_000,
      pointerRefreshTimeoutMs: 100,
      fetchPointer: () => responses.shift()!,
    });

    await holder.refreshIfDue();
    clock.advance(1_000);
    await holder.refreshIfDue();
    expect(holder.current()).toMatchObject({ ready: true, pointer: pointer() });
    clock.advance(100);
    expect(holder.current()).toEqual({ ready: false, reason: 'stale_pointer', lastFailure: 'refresh_failed' });
    await holder.refreshIfDue();
    expect(holder.current()).toEqual({ ready: true, pointer: pointer({ generation: 4 }) });
  });

  it.each([
    ['succeeds', () => Promise.resolve(pointer({ program: 'off' as const })), 'program_off'],
    ['fails', () => Promise.reject(new Error('offline')), 'stale_pointer'],
    ['hangs', () => new Promise<AdapterPointer>(() => undefined), 'stale_pointer'],
  ] as const)('serves the default no later than the bound when the program flips off and refresh %s', async (_outcome, next, reason) => {
    const clock = new FakeClock();
    let calls = 0;
    const holder = createPointerHolder({
      clock, pointerTtlMs: 1_000, pointerRefreshTimeoutMs: 100,
      fetchPointer: () => ++calls === 1 ? Promise.resolve(pointer()) : next(),
    });

    await holder.refreshIfDue();
    clock.advance(1_000);
    const refresh = holder.refreshIfDue();
    expect(calls).toBe(2);
    if (_outcome !== 'hangs') await refresh;
    clock.advance(100);
    expect(holder.current()).toMatchObject({ ready: false, reason });
  });

  it.each([
    ['program off', pointer({ program: 'off' }), 'program_off'],
    ['no published table', pointer({ tableVersion: null }), 'no_table'],
  ] as const)('fails closed when the refreshed pointer has %s', async (_name, refreshed, reason) => {
    const clock = new FakeClock();
    const holder = createPointerHolder({ clock, pointerTtlMs: 1_000, pointerRefreshTimeoutMs: 100, fetchPointer: async () => refreshed });

    await holder.refreshIfDue();
    expect(holder.current()).toMatchObject({ ready: false, reason });
  });

  it('dates a pointer from when its fetch started, so a slow fetch cannot stretch the kill-switch bound', async () => {
    const clock = new FakeClock();
    const slow = deferred<AdapterPointer>();
    let calls = 0;
    const holder = createPointerHolder({
      clock, pointerTtlMs: 1_000, pointerRefreshTimeoutMs: 100,
      fetchPointer: () => { calls += 1; return calls === 1 ? slow.promise : new Promise<AdapterPointer>(() => undefined); },
    });

    // The edge reads the pointer at t=0; the program is switched off just after, and the reply lands at t=99.
    const first = holder.refreshIfDue();
    clock.advance(99);
    slow.resolve(pointer());
    await first;
    expect(holder.current()).toMatchObject({ ready: true });

    // Every later refresh hangs. The pointer read at t=0 must stop being used by t=0 + T_ptr + T_refresh.
    clock.advance(1_000 - 99);
    void holder.refreshIfDue();
    clock.advance(99);
    expect(holder.current()).toMatchObject({ ready: true });
    clock.advance(1);
    expect(holder.current()).toMatchObject({ ready: false, reason: 'stale_pointer' });
  });
});
