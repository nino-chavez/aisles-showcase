import { isOperatorControlBinding } from '$lib/server/operator-controls';
import { readCurrentSectionInventory } from '$lib/server/section-inventory-reader';
import { handleStoreContext, type StoreContextSupabase } from '$lib/server/store-context';
import type { RequestHandler } from './$types';

const handle: RequestHandler = ({ request, params, locals, platform }) => {
	const binding: unknown = platform?.env.OPERATOR;
	// The request client is structurally narrower than SupabaseClient's generated relation map.
	const supabase = locals.supabase as unknown as StoreContextSupabase;
	return handleStoreContext(request, params.clientId, supabase, isOperatorControlBinding(binding) ? binding : undefined, {
		readSectionInventory: (pointer, holds) => readCurrentSectionInventory(platform?.env, pointer, holds)
	});
};

export const GET = handle;
export const fallback = handle;
