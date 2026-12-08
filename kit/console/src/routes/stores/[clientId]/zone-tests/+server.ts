import { handleZoneTestRun, isZoneTestReadBinding } from '$lib/server/zone-test-run';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ request, params, locals, platform }) => {
	const binding = platform?.env.OPERATOR;
	return handleZoneTestRun(request, params.clientId, locals.supabase, isZoneTestReadBinding(binding) ? binding : undefined);
};
