import { render } from 'svelte/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BagPage from '../../routes/bag/+page.svelte';
import ProductDetailPage from '../brands/kibble/components/ProductDetailPage.svelte';
import KibbleHeader from '../brands/kibble/components/KibbleHeader.svelte';
import { routineNameForCategory } from '../brands/kibble/catalog/kibble-presentation.js';
import { productBySlug, categories, relatedProducts } from '../brands/kibble/catalog.js';
import { CART_COOKIE, BAG_COUNT_COOKIE, addToBag as addToBrandBag, bareShopifyCartToken, cartFor, reportSessionCartAction, writeCart } from './bag.js';
import { cartAvailable, cartBuyerIdentity, createCartClient } from './cart.js';
import { kibbleBrand } from '../brands/kibble/brand.server.js';
import { kettlewickBrand } from '../brands/kettlewick/brand.server.js';
import { openhourBrand } from '../brands/openhour/brand.server.js';
import { actions as productActions, load as productLoad } from '../../routes/product/[slug]/+page.server.js';
import { actions as bagActions, load as bagLoad } from '../../routes/bag/+page.server.js';
import { kibbleLocals } from '$lib/testing/kibble-locals.js';

const env = { SHOPIFY_STORE_DOMAIN: 'shop.example', SHOPIFY_STOREFRONT_PRIVATE_TOKEN: 'token' };
const addToBag = (jar: any, storefront: any, request: Request, handle: string, quantity: number, options?: any) => addToBrandBag(jar, kibbleBrand, storefront, request, handle, quantity, options);
const cart = (id = 'gid://shopify/Cart/secret-cart', quantity = 1, handle = 'harbor-harvest') => ({
	id, checkoutUrl: 'https://shop.example/checkouts/checkout-token', totalQuantity: quantity,
	cost: { subtotalAmount: { amount: String(28 * quantity) } },
	lines: { nodes: [{ id: 'gid://shopify/CartLine/1', quantity, cost: { totalAmount: { amount: String(28 * quantity) } }, merchandise: { product: { handle, title: `${handle} recipe` }, price: { amount: '28' } } }] }
});

function fake({ userError = false, attributeError = false, unavailableCart = false, status = 200, checkoutUrl = 'https://shop.example/checkouts/checkout-token', handle = 'harbor-harvest', buyerLocationId: initialBuyerLocationId = null }: { userError?: boolean; attributeError?: boolean; unavailableCart?: boolean; status?: number; checkoutUrl?: string; handle?: string; buyerLocationId?: string | null } = {}) {
	const calls: RequestInit[] = [];
	const urls: string[] = [];
	let buyerLocationId = initialBuyerLocationId;
	const fetcher = async (url: string | URL | Request, init?: RequestInit) => {
		urls.push(String(url));
		calls.push(init!);
		if (status !== 200) return new Response('Shopify failed', { status });
		const body = JSON.parse(String(init?.body));
		const query = body.query as string;
		if (query.includes('query Product')) return Response.json({ data: { product: { variants: { nodes: [{ id: 'gid://shopify/ProductVariant/1' }] } } } });
		if (query.includes('query Cart') && unavailableCart) return Response.json({ data: { cart: null } });
		const key = query.includes('cartCreate') ? 'cartCreate' : query.includes('cartBuyerIdentityUpdate') ? 'cartBuyerIdentityUpdate' : query.includes('cartAttributesUpdate') ? 'cartAttributesUpdate' : query.includes('cartLinesAdd') ? 'cartLinesAdd' : query.includes('cartLinesUpdate') ? 'cartLinesUpdate' : query.includes('cartLinesRemove') ? 'cartLinesRemove' : null;
		if (key === 'cartBuyerIdentityUpdate') buyerLocationId = body.variables.buyerIdentity.companyLocationId;
		const next = { ...cart('gid://shopify/Cart/secret-cart?key=very-secret', key === 'cartLinesUpdate' ? 2 : 1, handle), checkoutUrl, buyerIdentity: buyerLocationId ? { purchasingCompany: { location: { id: buyerLocationId } } } : { purchasingCompany: null } };
		return Response.json({ data: key ? { [key]: { cart: next, userErrors: userError || (key === 'cartAttributesUpdate' && attributeError) ? [{ message: 'No stock' }] : [] } } : { cart: next } });
	};
	return { fetcher: fetcher as typeof fetch, calls, urls };
}

