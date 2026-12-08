import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import type { LayoutTable, Pointer } from '../../src/contracts/layout-table-and-pointer.js';
import { publishedTableKey, sha256Bytes } from '../../src/publication/published-table.js';
import { servicesFromEnv } from '../../src/edge/worker.js';

function table(clientId: string, tableVersion: string): LayoutTable {
  return {
    clientId, tableVersion, contentHash: 'a'.repeat(64),
    builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog', provider: { id: 'provider', version: '1' }, approvedCopySet: 'b'.repeat(64) },
    review: null,
    rows: { home: { focused: { zones: { hero: { offered: ['hero-a'], show: 'hero-a', reason: 'synthetic' } } } } },
    productOrder: {}, zoneTests: [],
    validation: { structural: { passedAt: '2026-10-06T00:00:00Z', reportRef: 'structural' }, rendered: null },
  };
}

describe('published table read integration', () => {
  it('makes Worker and DO reads reject KV authority and require the pointer-bound R2 hash', async () => {
    const clientId = `published-read-${crypto.randomUUID()}`;
    const tableVersion = 'table-1';
    const expected = table(clientId, tableVersion);
    const serialized = JSON.stringify(expected, null, 2);
    const digest = await sha256Bytes(new TextEncoder().encode(serialized));
    const key = publishedTableKey(clientId, tableVersion);
    const pointer: Pointer = {
      clientId, tableVersion, generation: 1, program: 'off', programRun: null,
      publication: { publicationId: crypto.randomUUID(), rawSourceSha256: digest },
      zones: {}, zoneTests: [], updatedAt: '2026-10-06T00:00:00Z', updatedBy: 'publisher', snapshotId: 'snapshot-1',
    };
    await env.POINTER.getByName(clientId).compareAndSet(null, pointer);
    await env.EDGE_R2.put(key, serialized);
    await env.EDGE_KV.put(key, JSON.stringify({ ...expected, review: { by: 'forged', at: 'now' } }));

    const services = servicesFromEnv(env)!;
    await expect(services.layoutTable(clientId, tableVersion)).resolves.toEqual(expected);
    await expect(env.EDGE_KV.get(key)).resolves.toBe(serialized);
    const controlled = await env.POINTER.getByName(clientId).control(
      { clientId, userId: 'operator', sessionId: 'session', role: 'operator' },
      { action: 'zoneOff', requestId: 'zone-off', expectedSnapshotId: pointer.snapshotId, zoneId: 'home.hero' },
    );
    expect(controlled).toMatchObject({ ok: true, state: { pointer: { zones: { 'home.hero': 'off' } } } });
    if (!controlled.ok || controlled.state.pointer === null) throw new Error('zone control failed');

    await env.EDGE_R2.delete(key);
    await env.EDGE_KV.put(key, serialized);
    await expect(services.layoutTable(clientId, tableVersion)).resolves.toBeNull();
    await expect(env.POINTER.getByName(clientId).control(
      { clientId, userId: 'operator', sessionId: 'session', role: 'operator' },
      { action: 'zoneCurrent', requestId: 'zone-on', expectedSnapshotId: controlled.state.pointer.snapshotId, zoneId: 'home.hero' },
    )).resolves.toMatchObject({ ok: false, reason: 'unknown_table' });
  });
});
