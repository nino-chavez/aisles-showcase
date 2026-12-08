import { error, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { clearMeasurementSession, customerAccountState, customerLocations, setSession } from '$lib/server/customer-account.js';

export const load: PageServerLoad = async ({ cookies, locals, platform }) => {
	const account = await customerAccountState(locals.brand, (platform?.env ?? {}) as Record<string, unknown>, cookies);
	if (!account.session || !account.secret) redirect(303, '/account/sign-in');
	if (account.session.companyLocationId) redirect(303, '/');
	const locations = await customerLocations(account.session.accessToken);
	if (locations.length < 2) error(400, 'No company location is available.');
	return { locations: locations.map(({ id, name }) => ({ id, name })) };
};

// A form action, not a +server.ts POST: with a page in the same folder, SvelteKit sends a browser form POST to the
// page's actions, so a separate endpoint answered 405 to every buyer (found live, 2026-10-02).
export const actions: Actions = {
	default: async ({ request, cookies, locals, platform }) => {
		const account = await customerAccountState(locals.brand, (platform?.env ?? {}) as Record<string, unknown>, cookies);
		if (!account.session || !account.secret) redirect(303, '/account/sign-in');
		const locationId = (await request.formData()).get('locationId');
		const locations = await customerLocations(account.session.accessToken);
		if (typeof locationId !== 'string' || !locations.some(({ id }) => id === locationId)) error(400, 'Choose a company location.');
		await setSession(cookies, { ...account.session, companyLocationId: locationId }, account.secret);
		clearMeasurementSession(cookies);
		redirect(303, '/');
	}
};
