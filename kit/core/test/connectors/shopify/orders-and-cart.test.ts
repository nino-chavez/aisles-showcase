import { describe, expect, it } from 'vitest';

import type { ConnectorConfig } from '../../../src/contracts/commerce-connector.js';
import { ShopifyConnector } from '../../../src/connectors/shopify/index.js';

const config: ConnectorConfig = { currency: 'USD', priceBands: { budgetBelow: 1_000, midBelow: 5_000, premiumBelow: 10_000 }, attributes: {}, storefrontChannel: 'headless' };
const order = (overrides: Record<string, unknown> = {}) => ({ id: 'gid://shopify/Order/1', createdAt: '2026-09-28T12:00:00Z', currentTotalPriceSet: { shopMoney: { amount: '12.34', currencyCode: 'USD' } }, cancelledAt: null, displayFinancialStatus: 'PAID', sourceName: 'channel:17170494', channelInformation: { channelDefinition: { handle: 'headless' } }, cartToken: 'cart-token', customAttributes: [{ key: '__aisles_join', value: 'join-token' }], ...overrides });
const response = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

function connector(fetch: typeof globalThis.fetch) {
  return new ShopifyConnector({ shop: 'synthetic-shop.example', clientId: 'client-id', clientSecret: 'client-secret', storefrontPrivateToken: 'storefront-token', apiVersion: '2026-07', config, fetch, clock: { now: () => Date.parse('2026-09-28T00:00:00Z') } });
}

async function collect<T>(values: AsyncIterable<T>): Promise<T[]> { const items: T[] = []; for await (const item of values) items.push(item); return items; }

describe('ShopifyConnector orders', () => {
  it('reads order facts without shopper identity fields, including refunded, cancelled, draft, and absent joins', async () => {
    const queries: string[] = [];
    const subject = connector(async (input, init) => {
      if (String(input).endsWith('/access_token')) return response({ access_token: 'admin-token', expires_in: 86_400 });
      const request = JSON.parse(String(init?.body));
      queries.push(request.query);
      return response({ data: { order: order(request.variables.ref === 'refunded' ? { displayFinancialStatus: 'REFUNDED' } : request.variables.ref === 'cancelled' ? { cancelledAt: '2026-09-28T13:00:00Z' } : request.variables.ref === 'draft' ? { sourceName: 'shopify_draft_order', channelInformation: null } : request.variables.ref === 'name-only' ? { sourceName: 'headless', channelInformation: { channelDefinition: { handle: 'online_store' } } } : { customAttributes: [] }) } });
    });

    await expect(subject.order('refunded')).resolves.toMatchObject({ status: 'refunded', channel: 'storefront', value: 1_234, joinToken: 'join-token' });
    await expect(subject.order('cancelled')).resolves.toMatchObject({ status: 'cancelled' });
    await expect(subject.order('draft')).resolves.toMatchObject({ channel: 'draft' });
    await expect(subject.order('without-join')).resolves.toMatchObject({ joinToken: null });
    // The storefront is the channel handle, not sourceName: the live headless order read sourceName "channel:17170494"
    // and was counted 'other' until this changed (2026-09-28). A sourceName that merely spells the handle does not count.
    await expect(subject.order('name-only')).resolves.toMatchObject({ channel: 'other' });
    expect(queries.every((query) => query.includes('channelInformation { channelDefinition { handle } }'))).toBe(true);
    // Every identifier in every query actually sent, wherever it sits: no contact or identity field may appear, in any
    // position or nesting (04 §7: orders never read names, emails, addresses or phone numbers).
    const identifiers = queries.join('\n').match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
    const personal = identifiers.filter((word) => /^(email|phone|name|firstName|lastName|displayName|customer|customers|note|address\w*|billingAddress|shippingAddress|clientIp|browserIp)$/i.test(word));
    expect(personal).toEqual([]);
  });

  it('paginates nightly reconciliation orders', async () => {
    let page = 0;
    const subject = connector(async (input, init) => {
      if (String(input).endsWith('/access_token')) return response({ access_token: 'admin-token', expires_in: 86_400 });
      const request = JSON.parse(String(init?.body));
      expect(request.variables.query).toBe('created_at:>=2026-09-01T00:00:00Z');
      page += 1;
      return response({ data: { orders: { nodes: [order({ id: `gid://shopify/Order/${page}` })], pageInfo: { hasNextPage: page === 1, endCursor: page === 1 ? 'next' : null } } } });
    });
    await expect(collect(subject.ordersSince('2026-09-01T00:00:00Z'))).resolves.toHaveLength(2);
  });
});

describe('ShopifyConnector cart join attribute', () => {
  it('uses the private storefront token and preserves cart attributes while minting a join token once', async () => {
    let attributes = [{ key: 'size', value: 'large' }];
    const mutations: unknown[] = [];
    const subject = connector(async (input, init) => {
      expect(String(input)).toBe('https://synthetic-shop.example/api/2026-07/graphql.json');
      expect(new Headers(init?.headers).get('Shopify-Storefront-Private-Token')).toBe('storefront-token');
      const request = JSON.parse(String(init?.body));
      if (request.query.includes('cartAttributesUpdate')) {
        // Shopify's argument is cartId; a wrong name passed every fake test and failed live (2026-09-28).
        expect(request.query).toMatch(/cartAttributesUpdate\(cartId: \$cartKey,/);
        mutations.push(request.variables.attributes);
        attributes = request.variables.attributes;
        return response({ data: { cartAttributesUpdate: { userErrors: [] } } });
      }
      return response({ data: { cart: { id: 'gid://shopify/Cart/1?key=cart-secret', attributes } } });
    });

    // The key is the bare cart token, the value an order reports as cartToken; the ?key= access secret is dropped.
    await expect(subject.cart('gid://shopify/Cart/1?key=cart-secret')).resolves.toEqual({ key: '1', joinToken: null });
    await subject.attachJoinToken('gid://shopify/Cart/1', 'first-token');
    await subject.attachJoinToken('gid://shopify/Cart/1', 'first-token');
    await subject.attachJoinToken('gid://shopify/Cart/1', 'different-token');
    expect(mutations).toEqual([[{ key: 'size', value: 'large' }, { key: '__aisles_join', value: 'first-token' }]]);
  });
});