function cookies(initial: Record<string, string> = {}) {
	const values = new Map(Object.entries(initial));
	const changes: { kind: 'set' | 'delete'; name: string; value?: string; options?: Record<string, unknown> }[] = [];
	return {
		get: (name: string) => values.get(name),
		set: (name: string, value: string, options?: Record<string, unknown>) => { values.set(name, value); changes.push({ kind: 'set', name, value, options }); },
		delete: (name: string, options?: Record<string, unknown>) => { values.delete(name); changes.push({ kind: 'delete', name, options }); },
		changes
	};
}

const formRequest = (values: Record<string, string>) => new Request('https://shop.example/', { method: 'POST', body: new URLSearchParams(values) });
const pageEnvironment = (storefront: Record<string, string | undefined> = env) => ({ env: storefront as unknown as Env });
const product = productBySlug('harbor-harvest')!;
const category = categories().find((item) => item.slug === product.category)!;
const renderBag = (data: any) => render(BagPage, { props: { data: { brand: 'kibble', categories: categories(), ...data } }, context: new Map([['__request__', { page: { form: null } }]]) }).body;

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('Shopify cart client', () => {
	it('sends the signed-in Openhour buyer identity when it creates a cart', async () => {
		const stub = fake();
		const identity = { customerAccessToken: 'customer-access-token', companyLocationId: 'company-location-id' };
		const client = createCartClient(openhourBrand, { SHOPIFY_OPENHOUR_STORE_DOMAIN: 'identity-shop.example', SHOPIFY_OPENHOUR_STOREFRONT_PRIVATE_TOKEN: 'token' }, new Headers(), stub.fetcher, identity);
		await client.create('harbor-harvest', 1);
		const create = stub.calls.find((call) => String(call.body).includes('cartCreate'))!;
		expect(JSON.parse(String(create.body)).variables).toMatchObject({ buyerIdentity: identity });
	});

	it('does not send buyer identity when it creates an anonymous cart', async () => {
		const stub = fake();
		const client = createCartClient(kibbleBrand, { SHOPIFY_STORE_DOMAIN: 'anonymous-shop.example', SHOPIFY_STOREFRONT_PRIVATE_TOKEN: 'token' }, new Headers(), stub.fetcher);
		await client.create('harbor-harvest', 1);
		const create = stub.calls.find((call) => String(call.body).includes('cartCreate'))!;
		expect(JSON.parse(String(create.body)).variables).not.toHaveProperty('buyerIdentity');
	});

	it('attaches a buyer location to an existing anonymous cart and records its new cart link', async () => {
		const stub = fake();
		const jar = cookies({ [CART_COOKIE]: 'gid://shopify/Cart/existing-cart?key=private' });
		const identity = { customerAccessToken: 'customer-access-token', companyLocationId: 'company-location-id' };
		const environment = { SHOPIFY_OPENHOUR_STORE_DOMAIN: 'existing-cart-shop.example', SHOPIFY_OPENHOUR_STOREFRONT_PRIVATE_TOKEN: 'token' };
		const request = new Request('https://shop.example/bag');
		const background = Promise.resolve();
		const cartEvent = vi.fn(async () => ({ joinToken: 'replacement-join-token', writeTo: { carrier: 'cart_attribute' as const, key: '__aisles_join' as const }, background }));
		const options = { fetcher: stub.fetcher, identity, request, requestHook: { cartEvent }, context: { waitUntil: vi.fn() } };
		const first = await cartFor(jar as never, openhourBrand, environment, new Headers(), options);
		expect(first.cart?.contractPricing).toBe(true);
		await cartFor(jar as never, openhourBrand, environment, new Headers(), options);
		const mutations = stub.calls.filter((call) => String(call.body).includes('cartBuyerIdentityUpdate'));
		expect(mutations).toHaveLength(1);
		expect(cartEvent).toHaveBeenCalledTimes(1);
		expect(cartEvent).toHaveBeenCalledWith(request, 'secret-cart');
		const attributeCalls = stub.calls.filter((call) => String(call.body).includes('cartAttributesUpdate'));
		expect(attributeCalls).toHaveLength(1);
		expect(JSON.parse(String(attributeCalls[0]!.body)).variables).toEqual({ id: 'gid://shopify/Cart/secret-cart?key=very-secret', attributes: [{ key: '__aisles_join', value: 'replacement-join-token' }] });
	});

	it('does not attach or relink a cart that already carries the buyer location', async () => {
		const stub = fake({ buyerLocationId: 'company-location-id' });
		const jar = cookies({ [CART_COOKIE]: 'gid://shopify/Cart/existing-cart?key=private' });
		const cartEvent = vi.fn();
		await cartFor(jar as never, openhourBrand, { SHOPIFY_OPENHOUR_STORE_DOMAIN: 'existing-cart-shop.example', SHOPIFY_OPENHOUR_STOREFRONT_PRIVATE_TOKEN: 'token' }, new Headers(), { fetcher: stub.fetcher, identity: { customerAccessToken: 'customer-access-token', companyLocationId: 'company-location-id' }, request: new Request('https://shop.example/bag'), requestHook: { cartEvent } });
		expect(stub.calls.filter((call) => String(call.body).includes('cartBuyerIdentityUpdate'))).toHaveLength(0);
		expect(stub.calls.filter((call) => String(call.body).includes('cartAttributesUpdate'))).toHaveLength(0);
		expect(cartEvent).not.toHaveBeenCalled();
	});

	it('keeps the bag working when the replacement cart link cannot be recorded', async () => {
		const stub = fake();
		const jar = cookies({ [CART_COOKIE]: 'gid://shopify/Cart/existing-cart?key=private' });
		const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		await expect(cartFor(jar as never, openhourBrand, { SHOPIFY_OPENHOUR_STORE_DOMAIN: 'existing-cart-shop.example', SHOPIFY_OPENHOUR_STOREFRONT_PRIVATE_TOKEN: 'token' }, new Headers(), { fetcher: stub.fetcher, identity: { customerAccessToken: 'customer-access-token', companyLocationId: 'company-location-id' }, request: new Request('https://shop.example/bag'), requestHook: { cartEvent: async () => { throw new Error('edge down'); } } })).resolves.toMatchObject({ cart: { contractPricing: true } });
		expect(jar.get(CART_COOKIE)).toBe('gid://shopify/Cart/existing-cart?key=private');
		expect(errorLog).toHaveBeenCalledWith(JSON.stringify({ message: 'aisles cart join skipped', reasonCode: 'cart_event_failed' }));
	});

	it('does not send buyer identity without a location or for another brand', async () => {
		const session = { accessToken: 'customer-access-token', idToken: 'id-token', refreshToken: 'refresh-token', expiresAt: Date.now() + 60_000, companyLocationId: 'company-location-id' };
		const withoutLocation = cartBuyerIdentity(openhourBrand, { configured: true, session: { ...session, companyLocationId: null }, secret: null, clientId: null, clientSecret: null });
		const anotherBrand = cartBuyerIdentity(kibbleBrand, { configured: true, session, secret: null, clientId: null, clientSecret: null });
		expect(withoutLocation).toBeNull();
		expect(anotherBrand).toBeNull();
		for (const [brand, storefront, identity] of [[openhourBrand, { SHOPIFY_OPENHOUR_STORE_DOMAIN: 'without-location-shop.example', SHOPIFY_OPENHOUR_STOREFRONT_PRIVATE_TOKEN: 'token' }, withoutLocation], [kibbleBrand, { SHOPIFY_STORE_DOMAIN: 'another-brand-shop.example', SHOPIFY_STOREFRONT_PRIVATE_TOKEN: 'token' }, anotherBrand]] as const) {
			const stub = fake();
			await createCartClient(brand, storefront, new Headers(), stub.fetcher, identity).create('harbor-harvest', 1);
			const create = stub.calls.find((call) => String(call.body).includes('cartCreate'))!;
			expect(JSON.parse(String(create.body)).variables).not.toHaveProperty('buyerIdentity');
		}
	});

	it('leaves an existing cart alone when the request has no buyer identity', async () => {
		const stub = fake();
		const jar = cookies({ [CART_COOKIE]: 'gid://shopify/Cart/existing-cart?key=private' });
		const result = await cartFor(jar as never, kibbleBrand, { SHOPIFY_STORE_DOMAIN: 'no-identity-shop.example', SHOPIFY_STOREFRONT_PRIVATE_TOKEN: 'token' }, new Headers(), { fetcher: stub.fetcher });
		expect(result.cart).not.toBeNull();
		expect(stub.calls.filter((call) => String(call.body).includes('cartBuyerIdentityUpdate'))).toHaveLength(0);
	});

	it('threads the request identity through a product add', async () => {
		const stub = fake();
		const product = openhourBrand.catalog.productsInCategory(openhourBrand.catalog.categories()[0]!.slug)![0]!;
		const identity = { customerAccessToken: 'customer-access-token', companyLocationId: 'company-location-id' };
		vi.stubGlobal('fetch', stub.fetcher);
		await productActions.add({ params: { slug: product.slug }, request: formRequest({ quantity: '1' }), cookies: cookies(), platform: pageEnvironment({ SHOPIFY_OPENHOUR_STORE_DOMAIN: 'product-add-shop.example', SHOPIFY_OPENHOUR_STOREFRONT_PRIVATE_TOKEN: 'token' }), locals: { brand: openhourBrand, cartBuyerIdentity: identity } } as never);
		const create = stub.calls.find((call) => String(call.body).includes('cartCreate'))!;
		expect(JSON.parse(String(create.body)).variables).toMatchObject({ buyerIdentity: identity });
	});

	it('exposes only the contract-pricing flag to the bag page and renders its note conditionally', async () => {
		const stub = fake({ buyerLocationId: 'company-location-id' });
		const jar = cookies({ [CART_COOKIE]: 'gid://shopify/Cart/existing-cart?key=private' });
		vi.stubGlobal('fetch', stub.fetcher);
		const loaded = await bagLoad({ cookies: jar, request: new Request('https://shop.example/bag'), platform: pageEnvironment({ SHOPIFY_OPENHOUR_STORE_DOMAIN: 'bag-pricing-shop.example', SHOPIFY_OPENHOUR_STOREFRONT_PRIVATE_TOKEN: 'token' }), locals: { brand: openhourBrand } } as never);
		expect(loaded.cart).toMatchObject({ contractPricing: true });
		expect(JSON.stringify(loaded)).not.toContain('company-location-id');
		expect(renderBag(loaded)).toContain("Showing your location's prices and terms.");
		expect(renderBag({ ...loaded, cart: { ...loaded.cart!, contractPricing: false } })).not.toContain("Showing your location's prices and terms.");
	});

	it("shows each line with its own brand's product art, not another brand's", async () => {
		const stub = fake({ handle: 'harbor-12oz-hot-cups' });
		const jar = cookies({ [CART_COOKIE]: 'gid://shopify/Cart/existing-cart?key=private' });
		vi.stubGlobal('fetch', stub.fetcher);
		const loaded = await bagLoad({ cookies: jar, request: new Request('https://shop.example/bag'), platform: pageEnvironment({ SHOPIFY_OPENHOUR_STORE_DOMAIN: 'bag-art-shop.example', SHOPIFY_OPENHOUR_STOREFRONT_PRIVATE_TOKEN: 'token' }), locals: { brand: openhourBrand } } as never);
		expect(loaded.cart!.lines[0]).toMatchObject({ image: '/openhour-catalog/harbor-12oz-hot-cups.svg', imageAlt: 'Illustrated stack of twelve ounce hot cups' });
		expect(renderBag({ ...loaded, brand: 'openhour' })).toContain('src="/openhour-catalog/harbor-12oz-hot-cups.svg"');
	});

	it('creates, adds, updates, removes and sends both private headers', async () => {
		const stub = fake(); const client = createCartClient(kibbleBrand, env, new Headers({ 'CF-Connecting-IP': '203.0.113.4' }), stub.fetcher);
		await client.create('harbor-harvest', 1); await client.add('gid://shopify/Cart/secret-cart', 'harbor-harvest', 1); await client.update('gid://shopify/Cart/secret-cart', 'gid://shopify/CartLine/1', 2); await client.remove('gid://shopify/Cart/secret-cart', 'gid://shopify/CartLine/1');
		expect(stub.calls).toHaveLength(5); for (const call of stub.calls) { const headers = new Headers(call.headers); expect(headers.get('Shopify-Storefront-Private-Token')).toBe('token'); expect(headers.get('Shopify-Storefront-Buyer-IP')).toBe('203.0.113.4'); }
	});
	it('surfaces Shopify user errors as plain errors', async () => {
		const stub = fake({ userError: true }); const client = createCartClient(kibbleBrand, env, new Headers(), stub.fetcher);
		await expect(client.create('harbor-harvest', 1)).rejects.toThrow('No stock');
	});

	it.each([
		[kibbleBrand, 'kibble-and-co.myshopify.com', 'kibble-token'],
		[kettlewickBrand, 'aisles-lifestyle.myshopify.com', 'kettlewick-token'],
		[openhourBrand, 'aisles-trade.myshopify.com', 'openhour-token'],
	] as const)('uses the selected brand Shopify store and token', async (brand, domain, token) => {
		const stub = fake();
		const client = createCartClient(brand, {
			SHOPIFY_STORE_DOMAIN: 'kibble-and-co.myshopify.com', SHOPIFY_STOREFRONT_PRIVATE_TOKEN: 'kibble-token',
			SHOPIFY_KETTLEWICK_STORE_DOMAIN: 'aisles-lifestyle.myshopify.com', SHOPIFY_KETTLEWICK_STOREFRONT_PRIVATE_TOKEN: 'kettlewick-token',
			SHOPIFY_OPENHOUR_STORE_DOMAIN: 'aisles-trade.myshopify.com', SHOPIFY_OPENHOUR_STOREFRONT_PRIVATE_TOKEN: 'openhour-token',
		}, new Headers(), stub.fetcher);
		await client.create('harbor-harvest', 1);
		expect(stub.urls).toEqual([`https://${domain}/api/2026-07/graphql.json`, `https://${domain}/api/2026-07/graphql.json`]);
		for (const call of stub.calls) expect(new Headers(call.headers).get('Shopify-Storefront-Private-Token')).toBe(token);
	});

	it('does not make a Kettlewick cart available through Kibble credentials', () => {
		const kibbleOnly = { SHOPIFY_STORE_DOMAIN: 'kibble-and-co.myshopify.com', SHOPIFY_STOREFRONT_PRIVATE_TOKEN: 'kibble-token' };
		const request = vi.fn();
		expect(cartAvailable(kettlewickBrand, kibbleOnly)).toBe(false);
		expect(() => createCartClient(kettlewickBrand, kibbleOnly, new Headers(), request as never)).toThrow('The bag is unavailable right now.');
		expect(request).not.toHaveBeenCalled();
	});

	it('creates one cart, then adds to that cart in the same session', async () => {
		const stub = fake(); const jar = cookies();
		await addToBag(jar as never, env, new Request('https://shop.example/'), 'harbor-harvest', 1, { fetcher: stub.fetcher });
		await addToBag(jar as never, env, new Request('https://shop.example/'), 'harbor-harvest', 1, { fetcher: stub.fetcher });
		const queries = stub.calls.map((call) => JSON.parse(String(call.body)).query as string);
		expect(queries.filter((query) => query.includes('cartCreate'))).toHaveLength(1);
		expect(queries.filter((query) => query.includes('cartLinesAdd'))).toHaveLength(1);
	});

	it('mints one join token on the first add, writes it to the cart, and never mints again', async () => {
		const stub = fake(); const jar = cookies(); const background = Promise.resolve(); const waitUntil = vi.fn();
		const cartEvent = vi.fn(async () => ({ joinToken: 'aisles-join-token', writeTo: { carrier: 'cart_attribute' as const, key: '__aisles_join' as const }, background }));
		const request = new Request('https://shop.example/product/harbor-harvest');
		const options = { fetcher: stub.fetcher, requestHook: { cartEvent }, context: { waitUntil } };
		await addToBag(jar as never, env, request, 'harbor-harvest', 1, options);
		await addToBag(jar as never, env, request, 'harbor-harvest', 1, options);

		expect(cartEvent).toHaveBeenCalledTimes(1);
		expect(cartEvent).toHaveBeenCalledWith(request, 'secret-cart');
		const attributeCall = stub.calls.find((call) => String(call.body).includes('cartAttributesUpdate'))!;
		expect(JSON.parse(String(attributeCall.body)).variables).toEqual({
			id: 'gid://shopify/Cart/secret-cart?key=very-secret',
			attributes: [{ key: '__aisles_join', value: 'aisles-join-token' }]
		});
		expect(waitUntil).toHaveBeenCalledWith(background);
	});

	it('reports one in-session action for an add and a remove through waitUntil', async () => {
		const stub = fake(); const jar = cookies(); const waitUntil = vi.fn();
		const sessionCartAction = vi.fn(async () => undefined);
		const request = new Request('https://shop.example/product/harbor-harvest');
		await addToBag(jar as never, env, request, 'harbor-harvest', 1, {
			fetcher: stub.fetcher,
			requestHook: { cartEvent: vi.fn(async () => null), sessionCartAction },
			context: { waitUntil }
		});
		reportSessionCartAction(env as never, request, 'remove', { requestHook: { sessionCartAction }, context: { waitUntil } });
		expect(sessionCartAction).toHaveBeenCalledTimes(2);
		expect(sessionCartAction).toHaveBeenNthCalledWith(1, request, 'add');
		expect(sessionCartAction).toHaveBeenNthCalledWith(2, request, 'remove');
		expect(waitUntil).toHaveBeenCalledTimes(2);
	});

	it('keeps the bag add when a cart event or cart attribute write fails', async () => {
		const request = new Request('https://shop.example/product/harbor-harvest');
		const throwingHook = { cartEvent: vi.fn(async () => { throw new Error('edge down'); }) };
		const eventFailure = cookies();
		await expect(addToBag(eventFailure as never, env, request, 'harbor-harvest', 1, { fetcher: fake().fetcher, requestHook: throwingHook })).resolves.toMatchObject({ totalQuantity: 1 });
		const attributeFailure = cookies();
		const linkedHook = { cartEvent: vi.fn(async () => ({ joinToken: 'aisles-join-token', writeTo: { carrier: 'cart_attribute' as const, key: '__aisles_join' as const }, background: Promise.resolve() })) };
		await expect(addToBag(attributeFailure as never, env, request, 'harbor-harvest', 1, { fetcher: fake({ attributeError: true }).fetcher, requestHook: linkedHook })).resolves.toMatchObject({ totalQuantity: 1 });
		expect(eventFailure.get(CART_COOKIE)).toContain('secret-cart');
		expect(attributeFailure.get(CART_COOKIE)).toContain('secret-cart');
	});

	it('extracts only the bare Shopify cart token', () => {
		expect(bareShopifyCartToken('gid://shopify/Cart/secret-cart?key=very-secret')).toBe('secret-cart');
		expect(bareShopifyCartToken('gid://shopify/Cart/secret-cart?key=very-secret&other=value')).toBeNull();
		expect(bareShopifyCartToken('secret-cart?key=very-secret')).toBeNull();
	});

	it('replaces a stale cart ID with a new cart and rewrites its cookies', async () => {
		const stale = 'gid://shopify/Cart/stale?key=expired'; const stub = fake({ unavailableCart: true }); const jar = cookies({ [CART_COOKIE]: stale, [BAG_COUNT_COOKIE]: '4' });
		const joinToken = 'aisles-join-token';
		await addToBag(jar as never, env, new Request('https://shop.example/'), 'harbor-harvest', 1, { fetcher: stub.fetcher, requestHook: { cartEvent: async () => ({ joinToken, writeTo: { carrier: 'cart_attribute', key: '__aisles_join' }, background: Promise.resolve() }) } });
		expect(jar.get(CART_COOKIE)).toBe('gid://shopify/Cart/secret-cart?key=very-secret');
		expect(jar.get(BAG_COUNT_COOKIE)).toBe('1');
		expect(jar.changes.some((change) => change.kind === 'delete' && change.name === CART_COOKIE)).toBe(true);
		expect(jar.changes.filter((change) => change.kind === 'set' && change.name === CART_COOKIE)).toHaveLength(1);
	});

	it('never renders a cart ID or its key in the product or bag HTML', async () => {
		const jar = cookies(); const stub = fake();
		await addToBag(jar as never, env, new Request('https://shop.example/'), 'harbor-harvest', 1, { fetcher: stub.fetcher });
		const id = jar.get(CART_COOKIE)!;
		vi.stubGlobal('fetch', stub.fetcher);
		const bag = await bagLoad({ cookies: jar, request: new Request('https://shop.example/bag'), platform: pageEnvironment(env), locals: kibbleLocals() } as never);
		const productData = productLoad({ params: { slug: product.slug }, cookies: jar, platform: pageEnvironment(env), locals: kibbleLocals() } as never);
		const productHtml = render(ProductDetailPage, { props: { ...productData, bagAvailable: true } }).body;
		const bagHtml = renderBag(bag);
		for (const html of [productHtml, bagHtml]) { expect(html).not.toContain(id); expect(html).not.toContain('very-secret'); }
		// A load's return value is serialized into the page for hydration, so it is page content too.
		for (const data of [JSON.stringify(bag), JSON.stringify(productData)]) {
			expect(data).not.toMatch(/gid:\/\/shopify|key=|very-secret|aisles-join-token|checkouts/);
		}
	});

	it('stores the cart securely and exposes only the total quantity to the count cookie', () => {
		const jar = cookies(); writeCart(jar as never, { id: 'gid://shopify/Cart/secret-cart?key=very-secret', totalQuantity: 3 });
		const cartCookie = jar.changes.find((change) => change.name === CART_COOKIE)!;
		const countCookie = jar.changes.find((change) => change.name === BAG_COUNT_COOKIE)!;
		expect(cartCookie).toMatchObject({ value: 'gid://shopify/Cart/secret-cart?key=very-secret', options: { httpOnly: true, secure: true, sameSite: 'lax' } });
		expect(countCookie).toMatchObject({ value: '3', options: { httpOnly: false, secure: true, sameSite: 'lax' } });
	});

	it('hides the add form and sends no request when the private token is absent', async () => {
		const withoutToken = { SHOPIFY_STORE_DOMAIN: 'shop.example', SHOPIFY_STOREFRONT_PRIVATE_TOKEN: undefined }; const request = vi.fn();
		const data = productLoad({ params: { slug: product.slug }, platform: pageEnvironment(withoutToken), locals: kibbleLocals() } as never);
		expect(render(ProductDetailPage, { props: data }).body).not.toContain('action="?/add"');
		const response = await productActions.add({ params: { slug: product.slug }, request: formRequest({ quantity: '1' }), cookies: cookies(), platform: pageEnvironment(withoutToken), fetch: request, locals: kibbleLocals() } as never);
		expect(response).toMatchObject({ status: 400, data: { message: 'The bag is unavailable right now.' } });
		expect(request).not.toHaveBeenCalled();
	});

	it('shows Shopify user and HTTP errors on the product page without throwing a 500', async () => {
		for (const stub of [fake({ userError: true }), fake({ status: 500 })]) {
			vi.stubGlobal('fetch', stub.fetcher);
			const response = await productActions.add({ params: { slug: product.slug }, request: formRequest({ quantity: '1' }), cookies: cookies(), platform: pageEnvironment(env), fetch: stub.fetcher, locals: kibbleLocals() } as never);
			expect(response).toMatchObject({ status: 400, data: { message: expect.any(String) } });
			const html = render(ProductDetailPage, { props: { product, category, relatedProducts: relatedProducts(product), bagAvailable: true, form: (response as any).data } }).body;
			expect(html).toContain('role="alert"');
			expect(html).toContain((response as any).data.message);
		}
	});

	it('renders a named, linked add confirmation in the server response', async () => {
		const stub = fake();
		vi.stubGlobal('fetch', stub.fetcher);
		const response = await productActions.add({ params: { slug: product.slug }, request: formRequest({ quantity: '2' }), cookies: cookies(), platform: pageEnvironment(env), fetch: stub.fetcher, locals: kibbleLocals() } as never);
		expect(response).toMatchObject({ added: { quantity: 2, title: 'Harbor Harvest Recipe' } });
		const html = render(ProductDetailPage, { props: { product, category, relatedProducts: relatedProducts(product), bagAvailable: true, form: response as never } }).body;
		expect(html).toContain('role="status"');
		expect(html).toContain('2 × Harbor Harvest Recipe added to your bag.');
		expect(html).toContain('<a href="/bag">View bag</a>');
		expect(html.indexOf('2 × Harbor Harvest Recipe added to your bag.')).toBeLessThan(html.indexOf('Breadcrumb'));
	});

	it('redirects checkout to the current Shopify URL and leaves an empty bag on the page', async () => {
		const stub = fake({ checkoutUrl: 'https://shop.example/checkouts/current-token' }); const jar = cookies({ [CART_COOKIE]: 'gid://shopify/Cart/secret-cart?key=very-secret' });
		vi.stubGlobal('fetch', stub.fetcher);
		await expect(bagActions.checkout({ cookies: jar, request: new Request('https://shop.example/bag'), platform: pageEnvironment(env), fetch: stub.fetcher, locals: kibbleLocals() } as never)).rejects.toMatchObject({ status: 303, location: 'https://shop.example/checkouts/current-token' });
		await expect(bagActions.checkout({ cookies: cookies(), request: new Request('https://shop.example/bag'), platform: pageEnvironment(env), fetch: stub.fetcher, locals: kibbleLocals() } as never)).resolves.toMatchObject({ status: 400, data: { message: 'Your bag is empty.' } });
	});

	it('tells the shopper, before checkout, that the demo store asks for a password', async () => {
		const stub = fake(); const jar = cookies();
		await addToBag(jar as never, env, new Request('https://shop.example/'), 'harbor-harvest', 1, { fetcher: stub.fetcher });
		vi.stubGlobal('fetch', stub.fetcher);
		const bagHtml = renderBag(await bagLoad({ cookies: jar, request: new Request('https://shop.example/bag'), platform: pageEnvironment(env), locals: kibbleLocals() } as never));
		expect(bagHtml).toContain('asks for a store password. We share it on request.');
		expect(bagHtml.indexOf('store password')).toBeLessThan(bagHtml.indexOf('Check out</button>'));
	});

	it('uses the catalog category for each bag routine label and omits an unknown product label', async () => {
		const stub = fake({ handle: 'soft-landing' }); const jar = cookies({ [CART_COOKIE]: 'gid://shopify/Cart/secret-cart?key=very-secret' });
		vi.stubGlobal('fetch', stub.fetcher);
		const loaded = await bagLoad({ cookies: jar, request: new Request('https://shop.example/bag'), platform: pageEnvironment(env), fetch: stub.fetcher, locals: kibbleLocals() } as never);
		const html = renderBag(loaded);
		expect(html).toContain('Small moments');
		const unknown = { ...loaded, cart: { ...loaded.cart!, lines: [{ ...loaded.cart!.lines[0]!, handle: 'unknown-product', routineName: null }] } };
		expect(renderBag(unknown)).not.toMatch(/<img[^>]*><div><p class="kc-reference-eyebrow">/);
	});

	it('titles the bag with the brand of the request', () => {
		const head = (brand: string) => render(BagPage, { props: { data: { brand, categories: [], cart: null } as any }, context: new Map([['__request__', { page: { form: null } }]]) }).head;
		expect(head('openhour')).toContain('Bag | Openhour Supply');
		expect(head('kibble')).toContain('Bag | Kibble &amp; Co.');
	});

	it('uses the header routine labels in the empty bag and keeps bag lines connected to products', () => {
		const emptyBag = renderBag({ cart: null });
		const header = render(KibbleHeader, { props: { categories: categories() } }).body;
		for (const slug of ['dog-food', 'wellness', 'gear']) {
			const label = routineNameForCategory(slug).replace('&', '&amp;');
			expect(emptyBag).toContain(`>${label}</a>`);
			expect(header).toContain(`>${label}</a>`);
		}
		expect(emptyBag).not.toContain('Your routine');

		const bag = renderBag({ cart: { totalQuantity: 1, subtotal: 28, lines: [{ handle: 'harbor-harvest', title: 'Harbor Harvest Recipe', quantity: 1, unitPrice: 28, linePrice: 28, image: '/catalog/harbor-harvest.svg', imageAlt: 'Harbor Harvest Recipe', routineName: 'Mealtime' }] } });
		expect(bag).not.toContain('Your routine');
		expect(bag).toContain('<a class="kc-reference-bag__product-image" href="/product/harbor-harvest">');
		expect(bag).toContain('<img src="/catalog/harbor-harvest.svg" alt="Harbor Harvest Recipe"');
		expect(bag).toContain('<h2><a href="/product/harbor-harvest">Harbor Harvest Recipe</a></h2>');
		expect(bag).toContain('<button class="kc-reference-bag__update-button" type="submit">Update</button>');
	});
});
