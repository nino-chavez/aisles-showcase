import { describe, expect, it } from 'vitest';

import { createMemoryPointerStore } from '../../src/pointer/store.js';
import type { Pointer } from '../../src/contracts/layout-table-and-pointer.js';

function pointer(snapshotId: string): Pointer {
  return {
    clientId: 'synthetic-client',
    tableVersion: 'table-1',
    generation: 0,
    program: 'on',
    programRun: null,
    zones: {},
    zoneTests: [],
    updatedAt: '2026-09-27T00:00:00.000Z',
    updatedBy: 'synthetic-operator',
    snapshotId,
  };
}

describe('memory pointer store', () => {
  it('allows one compare-and-set writer and reports a conflict to the other', async () => {
    const store = createMemoryPointerStore([pointer('snapshot-0')]);
    const first = { ...pointer('snapshot-1'), generation: 1 };
    const second = { ...pointer('snapshot-2'), generation: 1 };

    const [writerA, writerB] = await Promise.all([
      store.compareAndSet('synthetic-client', 'snapshot-0', first),
      store.compareAndSet('synthetic-client', 'snapshot-0', second),
    ]);

    expect([writerA, writerB].filter((result) => result.ok)).toHaveLength(1);
    expect([writerA, writerB].filter((result) => !result.ok)).toEqual([{ ok: false, reason: 'conflict' }]);
    expect((await store.read('synthetic-client'))?.snapshotId).toBe(writerA.ok ? 'snapshot-1' : 'snapshot-2');
  });
});
