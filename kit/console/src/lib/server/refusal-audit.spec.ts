import { describe, expect, it, vi } from 'vitest';

import { recordConsoleRefusalAudit, verifiedActor, type ConsoleRefusalAuditWriter } from './refusal-audit';

const actor = { userId: '10000000-0000-4000-8000-000000000001', sessionId: '20000000-0000-4000-8000-000000000001' };
const input = { ...actor, attemptedClientId: 'store-a', activityClientId: 'store-a', action: 'controls_request' as const, reason: 'invalid_request' as const };
const client = (claims: unknown = { sub: actor.userId, session_id: actor.sessionId }) => ({ auth: { getClaims: vi.fn(async () => ({ data: { claims }, error: null })) } });

describe('Console refusal audit capability', () => {
	it('accepts only UUID actor and session evidence from verified claims', () => {
		expect(verifiedActor({ sub: actor.userId, session_id: actor.sessionId })).toEqual(actor);
		expect(verifiedActor({ sub: actor.userId })).toBeNull();
		expect(verifiedActor({ sub: actor.userId, session_id: 'browser-forged' })).toBeNull();
	});

	it('rechecks the live verified identity before calling the server-only writer', async () => {
		const writer: ConsoleRefusalAuditWriter = { record: vi.fn() };
		expect(await recordConsoleRefusalAudit(client({ sub: actor.userId, session_id: '20000000-0000-4000-8000-000000000099' }), writer, input)).toBe(false);
		expect(writer.record).not.toHaveBeenCalled();
	});

	it('uses one stable event ID for a persistence retry and never includes a caller request ID', async () => {
		const writer: ConsoleRefusalAuditWriter = { record: vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true }) };
		expect(await recordConsoleRefusalAudit(client(), writer, input)).toBe(true);
		expect(writer.record).toHaveBeenCalledTimes(2);
		const [first, second] = vi.mocked(writer.record).mock.calls.map(([event]) => event);
		expect(first!.eventId).toMatch(/^[0-9a-f-]{36}$/);
		expect(second!.eventId).toBe(first!.eventId);
		expect(first).not.toHaveProperty('requestId');
	});

	it('bounds a writer that never settles instead of parking the refused request', async () => {
		vi.useFakeTimers();
		try {
			const writer: ConsoleRefusalAuditWriter = { record: () => new Promise(() => {}) };
			const outcome = Promise.race([
				recordConsoleRefusalAudit(client(), writer, input, { timeoutMs: 10 }),
				new Promise(resolve => setTimeout(() => resolve('still waiting'), 50))
			]);
			await vi.advanceTimersByTimeAsync(60);
			expect(await outcome).toBe(false);
		} finally { vi.useRealTimers(); }
	});
});
