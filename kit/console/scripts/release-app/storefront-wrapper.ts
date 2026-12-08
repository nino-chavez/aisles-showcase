// Harness-only wrapper around the REAL built Storefront worker (a scratch copy of the Storefront source, built with its own
// `vite build`). It changes nothing in the application. It adds three labelled test facilities and an outbound ledger:
//   1. TEST CLOCK  - the same explicit Date offset the local edge uses (set through /__acceptance/clock).
//   2. EDGE ROUTE  - requests to http://aisles-edge.local go to the local edge worker over a service binding.
//   3. SHOPIFY CART RESPONSES (controlled provider) - the offline sandbox has no Shopify store, so the Storefront's own bag route
//      talks to an in-memory GraphQL stand-in. The bag route, its cart-link event and the join attribute are the real code;
//      the external Shopify service and checkout are NOT exercised.
// Every other outbound request is refused and counted, so a receipt can show nothing left localhost.
import storefront from '../../.artifacts/storefront-copy/.svelte-kit/cloudflare/_worker.js';

const RealDate = Date;
let clockOffsetMs = 0;
let clockInstalled = false;
function setTestClock(offsetMs: number) {
	clockOffsetMs = offsetMs;
	if (clockInstalled) return;
	clockInstalled = true;
	class TestDate extends RealDate {
		constructor(...args: unknown[]) { if (args.length === 0) super(RealDate.now() + clockOffsetMs); else super(...(args as [string])); }
		static override now() { return RealDate.now() + clockOffsetMs; }
	}
	globalThis.Date = TestDate as unknown as DateConstructor;
}

type Cart = { id: string; lines: { id: string; merchandiseId: string; quantity: number }[]; attributes: { key: string; value: string }[] };
const carts = new Map<string, Cart>();
const outbound = { refused: [] as string[], edge: 0, shopifyStub: 0 };
let current: { EDGE: { fetch(request: Request): Promise<Response> } } | null = null;

const handleOf = (merchandiseId: string) => merchandiseId.replace('gid://shopify/ProductVariant/', '');
function cartPayload(cart: Cart) {
	const lines = cart.lines.map(line => ({ id: line.id, quantity: line.quantity, cost: { totalAmount: { amount: (25 * line.quantity).toFixed(2) } }, merchandise: { id: line.merchandiseId, product: { handle: handleOf(line.merchandiseId), title: handleOf(line.merchandiseId) }, price: { amount: '25.00' } } }));
	const total = cart.lines.reduce((sum, line) => sum + line.quantity, 0);
	return { id: cart.id, checkoutUrl: `https://stub.invalid/checkout/${cart.id}`, totalQuantity: total, buyerIdentity: null, cost: { subtotalAmount: { amount: (25 * total).toFixed(2) } }, lines: { nodes: lines } };
}
function shopifyStub(query: string, variables: Record<string, any>) {
	outbound.shopifyStub++;
	const ok = (key: string, cart: Cart) => Response.json({ data: { [key]: { cart: cartPayload(cart), userErrors: [] } } });
	if (/product\(handle/.test(query)) return Response.json({ data: { product: { variants: { nodes: [{ id: `gid://shopify/ProductVariant/${variables.handle}` }] } } } });
	if (/cartCreate/.test(query)) { const cart: Cart = { id: `gid://shopify/Cart/${crypto.randomUUID()}`, lines: [], attributes: [] }; for (const line of variables.lines ?? []) cart.lines.push({ id: `gid://shopify/CartLine/${crypto.randomUUID()}`, merchandiseId: line.merchandiseId, quantity: line.quantity }); carts.set(cart.id, cart); return ok('cartCreate', cart); }
	const cart = carts.get(variables.id);
	if (!cart) return Response.json({ data: { cart: null, cartLinesAdd: { cart: null, userErrors: [{ message: 'The bag could not be found.' }] } } });
	if (/cartLinesAdd/.test(query)) { for (const line of variables.lines) cart.lines.push({ id: `gid://shopify/CartLine/${crypto.randomUUID()}`, merchandiseId: line.merchandiseId, quantity: line.quantity }); return ok('cartLinesAdd', cart); }
	if (/cartLinesUpdate/.test(query)) { for (const line of variables.lines) { const found = cart.lines.find(item => item.id === line.id); if (found) found.quantity = line.quantity; } return ok('cartLinesUpdate', cart); }
	if (/cartLinesRemove/.test(query)) { cart.lines = cart.lines.filter(item => !variables.lines.includes(item.id)); return ok('cartLinesRemove', cart); }
	if (/cartAttributesUpdate/.test(query)) { for (const attribute of variables.attributes) { cart.attributes = cart.attributes.filter(item => item.key !== attribute.key); cart.attributes.push(attribute); } return ok('cartAttributesUpdate', cart); }
	if (/cartBuyerIdentityUpdate/.test(query)) return ok('cartBuyerIdentityUpdate', cart);
	if (/query Cart/.test(query)) return Response.json({ data: { cart: cartPayload(cart) } });
	return Response.json({ errors: [{ message: 'stand-in does not implement this query' }] });
}

const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
	const request = new Request(input as RequestInfo, init);
	const url = new URL(request.url);
	if (url.hostname === 'aisles-edge.local' && current) { outbound.edge++; return current.EDGE.fetch(new Request(`https://edge.local${url.pathname}${url.search}`, request)); }
	if (url.hostname.endsWith('.myshopify.com') && url.pathname.endsWith('/graphql.json')) { const body = await request.json() as { query: string; variables?: Record<string, any> }; return shopifyStub(body.query, body.variables ?? {}); }
	outbound.refused.push(url.hostname);
	throw new TypeError(`outbound request refused by the release harness: ${url.hostname}`);
}) as typeof fetch;
void realFetch;

export default {
	async fetch(request: Request, env: Record<string, unknown>, ctx: ExecutionContext) {
		current = env as never;
		(globalThis as { __AISLES_BRAND_CLIENT_ID?: string }).__AISLES_BRAND_CLIENT_ID = String(env.AISLES_BRAND_CLIENT_ID ?? '');
		const url = new URL(request.url);
		if (url.pathname === '/__acceptance/clock' && request.method === 'POST') {
			const { offsetMs } = await request.json() as { offsetMs: number };
			setTestClock(offsetMs); return Response.json({ offsetMs: clockOffsetMs, now: new Date().toISOString() });
		}
		if (url.pathname === '/__acceptance/carts') return Response.json([...carts.values()].map(cart => ({ id: cart.id, attributes: cart.attributes, quantity: cart.lines.reduce((sum, line) => sum + line.quantity, 0) })));
		if (url.pathname === '/__acceptance/outbound') return Response.json({ ...outbound, carts: carts.size, offsetMs: clockOffsetMs });
		return (storefront as { fetch(request: Request, env: unknown, ctx: ExecutionContext): Promise<Response> }).fetch(request, env, ctx);
	},
};
