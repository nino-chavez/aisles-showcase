import { describe, expect, it } from 'vitest';

import { parsePublicationActor, parsePublicationReviewEvidence, publicationActorError, publicationActorFromRows } from '../../src/publication/sql-store.js';
import { PublicationActorRefusedError } from '../../src/publication/operation.js';

const source = {
  clientId: 'synthetic-client', compileJobId: '10000000-0000-4000-8000-000000000001', tableVersion: 'table-1',
  contentHash: 'a'.repeat(64), sourceDigest: 'b'.repeat(64), artifactKey: 'clients/synthetic-client/drafts/table-1.json', rawSourceSha256: 'c'.repeat(64),
};
const review = {
  reviewId: '30000000-0000-4000-8000-000000000001', requestId: 'review-1',
  render: { source, renderRequestId: '20000000-0000-4000-8000-000000000001', evidenceDigest: 'd'.repeat(64) },
  reviewerUserId: 'reviewer', reviewerSessionId: 'session', reviewedAt: '2026-10-06T00:00:00.000Z',
  attestation: { scope: 'entire-exact-render-bundle', accepted: true },
};
const job = {
  job_id: review.render.renderRequestId, compile_job_id: source.compileJobId, client_id: source.clientId, request_id: 'render-1',
  table_version: source.tableVersion, source_digest: source.sourceDigest, content_hash: source.contentHash,
  artifact_key: source.artifactKey, raw_source_sha256: source.rawSourceSha256, status: 'passed', requested_at: '2026-10-06T00:00:00.000Z',
  result: { serviceOutcome: 'succeeded', validationStatus: 'passed', resultDigest: review.render.evidenceDigest,
    resultReference: `clients/${source.clientId}/rendered-validation/${review.render.renderRequestId}/evidence.json`,
    rendererVersion: 'renderer-1', capabilityReference: 'capability-1', completedAt: '2026-10-06T00:01:00.000Z', evidenceClass: 'service-attested' },
};

describe('publication SQL boundary parsing', () => {
  it('accepts only one exact review and render identity', () => {
    expect(parsePublicationReviewEvidence({ review, job }, { clientId: source.clientId, reviewId: review.reviewId }))
      .toMatchObject({ review, expectation: { render: review.render } });
    expect(parsePublicationReviewEvidence({ review: { ...review, reviewId: crypto.randomUUID() }, job }, { clientId: source.clientId, reviewId: review.reviewId })).toBeNull();
    expect(parsePublicationReviewEvidence({ review, job: { ...job, client_id: 'other-store' } }, { clientId: source.clientId, reviewId: review.reviewId })).toBeNull();
    expect(parsePublicationReviewEvidence({ review, job: { ...job, raw_source_sha256: undefined } }, { clientId: source.clientId, reviewId: review.reviewId })).toBeNull();
  });

  it('binds the actual current user, session, store, and O/P role', () => {
    const expected = { clientId: source.clientId, userId: 'publisher', sessionId: 'current-session', role: 'operator' as const };
    expect(parsePublicationActor(expected, expected)).toEqual(expected);
    expect(parsePublicationActor({ ...expected, sessionId: 'expired' }, expected)).toBeNull();
    expect(parsePublicationActor({ ...expected, role: 'merchant' }, expected)).toBeNull();
    expect(parsePublicationActor({ ...expected, clientId: 'other-store' }, expected)).toBeNull();
  });

  it('keeps malformed authority responses distinct from valid identity refusals', () => {
    const context = { clientId: source.clientId, userId: 'publisher', sessionId: 'current-session', role: 'operator' as const };
    expect(publicationActorFromRows([{ actor: context }], context)).toEqual(context);
    for (const rows of [[], [{ actor: null }], [{ actor: {} }], [{ actor: 'broken JSON' }], [{ actor: 'x'.repeat(8193) }]]) {
      let error: unknown;
      try { publicationActorFromRows(rows, context); } catch (caught) { error = caught; }
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(PublicationActorRefusedError);
    }
    expect(() => publicationActorFromRows([{ actor: { ...context, role: 'merchant' } }], context)).toThrow(PublicationActorRefusedError);
    expect(() => publicationActorFromRows([{ actor: { ...context, sessionId: 'revoked' } }], context)).toThrow(PublicationActorRefusedError);
  });

  it('recognizes the SQL actor refusal without treating connection or service failures as revocation', () => {
    const revoked = Object.assign(new Error('publication actor required'), { code: '42501' });
    expect(publicationActorError(revoked)).toBeInstanceOf(PublicationActorRefusedError);
    for (const error of [new Error('database unavailable'), Object.assign(new Error('publisher service identity is required'), { code: '42501' }), Object.assign(new Error('publication actor required'), { code: '08006' })]) {
      expect(publicationActorError(error)).toBe(error);
    }
  });
});
