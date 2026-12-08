import { describe, expect, it, vi } from 'vitest';

import type { Pointer } from '../../src/contracts/layout-table-and-pointer.js';
import type { ControlResult, OperatorControlContext, PublicationControlCommand } from '../../src/contracts/operator-control.js';
import { runProtectedPublicationControl, type ProtectedPublicationDependencies } from '../../src/publication/control.js';
import type { PublicationAdmission, PublicationPointerObject } from '../../src/publication/operation.js';
import { publicationActorError } from '../../src/publication/sql-store.js';
import { publishedTableKey, sha256Bytes, type PublishedObject } from '../../src/publication/published-table.js';

const encoder = new TextEncoder();
const object = (bytes: Uint8Array): PublishedObject => ({
  size: bytes.length,
  body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }),
});

async function fixture() {
  const clientId = 'synthetic-client';
  const actor: OperatorControlContext = { clientId, userId: 'publisher', sessionId: 'current-session', role: 'operator' };
  const table = {
    clientId, tableVersion: 'table-1', contentHash: 'a'.repeat(64),
    builtFrom: { manifestVersion: '1', configVersion: '1', catalogSnapshot: 'catalog', provider: { id: 'provider', version: '1' }, approvedCopySet: 'b'.repeat(64) },
    review: null, rows: {}, productOrder: {}, zoneTests: [],
    validation: { structural: { passedAt: '2026-10-06T00:00:00Z', reportRef: 'structural' }, rendered: null },
  };
  const sourceBytes = encoder.encode(JSON.stringify(table, null, 2));
  const source = {
    clientId, compileJobId: '10000000-0000-4000-8000-000000000001', tableVersion: table.tableVersion,
    contentHash: table.contentHash, sourceDigest: table.builtFrom.approvedCopySet,
    artifactKey: `clients/${clientId}/drafts/${table.tableVersion}.json`, rawSourceSha256: await sha256Bytes(sourceBytes),
  };
  const render = { source, renderRequestId: '20000000-0000-4000-8000-000000000001', evidenceDigest: 'd'.repeat(64) };
  const review = {
    reviewId: '30000000-0000-4000-8000-000000000001', requestId: 'review-1', render,
    reviewerUserId: 'reviewer', reviewerSessionId: 'review-session', reviewedAt: '2026-10-06T00:00:00.000Z',
    attestation: { scope: 'entire-exact-render-bundle' as const, accepted: true as const },
  };
  const expectation = { render, serviceOutcome: 'succeeded' as const, validationStatus: 'passed' as const,
    resultReference: `clients/${clientId}/rendered-validation/${render.renderRequestId}/evidence.json` };
  const command: PublicationControlCommand = { action: 'publish', requestId: 'publish-1', expectedSnapshotId: null, reviewId: review.reviewId, source };
  const published = new Map<string, Uint8Array>([[source.artifactKey, sourceBytes]]);
  const cache = new Map<string, string>();
  let admission: PublicationAdmission | null = null;
  const pointer: Pointer = { clientId, tableVersion: table.tableVersion, generation: 1, program: 'off', programRun: null,
    publication: { publicationId: '40000000-0000-4000-8000-000000000001', rawSourceSha256: source.rawSourceSha256 },
    zones: {}, zoneTests: [], updatedAt: '2026-10-06T00:01:00Z', updatedBy: actor.userId, snapshotId: 'snapshot-1' };
  const applied: ControlResult = { ok: true, state: { pointer, program: { state: 'clear' }, zones: {} } };
  const pointerObject: PublicationPointerObject = {
    readPublicationResult: async () => null,
    readControlState: async () => ({ pointer: null, program: { state: 'clear' }, zones: {} }),
    readPublicationReceipt: async () => null,
    readPublishedZoneTestEvidence: async () => ({ ok: false, reason: 'missing' }),
    readPublicationRecovery: async (_actor, value) => ({
      outcome: 'unknown' as const, requestId: value.requestId, command: value,
      savedTableVersion: null, priorLive: { tableVersion: null, publicationId: null },
    }),
    recordPreflightPublicationRefusal: async (_actor, _command, reason) => ({ ok: false, reason, state: { pointer: null, program: { state: 'clear' }, zones: {} } }),
    reservePublication: async value => { admission = value; return { ok: true, state: 'reserved', publicationId: pointer.publication!.publicationId }; },
    markPublicationStorageAttempt: async () => undefined,
    markPublicationSaved: async (_actor, value) => ({
      outcome: 'saved_but_not_live' as const, requestId: value.requestId, command: value,
      savedTableVersion: value.action === 'publish' ? value.source.tableVersion : null,
      priorLive: { tableVersion: null, publicationId: null }, retryable: true,
    }),
    completePublication: async () => applied,
    refusePublication: async (_actor, _command, reason) => ({ ok: false, reason, state: { pointer: null, program: { state: 'clear' }, zones: {} } }),
  };
  const putPublished = vi.fn(async (key: string, bytes: Uint8Array) => { published.set(key, new Uint8Array(bytes)); return 'written' as const; });
  const checkActor = vi.fn(async (current: OperatorControlContext) => current);
  const deps: ProtectedPublicationDependencies = {
    bucket: { get: async key => published.has(key) ? object(published.get(key)!) : null },
    cache: { get: async key => cache.get(key) ?? null, put: async (key, value) => { cache.set(key, value); } },
    pointer: () => pointerObject,
    readReview: async () => ({ review, expectation }),
    checkActor,
    putPublished,
    verifyEvidence: async () => ({ ok: true, artifact: { render, checkedAt: '2026-10-06T00:00:00Z', limitations: [], coverage: [], renderedZoneTests: [] } }),
  };
  return { actor, table, sourceBytes, source, review, command, deps, published, cache, putPublished, checkActor, get admission() { return admission; } };
}

