import type { Cookies } from '@sveltejs/kit';
import type { RequestHook } from 'aisles-core';
import type { Brand } from '$lib/brands/types.js';
import { getAislesRequestHook, type AislesEnvironment } from './aisles.js';
import { CartError, cartHasBuyerLocation, createCartClient, type CartBuyerIdentity, type CartEnvironment } from './cart.js';

export const CART_COOKIE = 'kibble_cart';
export const BAG_COUNT_COOKIE = 'kibble_bag_count';
const secure = { path: '/', httpOnly: true, secure: true, sameSite: 'lax' as const };
const plain = { path: '/', httpOnly: false, secure: true, sameSite: 'lax' as const };

export function bagCount(cookies: Cookies) { return Math.max(0, Number(cookies.get(BAG_COUNT_COOKIE) ?? 0) || 0); }
export function writeCart(cookies: Cookies, cart: { id: string; totalQuantity: number }) { cookies.set(CART_COOKIE, cart.id, secure); cookies.set(BAG_COUNT_COOKIE, String(cart.totalQuantity), plain); }
export function clearCart(cookies: Cookies) { cookies.delete(CART_COOKIE, { path: '/' }); cookies.set(BAG_COUNT_COOKIE, '0', plain); }
export function bareShopifyCartToken(id: string): string | null {
	const match = /^gid:\/\/shopify\/Cart\/([^?]+)(?:\?key=[^?&]+)?$/.exec(id);
	return match?.[1] ?? null;
}
type CartLinkOptions = {
	request?: Request;
	requestHook?: Pick<RequestHook, 'cartEvent'> | null;
	context?: Pick<ExecutionContext, 'waitUntil'>;
};
export type CartForOptions = CartLinkOptions & {
	fetcher?: typeof fetch;
	identity?: CartBuyerIdentity | null;
};

type StoredCart = NonNullable<Awaited<ReturnType<ReturnType<typeof createCartClient>['read']>>>;

async function recordCartLink(client: ReturnType<typeof createCartClient>, cart: StoredCart, request: Request, requestHook: Pick<RequestHook, 'cartEvent'> | null, context?: Pick<ExecutionContext, 'waitUntil'>): Promise<StoredCart> {
	const cartToken = bareShopifyCartToken(cart.id);
	if (cartToken === null) {
		console.error(JSON.stringify({ message: 'aisles cart join skipped', reasonCode: 'invalid_cart_token' }));
		return cart;
	}
	if (requestHook === null) return cart;
	try {
		const result = await requestHook.cartEvent(request, cartToken);
		if (result === null) {
			console.error(JSON.stringify({ message: 'aisles cart join skipped', reasonCode: 'cart_event_unavailable' }));
			return cart;
		}
		context?.waitUntil(result.background);
		try {
			return await client.attributes(cart.id, [{ key: result.writeTo.key, value: result.joinToken }]);
		} catch {
			console.error(JSON.stringify({ message: 'aisles cart join skipped', reasonCode: 'cart_attribute_update_failed' }));
			return cart;
		}
	} catch {
		console.error(JSON.stringify({ message: 'aisles cart join skipped', reasonCode: 'cart_event_failed' }));
		return cart;
	}
}

export async function cartFor(cookies: Cookies, brand: Brand, env: CartEnvironment, headers: Headers, options: CartForOptions = {}) {
	const client = createCartClient(brand, env, headers, options.fetcher, options.identity);
	const id = cookies.get(CART_COOKIE);
	if (!id) return { client, cart: null };
	let cart = await client.read(id);
	if (cart && options.identity && !cartHasBuyerLocation(cart, options.identity)) {
		const attached = await client.attachBuyerIdentity(cart.id);
		if (attached && options.request) {
			const requestHook = options.requestHook ?? getAislesRequestHook(env as AislesEnvironment, brand);
			cart = await recordCartLink(client, attached, options.request, requestHook, options.context);
		} else {
			cart = attached;
		}
	}
	if (!cart) clearCart(cookies);
	return { client, cart };
}
export type AddToBagOptions = {
	fetcher?: typeof fetch;
	identity?: CartBuyerIdentity | null;
	requestHook?: Pick<RequestHook, 'cartEvent'> & Partial<Pick<RequestHook, 'sessionCartAction'>> | null;
	context?: Pick<ExecutionContext, 'waitUntil'>;
};

export type SessionCartActionOptions = {
	requestHook?: Pick<RequestHook, 'sessionCartAction'> | null;
	context?: Pick<ExecutionContext, 'waitUntil'>;
	brand?: Brand;
};

export function reportSessionCartAction(
	env: AislesEnvironment,
	request: Request,
	action: 'add' | 'remove',
	options: SessionCartActionOptions = {}
): void {
	const requestHook = options.requestHook ?? (options.brand ? getAislesRequestHook(env, options.brand) : null);
	if (requestHook !== null) options.context?.waitUntil(requestHook.sessionCartAction(request, action));
}

export async function addToBag(cookies: Cookies, brand: Brand, env: CartEnvironment & AislesEnvironment, request: Request, handle: string, quantity: number, options: AddToBagOptions = {}) {
	const { client, cart } = await cartFor(cookies, brand, env, request.headers, { fetcher: options.fetcher, identity: options.identity, request, requestHook: options.requestHook, context: options.context });
	let next = cart ? await client.add(cart.id, handle, quantity) : await client.create(handle, quantity);
	if (!cart) {
		const requestHook = options.requestHook ?? getAislesRequestHook(env, brand);
		next = await recordCartLink(client, next, request, requestHook, options.context);
	}
	const sessionCartAction = options.requestHook?.sessionCartAction;
	if (sessionCartAction) {
		reportSessionCartAction(env, request, 'add', { requestHook: { sessionCartAction }, context: options.context, brand });
	} else {
		reportSessionCartAction(env, request, 'add', { context: options.context, brand });
	}
	writeCart(cookies, next); return next;
}
export { CartError };
