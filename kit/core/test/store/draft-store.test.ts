import { describe, expect, it } from 'vitest';

import { hashLayoutTable } from '../../src/compile/assemble.js';
import type { LayoutTable } from '../../src/contracts/layout-table-and-pointer.js';
import { createMemoryBucket } from '../../src/store/bucket.js';
import { getDraft, putDraft } from '../../src/store/draft-store.js';
import { buildSealedTable, compileInputs } from '../fixtures/compile.js';

const context = (() => {
  const { manifest, brandConfig, copyVariants } = compileInputs();
  return { manifest, brandConfig, copyVariants, asOf: '2026-10-01' };
})();

const routeA = { clientId: 'synthetic-client' };
const routeB = { clientId: 'synthetic-client-b' };

function keyFor(clientId: string, tableVersion: string): string {
  return `clients/${clientId}/drafts/${tableVersion}.json`;
}

function rehash(table: LayoutTable): LayoutTable {
  const { contentHash: _contentHash, ...tableWithoutHash } = table;
  return { ...tableWithoutHash, contentHash: hashLayoutTable(tableWithoutHash) };
}

describe('draft store', () => {
  it('refuses a stored table whose version differs from its key', async () => {
    // Synthetic misplacement: a sealed table of one version is written directly under another version's key.
    const bucket = createMemoryBucket();
    const table = await buildSealedTable();
    await bucket.put(keyFor(routeA.clientId, 'other-version'), JSON.stringify(table), { onlyIf: new Headers({ 'If-None-Match': '*' }) });

    expect(await getDraft(bucket, routeA, 'other-version')).toEqual({ ok: false, reason: 'corrupt' });
  });

  it('refuses a rehashed table that no longer passes structural validation', async () => {
    // Synthetic edit from the adversarial review: hero shows 'pinned-a', which validateAndSeal rejects, and the public
    // hash is recomputed so the hash check alone cannot catch it.
    const bucket = createMemoryBucket();
    const table = await buildSealedTable();
    const edited = structuredClone(table);
    edited.rows.home!.focused!.zones.hero!.show = 'pinned-a';

    expect(await putDraft(bucket, routeA, rehash(edited), context)).toEqual({ ok: false, reason: 'not_valid' });
    expect(await bucket.get(keyFor(routeA.clientId, table.tableVersion))).toBeNull();
  });

  it('validates at the date the caller supplies, so a backdated passedAt cannot admit expired copy', async () => {
    // Synthetic forgery from the post-commit review: the fixture's copy expires on 2026-12-31. At 2027-01-15 the
    // table must fail, even after passedAt is backdated to 2000-01-01 and the hash recomputed.
    const bucket = createMemoryBucket();
    const table = await buildSealedTable();
    const backdated = structuredClone(table);
    backdated.validation.structural.passedAt = '2000-01-01';

    expect(await putDraft(bucket, routeA, rehash(backdated), { ...context, asOf: '2027-01-15' })).toEqual({ ok: false, reason: 'not_valid' });
    expect(await bucket.get(keyFor(routeA.clientId, table.tableVersion))).toBeNull();
  });

  it('refuses a colliding client ID on write, and never throws on hostile input', async () => {
    // Synthetic inputs: a slash in the route's client ID; a proxy whose property checks throw; a null route.
    const bucket = createMemoryBucket();
    const table = await buildSealedTable();
    const hostile = new Proxy({}, { has() { throw new Error('synthetic'); }, get() { throw new Error('synthetic'); } });

    expect(await putDraft(bucket, { clientId: 'a/drafts/b' }, table, context)).toEqual({ ok: false, reason: 'invalid_key' });
    expect(await putDraft(bucket, routeA, hostile, context)).toEqual({ ok: false, reason: 'corrupt' });
    expect(await putDraft(bucket, null as unknown as { clientId: string }, table, context)).toEqual({ ok: false, reason: 'invalid_key' });
    expect(await getDraft(bucket, null as unknown as { clientId: string }, 'v')).toEqual({ ok: false, reason: 'invalid_key' });
    const throwingRoute = { get clientId(): string { throw new Error('synthetic'); } };
    expect(await putDraft(bucket, throwingRoute, table, context)).toEqual({ ok: false, reason: 'invalid_key' });
    expect(await putDraft(bucket, routeA, table, null as unknown as typeof context)).toEqual({ ok: false, reason: 'not_valid' });
  });

  it('refuses key segments that could collide across tenants', async () => {
    // Synthetic pair: client 'a' with version 'b/drafts/v' and client 'a/drafts/b' with version 'v' would both
    // build clients/a/drafts/b/drafts/v.json. Neither may reach the bucket.
    const bucket = createMemoryBucket();
    const table = await buildSealedTable();
    const slashVersion = rehash({ ...table, tableVersion: 'b/drafts/v' });

    expect(await putDraft(bucket, routeA, slashVersion, context)).toEqual({ ok: false, reason: 'invalid_key' });
    expect(await getDraft(bucket, { clientId: 'a/drafts/b' }, 'v')).toEqual({ ok: false, reason: 'invalid_key' });
    expect(await getDraft(bucket, routeA, '')).toEqual({ ok: false, reason: 'invalid_key' });
    expect(await bucket.get(keyFor(routeA.clientId, 'b/drafts/v'))).toBeNull();
  });

  it('round trips a table sealed by the compiler', async () => {
    const bucket = createMemoryBucket();
    const table = await buildSealedTable();

    expect(await putDraft(bucket, routeA, table, context)).toEqual({ ok: true, table });
    expect(await getDraft(bucket, routeA, table.tableVersion)).toEqual({ ok: true, table });
  });

  it('keeps the first object when the same version is put twice', async () => {
    const bucket = createMemoryBucket();
    const first = await buildSealedTable();
    const changed = structuredClone(first);
    changed.review = { by: 'synthetic-reviewer', at: '2026-10-02' };
    const second = rehash(changed);

    expect(await putDraft(bucket, routeA, first, context)).toEqual({ ok: true, table: first });
    expect(await putDraft(bucket, routeA, second, context)).toEqual({ ok: false, reason: 'already_exists' });
    expect(await getDraft(bucket, routeA, first.tableVersion)).toEqual({ ok: true, table: first });
  });

  it('rejects an unsealed table without writing it', async () => {
    const bucket = createMemoryBucket();
    const table = await buildSealedTable();
    const unsealed: unknown = structuredClone(table);
    delete (unsealed as { validation: { structural?: unknown } }).validation.structural;
    // Rehash after removing the seal, so only the seal requirement, not the hash check, can reject it.
    const { contentHash: _unsealedHash, ...unsealedWithoutHash } = unsealed as LayoutTable;
    (unsealed as LayoutTable).contentHash = hashLayoutTable(unsealedWithoutHash);

    expect(await putDraft(bucket, routeA, unsealed, context)).toEqual({ ok: false, reason: 'corrupt' });
    expect(await bucket.get(keyFor(routeA.clientId, table.tableVersion))).toBeNull();
  });

  it('rejects a hash mismatch without writing it', async () => {
    const bucket = createMemoryBucket();
    const table = await buildSealedTable();
    const mismatched = structuredClone(table);
    mismatched.review = { by: 'synthetic-reviewer', at: '2026-10-02' };

    expect(await putDraft(bucket, routeA, mismatched, context)).toEqual({ ok: false, reason: 'corrupt' });
    expect(await bucket.get(keyFor(routeA.clientId, table.tableVersion))).toBeNull();
  });

  it('rejects a client A table through client B route without writing it', async () => {
    const bucket = createMemoryBucket();
    const table = await buildSealedTable();

    expect(await putDraft(bucket, routeB, table, context)).toEqual({ ok: false, reason: 'wrong_client' });
    expect(await bucket.get(keyFor(routeA.clientId, table.tableVersion))).toBeNull();
    expect(await bucket.get(keyFor(routeB.clientId, table.tableVersion))).toBeNull();
  });

  it('does not find client A draft through client B route', async () => {
    const bucket = createMemoryBucket();
    const table = await buildSealedTable();
    await putDraft(bucket, routeA, table, context);

    expect(await getDraft(bucket, routeB, table.tableVersion)).toEqual({ ok: false, reason: 'not_found' });
  });

  it('rejects a valid client A table stored under client B prefix', async () => {
    const bucket = createMemoryBucket();
    const table = await buildSealedTable();
    await bucket.put(keyFor(routeB.clientId, table.tableVersion), JSON.stringify(table));

    expect(await getDraft(bucket, routeB, table.tableVersion)).toEqual({ ok: false, reason: 'wrong_client' });
  });

  it('returns corrupt for a stored body that is not JSON', async () => {
    const bucket = createMemoryBucket();
    await bucket.put(keyFor(routeA.clientId, 'table-corrupt'), '{not-json');

    expect(await getDraft(bucket, routeA, 'table-corrupt')).toEqual({ ok: false, reason: 'corrupt' });
  });

  it('returns corrupt when stored table content no longer matches its hash', async () => {
    const bucket = createMemoryBucket();
    const table = await buildSealedTable();
    const tampered = structuredClone(table);
    tampered.review = { by: 'synthetic-reviewer', at: '2026-10-02' };
    await bucket.put(keyFor(routeA.clientId, table.tableVersion), JSON.stringify(tampered));

    expect(await getDraft(bucket, routeA, table.tableVersion)).toEqual({ ok: false, reason: 'corrupt' });
  });
});
