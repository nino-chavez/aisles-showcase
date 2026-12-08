import { PointerSchema, type Pointer } from '../contracts/layout-table-and-pointer.js';
import type { PointerStore, PointerStoreCompareAndSetResult } from './store.js';

interface PointerObjectStub {
  read(): Promise<Pointer | null>;
  compareAndSet(expectedSnapshotId: string | null, next: Pointer): Promise<PointerStoreCompareAndSetResult>;
}

interface PointerObjectNamespace {
  getByName(clientId: string): PointerObjectStub;
}

export class DurableObjectPointerStore implements PointerStore {
  constructor(
    private readonly namespace: PointerObjectNamespace,
  ) {}

  async read(clientId: string): Promise<Pointer | null> {
    const pointer = await this.namespace.getByName(clientId).read();
    if (pointer === null) return null;
    const parsed = PointerSchema.parse(pointer);
    return parsed.clientId === clientId ? parsed : null;
  }

  async compareAndSet(
    clientId: string,
    expectedSnapshotId: string | null,
    next: Pointer,
  ): Promise<PointerStoreCompareAndSetResult> {
    const parsedNext = PointerSchema.parse(next);
    if (parsedNext.clientId !== clientId) return { ok: false, reason: 'conflict' };
    const result = await this.namespace.getByName(clientId).compareAndSet(expectedSnapshotId, parsedNext);
    return result.ok
      ? { ok: true, pointer: PointerSchema.parse(result.pointer) }
      : result;
  }
}
