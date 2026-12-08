import { loadSessionTrace } from '$lib/sessions/server';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, platform }) => ({
	trace: await loadSessionTrace(locals, platform?.env, params.clientId, params.sessionId),
	clientId: params.clientId
});

