import { describe, expect, it, vi } from 'vitest';

import { BrandConfigSchema } from '../src/contracts/brand-config.js';
import { hashLayoutTable } from '../src/compile/assemble.js';
import { copySetKey, manifestKey } from '../src/contracts/preview.js';
import { readCompiledDraftForReview, readPublishedTableForReview, type DraftReviewBucket } from 'aisles-core/draft-review';
import { createMemoryBucket } from '../src/store/bucket.js';
import { buildSealedTable, compileInputs } from './fixtures/compile.js';

const sourceDigest = 'a'.repeat(64);
const clientId = 'synthetic-client';
const tableVersion = 'review-table-1';

async function reviewFixture() {
  const bucket = createMemoryBucket();
  const source = compileInputs();
  const sealed = await buildSealedTable(tableVersion);
  const { contentHash: _previousHash, ...withoutHash } = sealed;
  const draft = {
    ...withoutHash,
    builtFrom: { ...withoutHash.builtFrom, approvedCopySet: sourceDigest },
  };
  const table = { ...draft, contentHash: hashLayoutTable(draft) };
  const copySet = { clientId, approvedCopySet: sourceDigest, variants: source.copyVariants };
  await bucket.put(`clients/${clientId}/drafts/${tableVersion}.json`, JSON.stringify(table));
  await bucket.put(manifestKey(clientId, source.manifest.manifestVersion), JSON.stringify(source.manifest));
  await bucket.put(copySetKey(clientId, sourceDigest), JSON.stringify(copySet));
  await bucket.put(`clients/${clientId}/configs/${source.brandConfig.configVersion}.json`, JSON.stringify(source.brandConfig));
  return { bucket, source, table, input: { clientId, tableVersion, sourceDigest, contentHash: table.contentHash } };
}

function rehash(table: Record<string, unknown>) {
  const { contentHash: _previousHash, ...withoutHash } = table;
  return { ...withoutHash, contentHash: hashLayoutTable(withoutHash as Parameters<typeof hashLayoutTable>[0]) };
}

