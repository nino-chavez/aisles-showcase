import { loadReports, loadStoreName } from '$lib/server/reports';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const reports = await loadReports(locals.supabase, locals.memberships, params.clientId, url.searchParams.get('report'));
	return { reports, clientId: params.clientId, storeName: reports.kind === 'not-found' ? null : await loadStoreName(locals.supabase, params.clientId) };
};
