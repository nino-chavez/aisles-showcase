import { describe, expect, it } from 'vitest';
import { exactRenderedEvidenceExpectation, parseRenderedValidationJob, renderedEvidenceExpectation, RenderedValidationReadSchema } from '../src/rendered-validation-job.js';

const identity = { clientId: 'shop_%', jobId: '31000000-0000-4000-8000-000000000001' };
function fixture() {
  return {
    job_id: identity.jobId, compile_job_id: '31000000-0000-4000-8000-000000000002', client_id: identity.clientId,
    request_id: 'render-1', table_version: '31000000-0000-4000-8000-000000000003', source_digest: 'a'.repeat(64),
    content_hash: 'b'.repeat(64), artifact_key: `clients/${identity.clientId}/drafts/31000000-0000-4000-8000-000000000003.json`,
    status: 'passed', requested_at: '2026-10-05T18:00:00.123456+00:00',
    result: { serviceOutcome: 'succeeded', validationStatus: 'passed', resultDigest: 'c'.repeat(64),
      resultReference: `clients/${identity.clientId}/rendered-validation/${identity.jobId}/evidence.json`,
      rendererVersion: 'renderer-1', capabilityReference: 'supported-layouts-1', completedAt: '2026-10-05T18:01:00.123456+00:00', evidenceClass: 'service-attested' },
  };
}

describe('protected rendered-validation job contract', () => {
  it('preserves an exact PostgreSQL-shaped passed record with literal percent and underscore', () => {
    const raw = fixture(); const parsed = parseRenderedValidationJob(raw, identity);
    expect(parsed).toEqual(raw);
    expect(renderedEvidenceExpectation(parsed!)).toEqual({ jobId: identity.jobId, compileJobId: raw.compile_job_id,
      clientId: raw.client_id, tableVersion: raw.table_version, sourceDigest: raw.source_digest, contentHash: raw.content_hash,
      artifactKey: raw.artifact_key, serviceOutcome: raw.result.serviceOutcome, validationStatus: raw.result.validationStatus,
      resultDigest: raw.result.resultDigest, resultReference: raw.result.resultReference });
  });
  it('qualifies schema-v2 evidence only when protected completion supplies the exact source-byte digest', () => {
    const raw = { ...fixture(), raw_source_sha256: 'd'.repeat(64) };
    const parsed = parseRenderedValidationJob(raw, identity)!;
    expect(exactRenderedEvidenceExpectation(parsed)).toEqual({
      render: {
        source: {
          clientId: raw.client_id, compileJobId: raw.compile_job_id, tableVersion: raw.table_version,
          contentHash: raw.content_hash, sourceDigest: raw.source_digest, artifactKey: raw.artifact_key,
          rawSourceSha256: raw.raw_source_sha256,
        },
        renderRequestId: raw.job_id,
        evidenceDigest: raw.result.resultDigest,
      },
      serviceOutcome: 'succeeded', validationStatus: 'passed', resultReference: raw.result.resultReference,
    });
    expect(exactRenderedEvidenceExpectation(parseRenderedValidationJob(fixture(), identity)!)).toBeNull();
    expect(parseRenderedValidationJob({ ...raw, raw_source_sha256: 'wrong' }, identity)).toBeNull();
  });
  it.each(['pending', 'held'])('accepts %s with no terminal result and produces no expectation', status => {
    const parsed = parseRenderedValidationJob({ ...fixture(), status, result: null }, identity);
    expect(parsed?.status).toBe(status); expect(renderedEvidenceExpectation(parsed!)).toBeNull();
    expect(parseRenderedValidationJob({ ...fixture(), status }, identity)).toBeNull();
  });
  it.each([['failed', 'failed', 'unavailable'], ['failed', 'succeeded', 'failed'], ['unknown', 'unknown', 'unavailable']])('accepts terminal %s/%s/%s as non-ready', (status, serviceOutcome, validationStatus) => {
    const raw = fixture(); const parsed = parseRenderedValidationJob({ ...raw, status, result: { ...raw.result, serviceOutcome, validationStatus } }, identity);
    expect(parsed?.status).toBe(status); expect(renderedEvidenceExpectation(parsed!)).toBeNull();
  });
  it.each([
    ['job_id', '31000000-0000-4000-8000-000000000099'], ['compile_job_id', 'bad'], ['client_id', 'other'],
    ['table_version', '../escape'], ['source_digest', 'wrong'], ['content_hash', 'B'.repeat(64)],
    ['artifact_key', 'clients/other/drafts/table.json'], ['status', 'unavailable'], ['requested_at', '2026-02-30T12:00:00Z'],
    ['request_id', ' padded '], ['result', null], ['extraIdentity', 'unexpected'],
  ])('rejects malformed or mismatched %s', (key, value) => {
    expect(parseRenderedValidationJob({ ...fixture(), [key]: value }, identity)).toBeNull();
  });
  it.each([
    ['serviceOutcome', 'unknown'], ['validationStatus', 'unavailable'], ['resultDigest', 'not-a-digest'],
    ['resultReference', 'clients/shop_ax/rendered-validation/job/evidence.json'], ['rendererVersion', ' padded'],
    ['capabilityReference', ''], ['completedAt', '2026-10-05T17:00:00Z'], ['evidenceClass', 'user-attested'], ['extraIdentity', 'unexpected'],
  ])('rejects malformed, inconsistent or unknown result %s', (key, value) => {
    const raw = fixture(); expect(parseRenderedValidationJob({ ...raw, result: { ...raw.result, [key]: value } }, identity)).toBeNull();
  });
  it.each(['../evidence.json', '/evidence.json', 'nested//evidence.json', 'nested/./evidence.json', 'nested\\evidence.json', 'other.json'])('rejects noncanonical passed result path %s', path => {
    const raw = fixture(); raw.result.resultReference = `clients/${identity.clientId}/rendered-validation/${identity.jobId}/${path}`;
    expect(parseRenderedValidationJob(raw, identity)).toBeNull();
  });
  it.each(['', '.', '..', 'shop/other', 'shop\\other', 'shop\u0000other'])('rejects unsafe external client %s before using a record', clientId => {
    expect(RenderedValidationReadSchema.safeParse({ clientId, jobId: identity.jobId }).success).toBe(false);
    expect(parseRenderedValidationJob(fixture(), { clientId, jobId: identity.jobId })).toBeNull();
  });
  it('requires the exact identity input and a complete single object', () => {
    expect(RenderedValidationReadSchema.safeParse({ ...identity, contentHash: 'b'.repeat(64) }).success).toBe(false);
    for (const raw of [null, [], [fixture()], { ...fixture(), result: undefined }]) expect(parseRenderedValidationJob(raw, identity)).toBeNull();
    expect(parseRenderedValidationJob(fixture(), { ...identity, jobId: 'bad' })).toBeNull();
  });
  it('rejects a complete self-consistent cross-store record', () => {
    const raw = fixture(); raw.client_id = 'other';
    raw.artifact_key = `clients/other/drafts/${raw.table_version}.json`;
    raw.result.resultReference = `clients/other/rendered-validation/${raw.job_id}/evidence.json`;
    expect(parseRenderedValidationJob(raw, identity)).toBeNull();
  });

});
