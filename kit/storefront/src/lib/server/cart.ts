import type { Brand } from '$lib/brands/types.js';
import type { CustomerAccountState } from './customer-account.js';

export type CartLine = { id: string; handle: string; title: string; quantity: number; unitPrice: number; linePrice: number };
export type Cart = { id: string; lines: CartLine[]; totalQuantity: number; subtotal: number; checkoutUrl: string; contractPricing: boolean };
export type CartBuyerIdentity = { customerAccessToken: string; companyLocationId: string };
export type CartEnvironment = Record<string, string | undefined>;
export type CartFetch = typeof fetch;

const variants = new Map<string, string>();
const buyerLocation = Symbol('buyerLocation');
type InternalCart = Cart & { [buyerLocation]: string | null };
const cartFields = `id checkoutUrl totalQuantity buyerIdentity { purchasingCompany { location { id } } } cost { subtotalAmount { amount } } lines(first: 50) { nodes { id quantity cost { totalAmount { amount } } merchandise { ... on ProductVariant { id product { handle title } price { amount } } } } }`;
const asCart = (cart: any): InternalCart => {
	const locationId = cart.buyerIdentity?.purchasingCompany?.location?.id ?? null;
	return { id: cart.id, checkoutUrl: cart.checkoutUrl, totalQuantity: cart.totalQuantity, contractPricing: locationId !== null, subtotal: Number(cart.cost.subtotalAmount.amount), lines: cart.lines.nodes.map((line: any) => ({ id: line.id, handle: line.merchandise.product.handle, title: line.merchandise.product.title, quantity: line.quantity, unitPrice: Number(line.merchandise.price.amount), linePrice: Number(line.cost.totalAmount.amount) })), [buyerLocation]: locationId };
};

export class CartError extends Error {}
export function shopifyCartSettings(brand: Pick<Brand, 'shopify'>, env: CartEnvironment) {
	const domain = env[brand.shopify.domainEnv];
	const storefrontToken = env[brand.shopify.storefrontTokenEnv];
	return domain && storefrontToken ? { domain, storefrontToken } : null;
}
export function cartAvailable(brand: Pick<Brand, 'shopify'>, env: CartEnvironment) { return shopifyCartSettings(brand, env) !== null; }
export function buyerIp(headers: Headers) { return headers.get('CF-Connecting-IP') ?? ''; }
export function cartBuyerIdentity(brand: Pick<Brand, 'id'>, account: CustomerAccountState): CartBuyerIdentity | null {
	const session = account.session;
	return brand.id === 'openhour' && session?.companyLocationId ? { customerAccessToken: session.accessToken, companyLocationId: session.companyLocationId } : null;
}
export function cartHasBuyerLocation(cart: Cart, identity: CartBuyerIdentity): boolean {
	return (cart as InternalCart)[buyerLocation] === identity.companyLocationId;
}

export function createCartClient(brand: Pick<Brand, 'shopify'>, env: CartEnvironment, requestHeaders: Headers, fetcher: CartFetch = fetch, identity: CartBuyerIdentity | null = null) {
	const settings = shopifyCartSettings(brand, env);
	if (settings === null) throw new CartError('The bag is unavailable right now.');
	const endpoint = `https://${settings.domain}/api/2026-07/graphql.json`;
	const request = async (query: string, variables: Record<string, unknown> = {}) => {
		const response = await fetcher(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', 'Shopify-Storefront-Private-Token': settings.storefrontToken, 'Shopify-Storefront-Buyer-IP': buyerIp(requestHeaders) }, body: JSON.stringify({ query, variables }) });
		if (!response.ok) throw new CartError('The bag could not be updated. Please try again.');
		const body = await response.json() as any;
		if (body.errors?.length) throw new CartError('The bag could not be updated. Please try again.');
		return body.data;
	};
	const result = (payload: any) => { if (payload.userErrors?.length) throw new CartError(payload.userErrors[0].message); if (!payload.cart) throw new CartError('The bag could not be updated. Please try again.'); return asCart(payload.cart); };
	const variantFor = async (handle: string) => {
		const cacheKey = `${settings.domain}:${handle}`;
		if (variants.has(cacheKey)) return variants.get(cacheKey)!;
		const data = await request(`query Product($handle: String!) { product(handle: $handle) { variants(first: 1) { nodes { id } } } }`, { handle });
		const id = data.product?.variants.nodes[0]?.id;
		if (!id) throw new CartError('This product is not available right now.'); variants.set(cacheKey, id); return id;
	};
	return {
		read: async (id: string) => { const data = await request(`query Cart($id: ID!) { cart(id: $id) { ${cartFields} } }`, { id }); return data.cart ? asCart(data.cart) : null; },
		create: async (handle: string, quantity: number) => { const merchandiseId = await variantFor(handle); const data = await request(`mutation Create($lines: [CartLineInput!]!, $buyerIdentity: CartBuyerIdentityInput) { cartCreate(input: { lines: $lines, buyerIdentity: $buyerIdentity }) { cart { ${cartFields} } userErrors { message } } }`, { lines: [{ merchandiseId, quantity }], ...(identity ? { buyerIdentity: identity } : {}) }); return result(data.cartCreate); },
		attachBuyerIdentity: async (id: string) => identity === null ? null : result((await request(`mutation BuyerIdentity($id: ID!, $buyerIdentity: CartBuyerIdentityInput!) { cartBuyerIdentityUpdate(cartId: $id, buyerIdentity: $buyerIdentity) { cart { ${cartFields} } userErrors { message } } }`, { id, buyerIdentity: identity })).cartBuyerIdentityUpdate),
		attributes: async (id: string, attributes: { key: string; value: string }[]) => result((await request(`mutation Attributes($id: ID!, $attributes: [AttributeInput!]!) { cartAttributesUpdate(cartId: $id, attributes: $attributes) { cart { ${cartFields} } userErrors { message } } }`, { id, attributes })).cartAttributesUpdate),
		add: async (id: string, handle: string, quantity: number) => { const merchandiseId = await variantFor(handle); const data = await request(`mutation Add($id: ID!, $lines: [CartLineInput!]!) { cartLinesAdd(cartId: $id, lines: $lines) { cart { ${cartFields} } userErrors { message } } }`, { id, lines: [{ merchandiseId, quantity }] }); return result(data.cartLinesAdd); },
		update: async (id: string, lineId: string, quantity: number) => result((await request(`mutation Update($id: ID!, $lines: [CartLineUpdateInput!]!) { cartLinesUpdate(cartId: $id, lines: $lines) { cart { ${cartFields} } userErrors { message } } }`, { id, lines: [{ id: lineId, quantity }] })).cartLinesUpdate),
		remove: async (id: string, lineId: string) => result((await request(`mutation Remove($id: ID!, $lines: [ID!]!) { cartLinesRemove(cartId: $id, lineIds: $lines) { cart { ${cartFields} } userErrors { message } } }`, { id, lines: [lineId] })).cartLinesRemove)
	};
}
