import { describe, expect, it } from 'vitest';

import { readExactPublishedTable, sha256Bytes, type PublishedBucket } from '../../src/publication/published-table.js';

const encoder = new TextEncoder();
const stream = (bytes: Uint8Array) => new ReadableStream<Uint8Array>({
  start(controller) { controller.enqueue(bytes); controller.close(); },
});
function table(clientId = 'synthetic-client', tableVersion = 'table-1') {
  return {
    clientId, tableVersion, contentHash: 'a'.repeat(64),
    builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog', provider: { id: 'provider', version: '1' }, approvedCopySet: 'b'.repeat(64) },
    review: null, rows: {}, productOrder: {}, zoneTests: [],
    validation: { structural: { passedAt: '2026-10-06T00:00:00Z', reportRef: 'structural' }, rendered: null },
  };
}

describe('exact published table reads', () => {
  it.each(['missing', 'corrupt', 'wrong-hash'] as const)('refuses %s authoritative R2 bytes even when KV is parseable', async mode => {
    const expectedTable = table();
    const bytes = encoder.encode(JSON.stringify(expectedTable));
    const expectedHash = await sha256Bytes(bytes);
    const bucket: PublishedBucket = { get: async () => mode === 'missing' ? null : {
      size: mode === 'corrupt' ? 1 : bytes.length,
      body: stream(mode === 'corrupt' ? encoder.encode('{') : encoder.encode(JSON.stringify({ ...expectedTable, review: { by: 'replacement', at: 'now' } }))),
    } };
    const cache = { get: async () => JSON.stringify(expectedTable), put: async () => undefined };
    await expect(readExactPublishedTable(bucket, cache, {
      clientId: expectedTable.clientId, tableVersion: expectedTable.tableVersion, rawSourceSha256: expectedHash,
    })).resolves.toMatchObject({ ok: false });
  });

  it('falls back from a same-version replacement in KV to hash-verified R2 and repairs the cache', async () => {
    const expectedTable = table();
    const serialized = JSON.stringify(expectedTable, null, 2);
    const bytes = encoder.encode(serialized);
    let cached = JSON.stringify({ ...expectedTable, review: { by: 'forged', at: '2026-10-06T00:00:00Z' } });
    const bucket: PublishedBucket = { get: async () => ({ size: bytes.length, body: stream(bytes) }) };
    const result = await readExactPublishedTable(bucket, {
      get: async () => cached,
      put: async (_key, value) => { cached = value; },
    }, {
      clientId: expectedTable.clientId, tableVersion: expectedTable.tableVersion, rawSourceSha256: await sha256Bytes(bytes),
    });
    expect(result).toMatchObject({ ok: true, repairedCache: true, table: expectedTable });
    expect(cached).toBe(serialized);
  });

  it('keeps whitespace as part of raw identity', async () => {
    const expectedTable = table();
    const compact = encoder.encode(JSON.stringify(expectedTable));
    const spaced = encoder.encode(JSON.stringify(expectedTable, null, 2));
    const bucket: PublishedBucket = { get: async () => ({ size: spaced.length, body: stream(spaced) }) };
    await expect(readExactPublishedTable(bucket, { get: async () => null, put: async () => undefined }, {
      clientId: expectedTable.clientId, tableVersion: expectedTable.tableVersion, rawSourceSha256: await sha256Bytes(compact),
    })).resolves.toEqual({ ok: false, reason: 'invalid' });
  });

  it('times out when the declared bytes arrive but the object stream never ends', async () => {
    const bytes = encoder.encode(JSON.stringify(table()));
    const bucket: PublishedBucket = {
      get: async () => ({
        size: bytes.length,
        body: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); } }),
      }),
    };
    await expect(readExactPublishedTable(bucket, { get: async () => null, put: async () => undefined }, {
      clientId: 'synthetic-client', tableVersion: 'table-1', rawSourceSha256: await sha256Bytes(bytes),
    }, { timeoutMs: 5 })).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });
});
