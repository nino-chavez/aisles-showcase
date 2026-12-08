import { describe, it, expect } from 'vitest';
import { CompileAttemptSchema, CompileProfileSchema, CompileJobRowSchema } from '../../src/edge/compile-job-store.js';
const id = '10000000-0000-4000-8000-000000000001', digest = 'a'.repeat(64);
const profile = { profileId: id, profileKey: 'synthetic', profileVersion: '1', catalogSnapshotId: 'catalog', providerRequestIdentity: 'synthetic', providerRequestVersion: '1', timeoutMs: 100, permittedAttempts: 2, providerUnitCap: 6 };
const attempt = { attempt_id: id, job_id: id, phase: 'copy', payload_digest: digest, units: 2, reserved_units: 2, state: 'started', may_call: true, response_json: null, response_digest: null };
const row = { job_id: id, client_id: 'synthetic', table_version: id, source_snapshot: {}, source_snapshot_json: '{}', source_digest: digest, profile_snapshot: profile, profile_snapshot_json: JSON.stringify(profile), profile_digest: digest, status: 'held' };
describe('restricted compile SQL wire contracts', () => {
  it('accepts the documented profile limits and rejects malformed or extra policy', () => {
    expect(CompileProfileSchema.safeParse(profile).success).toBe(true);
    expect(CompileProfileSchema.safeParse({ ...profile, timeoutMs: 600000, permittedAttempts: 32 }).success).toBe(true);
    for (const patch of [{ profileId: 'bad' }, { timeoutMs: 0 }, { timeoutMs: 600001 }, { permittedAttempts: 0 }, { permittedAttempts: 33 }, { providerUnitCap: 1000001 }, { providerRequestIdentity: '' }, { hidden: true }]) expect(CompileProfileSchema.safeParse({ ...profile, ...patch }).success).toBe(false);
  });
  it('distinguishes a new call grant from an immutable completed answer', () => {
    expect(CompileAttemptSchema.safeParse(attempt).success).toBe(true);
    const saved = { ...attempt, state: 'succeeded', may_call: false, response_json: '[]', response_digest: digest };
    expect(CompileAttemptSchema.safeParse(saved).success).toBe(true);
    for (const patch of [{ may_call: true }, { response_json: null }, { response_digest: null }, { response_digest: 'bad' }, { units: 3 }, { phase: 'unknown' }, { hidden: true }]) expect(CompileAttemptSchema.safeParse({ ...saved, ...patch }).success).toBe(false);
    expect(CompileAttemptSchema.safeParse({ ...attempt, response_json: '[]' }).success).toBe(false);
  });
  it('rejects malformed job identities, hashes, states, and oversized UTF-8 bytes', () => {
    expect(CompileJobRowSchema.safeParse(row).success).toBe(true);
    for (const patch of [{ job_id: null }, { client_id: 'other/store' }, { table_version: 'bad' }, { source_digest: 'bad' }, { profile_digest: null }, { status: 'compiled' }, { source_snapshot_json: 'é'.repeat(524289) }, { hidden: true }]) expect(CompileJobRowSchema.safeParse({ ...row, ...patch }).success).toBe(false);
  });
});
