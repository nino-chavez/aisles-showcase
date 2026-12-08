import { describe, expect, it } from 'vitest';

import { createEdgeReader } from '../../src/adapter/edge-reader.js';
import { verifyEdgeRequest } from '../../src/edge/auth.js';

const pointer = {
  clientId: 'client-1', tableVersion: 'table-1', generation: 1, program: 'on' as const, zones: {}, zoneTests: [],
  updatedAt: '2026-09-27T00:00:00.000Z', updatedBy: 'operator', snapshotId: 'snapshot-1',
};
const table = {
  clientId: 'client-1', tableVersion: 'table-1', contentHash: 'table',
  builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog', provider: { id: 'provider', version: '1' }, approvedCopySet: 'copy' },
  review: { by: 'reviewer', at: '2026-09-27T00:00:00.000Z' }, rows: {}, productOrder: {}, zoneTests: [],
  validation: { structural: { passedAt: '2026-09-27T00:00:00.000Z', reportRef: 'report' }, rendered: { passedAt: '2026-09-27T00:00:00.000Z', renderedLayouts: 0, reportRef: 'report' } },
};

function reader(fetch: (request: Request) => Promise<Response>) {
  return createEdgeReader({
    kitEdgeUrl: 'https://edge.invalid', credential: { keyId: 'key-1', secretRef: 'secret' },
    clock: { now: () => 1_790_000_000_000 }, resolveSigningSecret: async () => 'synthetic-secret', edgeFetch: fetch,
  });
}

describe('edge reader', () => {
  it('signs empty-body GETs for the pointer and immutable table', async () => {
    const requests: Request[] = [];
    const edge = reader(async (request) => {
      requests.push(request);
      return new Response(JSON.stringify(new URL(request.url).pathname === '/tables/pointer' ? pointer : table));
    });

    await expect(edge.fetchPointer(new AbortController().signal)).resolves.toMatchObject({ snapshotId: 'snapshot-1' });
    await expect(edge.fetchTable('table-1')).resolves.toMatchObject({ tableVersion: 'table-1' });
    expect(requests.map((request) => [request.method, new URL(request.url).pathname])).toEqual([
      ['GET', '/tables/pointer'], ['GET', '/tables/table-1'],
    ]);
    for (const request of requests) {
      await expect(verifyEdgeRequest(request, () => ({ clientId: 'client-1', secret: 'synthetic-secret' }), 1_790_000_000_000))
        .resolves.toMatchObject({ ok: true, clientId: 'client-1' });
      await expect(request.text()).resolves.toBe('');
    }
  });

  it('hands the abort signal to the table read', async () => {
    let seen: AbortSignal | null = null;
    const edge = reader(async (request) => { seen = request.signal; return new Response(JSON.stringify(table)); });
    const controller = new AbortController();
    await edge.fetchTable('table-1', controller.signal);
    expect(seen).not.toBeNull();
    expect(seen!.aborted).toBe(false);
    controller.abort();
    expect(seen!.aborted).toBe(true);
  });

  it('refuses unsuccessful or schema-invalid replies', async () => {
    await expect(reader(async () => new Response('missing', { status: 404 })).fetchTable('table-1')).rejects.toThrow('404');
    await expect(reader(async () => new Response(JSON.stringify({ nope: true }))).fetchPointer(new AbortController().signal)).rejects.toThrow();
  });
});
