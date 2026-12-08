import { attributesFor, decimalToMinorUnits, priceBandFor } from '../../contracts/commerce-connector.js';
import type { CommerceConnector, ConnectorConfig, OrderFacts, PlatformEvent, ProductFacts } from '../../contracts/commerce-connector.js';

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ShopifyConnectorOptions {
  shop: string;
  clientId: string;
  clientSecret: string;
  storefrontPrivateToken: string;
  apiVersion: string;
  config: ConnectorConfig;
  fetch: Fetch;
  clock: { now(): number };
}

interface AdminProduct {
  id: string;
  productType: string;
  vendor: string;
  tags: string[];
  collections: { nodes: { handle: string }[] };
  variants: { nodes: { price: string; availableForSale: boolean }[] };
}

interface Token { value: string; refreshAt: number; }
// In the Admin API a variant's price is a Money scalar (a decimal string) in the shop's currency, not a MoneyV2
// object, so the currency is read once from the shop (verified against the live API, 2026-09-28).
interface CatalogData { shop: { currencyCode: string }; products: { nodes: AdminProduct[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }; }
interface AdminOrder {
  id: string;
  createdAt: string;
  currentTotalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  cancelledAt: string | null;
  displayFinancialStatus: string;
  sourceName: string;
  channelInformation: { channelDefinition: { handle: string } | null } | null;
  cartToken: string | null;
  customAttributes: { key: string; value: string }[];
}
interface CartData { cart: { id: string; attributes: { key: string; value: string }[] } | null; }

// A Storefront cart ID is gid://shopify/Cart/<token>?key=<secret>. The order reports only <token> as cartToken, so the
// cart's key is the bare token: it is the value an order can join on, and the access secret never leaves the connector.
function cartTokenOf(cartId: string): string {
  const match = /^gid:\/\/shopify\/Cart\/([^?]+)/.exec(cartId);
  if (!match) throw new Error('Shopify cart ID has an unexpected shape');
  return match[1]!;
}

function bytesToBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function equalConstantTime(expected: string, actual: string): boolean {
  let difference = expected.length ^ actual.length;
  const length = Math.max(expected.length, actual.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (expected.charCodeAt(index) || 0) ^ (actual.charCodeAt(index) || 0);
  }
  return difference === 0;
}

export class ShopifyConnector implements CommerceConnector {
  readonly platform = 'shopify';
  readonly version: string;
  private token: Token | null = null;
  private tokenRequest: Promise<Token> | null = null;

  constructor(private readonly options: ShopifyConnectorOptions) {
    this.version = options.apiVersion;
  }

  async *catalogSnapshot(_clientId: string): AsyncIterable<ProductFacts> {
    let cursor: string | null = null;
    do {
      const data: CatalogData = await this.adminGraphql<CatalogData>(CATALOG_QUERY, { cursor });
      // A shop priced in another currency than the configuration yields nothing, rather than mis-banded prices.
      if (data.shop.currencyCode !== this.options.config.currency) return;
      for (const product of data.products.nodes) {
        const facts = this.productFacts(product);
        if (facts) yield facts;
      }
      if (!data.products.pageInfo.hasNextPage) break;
      cursor = data.products.pageInfo.endCursor;
      if (cursor === null) throw new Error('Shopify catalog page has no end cursor');
    } while (true);
  }

