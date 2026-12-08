import { LayoutTableSchema } from '../contracts/layout-table-and-pointer.js';
import type {
  ControlResult,
  OperatorControlContext,
  PublicationControlCommand,
} from '../contracts/operator-control.js';
import { reviewQualifiesRender, samePublicationSource, type PublicationReview } from '../contracts/publication.js';
import type { RenderedZoneTest } from '../pointer/operations.js';
import { verifyExactRenderedDraftEvidence, type ExactRenderedEvidenceExpectation, type RenderedEvidenceBucket } from '../rendered-evidence.js';
import { PublicationActorRefusedError, type PublicationPointerObject } from './operation.js';
import {
  publishedTableKey,
  readBoundedObject,
  readExactPublishedTable,
  sha256Bytes,
  type PublishedBucket,
  type PublishedCache,
} from './published-table.js';

export interface ProtectedPublicationDependencies {
  bucket: PublishedBucket & RenderedEvidenceBucket;
  cache: PublishedCache;
  pointer(clientId: string): PublicationPointerObject;
  readReview(context: OperatorControlContext, reviewId: string): Promise<{
    review: PublicationReview;
    expectation: ExactRenderedEvidenceExpectation;
  }>;
  checkActor(context: OperatorControlContext): Promise<OperatorControlContext>;
  putPublished(key: string, bytes: Uint8Array): Promise<'written' | 'exists' | 'unavailable'>;
  verifyEvidence?: typeof verifyExactRenderedDraftEvidence;
}

async function refusal(
  pointer: PublicationPointerObject,
  reason: Extract<ControlResult, { ok: false }>['reason'],
): Promise<Extract<ControlResult, { ok: false }>> {
  return { ok: false, reason, state: await pointer.readControlState() };
}

async function preflightRefusal(
  pointer: PublicationPointerObject,
  actor: OperatorControlContext,
  command: PublicationControlCommand,
  reason: Extract<ControlResult, { ok: false }>['reason'],
): Promise<ControlResult> {
  try {
    const existing = await pointer.recordPreflightPublicationRefusal(actor, command, reason);
    if (existing !== null) return existing;
  } catch {
    // A journal failure must not turn an unrecorded refusal into a claimed one.
  }
  return refusal(pointer, reason);
}

function exactTable(bytes: Uint8Array, expected: PublicationReview['render']['source']) {
  try {
    const serialized = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const table = LayoutTableSchema.parse(JSON.parse(serialized));
    return table.clientId === expected.clientId && table.tableVersion === expected.tableVersion
      && table.contentHash === expected.contentHash && table.builtFrom.approvedCopySet === expected.sourceDigest
      ? { table, serialized } : null;
  } catch { return null; }
}

