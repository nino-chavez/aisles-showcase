import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleZoneTestRun } from './zone-test-run.js';

const userId = '71000000-0000-4000-8000-000000000021';
const sessionId = '71000000-0000-4000-8000-000000000022';
const authority = { client_id: 'store-a', user_id: userId, session_id: sessionId, role: 'operator' };
const run = { clientId: 'store-a', runId: 'run-a', testId: 'hero', definitionHash: 'hash', armHashes: {}, saltRef: 'synthetic', startedAt: '2026-10-01T00:00:00Z', horizon: '2026-10-04T00:00:00Z', status: 'read' as const };
const result = { ok: true as const, clientId: 'store-a', run, result: { state: 'unavailable' as const, reason: 'result_service_unavailable' as const } };
const request = (query = 'runId=run-a') => new Request(`https://console.test/stores/store-a/zone-tests?${query}`);
function setup() {
	const rpc = vi.fn(async () => ({ data: [authority], error: null }));
	const readZoneTestRun = vi.fn(async () => result);
	return { rpc, binding: { readZoneTestRun }, client: { auth: { getClaims: async () => ({ data: { claims: { sub: userId, session_id: sessionId } } }) }, rpc } as never };
}
afterEach(() => vi.useRealTimers());

describe('zone test run read', () => {
	it('returns exact persisted terminal state with explicit unavailable result and no-store', async () => {
		const f = setup(); const response = await handleZoneTestRun(request(), 'store-a', f.client, f.binding);
		expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.json()).toEqual(result); expect(f.rpc).toHaveBeenCalledTimes(2);
		expect(f.binding.readZoneTestRun).toHaveBeenCalledWith({ clientId: 'store-a', userId, sessionId, role: 'operator' }, { runId: 'run-a' });
	});
	it('rejects changed authority, merchant access, and foreign or malformed results', async () => {
		let f = setup(); f.rpc.mockResolvedValueOnce({ data: [authority], error: null }).mockResolvedValueOnce({ data: [], error: null });
		expect((await handleZoneTestRun(request(), 'store-a', f.client, f.binding)).status).toBe(503);
		f = setup(); f.rpc.mockResolvedValue({ data: [{ ...authority, role: 'merchant' }], error: null });
		expect((await handleZoneTestRun(request(), 'store-a', f.client, f.binding)).status).toBe(403); expect(f.binding.readZoneTestRun).not.toHaveBeenCalled();
		for (const value of [{ ...result, run: { ...run, runId: 'foreign-run' } }, { ...result, clientId: 'foreign-store', run: { ...run, clientId: 'foreign-store' } }, { ...result, run: { ...run, padding: 'x'.repeat(65_536) } }, { ok: true }]) {
			f = setup(); f.binding.readZoneTestRun.mockResolvedValue(value as typeof result);
			expect((await handleZoneTestRun(request(), 'store-a', f.client, f.binding)).status).toBe(503);
		}
	});
	it('closes query shape and reports missing bindings and missing runs honestly', async () => {
		const f = setup();
		for (const query of ['', 'runId=run-a&runId=run-a', 'runId=run-a&extra=x', 'runId=bad/run']) expect((await handleZoneTestRun(request(query), 'store-a', f.client, f.binding)).status).toBe(400);
		expect(f.rpc).not.toHaveBeenCalled();
		expect((await handleZoneTestRun(request(), 'store-a', f.client, undefined)).status).toBe(503);
		f.binding.readZoneTestRun.mockResolvedValue({ ok: false, reason: 'not_found' } as never);
		expect((await handleZoneTestRun(request(), 'store-a', f.client, f.binding)).status).toBe(404);
	});
	it('bounds an unsettled private RPC and releases its retained admission only on settlement', async () => {
		vi.useFakeTimers(); const f = setup(); let release!: (value: typeof result) => void;
		f.binding.readZoneTestRun.mockReturnValue(new Promise(resolve => { release = resolve; }));
		const pending = handleZoneTestRun(request(), 'store-a', f.client, f.binding);
		await vi.advanceTimersByTimeAsync(5_001); expect((await pending).status).toBe(503);
		release(result); await vi.runAllTimersAsync();
	});
});
