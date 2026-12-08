import { describe, expect, it } from 'vitest';

import {
  PublicationReceiptSchema,
  PublicationReviewRequestSchema,
  PublicationReviewSchema,
  PublicationSourceIdentitySchema,
  reviewQualifiesRender,
} from '../src/contracts/publication.js';
import { PointerSchema } from '../src/contracts/layout-table-and-pointer.js';
import {
  ControlCommandSchema,
  OperatorControlContextSchema,
  publicationControlRetryIdentity,
  type PublicationControlCommand,
} from '../src/contracts/operator-control.js';

const source = {
  clientId: 'synthetic-client',
  compileJobId: '10000000-0000-4000-8000-000000000001',
  tableVersion: 'table-1',
  contentHash: 'a'.repeat(64),
  sourceDigest: 'b'.repeat(64),
  artifactKey: 'clients/synthetic-client/drafts/table-1.json',
  rawSourceSha256: 'c'.repeat(64),
};
const render = {
  source,
  renderRequestId: '20000000-0000-4000-8000-000000000001',
  evidenceDigest: 'd'.repeat(64),
};
const review = {
  reviewId: '30000000-0000-4000-8000-000000000001',
  requestId: 'review-request-1',
  render,
  reviewerUserId: 'reviewer-1',
  reviewerSessionId: 'reviewer-session-1',
  reviewedAt: '2026-10-06T12:00:00.000Z',
  attestation: { scope: 'entire-exact-render-bundle' as const, accepted: true as const },
};
const pointer = {
  clientId: source.clientId,
  tableVersion: source.tableVersion,
  generation: 1,
  program: 'off' as const,
  zones: {},
  zoneTests: [],
  updatedAt: '2026-10-06T12:01:00.000Z',
  updatedBy: 'publisher-1',
  snapshotId: 'snapshot-1',
};

describe('publication contracts', () => {
  it('preserves the full logical and exact-byte source tuple', () => {
    expect(PublicationSourceIdentitySchema.parse(source)).toEqual(source);
    expect(PublicationSourceIdentitySchema.safeParse({ ...source, artifactKey: 'clients/other/drafts/table-1.json' }).success).toBe(false);
    expect(PublicationSourceIdentitySchema.safeParse({ ...source, rawSourceSha256: 'C'.repeat(64) }).success).toBe(false);
    expect(PublicationSourceIdentitySchema.safeParse({ ...source, injected: true }).success).toBe(false);
  });

  it('accepts only intended render identity and explicit whole-bundle attestation from the browser', () => {
    const request = { requestId: 'review-request-1', render, attestation: review.attestation };
    expect(PublicationReviewRequestSchema.parse(request)).toEqual(request);
    for (const injected of [
      { reviewerUserId: 'forged' },
      { reviewerSessionId: 'forged' },
      { reviewerRole: 'principal' },
      { reviewedAt: '2026-10-06T12:00:00.000Z' },
      { evidencePrefix: 'clients/other/rendered-validation' },
    ]) expect(PublicationReviewRequestSchema.safeParse({ ...request, ...injected }).success).toBe(false);
    expect(PublicationReviewRequestSchema.safeParse({ ...request, attestation: { ...request.attestation, accepted: false } }).success).toBe(false);
    expect(PublicationReviewSchema.parse(review)).toEqual(review);
  });

  it('never lets a later unreviewed render inherit an earlier render review', () => {
    const later = { ...render, renderRequestId: '20000000-0000-4000-8000-000000000002', evidenceDigest: 'e'.repeat(64) };
    expect(reviewQualifiesRender(review, render)).toBe(true);
    expect(reviewQualifiesRender(review, later)).toBe(false);
  });

  it('adds publish and publication-targeted rollback without accepting browser authority facts', () => {
    const publish: PublicationControlCommand = {
      action: 'publish', requestId: 'publish-1', expectedSnapshotId: 'snapshot-0', reviewId: review.reviewId, source,
    };
    const rollback: PublicationControlCommand = {
      action: 'rollback', requestId: 'rollback-1', expectedSnapshotId: 'snapshot-1',
      publicationId: '40000000-0000-4000-8000-000000000001',
    };
    expect(ControlCommandSchema.parse(publish)).toEqual(publish);
    expect(ControlCommandSchema.parse(rollback)).toEqual(rollback);
    expect(ControlCommandSchema.safeParse({ ...publish, reviewerUserId: 'forged' }).success).toBe(false);
    expect(ControlCommandSchema.safeParse({ ...rollback, tableVersion: 'table-0' }).success).toBe(false);
  });

  it('excludes the current session from retry identity while retaining user and the full payload', () => {
    const command = ControlCommandSchema.parse({
      action: 'publish', requestId: 'publish-1', expectedSnapshotId: 'snapshot-0', reviewId: review.reviewId, source,
    }) as PublicationControlCommand;
    const first = OperatorControlContextSchema.parse({ clientId: source.clientId, userId: 'publisher-1', sessionId: 'session-1', role: 'operator' });
    const renewed = OperatorControlContextSchema.parse({ ...first, sessionId: 'session-2' });
    const otherUser = OperatorControlContextSchema.parse({ ...renewed, userId: 'publisher-2' });
    expect(publicationControlRetryIdentity(first, command)).toEqual(publicationControlRetryIdentity(renewed, command));
    expect(publicationControlRetryIdentity(otherUser, command)).not.toEqual(publicationControlRetryIdentity(first, command));
    expect(publicationControlRetryIdentity(first, command).payload).toEqual(command);
  });

  it('keeps old pointers readable and binds every new applied pointer to publication and raw bytes', () => {
    expect(PointerSchema.parse(pointer)).not.toHaveProperty('publication');
    const publication = { publicationId: '40000000-0000-4000-8000-000000000001', rawSourceSha256: source.rawSourceSha256 };
    expect(PointerSchema.parse({ ...pointer, publication }).publication).toEqual(publication);
    expect(PointerSchema.safeParse({ ...pointer, publication: { ...publication, rawSourceSha256: 'wrong' } }).success).toBe(false);
  });

  it('records exact review, publisher session, pointer transition, and applied request result', () => {
    const publicationId = '40000000-0000-4000-8000-000000000001';
    const receipt = {
      action: 'publish' as const,
      publicationId,
      requestId: 'publish-1',
      review,
      publisherUserId: 'publisher-1',
      publisherSessionId: 'publisher-session-1',
      fromPointer: null,
      toPointer: { ...pointer, publication: { publicationId, rawSourceSha256: source.rawSourceSha256 } },
      requestResult: { outcome: 'applied' as const },
      appliedAt: '2026-10-06T12:01:00.000Z',
      targetPublicationId: null,
    };
    expect(PublicationReceiptSchema.parse(receipt)).toMatchObject(receipt);
    expect(PublicationReceiptSchema.safeParse({ ...receipt, publisherSessionId: undefined }).success).toBe(false);
    expect(PublicationReceiptSchema.safeParse({ ...receipt, requestResult: { outcome: 'assumed' } }).success).toBe(false);
  });
});