/** Protected publication orchestration. The DO remains the only pointer/receipt transaction owner. */
export async function runProtectedPublicationControl(
  dependencies: ProtectedPublicationDependencies,
  context: OperatorControlContext,
  command: PublicationControlCommand,
): Promise<ControlResult> {
  const pointer = dependencies.pointer(context.clientId);
  let review: PublicationReview;
  let table: ReturnType<typeof LayoutTableSchema.parse>;
  let renderedZoneTests: RenderedZoneTest[] = [];
  let sourceBytes: Uint8Array | null = null;

  // This is deliberately before review/source preflight: a durable refusal is
  // only meaningful after the current verified operator has been established.
  let actor: OperatorControlContext;
  try { actor = await dependencies.checkActor(context); }
  catch (error) { return refusal(pointer, error instanceof PublicationActorRefusedError ? 'operator_role_required' : 'publication_unavailable'); }
  if (actor.clientId !== context.clientId || actor.userId !== context.userId || actor.sessionId !== context.sessionId
    || actor.role === 'merchant') return refusal(pointer, 'operator_role_required');

  const completed = await pointer.readPublicationResult(actor, command);
  if (completed !== null) return completed;

  if (command.action === 'publish') {
    let protectedEvidence;
    try { protectedEvidence = await dependencies.readReview(actor, command.reviewId); }
    catch { return refusal(pointer, 'publication_unavailable'); }
    review = protectedEvidence.review;
    if (review.reviewId !== command.reviewId || !samePublicationSource(review.render.source, command.source)
      || !reviewQualifiesRender(review, protectedEvidence.expectation.render)) {
      return preflightRefusal(pointer, actor, command, 'publication_review_invalid');
    }
    const verified = await (dependencies.verifyEvidence ?? verifyExactRenderedDraftEvidence)(dependencies.bucket, protectedEvidence.expectation);
    if (!verified.ok && verified.reason === 'unavailable') return refusal(pointer, 'publication_unavailable');
    if (!verified.ok || !reviewQualifiesRender(review, verified.ok ? verified.artifact.render : protectedEvidence.expectation.render)) {
      return preflightRefusal(pointer, actor, command, 'publication_evidence_invalid');
    }
    const source = await readBoundedObject(dependencies.bucket, command.source.artifactKey);
    if (!source.ok || await sha256Bytes(source.bytes) !== command.source.rawSourceSha256) {
      return source.ok || source.reason !== 'unavailable'
        ? preflightRefusal(pointer, actor, command, 'publication_source_invalid')
        : refusal(pointer, 'publication_unavailable');
    }
    const parsed = exactTable(source.bytes, command.source);
    if (parsed === null) return preflightRefusal(pointer, actor, command, 'publication_source_invalid');
    table = parsed.table;
    sourceBytes = source.bytes;
    renderedZoneTests = verified.artifact.renderedZoneTests;
  } else {
    const target = await pointer.readPublicationReceipt(command.publicationId);
    if (target === null || target.toPointer.clientId !== context.clientId || target.publicationId !== command.publicationId) {
      return preflightRefusal(pointer, actor, command, 'publication_not_applied');
    }
    review = target.review;
    const exact = await readExactPublishedTable(dependencies.bucket, dependencies.cache, review.render.source, { repairCache: true });
    if (!exact.ok) return refusal(pointer, exact.reason === 'unavailable' ? 'publication_unavailable' : 'publication_source_invalid');
    table = exact.table;
    let targetProof: import('./operation.js').PublicationZoneTestEvidence;
    try { targetProof = await pointer.readPublishedZoneTestEvidence(command.publicationId); }
    catch { return refusal(pointer, 'publication_unavailable'); }
    if (!targetProof.ok) return targetProof.reason === 'invalid'
      ? preflightRefusal(pointer, actor, command, 'publication_evidence_invalid')
      : refusal(pointer, 'publication_unavailable');
    renderedZoneTests = targetProof.evidence;
  }

  const admission = { schemaVersion: 1 as const, command, actor, review, table, renderedZoneTests };
  const reserved = await pointer.reservePublication(admission);
  if (!reserved.ok) return reserved;
  if (reserved.state === 'applied') return reserved.result;

  if (command.action === 'publish') {
    const key = publishedTableKey(command.source.clientId, command.source.tableVersion);
    try { await pointer.markPublicationStorageAttempt(actor, command); }
    catch { return refusal(pointer, 'publication_unavailable'); }
    let copied: 'written' | 'exists' | 'unavailable';
    try { copied = await dependencies.putPublished(key, sourceBytes!); }
    catch { copied = 'unavailable'; }
    if (copied === 'unavailable') return refusal(pointer, 'publication_unavailable');
    const authoritative = await readExactPublishedTable(dependencies.bucket, dependencies.cache, command.source, { repairCache: false });
    if (!authoritative.ok) {
      return authoritative.reason === 'unavailable'
        ? refusal(pointer, 'publication_unavailable')
        : pointer.refusePublication(actor, command, 'publication_source_invalid');
    }
    // The DO records this only after the same exact-byte reread used by delivery.
    // A later refusal therefore reports saved-but-not-live without minting a receipt.
    try { await pointer.markPublicationSaved(actor, command); }
    catch { return refusal(pointer, 'publication_unavailable'); }
    try {
      await dependencies.cache.put(key, new TextDecoder('utf-8', { fatal: true }).decode(sourceBytes!));
    } catch {
      return refusal(pointer, 'publication_unavailable');
    }
    // The final serialized pointer write is separately authority-gated. A
    // lost/revoked session after storage leaves recoverable saved bytes, never
    // a late live transition.
  }
  // R2/KV reads and writes above are asynchronous. Rollback also performed
  // asynchronous immutable-table reads, so both final pointer transitions need
  // a fresh authority check. Do not catch completePublication: it may have
  // applied before an acknowledgement was lost, and retry must replay it.
  let current: OperatorControlContext;
  try { current = await dependencies.checkActor(context); }
  catch (error) {
    if (error instanceof PublicationActorRefusedError) return pointer.refusePublication(actor, command, 'operator_role_required');
    // An unreadable authority is not evidence of revocation. Keep the saved
    // request retryable, but never complete its pointer transition here.
    return refusal(pointer, 'publication_unavailable');
  }
  if (current.clientId !== context.clientId || current.userId !== context.userId
    || current.sessionId !== context.sessionId || current.role === 'merchant') {
      return pointer.refusePublication(actor, command, 'operator_role_required');
  }
  return pointer.completePublication(current, command);
}
