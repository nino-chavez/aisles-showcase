import { error } from '@sveltejs/kit';
import { fail } from '@sveltejs/kit';
import { addToBag, CartError } from '$lib/server/bag.js';
import { cartAvailable, type CartEnvironment } from '$lib/server/cart.js';
import type { AislesEnvironment } from '$lib/server/aisles.js';

export const load = ({ params, platform, locals }) => {
	const product = locals.brand.catalog.productBySlug(params.slug);
	if (!product) error(404, 'Product not found');
	const category = locals.brand.catalog.categories().find((item) => item.slug === product.category)!;
	return { product, category, productOrderFields: { 'related-category': product.category }, relatedProducts: locals.brand.catalog.relatedProducts(product), bagAvailable: cartAvailable(locals.brand, (platform?.env ?? {}) as CartEnvironment) };
};

export const actions = {
	add: async ({ params, request, cookies, platform, locals }) => {
		const product = locals?.brand.catalog.productBySlug(params.slug);
		if (!product || !product.inStock) return fail(400, { message: 'This product is not available right now.' });
		const quantity = Math.min(10, Math.max(1, Number((await request.formData()).get('quantity')) || 1));
		try { await addToBag(cookies, locals.brand, (platform?.env ?? {}) as CartEnvironment & AislesEnvironment, request, product.slug, quantity, { context: platform?.ctx, identity: locals.cartBuyerIdentity }); return { added: { quantity, title: product.name } }; }
		catch (exception) { return fail(400, { message: exception instanceof CartError ? exception.message : 'The bag could not be updated. Please try again.' }); }
	}
};
