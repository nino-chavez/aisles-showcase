import { describe, expect, it } from 'vitest';
import { parseRenderedValidationInput } from '../src/rendered-validation-input.js';

const identity = { jobId: '51000000-0000-4000-8000-000000000001', claimId: '51000000-0000-4000-8000-000000000002' };
const fixture = () => ({
  job_id: identity.jobId, claim_id: identity.claimId, compile_job_id: '51000000-0000-4000-8000-000000000003',
  client_id: 'synthetic_%', table_version: '51000000-0000-4000-8000-000000000004',
  source_digest: 'a'.repeat(64), content_hash: 'b'.repeat(64),
  artifact_key: 'clients/synthetic_%/drafts/51000000-0000-4000-8000-000000000004.json',
  renderer_version: 'renderer-1', capability_reference: 'reference-layouts-1',
  claimed_at: '2026-10-05T20:00:00.123456+00:00', status: 'held',
});

describe('claim-owned renderer input', () => {
  it('preserves exact saved metadata and accepts a direct PostgreSQL Date', () => {
    const raw = fixture();
    expect(parseRenderedValidationInput(raw, identity)).toEqual(raw);
    const date = new Date('2026-10-05T20:00:00Z');
    expect(parseRenderedValidationInput({ ...raw, claimed_at: date }, identity)?.claimed_at).toBe(date.toISOString());
    const padded = { ...raw, renderer_version: ' renderer-1 ', capability_reference: ' reference-layouts-1 ' };
    expect(parseRenderedValidationInput(padded, identity)).toEqual(padded);
  });
  it.each([
    ['job_id', '51000000-0000-4000-8000-000000000099'], ['claim_id', '51000000-0000-4000-8000-000000000099'],
    ['compile_job_id', 'bad'], ['client_id', 'other'], ['table_version', '../escape'],
    ['source_digest', 'a'.repeat(63)], ['content_hash', 'B'.repeat(64)], ['artifact_key', 'clients/other/drafts/x.json'],
    ['renderer_version', ' '.repeat(8)], ['renderer_version', 'x'.repeat(129)],
    ['capability_reference', ''], ['capability_reference', 'x'.repeat(257)], ['claimed_at', '2026-02-30T20:00:00Z'],
    ['status', 'pending'], ['status', 'passed'], ['status', 'failed'], ['status', 'unknown'], ['caller_actor', 'forged'],
  ])('refuses wrong, malformed or extra %s', (field, value) => {
    expect(parseRenderedValidationInput({ ...fixture(), [field]: value }, identity)).toBeNull();
  });
  it('requires complete single records and exact external job/claim identity', () => {
    for (const raw of [null, [], [fixture()], { ...fixture(), claim_id: undefined }]) expect(parseRenderedValidationInput(raw, identity)).toBeNull();
    expect(parseRenderedValidationInput(fixture(), { ...identity, claimId: 'bad' })).toBeNull();
    expect(parseRenderedValidationInput(fixture(), { ...identity, jobId: 'bad' })).toBeNull();
    expect(parseRenderedValidationInput(fixture(), { ...identity, contentHash: 'b'.repeat(64) } as typeof identity)).toBeNull();
  });
});