  async verifyWebhook(request: Request): Promise<PlatformEvent | null> {
    const signature = request.headers.get('X-Shopify-Hmac-SHA256');
    const shop = request.headers.get('X-Shopify-Shop-Domain');
    const dedupeKey = request.headers.get('X-Shopify-Webhook-Id');
    const topic = request.headers.get('X-Shopify-Topic');
    if (!signature || !shop || !dedupeKey || !topic || shop !== this.options.shop) return null;
    const body = await request.text();
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(this.options.clientSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const expected = bytesToBase64(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))));
    if (!equalConstantTime(expected, signature)) return null;
    let payload: { admin_graphql_api_id?: unknown };
    try { payload = JSON.parse(body) as { admin_graphql_api_id?: unknown }; } catch { return null; }
    // The global ID, the same form catalogSnapshot yields as ProductFacts.id (gid://shopify/Product/...). The payload's
    // numeric id would never match a catalog entry, so a change would never trigger its recompute.
    if (typeof payload.admin_graphql_api_id !== 'string' || !payload.admin_graphql_api_id.startsWith('gid://shopify/')) return null;
    return { platform: this.platform, topic, dedupeKey, shop, resourceId: payload.admin_graphql_api_id, receivedAt: new Date(this.options.clock.now()).toISOString() };
  }

  catalogChange(event: PlatformEvent): { kind: 'product' | 'category' | 'sku'; id: string } | null {
    return event.platform === this.platform && event.topic.startsWith('products/') ? { kind: 'product', id: event.resourceId } : null;
  }

  async cart(cartKey: string): Promise<{ key: string; joinToken: string | null }> {
    const data = await this.storefrontGraphql<CartData>(CART_QUERY, { cartKey });
    if (!data.cart) throw new Error('Shopify cart was not found');
    return { key: cartTokenOf(data.cart.id), joinToken: data.cart.attributes.find((attribute) => attribute.key === '__aisles_join')?.value ?? null };
  }

  async attachJoinToken(cartKey: string, token: string): Promise<void> {
    const data = await this.storefrontGraphql<CartData>(CART_QUERY, { cartKey });
    if (!data.cart) throw new Error('Shopify cart was not found');
    const existing = data.cart.attributes.find((attribute) => attribute.key === '__aisles_join')?.value;
    if (existing !== undefined) return;
    const attributes = [...data.cart.attributes, { key: '__aisles_join', value: token }];
    const result = await this.storefrontGraphql<{ cartAttributesUpdate: { userErrors: { field: string[] | null; message: string }[] } }>(CART_ATTRIBUTES_UPDATE, { cartKey: data.cart.id, attributes });
    if (result.cartAttributesUpdate.userErrors.length > 0) throw new Error(`Shopify cart update failed: ${result.cartAttributesUpdate.userErrors[0]!.message}`);
  }

  async order(ref: string): Promise<OrderFacts> {
    const data = await this.adminGraphql<{ order: AdminOrder | null }>(ORDER_QUERY, { ref });
    if (!data.order) throw new Error('Shopify order was not found');
    return this.orderFacts(data.order);
  }

  async *ordersSince(since: string): AsyncIterable<OrderFacts> {
    let cursor: string | null = null;
    do {
      const data: OrdersData = await this.adminGraphql<OrdersData>(ORDERS_SINCE_QUERY, { cursor, query: `created_at:>=${since}` });
      for (const order of data.orders.nodes) yield this.orderFacts(order);
      if (!data.orders.pageInfo.hasNextPage) break;
      cursor = data.orders.pageInfo.endCursor;
      if (cursor === null) throw new Error('Shopify orders page has no end cursor');
    } while (true);
  }

  private productFacts(product: AdminProduct): ProductFacts | null {
    const variants = product.variants.nodes;
    if (variants.length === 0) return null;
    const prices = variants.map((variant) => decimalToMinorUnits(variant.price));
    if (prices.some((price) => price === null)) return null;
    return {
      id: product.id,
      categories: product.collections.nodes.map((collection) => collection.handle),
      inStock: variants.some((variant) => variant.availableForSale),
      priceBand: priceBandFor(Math.min(...prices as number[]), this.options.config),
      attributes: attributesFor(product, this.options.config),
    };
  }

  private orderFacts(order: AdminOrder): OrderFacts {
    const value = decimalToMinorUnits(order.currentTotalPriceSet.shopMoney.amount);
    if (value === null) throw new Error('Shopify order total has unsupported precision');
    const joinToken = order.customAttributes.find((attribute) => attribute.key === '__aisles_join')?.value ?? null;
    return {
      ref: order.id,
      placedAt: order.createdAt,
      value,
      currency: order.currentTotalPriceSet.shopMoney.currencyCode,
      status: order.cancelledAt !== null ? 'cancelled' : order.displayFinancialStatus === 'REFUNDED' ? 'refunded' : 'placed',
      cartKey: order.cartToken,
      joinToken,
      channel: this.orderChannel(order),
    };
  }

  // The storefront is matched by channel handle: a headless storefront's order carries sourceName "channel:<id>", never
  // the channel's name (the live test order, 2026-09-28). Draft, point-of-sale and admin orders keep their sourceName.
  private orderChannel(order: AdminOrder): OrderFacts['channel'] {
    if (order.channelInformation?.channelDefinition?.handle === this.options.config.storefrontChannel) return 'storefront';
    const { sourceName } = order;
    if (sourceName === 'draft_order' || sourceName === 'shopify_draft_order') return 'draft';
    if (sourceName === 'pos') return 'pos';
    if (sourceName === 'shopify') return 'manual';
    return 'other';
  }

  private async adminGraphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const token = await this.adminToken();
    const response = await this.options.fetch(`https://${this.options.shop}/admin/api/${this.options.apiVersion}/graphql.json`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Shopify-Access-Token': token }, body: JSON.stringify({ query, variables }) });
    if (!response.ok) throw new Error(`Shopify Admin API returned ${response.status}`);
    const payload = await response.json() as { data?: T; errors?: unknown };
    if (!payload.data || payload.errors) throw new Error('Shopify Admin API returned GraphQL errors');
    return payload.data;
  }

  private async storefrontGraphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await this.options.fetch(`https://${this.options.shop}/api/${this.options.apiVersion}/graphql.json`, { method: 'POST', headers: { 'content-type': 'application/json', 'Shopify-Storefront-Private-Token': this.options.storefrontPrivateToken }, body: JSON.stringify({ query, variables }) });
    if (!response.ok) throw new Error(`Shopify Storefront API returned ${response.status}`);
    const payload = await response.json() as { data?: T; errors?: unknown };
    if (!payload.data || payload.errors) throw new Error('Shopify Storefront API returned GraphQL errors');
    return payload.data;
  }

  private async adminToken(): Promise<string> {
    if (this.token && this.options.clock.now() < this.token.refreshAt) return this.token.value;
    if (!this.tokenRequest) this.tokenRequest = this.requestToken();
    try { return (await this.tokenRequest).value; } finally { this.tokenRequest = null; }
  }

  private async requestToken(): Promise<Token> {
    const response = await this.options.fetch(`https://${this.options.shop}/admin/oauth/access_token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.options.clientId, client_secret: this.options.clientSecret }).toString() });
    if (!response.ok) throw new Error(`Shopify token request returned ${response.status}`);
    const payload = await response.json() as { access_token?: unknown; expires_in?: unknown };
    if (typeof payload.access_token !== 'string' || typeof payload.expires_in !== 'number' || payload.expires_in <= 0) throw new Error('Shopify token response is invalid');
    // Renew well before expiry, so no request sets off with a token that lapses in flight: five minutes early, or a
    // tenth of the lifetime for a short-lived token.
    const lifetimeMs = payload.expires_in * 1_000;
    const token = { value: payload.access_token, refreshAt: this.options.clock.now() + lifetimeMs - Math.min(300_000, lifetimeMs / 10) };
    this.token = token;
    return token;
  }
}

const CATALOG_QUERY = `query AislesCatalog($cursor: String) {
  shop { currencyCode }
  products(first: 100, after: $cursor) {
    nodes {
      id
      productType
      vendor
      tags
      collections(first: 250) { nodes { handle } }
      variants(first: 250) { nodes { price availableForSale } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const ORDER_FIELDS = `
  id
  createdAt
  currentTotalPriceSet { shopMoney { amount currencyCode } }
  cancelledAt
  displayFinancialStatus
  sourceName
  channelInformation { channelDefinition { handle } }
  cartToken
  customAttributes { key value }
`;

const ORDER_QUERY = `query AislesOrder($ref: ID!) { order(id: $ref) { ${ORDER_FIELDS} } }`;
const ORDERS_SINCE_QUERY = `query AislesOrdersSince($cursor: String, $query: String!) {
  orders(first: 100, after: $cursor, query: $query, sortKey: PROCESSED_AT) {
    nodes { ${ORDER_FIELDS} }
    pageInfo { hasNextPage endCursor }
  }
}`;
interface OrdersData { orders: { nodes: AdminOrder[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }; }

const CART_QUERY = `query AislesCart($cartKey: ID!) { cart(id: $cartKey) { id attributes { key value } } }`;
const CART_ATTRIBUTES_UPDATE = `mutation AislesCartAttributesUpdate($cartKey: ID!, $attributes: [AttributeInput!]!) {
  cartAttributesUpdate(cartId: $cartKey, attributes: $attributes) {
    userErrors { field message }
  }
}`;
