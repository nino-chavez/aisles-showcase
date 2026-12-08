import { describe, expect, it, vi } from 'vitest';

import { load } from '../../routes/stores/+page.server';

function input(memberships: Array<{ clientId: string; role: 'operator' | 'merchant' | 'principal' }>, result: { data: unknown; error: unknown }) {
	const from = vi.fn(() => ({ select: vi.fn(() => ({ in: vi.fn(async () => result) })) }));
	return { event: { locals: { memberships, supabase: { from } }, setHeaders: vi.fn() } as unknown as Parameters<typeof load>[0], from };
}

describe('Stores entry load', () => {
	it('keeps a real zero-membership result distinct from an unavailable membership read', async () => {
		const { event, from } = input([], { data: null, error: null });
		expect(await load(event)).toEqual({ stores: [], read: 'empty' });
		expect(from).not.toHaveBeenCalled();
	});
	it('does not silently turn a missing store identity into a current partial list', async () => {
		await expect(load(input([{ clientId: 'store-a', role: 'operator' }], { data: [], error: null }).event)).rejects.toMatchObject({ status: 503 });
	});
	it('marks a store-name query failure unavailable', async () => {
		await expect(load(input([{ clientId: 'store-a', role: 'operator' }], { data: null, error: { message: 'unavailable' } }).event)).rejects.toMatchObject({ status: 503 });
	});
});
