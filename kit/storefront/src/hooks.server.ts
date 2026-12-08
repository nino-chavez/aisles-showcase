import type { Handle } from '@sveltejs/kit';
import { createAislesHandle } from 'aisles-core/sveltekit';

import { resolveRequestBrand } from '$lib/brands/registry.server.js';
import { bindB2BContext, getAislesRequestHook } from '$lib/server/aisles.js';
import { b2bContext, customerAccountState } from '$lib/server/customer-account.js';
import { cartBuyerIdentity } from '$lib/server/cart.js';

export const handle: Handle = async ({ event, resolve }) => {
	const brand = resolveRequestBrand(event.request, event.platform?.env?.AISLES_DEV_BRAND);
	if (!brand) return new Response('Not found', { status: 404 });
	event.locals.brand = brand;
	const account = await customerAccountState(brand, (event.platform?.env ?? {}) as Record<string, unknown>, event.cookies);
	const session = account.session;
	event.locals.cartBuyerIdentity = cartBuyerIdentity(brand, account);
	event.locals.customerAccount = { configured: account.configured, signedIn: session !== null, hasCompanyLocation: session?.companyLocationId !== null };
	if (session && brand.id === 'openhour' && !new URL(event.request.url).pathname.startsWith('/account/')) bindB2BContext(event.request, await b2bContext(session));
	const resolvePage = async () => {
		// The three brand stylesheets share one bundle. <svelte:body> cannot carry an attribute, so the
		// document shell names the request brand and page rules match html[data-brand] instead of bare html/body.
		const response = await resolve(event, {
			transformPageChunk: ({ html }) => html.replaceAll('data-brand="%brand%"', `data-brand="${brand.id}"`)
		});
		if (brand.id !== 'openhour' || session === null) return response;
		const headers = new Headers(response.headers);
		headers.set('cache-control', 'private, no-store');
		return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
	};
	const requestHook = getAislesRequestHook((event.platform?.env ?? {}) as import('$lib/server/aisles.js').AislesEnvironment, brand);
	// Account routes record nothing, and they end a measurement session when a location is set: the adapter would
	// re-set aisles_sid on that same response after the route deleted it, so they bypass it.
	if (requestHook === null || new URL(event.request.url).pathname.startsWith('/account/')) return resolvePage();

	return createAislesHandle(requestHook)({
		event: {
			request: event.request,
			locals: event.locals as unknown as Record<string, unknown>,
			platform: event.platform ? { context: event.platform.ctx } : undefined
		},
		resolve: resolvePage
	});
};
