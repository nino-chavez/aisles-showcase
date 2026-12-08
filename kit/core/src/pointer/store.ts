import { PointerSchema, type Pointer } from '../contracts/layout-table-and-pointer.js';

export type PointerStoreCompareAndSetResult =
  | { ok: true; pointer: Pointer }
  | { ok: false; reason: 'conflict' };

export interface PointerStore {
  read(clientId: string): Promise<Pointer | null>;
  compareAndSet(
    clientId: string,
    expectedSnapshotId: string | null,
    next: Pointer,
  ): Promise<PointerStoreCompareAndSetResult>;
}

function copy(pointer: Pointer): Pointer {
  return PointerSchema.parse(structuredClone(pointer));
}

export function createMemoryPointerStore(initial: readonly Pointer[] = []): PointerStore {
  const pointers = new Map<string, Pointer>();
  for (const pointer of initial) {
    pointers.set(pointer.clientId, copy(pointer));
  }

  return {
    async read(clientId) {
      const pointer = pointers.get(clientId);
      return pointer === undefined ? null : copy(pointer);
    },
    async compareAndSet(clientId, expectedSnapshotId, next) {
      const current = pointers.get(clientId);
      if ((current?.snapshotId ?? null) !== expectedSnapshotId || next.clientId !== clientId) {
        return { ok: false, reason: 'conflict' };
      }
      const stored = copy(next);
      pointers.set(clientId, stored);
      return { ok: true, pointer: copy(stored) };
    },
  };
}