describe('protected publication orchestration', () => {
  it('publishes the exact reviewed bytes and uses the fresh SQL actor at admission', async () => {
    const f = await fixture();
    await expect(runProtectedPublicationControl(f.deps, f.actor, f.command)).resolves.toMatchObject({ ok: true });
    expect(f.checkActor).toHaveBeenCalledTimes(2);
    expect(f.putPublished).toHaveBeenCalledOnce();
    expect(f.published.get(publishedTableKey(f.actor.clientId, f.table.tableVersion))).toEqual(f.sourceBytes);
    expect(f.cache.get(publishedTableKey(f.actor.clientId, f.table.tableVersion))).toBe(new TextDecoder().decode(f.sourceBytes));
    expect(f.admission).toMatchObject({ actor: f.actor, review: f.review, command: f.command });
  });

  it('refuses a revoked or expired actor before request admission or object writes', async () => {
    const f = await fixture();
    const originalPointer = f.deps.pointer(f.actor.clientId);
    const reserve = vi.fn(originalPointer.reservePublication);
    const recordPreflightPublicationRefusal = vi.fn(originalPointer.recordPreflightPublicationRefusal);
    f.deps.pointer = () => ({ ...originalPointer, reservePublication: reserve, recordPreflightPublicationRefusal });
    f.deps.checkActor = async () => { throw publicationActorError(Object.assign(new Error('publication actor required'), { code: '42501' })); };
    await expect(runProtectedPublicationControl(f.deps, f.actor, f.command)).resolves.toMatchObject({ ok: false, reason: 'operator_role_required' });
    expect(reserve).not.toHaveBeenCalled();
    expect(recordPreflightPublicationRefusal).not.toHaveBeenCalled();
    expect(f.putPublished).not.toHaveBeenCalled();
  });

  it('does not transfer a review to a different render or whitespace-replaced source', async () => {
    const f = await fixture();
    const changed: PublicationControlCommand = { ...f.command, source: { ...f.source, rawSourceSha256: 'e'.repeat(64) } };
    await expect(runProtectedPublicationControl(f.deps, f.actor, changed)).resolves.toMatchObject({ ok: false, reason: 'publication_review_invalid' });
    expect(f.checkActor).toHaveBeenCalledOnce();
    expect(f.putPublished).not.toHaveBeenCalled();
  });

  it('recovers an applied publication after its pointer acknowledgement is lost', async () => {
    const f = await fixture();
    const original = f.deps.pointer(f.actor.clientId);
    const applied = await original.completePublication(f.actor, f.command);
    if (!applied.ok) throw new Error('fixture result is not applied');
    let committed = false;
    const complete = vi.fn(async () => {
      committed = true;
      throw new Error('acknowledgement lost after commit');
    });
    f.deps.pointer = () => ({
      ...original,
      reservePublication: async admission => committed
        ? { ok: true as const, state: 'applied' as const, publicationId: applied.state.pointer!.publication!.publicationId, receipt: null!, result: applied }
        : original.reservePublication(admission),
      completePublication: complete,
    });

    await expect(runProtectedPublicationControl(f.deps, f.actor, f.command)).rejects.toThrow('acknowledgement lost');
    await expect(runProtectedPublicationControl(f.deps, { ...f.actor, sessionId: 'renewed-session' }, f.command))
      .resolves.toEqual(applied);
    expect(complete).toHaveBeenCalledOnce();
    expect(f.putPublished).toHaveBeenCalledOnce();
    expect(f.checkActor).toHaveBeenCalledTimes(3);
  });

  it('accepts a reconciled R2 acknowledgement only after the exact-byte reread', async () => {
    const f = await fixture();
    f.deps.putPublished = vi.fn(async (key, bytes) => {
      f.published.set(key, new Uint8Array(bytes));
      return 'exists' as const;
    });
    await expect(runProtectedPublicationControl(f.deps, f.actor, f.command)).resolves.toMatchObject({ ok: true });
    expect(f.deps.putPublished).toHaveBeenCalledOnce();
  });

  it('does not apply a receipt when KV fails after the immutable R2 copy', async () => {
    const f = await fixture();
    const original = f.deps.pointer(f.actor.clientId);
    const complete = vi.fn(original.completePublication);
    const markPublicationSaved = vi.fn(original.markPublicationSaved);
    const refusePublication = vi.fn(original.refusePublication);
    f.deps.pointer = () => ({ ...original, completePublication: complete, markPublicationSaved, refusePublication });
    f.deps.cache.put = async () => { throw new Error('acknowledgement unavailable'); };

    await expect(runProtectedPublicationControl(f.deps, f.actor, f.command))
      .resolves.toMatchObject({ ok: false, reason: 'publication_unavailable' });
    expect(f.published.get(publishedTableKey(f.actor.clientId, f.table.tableVersion))).toEqual(f.sourceBytes);
    expect(markPublicationSaved).toHaveBeenCalledWith(f.actor, f.command);
    expect(refusePublication).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it('does not record saved storage when the R2 acknowledgement is ambiguous', async () => {
    const f = await fixture();
    const original = f.deps.pointer(f.actor.clientId);
    const markPublicationSaved = vi.fn(original.markPublicationSaved);
    f.deps.pointer = () => ({ ...original, markPublicationSaved });
    f.deps.putPublished = async () => 'unavailable';

    await expect(runProtectedPublicationControl(f.deps, f.actor, f.command))
      .resolves.toMatchObject({ ok: false, reason: 'publication_unavailable' });
    expect(markPublicationSaved).not.toHaveBeenCalled();
  });

  it('does not apply saved bytes after the final authority check fails', async () => {
    const f = await fixture();
    const original = f.deps.pointer(f.actor.clientId);
    const markPublicationSaved = vi.fn(original.markPublicationSaved);
    const refusePublication = vi.fn(original.refusePublication);
    f.deps.pointer = () => ({ ...original, markPublicationSaved, refusePublication });
    f.deps.checkActor = vi.fn()
      .mockResolvedValueOnce(f.actor)
      .mockRejectedValueOnce(publicationActorError(Object.assign(new Error('publication actor required'), { code: '42501' })));

    await expect(runProtectedPublicationControl(f.deps, f.actor, f.command))
      .resolves.toMatchObject({ ok: false, reason: 'operator_role_required' });
    expect(markPublicationSaved).toHaveBeenCalledOnce();
    expect(refusePublication).toHaveBeenCalledWith(f.actor, f.command, 'operator_role_required');
  });

  it('keeps the same publish request retryable after a temporary evidence read failure', async () => {
    const f = await fixture();
    const original = f.deps.pointer(f.actor.clientId);
    const recordPreflightPublicationRefusal = vi.fn(original.recordPreflightPublicationRefusal);
    f.deps.pointer = () => ({ ...original, recordPreflightPublicationRefusal });
    const verify = f.deps.verifyEvidence!;
    f.deps.verifyEvidence = vi.fn().mockResolvedValueOnce({ ok: false, reason: 'unavailable' }).mockImplementation(verify);

    await expect(runProtectedPublicationControl(f.deps, f.actor, f.command))
      .resolves.toMatchObject({ ok: false, reason: 'publication_unavailable' });
    expect(recordPreflightPublicationRefusal).not.toHaveBeenCalled();
    expect(f.putPublished).not.toHaveBeenCalled();
    await expect(runProtectedPublicationControl(f.deps, f.actor, f.command)).resolves.toMatchObject({ ok: true });
    expect(f.putPublished).toHaveBeenCalledOnce();
  });

  it('keeps saved bytes retryable when the final authority read is temporarily unavailable', async () => {
    const f = await fixture();
    const original = f.deps.pointer(f.actor.clientId);
    const refusePublication = vi.fn(original.refusePublication);
    const completePublication = vi.fn(original.completePublication);
    f.deps.pointer = () => ({ ...original, refusePublication, completePublication });
    f.deps.checkActor = vi.fn().mockResolvedValueOnce(f.actor)
      .mockRejectedValueOnce(new Error('temporary database outage')).mockResolvedValue(f.actor);

    await expect(runProtectedPublicationControl(f.deps, f.actor, f.command))
      .resolves.toMatchObject({ ok: false, reason: 'publication_unavailable' });
    expect(f.published.get(publishedTableKey(f.actor.clientId, f.table.tableVersion))).toEqual(f.sourceBytes);
    expect(refusePublication).not.toHaveBeenCalled();
    expect(completePublication).not.toHaveBeenCalled();
    await expect(runProtectedPublicationControl(f.deps, f.actor, f.command)).resolves.toMatchObject({ ok: true });
    expect(completePublication).toHaveBeenCalledOnce();
  });

  it('reports an initial authority read outage without admitting or permanently refusing the request', async () => {
    const f = await fixture();
    const original = f.deps.pointer(f.actor.clientId);
    const reservePublication = vi.fn(original.reservePublication);
    const recordPreflightPublicationRefusal = vi.fn(original.recordPreflightPublicationRefusal);
    f.deps.pointer = () => ({ ...original, reservePublication, recordPreflightPublicationRefusal });
    f.deps.checkActor = async () => { throw new Error('temporary database outage'); };
    await expect(runProtectedPublicationControl(f.deps, f.actor, f.command))
      .resolves.toMatchObject({ ok: false, reason: 'publication_unavailable' });
    expect(reservePublication).not.toHaveBeenCalled();
    expect(recordPreflightPublicationRefusal).not.toHaveBeenCalled();
    expect(f.putPublished).not.toHaveBeenCalled();
  });
});
