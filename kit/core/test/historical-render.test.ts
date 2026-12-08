import { describe, expect, it, vi } from 'vitest';

import { readHistoricalRender } from '../src/edge/protected-readers.js';

const clientId = 'kibble-and-co';
const publicationId = '10000000-0000-4000-8000-000000000001';
const renderRequestId = '20000000-0000-4000-8000-000000000001';
const source = {
  clientId,
  compileJobId: '30000000-0000-4000-8000-000000000001',
  tableVersion: 'kibble-draft-6',
  contentHash: 'a'.repeat(64),
  sourceDigest: 'b'.repeat(64),
  artifactKey: `clients/${clientId}/drafts/kibble-draft-6.json`,
  rawSourceSha256: 'c'.repeat(64),
};
const pointer = {
  clientId,
  tableVersion: source.tableVersion,
  generation: 118,
  program: 'off' as const,
  programRun: null,
  publication: { publicationId, rawSourceSha256: source.rawSourceSha256 },
  zones: {},
  zoneTests: [],
  updatedAt: '2026-10-07T01:00:00.000Z',
  updatedBy: 'operator-1',
  snapshotId: 'snapshot-118',
};
const receipt = {
  action: 'publish' as const,
  publicationId,
  requestId: 'publish-1',
  review: {
    reviewId: '40000000-0000-4000-8000-000000000001',
    requestId: 'review-1',
    render: { source, renderRequestId, evidenceDigest: 'd'.repeat(64) },
    reviewerUserId: 'operator-1',
    reviewerSessionId: 'session-1',
    reviewedAt: '2026-10-07T00:00:00.000Z',
    attestation: { scope: 'entire-exact-render-bundle' as const, accepted: true as const },
  },
  publisherUserId: 'operator-1',
  publisherSessionId: 'session-1',
  fromPointer: null,
  toPointer: pointer,
  requestResult: { outcome: 'applied' as const },
  appliedAt: '2026-10-07T01:00:00.000Z',
  targetPublicationId: null,
};
const context = { clientId, userId: 'operator-1', sessionId: 'session-1', role: 'operator' as const };
const savedPointer = {
  snapshotId: pointer.snapshotId,
  tableVersion: source.tableVersion,
  generation: pointer.generation,
  tableContentHash: source.contentHash,
  publication: pointer.publication,
};

describe('protected historical render reader', () => {
  it('returns the exact immutable render identity for a saved publication pointer', async () => {
    const result = await readHistoricalRender({
      PUBLICATION_HYPERDRIVE: { connectionString: 'postgres://protected' },
      POINTER: { getByName: () => ({ readPublicationReceipt: async () => receipt }) },
    } as never, context, { pointer: savedPointer }, { checkActor: async () => context });

    expect(result).toEqual({
      ok: true,
      eligibility: 'eligible',
      publicationId,
      render: receipt.review.render,
    });
  });

  it.each([
    ['a receipt from a later pointer generation', { toPointer: { ...pointer, generation: pointer.generation + 1, snapshotId: 'snapshot-119' } }],
    ['a later snapshot at the same generation', { toPointer: { ...pointer, snapshotId: 'later-snapshot' } }],
    ['a different source hash', { review: { ...receipt.review, render: { ...receipt.review.render, source: { ...source, contentHash: 'e'.repeat(64) } } } }],
    ['a different immutable draft store', { review: { ...receipt.review, render: { ...receipt.review.render, source: { ...source, artifactKey: `clients/${clientId}/drafts/other.json` } } } }],
    ['a mismatched raw publication identity', { toPointer: { ...pointer, publication: { ...pointer.publication, rawSourceSha256: 'f'.repeat(64) } } }],
  ])('refuses %s rather than replacing the saved render', async (_label, change) => {
    const result = await readHistoricalRender({
      PUBLICATION_HYPERDRIVE: { connectionString: 'postgres://protected' },
      POINTER: { getByName: () => ({ readPublicationReceipt: async () => ({ ...receipt, ...change }) }) },
    } as never, context, { pointer: savedPointer }, { checkActor: async () => context });

    expect(result).toEqual({ ok: false, eligibility: 'refused', reason: 'identity_mismatch' });
  });

  it('keeps the saved render available after ordinary pointer controls advance its generation', async () => {
    const result = await readHistoricalRender({
      PUBLICATION_HYPERDRIVE: { connectionString: 'postgres://protected' },
      POINTER: { getByName: () => ({ readPublicationReceipt: async () => receipt }) },
    } as never, context, {
      pointer: { ...savedPointer, generation: pointer.generation + 4, snapshotId: 'snapshot-after-program-and-zone-controls' },
    }, { checkActor: async () => context });

    expect(result).toMatchObject({ ok: true, publicationId, render: { renderRequestId } });
  });

  it('keeps missing receipt identity unavailable', async () => {
    const result = await readHistoricalRender({
      PUBLICATION_HYPERDRIVE: { connectionString: 'postgres://protected' },
      POINTER: { getByName: () => ({ readPublicationReceipt: async () => null }) },
    } as never, context, { pointer: savedPointer }, { checkActor: async () => context });

    expect(result).toEqual({ ok: false, eligibility: 'refused', reason: 'receipt_missing' });
  });

  it('leaves old exposures without publication identity unavailable', async () => {
    const result = await readHistoricalRender({
      PUBLICATION_HYPERDRIVE: { connectionString: 'postgres://protected' },
      POINTER: { getByName: () => ({ readPublicationReceipt: async () => receipt }) },
    } as never, context, { pointer: { ...savedPointer, publication: undefined } }, { checkActor: async () => context });

    expect(result).toEqual({ ok: false, eligibility: 'refused', reason: 'invalid_request' });
  });

  it('reads only the saved publication ID, never a later same-source receipt', async () => {
    const readPublicationReceipt = vi.fn(async (id: string) => id === publicationId ? receipt : null);
    const result = await readHistoricalRender({
      PUBLICATION_HYPERDRIVE: { connectionString: 'postgres://protected' },
      POINTER: { getByName: () => ({ readPublicationReceipt }) },
    } as never, context, { pointer: savedPointer }, { checkActor: async () => context });

    expect(result).toMatchObject({ ok: true, publicationId, render: { renderRequestId } });
    expect(readPublicationReceipt).toHaveBeenCalledExactlyOnceWith(publicationId);
  });

  it('hides a resolved render if authority is revoked after the immutable read', async () => {
    let checks = 0;
    const result = await readHistoricalRender({
      PUBLICATION_HYPERDRIVE: { connectionString: 'postgres://protected' },
      POINTER: { getByName: () => ({ readPublicationReceipt: async () => receipt }) },
    } as never, context, { pointer: savedPointer }, {
      checkActor: async () => {
        checks += 1;
        if (checks === 2) throw new Error('session revoked');
        return context;
      },
    });

    expect(result).toEqual({ ok: false, eligibility: 'refused', reason: 'read_unavailable' });
  });
});
