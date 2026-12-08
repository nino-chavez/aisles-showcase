import { describe, expect, it } from 'vitest';
import { resultMessage, resultState } from './action-state';

describe('workflow action state', () => {
	it('does not turn a transport success into confirmation without the service receipt', () => {
		expect(resultState(new Response('{}'), {})).toBe('unknown');
		expect(resultState(Response.json({ ok: true }), { ok: true })).toBe('accepted');
	});
	it('keeps an applied-but-hidden result uncertain when authority changed during the write', () => {
		expect(resultState(Response.json({ok:false,reason:'current_authority_required'},{status:403}),{ok:false,reason:'current_authority_required'})).toBe('unknown');
	});
	it('keeps terminal coordination failure uncertain because part of the request may have applied', () => {
		const body = { ok: false, reason: 'end_run_coordination_unavailable' };
		expect(resultState(Response.json(body, { status: 409 }), body)).toBe('unknown');
	});

	it('keeps a refusal and an unknown result distinct for the reader', () => {
		expect(resultState(Response.json({ ok: false, reason: 'conflict' }, { status: 409 }), { ok: false, reason: 'conflict' })).toBe('refused');
		expect(resultMessage('refused', 'conflict')).toContain('refused');
		expect(resultMessage('unknown')).toContain('may have applied');
		expect(resultState(new Response('proxy error', { status: 404 }), null)).toBe('unknown');
	});
});
