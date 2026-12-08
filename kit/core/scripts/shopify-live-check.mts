// Live check for the Shopify connector against a real store: the catalog and order queries must be accepted by the
// Admin API itself, which the fake-fetch tests cannot prove (a Money-scalar price shape passed every fake test and
// failed live, 2026-09-28). Prints counts only; no credential or record content.
//
// SHOP=kibble-and-co.myshopify.com \
// CID=$(op read 'op://<vault>/<item>/client_id') \
// CS=$(op read 'op://<vault>/<item>/client_secret') \
// SPT=$(op read 'op://<vault>/<item>/storefront_private_token') \
// npx tsx scripts/shopify-live-check.mts
//
// With JOIN=<token> CART_TOKEN=<bare cart token> from a test order placed through the headless checkout, it also checks
// that order's join: the token and cart token arrived and the channel handle maps to 'storefront'. The first test order
// (#1001, 2026-09-28) caught a channel read that counted every headless order as 'other'.
import { ShopifyConnector } from '../src/connectors/shopify/index.ts';

const required = ['SHOP', 'CID', 'CS', 'SPT'] as const;
const missing = required.filter((name) => !process.env[name]);
if (missing.length > 0) throw new Error(`missing ${missing.join(', ')}`);

const connector = new ShopifyConnector({
  shop: process.env.SHOP!, clientId: process.env.CID!, clientSecret: process.env.CS!, storefrontPrivateToken: process.env.SPT!,
  apiVersion: '2026-07', fetch: globalThis.fetch.bind(globalThis), clock: { now: () => Date.now() },
  config: { currency: 'USD', priceBands: { budgetBelow: 2000, midBelow: 5000, premiumBelow: 10000 }, attributes: {}, storefrontChannel: 'headless' },
});
let products = 0; for await (const _ of connector.catalogSnapshot('live-check')) products += 1;
let orders = 0;
let testOrder: { joinToken: boolean; cartKey: boolean; channel: string } | null = null;
for await (const order of connector.ordersSince('2026-01-01T00:00:00Z')) {
  orders += 1;
  if (process.env.JOIN && order.joinToken === process.env.JOIN) {
    testOrder = { joinToken: true, cartKey: order.cartKey === process.env.CART_TOKEN, channel: order.channel };
  }
}
console.log(JSON.stringify({ catalogSnapshot: `ok, ${products} products`, ordersSince: `ok, ${orders} orders`, ...(process.env.JOIN ? { testOrder } : {}) }));
if (process.env.JOIN && (!testOrder || !testOrder.cartKey || testOrder.channel !== 'storefront')) process.exitCode = 1;