describe('draft review reader', () => {
  it('returns the exact compiled draft and its archived inputs', async () => {
    const { bucket, source, table, input } = await reviewFixture();

    await expect(readCompiledDraftForReview(bucket, input)).resolves.toEqual({
      ok: true, draft: table, manifest: source.manifest, config: source.brandConfig,
      copySet: { clientId, approvedCopySet: sourceDigest, variants: source.copyVariants },
    });
  });

  it('reads historical configuration shape without applying current compilation rules', async () => {
    const { bucket, source, input } = await reviewFixture();
    // An old immutable config can fail today's coherence rules. Reading it is
    // evidence display, never permission to compile or publish from it.
    const historical = { ...source.brandConfig, intentStates: [...source.brandConfig.intentStates, source.brandConfig.intentStates[0]!] };
    expect(BrandConfigSchema.safeParse(historical).success).toBe(false);
    await bucket.put(`clients/${clientId}/configs/${historical.configVersion}.json`, JSON.stringify(historical));
    expect((await readCompiledDraftForReview(bucket, input)).ok).toBe(true);
  });

  it('refuses malformed requests before reading an archive key', async () => {
    const get = vi.fn();
    const bucket = { get } as unknown as DraftReviewBucket;

    await expect(readCompiledDraftForReview(bucket, { clientId: 'a/drafts/b', tableVersion, sourceDigest, contentHash: sourceDigest }))
      .resolves.toEqual({ ok: false, reason: 'invalid_request' });
    await expect(readCompiledDraftForReview(bucket, { clientId, tableVersion, sourceDigest: 'copy-set', contentHash: sourceDigest }))
      .resolves.toEqual({ ok: false, reason: 'invalid_request' });
    await expect(readCompiledDraftForReview(bucket, { clientId, tableVersion, sourceDigest, contentHash: 'invalid' }))
      .resolves.toEqual({ ok: false, reason: 'invalid_request' });
    expect(get).not.toHaveBeenCalled();
  });

  it.each([
    ['draft', `clients/${clientId}/drafts/${tableVersion}.json`],
    ['manifest', manifestKey(clientId, 'manifest-1')],
    ['copy set', copySetKey(clientId, sourceDigest)],
    ['config', `clients/${clientId}/configs/config-1.json`],
  ])('keeps a missing %s archive distinct', async (_name, key) => {
    const { bucket, input } = await reviewFixture();
    const absent: DraftReviewBucket = { get: async (requested) => requested === key ? null : bucket.get(requested) };

    await expect(readCompiledDraftForReview(absent, input))
      .resolves.toEqual({ ok: false, reason: 'missing' });
  });

  it('refuses altered table identity, content hash, source digest, and archived identities', async () => {
    const cases: Array<(fixture: Awaited<ReturnType<typeof reviewFixture>>) => Promise<void>> = [
      async ({ bucket, table }) => { await bucket.put(`clients/${clientId}/drafts/${tableVersion}.json`, JSON.stringify({ ...table, clientId: 'foreign' })); },
      async ({ bucket, table }) => { await bucket.put(`clients/${clientId}/drafts/${tableVersion}.json`, JSON.stringify({ ...table, contentHash: 'not-a-hash' })); },
      async ({ bucket, table }) => { await bucket.put(`clients/${clientId}/drafts/${tableVersion}.json`, JSON.stringify(rehash({ ...table, builtFrom: { ...table.builtFrom, approvedCopySet: 'b'.repeat(64) } }))); },
      async ({ bucket, source }) => { await bucket.put(manifestKey(clientId, source.manifest.manifestVersion), JSON.stringify({ ...source.manifest, manifestVersion: 'other' })); },
      async ({ bucket, source }) => { await bucket.put(copySetKey(clientId, sourceDigest), JSON.stringify({ clientId: 'foreign', approvedCopySet: sourceDigest, variants: source.copyVariants })); },
      async ({ bucket, source }) => { await bucket.put(`clients/${clientId}/configs/${source.brandConfig.configVersion}.json`, JSON.stringify({ ...source.brandConfig, configVersion: 'other' })); },
    ];

    for (const corrupt of cases) {
      const fixture = await reviewFixture();
      await corrupt(fixture);
      await expect(readCompiledDraftForReview(fixture.bucket, fixture.input))
        .resolves.toEqual({ ok: false, reason: 'invalid' });
    }
  });

  it('refuses a valid substituted table and unknown fields at any depth', async () => {
    for (const alter of [
      (table: Record<string, unknown>) => rehash({ ...table, builtFrom: { ...(table.builtFrom as object), catalogSnapshot: 'substituted' } }),
      (table: Record<string, unknown>) => ({ ...table, unexpected: { data: 'altered' } }),
      (table: Record<string, unknown>) => ({ ...table, builtFrom: { ...(table.builtFrom as object), unexpected: 'altered' } }),
    ]) {
      const { bucket, table, input } = await reviewFixture();
      await bucket.put(`clients/${clientId}/drafts/${tableVersion}.json`, JSON.stringify(alter(table)));
      await expect(readCompiledDraftForReview(bucket, input)).resolves.toEqual({ ok: false, reason: 'invalid' });
    }
  });

  it('marks malformed JSON as invalid and storage failures as unavailable', async () => {
    const { bucket, input } = await reviewFixture();
    await bucket.put(`clients/${clientId}/drafts/${tableVersion}.json`, '{');
    await expect(readCompiledDraftForReview(bucket, input))
      .resolves.toEqual({ ok: false, reason: 'invalid' });

    const unavailable: DraftReviewBucket = { get: async () => { throw new Error('synthetic R2 outage'); } };
    await expect(readCompiledDraftForReview(unavailable, input))
      .resolves.toEqual({ ok: false, reason: 'unavailable' });

    const archivedJson = await reviewFixture();
    await archivedJson.bucket.put(manifestKey(clientId, archivedJson.source.manifest.manifestVersion), '{');
    await expect(readCompiledDraftForReview(archivedJson.bucket, archivedJson.input))
      .resolves.toEqual({ ok: false, reason: 'invalid' });

    const bodyOutage: DraftReviewBucket = { get: async () => ({ text: async () => { throw new Error('synthetic read outage'); } }) };
    await expect(readCompiledDraftForReview(bodyOutage, input))
      .resolves.toEqual({ ok: false, reason: 'unavailable' });
  });
});

describe('published-table review reader', () => {
  it('reads only the exact immutable published key', async () => {
    const { bucket, table } = await reviewFixture();
    await bucket.put(`clients/${clientId}/tables/${tableVersion}.json`, JSON.stringify(table));

    const result = await readPublishedTableForReview(bucket, { clientId, tableVersion });
    expect(result).toMatchObject({ ok: true, table, inputs: { copySet: { approvedCopySet: sourceDigest } } });
    const noArchive = { get: async (key: string) => key.includes('/copy-sets/') ? null : bucket.get(key) };
    await expect(readPublishedTableForReview(noArchive, { clientId, tableVersion })).resolves.toEqual({ ok: true, table, inputs: null });
  });

  it('keeps invalid requests, missing artifacts, incompatible history, and outages distinct', async () => {
    const get = vi.fn();
    const noRead = { get } as unknown as DraftReviewBucket;
    await expect(readPublishedTableForReview(noRead, { clientId: '', tableVersion }))
      .resolves.toEqual({ ok: false, reason: 'invalid_request' });
    expect(get).not.toHaveBeenCalled();

    const { bucket, table } = await reviewFixture();
    await expect(readPublishedTableForReview(bucket, { clientId, tableVersion }))
      .resolves.toEqual({ ok: false, reason: 'missing' });
    await bucket.put(`clients/${clientId}/tables/${tableVersion}.json`, JSON.stringify({ ...table, contentHash: 'old-format-hash' }));
    await expect(readPublishedTableForReview(bucket, { clientId, tableVersion }))
      .resolves.toEqual({ ok: false, reason: 'invalid' });
    await expect(readPublishedTableForReview({ get: async () => { throw new Error('synthetic R2 outage'); } }, { clientId, tableVersion }))
      .resolves.toEqual({ ok: false, reason: 'unavailable' });
  });
});
