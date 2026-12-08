import { describe, expect, it, vi } from 'vitest';
import { PostgresRendererJobStore, createPostgresRendererJobStore, restrictedRendererIdentity } from '../../../renderer/postgres-jobs.js';

const jobId = '11111111-1111-4111-8111-111111111111';
const claimId = '22222222-2222-4222-8222-222222222222';
const loaded = {
	job_id: jobId, claim_id: claimId, compile_job_id: '33333333-3333-4333-8333-333333333333',
	client_id: 'kibble-and-co', table_version: 'draft-a', source_digest: 'a'.repeat(64), content_hash: 'b'.repeat(64),
	artifact_key: 'clients/kibble-and-co/drafts/draft-a.json', renderer_version: 'linux', capability_reference: 'local-test',
	claimed_at: new Date('2026-10-05T12:00:00Z'), status: 'held',
};
const completed = { jobId, claimId, completionRequestId: 'completion-a', serviceOutcome: 'succeeded' as const, validationStatus: 'passed' as const, resultDigest: 'c'.repeat(64), resultReference: `clients/kibble-and-co/rendered-validation/${jobId}/evidence.json`, rawSourceSha256: 'd'.repeat(64) };

describe('restricted PostgreSQL renderer adapter', () => {
	it('parameterizes private calls and normalizes the database timestamp through Core', async () => {
		const query = vi.fn().mockResolvedValueOnce([{ job_id: jobId, claim_id: claimId }]).mockResolvedValueOnce([loaded]).mockResolvedValueOnce([{
			job_id: jobId, status: 'passed', result_digest: completed.resultDigest, result_reference: completed.resultReference, raw_source_sha256: completed.rawSourceSha256,
		}]).mockResolvedValueOnce([{
			reconciliation_status: 'matched', job_id: jobId, status: 'passed', result_digest: completed.resultDigest, result_reference: completed.resultReference,
			completed_at: '2026-10-06T12:00:00.000Z', raw_source_sha256: completed.rawSourceSha256, evidence_version: 'exact-render-v2',
		}]);
		const jobs = new PostgresRendererJobStore(query);
		expect(await jobs.claim(jobId, 'claim-a')).toEqual({ claimId });
		expect(await jobs.load(jobId, claimId)).toEqual({ ...loaded, claimed_at: loaded.claimed_at.toISOString() });
		expect(await jobs.complete(completed)).toEqual({ resultDigest: completed.resultDigest, resultReference: completed.resultReference, rawSourceSha256: completed.rawSourceSha256 });
		expect(await jobs.reconcile(completed)).toEqual({ status: 'matched' });
		expect(query.mock.calls[0]).toEqual(['select * from private.claim_rendered_validation_job($1,$2)', [jobId, 'claim-a']]);
		expect(query.mock.calls[2]).toEqual(['select * from private.complete_exact_rendered_validation_job($1,$2,$3,$4,$5,$6,$7,$8)', [jobId, claimId, 'completion-a', 'succeeded', 'passed', completed.resultDigest, completed.resultReference, completed.rawSourceSha256]]);
		expect(query.mock.calls[3]).toEqual(['select * from private.reconcile_exact_rendered_validation_completion($1,$2,$3,$4,$5,$6,$7,$8)', [jobId, claimId, 'completion-a', 'succeeded', 'passed', completed.resultDigest, completed.resultReference, completed.rawSourceSha256]]);
	});
	it('refuses mismatched, duplicate and unqualified results', async () => {
		const query = vi.fn().mockResolvedValueOnce([{ job_id: 'other', claim_id: claimId }])
			.mockResolvedValueOnce([{ ...loaded, artifact_key: 'clients/other/drafts/draft-a.json' }])
			.mockResolvedValueOnce([loaded, loaded])
			.mockResolvedValueOnce([{ job_id: jobId, status: 'failed', result_digest: completed.resultDigest, result_reference: completed.resultReference, raw_source_sha256: completed.rawSourceSha256 }]);
		const jobs = new PostgresRendererJobStore(query);
		expect(await jobs.claim(jobId, 'claim-a')).toBeNull();
		expect(await jobs.load(jobId, claimId)).toBeNull();
		expect(await jobs.load(jobId, claimId)).toBeNull();
		expect(await jobs.complete(completed)).toBeNull();
	});
	it('preserves lost-ack uncertainty and refuses invalid identifiers before querying', async () => {
		const query = vi.fn().mockRejectedValue(new Error('lost_ack'));
		const jobs = new PostgresRendererJobStore(query);
		await expect(jobs.load('../other', claimId)).rejects.toThrow('invalid_renderer_identity');
		expect(query).not.toHaveBeenCalled();
		await expect(jobs.complete(completed)).rejects.toThrow('lost_ack');
	});
	it('refuses an invalid raw-source digest before querying the exact completion RPC', async () => {
		const query = vi.fn();
		const jobs = new PostgresRendererJobStore(query);
		await expect(jobs.complete({ ...completed, rawSourceSha256: 'not-a-digest' })).rejects.toThrow('invalid_raw_source_sha256');
		expect(query).not.toHaveBeenCalled();
	});
	it('returns only complete exact reconciliations and treats raw-only or legacy rows as conflicts', async () => {
		const query = vi.fn()
			.mockResolvedValueOnce([{ reconciliation_status: 'conflict', job_id: jobId, status: 'passed', result_digest: completed.resultDigest, result_reference: completed.resultReference, completed_at: '2026-10-06T12:00:00.000Z', raw_source_sha256: 'e'.repeat(64), evidence_version: 'exact-render-v2' }])
			.mockResolvedValueOnce([{ reconciliation_status: 'conflict', job_id: jobId, status: 'passed', result_digest: completed.resultDigest, result_reference: completed.resultReference, completed_at: '2026-10-06T12:00:00.000Z', raw_source_sha256: null, evidence_version: null }])
			.mockResolvedValueOnce([{ reconciliation_status: 'not-committed', job_id: jobId, status: 'held', result_digest: null, result_reference: null, completed_at: null, raw_source_sha256: null, evidence_version: null }])
			.mockResolvedValueOnce([{ reconciliation_status: 'matched', job_id: jobId, status: 'passed' }])
			.mockResolvedValueOnce([{ reconciliation_status: 'unknown', job_id: jobId, status: 'passed' }]);
		const jobs = new PostgresRendererJobStore(query);
		expect(await jobs.reconcile(completed)).toEqual({ status: 'conflict' });
		expect(await jobs.reconcile(completed)).toEqual({ status: 'conflict' });
		expect(await jobs.reconcile(completed)).toEqual({ status: 'not-committed' });
		expect(await jobs.reconcile(completed)).toBeNull();
		expect(await jobs.reconcile(completed)).toBeNull();
		expect(query.mock.calls[0]![1]![7]).toBe(completed.rawSourceSha256);
	});
	it('requires a direct NOLOGIN-group member which is itself the configured non-elevated LOGIN identity', () => {
		const identity = { session_user: 'aisles_renderer', current_user: 'aisles_renderer', restricted_usage: true, rolcanlogin: true, rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false };
		expect(restrictedRendererIdentity(identity, 'aisles_renderer')).toBe(true);
		// Negative control: removing LOGIN must make this new guard fail.
		expect(restrictedRendererIdentity({ ...identity, rolcanlogin: false }, 'aisles_renderer')).toBe(false);
		expect(restrictedRendererIdentity({ ...identity, current_user: 'admin' }, 'aisles_renderer')).toBe(false);
		expect(restrictedRendererIdentity({ ...identity, session_user: 'admin' }, 'aisles_renderer')).toBe(false);
		expect(restrictedRendererIdentity({ ...identity, restricted_usage: false }, 'aisles_renderer')).toBe(false);
		expect(restrictedRendererIdentity({ ...identity, rolsuper: true }, 'aisles_renderer')).toBe(false);
		expect(() => createPostgresRendererJobStore('', 'aisles_renderer')).toThrow('invalid_renderer_database_configuration');
		expect(() => createPostgresRendererJobStore('postgres://renderer:password@127.0.0.1:55933/aisles', 'renderer; set role')).toThrow('invalid_renderer_database_configuration');
	});
});
