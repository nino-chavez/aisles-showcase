import { describe, expect, it } from 'vitest';

import type { ConnectorConfig } from '../../../src/contracts/commerce-connector.js';
import { ShopifyConnector } from '../../../src/connectors/shopify/index.js';

const config: ConnectorConfig = {
  currency: 'USD',
  priceBands: { budgetBelow: 1_000, midBelow: 5_000, premiumBelow: 10_000 },
  attributes: { color: { from: { tagPrefix: 'color:' }, values: ['red'] }, type: { from: { productType: true }, values: ['synthetic-type'] } },
  storefrontChannel: 'online-store',
};

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
}

async function collect<T>(values: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const value of values) items.push(value);
  return items;
}

function createConnector(fetch: typeof globalThis.fetch, now = { value: Date.parse('2026-09-28T00:00:00.000Z') }) {
  return {
    now,
    connector: new ShopifyConnector({ shop: 'synthetic-shop.example', clientId: 'client-id', clientSecret: 'client-secret', storefrontPrivateToken: 'storefront-token', apiVersion: '2026-07', config, fetch, clock: { now: () => now.value } }),
  };
}

async function sign(body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('client-secret'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  return btoa(String.fromCharCode(...bytes));
}

describe('ShopifyConnector catalog and webhooks', () => {
  it('caches an admin token, then refreshes it before its expiry on the injected clock', async () => {
    let tokens = 0;
    const { connector, now } = createConnector(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/admin/oauth/access_token')) {
        tokens += 1;
        expect(init?.body).toBe('grant_type=client_credentials&client_id=client-id&client_secret=client-secret');
        return response({ access_token: `token-${tokens}`, expires_in: 60 });
      }
      expect(new Headers(init?.headers).get('X-Shopify-Access-Token')).toBe(tokens === 1 ? 'token-1' : 'token-2');
      return response({ data: { shop: { currencyCode: 'USD' }, products: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
    });

    await collect(connector.catalogSnapshot('synthetic-client'));
    await collect(connector.catalogSnapshot('synthetic-client'));
    expect(tokens).toBe(1);
    // A 60 s token is renewed a tenth of its life early, at 54 s, so no request sets off with a token about to lapse.
    now.value += 53_999;
    await collect(connector.catalogSnapshot('synthetic-client'));
    expect(tokens).toBe(1);
    now.value += 1;
    await collect(connector.catalogSnapshot('synthetic-client'));
    expect(tokens).toBe(2);
  });

  it('shares one in-flight token refresh across concurrent catalog reads', async () => {
    let tokenRequests = 0;
    let releaseToken: ((value: Response) => void) | undefined;
    const tokenResponse = new Promise<Response>((resolve) => { releaseToken = resolve; });
    const { connector } = createConnector(async (input) => {
      if (String(input).endsWith('/access_token')) {
        tokenRequests += 1;
        return tokenResponse;
      }
      return response({ data: { shop: { currencyCode: 'USD' }, products: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
    });

    const first = collect(connector.catalogSnapshot('synthetic-client'));
    const second = collect(connector.catalogSnapshot('synthetic-client'));
    await Promise.resolve();
    expect(tokenRequests).toBe(1);
    releaseToken!(response({ access_token: 'token', expires_in: 86_400 }));
    await Promise.all([first, second]);
  });

  it('paginates catalog facts across pages', async () => {
    const cursors: unknown[] = [];
    const { connector } = createConnector(async (input, init) => {
      if (String(input).endsWith('/access_token')) return response({ access_token: 'token', expires_in: 86_400 });
      const request = JSON.parse(String(init?.body));
      cursors.push(request.variables.cursor);
      return response({ data: { shop: { currencyCode: request.variables.shopCurrency ?? 'USD' }, products: request.variables.cursor === null
        ? { nodes: [{ id: 'gid://shopify/Product/1', productType: 'synthetic-type', vendor: 'synthetic-vendor', tags: ['color:red'], collections: { nodes: [{ handle: 'summer' }] }, variants: { nodes: [{ price: '12.34', availableForSale: true }, { price: '7.50', availableForSale: false }] } }], pageInfo: { hasNextPage: true, endCursor: 'next' } }
        : { nodes: [{ id: 'gid://shopify/Product/2', productType: 'synthetic-type', vendor: 'synthetic-vendor', tags: [], collections: { nodes: [] }, variants: { nodes: [{ price: '4.00', availableForSale: true }] } }], pageInfo: { hasNextPage: false, endCursor: null } }, } });
    });

    await expect(collect(connector.catalogSnapshot('synthetic-client'))).resolves.toEqual([{ id: 'gid://shopify/Product/1', categories: ['summer'], inStock: true, priceBand: 'budget', attributes: { color: 'red', type: 'synthetic-type' } }, { id: 'gid://shopify/Product/2', categories: [], inStock: true, priceBand: 'budget', attributes: { type: 'synthetic-type' } }]);
    expect(cursors).toEqual([null, 'next']);
  });

  it('yields nothing when the shop is priced in another currency than the configuration', async () => {
    const { connector } = createConnector(async (input) => {
      if (String(input).endsWith('/access_token')) return response({ access_token: 'token', expires_in: 86_400 });
      return response({ data: { shop: { currencyCode: 'CAD' }, products: { nodes: [{ id: 'gid://shopify/Product/9', productType: 'synthetic-type', vendor: 'synthetic-vendor', tags: [], collections: { nodes: [] }, variants: { nodes: [{ price: '4.00', availableForSale: true }] } }], pageInfo: { hasNextPage: false, endCursor: null } } } });
    });
    await expect(collect(connector.catalogSnapshot('synthetic-client'))).resolves.toEqual([]);
  });

  it('accepts a signed webhook and rejects altered, foreign, or incomplete requests', async () => {
    const { connector } = createConnector(async () => { throw new Error('not used'); });
    const body = JSON.stringify({ id: 42, admin_graphql_api_id: 'gid://shopify/Product/42' });
    const signature = await sign(body);
    const request = () => new Request('https://listener.invalid/', { method: 'POST', headers: { 'X-Shopify-Hmac-SHA256': signature, 'X-Shopify-Shop-Domain': 'synthetic-shop.example', 'X-Shopify-Webhook-Id': 'webhook-1', 'X-Shopify-Topic': 'products/update' }, body });

    await expect(connector.verifyWebhook(request())).resolves.toEqual({ platform: 'shopify', topic: 'products/update', dedupeKey: 'webhook-1', shop: 'synthetic-shop.example', resourceId: 'gid://shopify/Product/42', receivedAt: '2026-09-28T00:00:00.000Z' });
    expect(connector.catalogChange((await connector.verifyWebhook(request()))!)).toEqual({ kind: 'product', id: 'gid://shopify/Product/42' });
    // The change must name the product the way catalogSnapshot does, or its recompute would never match it.
    const numericOnly = JSON.stringify({ id: 42 });
    await expect(connector.verifyWebhook(new Request('https://listener.invalid/', { method: 'POST', headers: { ...Object.fromEntries(request().headers), 'X-Shopify-Hmac-SHA256': await sign(numericOnly) }, body: numericOnly }))).resolves.toBeNull();
    await expect(connector.verifyWebhook(new Request('https://listener.invalid/', { method: 'POST', headers: request().headers, body: `${body} ` }))).resolves.toBeNull();
    await expect(connector.verifyWebhook(new Request('https://listener.invalid/', { method: 'POST', headers: { ...Object.fromEntries(request().headers), 'X-Shopify-Shop-Domain': 'other.example' }, body }))).resolves.toBeNull();
    await expect(connector.verifyWebhook(new Request('https://listener.invalid/', { method: 'POST', headers: { 'X-Shopify-Shop-Domain': 'synthetic-shop.example' }, body }))).resolves.toBeNull();
  });
});
