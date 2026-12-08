import { describe, expect, it, vi } from 'vitest';

import { recordFinalCloseRoleRefusal, recordOperatorApproval, resolveOperatorAuthority, type OperatorAuthority } from './operator-authority.js';

const identity = { sub: '10000000-0000-4000-8000-000000000001', session_id: '20000000-0000-4000-8000-000000000001' };
const row = { client_id: 'client-a', user_id: identity.sub, session_id: identity.session_id, role: 'merchant' };

function client(data: unknown = [row], error: unknown = null, claims: unknown = identity) {
	return {
		auth: { getClaims: vi.fn(async () => ({ data: { claims }, error: null })) },
		rpc: vi.fn(async () => ({ data, error }))
	};
}

describe('resolveOperatorAuthority', () => {
	it('binds the database row to verified claims and the route client', async () => {
		expect(await resolveOperatorAuthority(client(), 'client-a')).toEqual({ ok: true, authority: { clientId: 'client-a', userId: identity.sub, sessionId: identity.session_id, role: 'merchant' } });
	});

	it.each([
		['RPC error', client(null, new Error('down'))],
		['missing row', client([])],
		['excess rows', client([row, row])],
		['unknown role', client([{ ...row, role: 'admin' }])],
		['identity mismatch', client([{ ...row, user_id: '10000000-0000-4000-8000-000000000099' }])],
		['unverified claims', client([row], null, { sub: identity.sub })],
		['user metadata role only', client([row], null, { sub: identity.sub, user_metadata: { role: 'merchant' } })]
	])('fails closed for %s', async (_case, fake) => {
		expect((await resolveOperatorAuthority(fake, 'client-a')).ok).toBe(false);
	});

	it('fails closed when a current-claims read never settles', async () => {
		vi.useFakeTimers();
		try {
			const fake = { auth: { getClaims: vi.fn(() => new Promise<{ data?: { claims?: unknown } | null; error?: unknown }>(() => {})) }, rpc: vi.fn() };
			const result = resolveOperatorAuthority(fake, 'client-a', { timeoutMs: 5 });
			await vi.advanceTimersByTimeAsync(5);
			expect(await result).toMatchObject({ ok: false, code: 'unavailable' });
			expect(fake.rpc).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('recordOperatorApproval', () => {
	const authority: OperatorAuthority = { clientId: 'client-a', userId: identity.sub, sessionId: identity.session_id, role: 'merchant' };
	const request = { requestId: 'request-1', scope: 'zone' as const, zoneId: 'hero', offActionId: 'off-1' };
	const receipt = [{ approval_id: '30000000-0000-4000-8000-000000000001', client_id: 'client-a', user_id: identity.sub, session_id: identity.session_id, request_id: 'request-1', scope: 'zone', zone_id: 'hero', off_action_id: 'off-1', approved_at: '2026-10-03T17:00:00Z' }];

	it('returns an exact receipt without claiming activation', async () => {
		expect((await recordOperatorApproval(client(receipt), authority, request)).ok).toBe(true);
	});

	it('does not call the write RPC when claims are bogus or changed', async () => {
		const fake = client(receipt, null, { sub: identity.sub, session_id: '20000000-0000-4000-8000-000000000099', role: 'merchant' });
		expect((await recordOperatorApproval(fake, authority, request)).ok).toBe(false);
		expect(fake.rpc).not.toHaveBeenCalled();
	});

	it.each([
		['RPC refusal', client(null, new Error('denied'))],
		['malformed receipt', client([{ ...receipt[0], off_action_id: 'other' }])]
	])('fails closed for %s', async (_case, fake) => {
		expect((await recordOperatorApproval(fake, authority, request)).ok).toBe(false);
	});
});

describe('recordFinalCloseRoleRefusal', () => {
	const authority: OperatorAuthority = { clientId: 'client-a', userId: identity.sub, sessionId: identity.session_id, role: 'merchant' };
	const request = { requestId: 'final-close-role-denial' };
	const receipt = [{
		refusal_id: '30000000-0000-4000-8000-000000000001',
		client_id: authority.clientId,
		actor_user_id: authority.userId,
		actor_session_id: authority.sessionId,
		source: 'authenticated_rpc',
		action: 'finalClose',
		reason: 'principal_role_required',
		request_id: request.requestId,
		refused_at: '2026-10-09T17:00:00Z'
	}];

	it('records an exact server-derived role refusal without protected final-close identifiers', async () => {
		const fake = client(receipt);
		expect(await recordFinalCloseRoleRefusal(fake, authority, request)).toEqual({ ok: true });
		expect(fake.rpc).toHaveBeenCalledExactlyOnceWith('record_final_close_role_refusal', {
			p_client_id: authority.clientId,
			p_request_id: request.requestId
		});
	});

	it.each([
		['changed claims', client(receipt, null, { ...identity, session_id: '20000000-0000-4000-8000-000000000099' })],
		['wrong store', client([{ ...receipt[0], client_id: 'other-store' }])],
		['wrong actor', client([{ ...receipt[0], actor_user_id: '10000000-0000-4000-8000-000000000099' }])],
		['wrong session', client([{ ...receipt[0], actor_session_id: '20000000-0000-4000-8000-000000000099' }])],
		['wrong role', client([{ ...receipt[0], reason: 'operator_role_required' }])],
		['protected-looking extra field', client([{ ...receipt[0], report_id: '71000000-0000-4000-8000-000000000001' }])],
		['write refusal', client(null, new Error('down'))]
	])('fails closed for %s', async (_case, fake) => {
		expect((await recordFinalCloseRoleRefusal(fake, authority, request)).ok).toBe(false);
	});
});

// Parent regressions: unknown values must not be normalized into approval.
it('rejects an unknown scope even when a program approval was requested', async () => {
	const authority: OperatorAuthority = { clientId: 'client-a', userId: identity.sub, sessionId: identity.session_id, role: 'merchant' };
	const request = { requestId: 'program-1', scope: 'program' as const, zoneId: null, offActionId: 'off-1' };
	const receipt = [{ approval_id: '30000000-0000-4000-8000-000000000001', client_id: 'client-a', user_id: identity.sub, session_id: identity.session_id, request_id: 'program-1', scope: 'unexpected', zone_id: null, off_action_id: 'off-1', approved_at: '2026-10-03T17:00:00Z' }];
	expect((await recordOperatorApproval(client(receipt), authority, request)).ok).toBe(false);
});
