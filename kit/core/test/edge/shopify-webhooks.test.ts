import { describe, expect, it, vi } from 'vitest';

import type { ConnectorConfig } from '../../src/contracts/commerce-connector.js';
import { ShopifyConnector } from '../../src/connectors/shopify/index.js';
import { handleShopifyWebhook } from '../../src/edge/routes.js';

const config: ConnectorConfig = {
  currency: 'USD',
  priceBands: { budgetBelow: 1_000, midBelow: 5_000, premiumBelow: 10_000 },
  attributes: {},
  storefrontChannel: 'headless',
};

function connector(shop = 'synthetic-shop.example') {
  return new ShopifyConnector({
    shop,
    clientId: 'synthetic-client-id',
    clientSecret: 'synthetic-client-secret',
    storefrontPrivateToken: 'synthetic-storefront-token',
    apiVersion: '2026-07',
    config,
    fetch: async () => { throw new Error('not used by webhook verification'); },
    clock: { now: () => Date.parse('2026-09-29T00:00:00Z') },
  });
}

async function signature(body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode('synthetic-client-secret'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  return btoa(String.fromCharCode(...digest));
}

async function webhook(
  topic = 'orders/create',
  shop = 'synthetic-shop.example',
  hmac = true,
): Promise<Request> {
  const body = JSON.stringify({ admin_graphql_api_id: 'gid://shopify/Order/42' });
  return new Request('https://edge.test/webhooks/shopify/client-a', {
    method: 'POST',
    headers: {
      'X-Shopify-Hmac-SHA256': hmac ? await signature(body) : 'not-a-valid-signature',
      'X-Shopify-Shop-Domain': shop,
      'X-Shopify-Webhook-Id': 'webhook-42',
      'X-Shopify-Topic': topic,
    },
    body,
  });
}

describe('Shopify order webhook route', () => {
  it('verifies the raw body and enqueues accepted order topics', async () => {
    const sendBatch = vi.fn(async () => undefined);
    const response = await handleShopifyWebhook(await webhook(), {
      events: { sendBatch },
      shopifyConnector: (clientId) => clientId === 'client-a' ? connector() : undefined,
    }, 'client-a');

    expect(response.status).toBe(200);
    expect(sendBatch).toHaveBeenCalledWith([{
      body: {
        kind: 'order_event',
        clientId: 'client-a',
        orderRef: 'gid://shopify/Order/42',
        topic: 'orders/create',
        dedupeKey: 'webhook-42',
      },
      contentType: 'json',
    }]);
  });

  it.each([
    ['a bad signature', () => webhook('orders/create', 'synthetic-shop.example', false), 'client-a'],
    ['an unknown client', () => webhook(), 'missing-client'],
    ['another shop', () => webhook('orders/create', 'other-shop.example'), 'client-a'],
  ])('refuses %s without queueing', async (_case, request, clientId) => {
    const sendBatch = vi.fn(async () => undefined);
    const response = await handleShopifyWebhook(await request(), {
      events: { sendBatch },
      shopifyConnector: (candidate) => candidate === 'client-a' ? connector() : undefined,
    }, clientId);

    expect(response.status).toBe(401);
    expect(await response.text()).toBe('');
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it('accepts another verified topic without queueing it', async () => {
    const sendBatch = vi.fn(async () => undefined);
    const response = await handleShopifyWebhook(await webhook('products/update'), {
      events: { sendBatch },
      shopifyConnector: (clientId) => clientId === 'client-a' ? connector() : undefined,
    }, 'client-a');

    expect(response.status).toBe(200);
    expect(sendBatch).not.toHaveBeenCalled();
  });
});
