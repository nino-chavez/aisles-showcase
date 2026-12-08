import { fail, redirect } from '@sveltejs/kit';
import { CartError, cartFor, clearCart, reportSessionCartAction, writeCart } from '$lib/server/bag.js';
import type { AislesEnvironment } from '$lib/server/aisles.js';
import type { Cart, CartEnvironment } from '$lib/server/cart.js';

// Everything a load returns is serialized into the page for hydration, so the bag's data names no Shopify cart or
// line ID (both carry the cart token, and the cart ID its key) and no checkout URL. Lines are named by product handle,
// which is unique in the cart: every catalog product has one variant.
function publicBag(cart: Cart, locals: App.Locals) {
	return {
		totalQuantity: cart.totalQuantity,
		subtotal: cart.subtotal,
		contractPricing: cart.contractPricing,
		lines: cart.lines.map(({ handle, title, quantity, unitPrice, linePrice }) => {
			const product = locals.brand.catalog.productBySlug(handle);
			// Each brand serves its own product art, so the image comes from the brand's catalog, never a fixed path.
			const image = typeof product?.image === 'string' ? product.image : null;
			const imageAlt = typeof product?.alt === 'string' ? product.alt : title;
			return { handle, title, quantity, unitPrice, linePrice, image, imageAlt, routineName: product ? locals.brand.catalog.routineNameForCategory(product.category) : null };
		})
	};
}

const lineFor = (cart: Cart, handle: FormDataEntryValue | null) => cart.lines.find((line) => line.handle === String(handle));

export const load = async ({ cookies, request, platform, locals }) => {
	try {
		const { cart } = await cartFor(cookies, locals.brand, (platform?.env ?? {}) as CartEnvironment, request.headers, { identity: locals.cartBuyerIdentity, request, context: platform?.ctx });
		return { cart: cart && publicBag(cart, locals) };
	}
	catch (exception) { return { cart: null, message: exception instanceof CartError ? exception.message : 'The bag could not be loaded.' }; }
};

export const actions = {
	update: async ({ request, cookies, platform, locals }) => {
		const form = await request.formData();
		try { const { client, cart } = await cartFor(cookies, locals.brand, (platform?.env ?? {}) as CartEnvironment, request.headers, { identity: locals.cartBuyerIdentity, request, context: platform?.ctx }); if (!cart) return fail(400, { message: 'Your bag is empty.' }); const line = lineFor(cart, form.get('handle')); if (!line) return fail(400, { message: 'That item is no longer in your bag.' }); const next = await client.update(cart.id, line.id, Math.min(10, Math.max(1, Number(form.get('quantity')) || 1))); writeCart(cookies, next); return { updated: true }; }
		catch (exception) { return fail(400, { message: exception instanceof CartError ? exception.message : 'The bag could not be updated.' }); }
	},
	remove: async ({ request, cookies, platform, locals }) => {
		const form = await request.formData();
		try { const { client, cart } = await cartFor(cookies, locals.brand, (platform?.env ?? {}) as CartEnvironment, request.headers, { identity: locals.cartBuyerIdentity, request, context: platform?.ctx }); if (!cart) return { removed: true }; const line = lineFor(cart, form.get('handle')); if (!line) return { removed: true }; const next = await client.remove(cart.id, line.id); reportSessionCartAction((platform?.env ?? {}) as AislesEnvironment, request, 'remove', { context: platform?.ctx, brand: locals.brand }); writeCart(cookies, next); return { removed: true }; }
		catch (exception) { return fail(400, { message: exception instanceof CartError ? exception.message : 'The bag could not be updated.' }); }
	},
	checkout: async ({ cookies, request, platform, locals }) => {
		try { const { cart } = await cartFor(cookies, locals.brand, (platform?.env ?? {}) as CartEnvironment, request.headers, { identity: locals.cartBuyerIdentity, request, context: platform?.ctx }); if (!cart?.checkoutUrl) return fail(400, { message: 'Your bag is empty.' }); throw redirect(303, cart.checkoutUrl); }
		catch (exception) { if (exception && typeof exception === 'object' && 'status' in exception) throw exception; return fail(400, { message: exception instanceof CartError ? exception.message : 'Checkout is unavailable right now.' }); }
	}
};
