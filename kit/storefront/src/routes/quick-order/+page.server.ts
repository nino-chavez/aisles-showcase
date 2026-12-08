import { fail } from '@sveltejs/kit';

export const load = ({ locals }) => ({ products: locals.brand.catalog.categories().flatMap((category) => locals.brand.catalog.productsInCategory(category.slug) ?? []).slice(0, 12) });

export const actions = {
	add: ({ request, locals }) => locals.brand.quickOrder?.add({ request, identity: locals.cartBuyerIdentity }) ?? fail(404, { message: 'Quick order is unavailable for this storefront.' })
};
