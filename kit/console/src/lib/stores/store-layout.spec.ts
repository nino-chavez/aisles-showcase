import { describe, expect, it, vi } from 'vitest';

import type { StoreContext } from '$lib/server/store-context';

const { handleStoreContext } = vi.hoisted(() => ({ handleStoreContext: vi.fn() }));
vi.mock('$lib/server/store-context', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/store-context')>()), handleStoreContext
}));

import { load } from '../../routes/stores/[clientId]/+layout.server';

const context: StoreContext = {
	store: { clientId: 'store-a', name: 'Kibble & Co.', role: 'operator' },
	storeRead: { source: 'supabase.clients.name', retrievedAt: '2026-10-06T16:00:00.000Z' },
	controls: { status: 'empty', source: { source: 'operator.readControlState', retrievedAt: '2026-10-06T16:00:00.000Z' } },
	storefrontObservation: { status: 'not_observed' }
};

function event() {
	return {
		request: new Request('https://console.example/stores/store-a'), params: { clientId: 'store-a' },
		locals: { supabase: {} }, platform: { env: { OPERATOR: { control: vi.fn(), readControlState: vi.fn() } } }, setHeaders: vi.fn()
	} as unknown as Parameters<typeof load>[0];
}

describe('store shell load', () => {
	it('returns protected context without duplicating the hook-owned cache header', async () => {
		handleStoreContext.mockResolvedValueOnce(Response.json(context));
		const input = event();
		expect(await load(input)).toEqual({ context, actorKey: null });
		expect(input.setHeaders).not.toHaveBeenCalled();
	});
	it('does not turn a denied store into an empty or unavailable home', async () => {
		handleStoreContext.mockResolvedValueOnce(Response.json({ ok: false }, { status: 403 }));
		await expect(load(event())).rejects.toMatchObject({ status: 403 });
	});
});
