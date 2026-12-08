import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

type StoreRow = { id: unknown; name: unknown };

/** Reads names through the request-scoped client; memberships remain the auth hook's current identity record. */
export const load: PageServerLoad = async ({ locals, setHeaders }) => {
	setHeaders({ 'Cache-Control': 'private, no-store' });
	if (locals.memberships.length === 0) return { stores: [], read: 'empty' as const };
	const ids = locals.memberships.map((membership) => membership.clientId);
	const { data, error: readError } = await locals.supabase.from('clients').select('id, name').in('id', ids);
	if (readError || !data) throw error(503, 'Your available stores could not be read. Try again.');
	const names = new Map<string, string>();
	for (const row of data as StoreRow[]) {
		if (typeof row.id === 'string' && typeof row.name === 'string') names.set(row.id, row.name);
	}
	if (locals.memberships.some((membership) => !names.has(membership.clientId))) {
		throw error(503, 'Your available stores could not be read completely. Try again.');
	}
	return {
		read: 'current' as const,
		stores: locals.memberships.flatMap((membership) => {
			const name = names.get(membership.clientId);
			return name ? [{ ...membership, name }] : [];
		})
	};
};
