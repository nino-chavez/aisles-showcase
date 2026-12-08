import { error } from '@sveltejs/kit';
import { isOperatorControlBinding } from '$lib/server/operator-controls';
import { readCurrentSectionInventory } from '$lib/server/section-inventory-reader';
import { handleStoreContext, type StoreContext, type StoreContextSupabase } from '$lib/server/store-context';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ request, params, locals, platform }) => {
	const operator = platform?.env.OPERATOR;
	const response = await handleStoreContext(
		new Request(request.url, { method: 'GET', headers: request.headers }),
		params.clientId,
		locals.supabase as unknown as StoreContextSupabase,
		isOperatorControlBinding(operator) ? operator : undefined,
		{ readSectionInventory: (pointer, holds) => readCurrentSectionInventory(platform?.env, pointer, holds) }
	);
	if (!response.ok) {
		if (response.status === 401) throw error(401, 'Sign in to open this store.');
		if (response.status === 403) throw error(403, 'You no longer have access to this store.');
		throw error(503, 'This store is unavailable. Try again.');
	}
	return { context: await response.json() as StoreContext, actorKey: typeof locals.claims?.sub === 'string' ? locals.claims.sub : null };
};
