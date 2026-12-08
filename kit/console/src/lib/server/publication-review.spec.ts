import { describe, expect, it } from 'vitest';
import { fixture, clientId, userId, sessionId, encoder, tableJson } from './fixtures/publication-evidence';

describe('exact human publication review', () => {
	it('verifies actual bytes, then rechecks authority and records the exact attestation', async () => {
		const f = await fixture(); const response = await f.run();
		expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ ok: true, review: f.review });
		expect(f.events.slice(-2)).toEqual(['authority', 'record']); expect(f.get).toHaveBeenCalled(); expect(f.store.close).toHaveBeenCalled();
	});
	it.each(['merchant', 'injected', 'cross-store', 'origin', 'changed-bytes', 'legacy', 'revoked'] as const)('never records a review for %s', async mode => {
		const f = await fixture(); let req = f.request();
		if (mode === 'merchant') f.setRole('merchant');
		if (mode === 'injected') req = f.request({ ...f.intent, reviewerUserId: userId });
		if (mode === 'cross-store') req = f.request({ ...f.intent, render: { ...f.intent.render, source: { ...f.source, clientId: 'foreign-store' } } });
		if (mode === 'origin') req = f.request(f.intent, 'https://foreign.test');
		if (mode === 'changed-bytes') f.objects.set(f.source.artifactKey, encoder.encode(JSON.stringify(tableJson, null, 2)));
		if (mode === 'legacy') delete (f.job as { raw_source_sha256?: string }).raw_source_sha256;
		if (mode === 'revoked') f.locals.supabase.rpc.mockImplementation(async () => ({ data: [{ client_id: clientId, user_id: userId, session_id: sessionId, role: f.get.mock.calls.length ? 'merchant' : 'operator' }], error: null }));
		expect((await f.run(req)).status).toBeGreaterThanOrEqual(400); expect(f.store.recordReview).not.toHaveBeenCalled();
	});
	it('keeps lost acknowledgement unknown and retains the original request identity for retry', async () => {
		const f = await fixture(); f.store.recordReview.mockRejectedValueOnce(new Error('reply lost'));
		const failed = await f.run(); expect(await failed.json()).toEqual({ ok: false, reason: 'result_unknown_retry_same_request' });
		expect((await f.run()).status).toBe(200); expect(f.store.recordReview.mock.calls[0]).toEqual(f.store.recordReview.mock.calls[1]);
	});
});
