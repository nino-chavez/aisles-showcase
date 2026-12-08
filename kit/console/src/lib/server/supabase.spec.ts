import { describe, expect, it, vi } from 'vitest';

import { createRequestSupabaseClient, requestReadDeadline } from './supabase';

const settings = { url: 'https://project.supabase.co', publishableKey: 'public-key' };
const cookies = { getAll: () => [], set: vi.fn() };

describe('deadline-bound request client', () => {
	it('does not start a fetch for a request that was already cancelled', async () => {
		const fetchSpy = vi.fn(async () => new Response('{}'));
		vi.stubGlobal('fetch', fetchSpy);
		try {
			const controller = new AbortController(); controller.abort();
			const client = createRequestSupabaseClient(settings, cookies as never, requestReadDeadline(controller.signal));
			const result = await client.from('clients').select('name').maybeSingle();
			expect(result.error).not.toBeNull();
			expect(fetchSpy).not.toHaveBeenCalled();
		} finally { vi.unstubAllGlobals(); }
	});
	it('keeps the deadline armed while a response body is still unread', async () => {
		vi.useFakeTimers();
		try {
			let requestSignal: AbortSignal | undefined;
			vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				requestSignal = init?.signal ?? undefined;
				return new Response(new ReadableStream({
					start(controller) { requestSignal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')), { once: true }); }
				}), { headers: { 'content-type': 'application/json' } });
			}));
			const client = createRequestSupabaseClient(settings, cookies as never, requestReadDeadline(undefined, 5));
			const pending = Promise.resolve(client.from('clients').select('name').maybeSingle());
			await vi.advanceTimersByTimeAsync(0);
			await vi.advanceTimersByTimeAsync(5);
			const result = await pending;
			expect(requestSignal?.aborted).toBe(true);
			expect(result.error).not.toBeNull();
		} finally {
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});
});
