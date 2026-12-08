import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { generateKeyPairSync } from 'node:crypto';
import { defineConfig } from 'vitest/config';

// The edge's state-signing key for tests is generated on every run, so no private key is ever committed.
const testSigningJwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'node', include: ['test/**/*.test.ts'], exclude: ['test/workers/**', 'test/svelte/**', 'test/integration/**'] } },
      // The real-Postgres files run one at a time: each applies the console migrations, which grant and alter the
      // cluster-wide roles aisles_ingest and aisles_reporter, and two files doing that at once fail with
      // "tuple concurrently updated" (seen 2026-09-29).
      { test: { name: 'integration', include: ['test/integration/**/*.test.ts'], fileParallelism: false } },
      { plugins: [svelte()], test: { name: 'svelte', include: ['test/svelte/**/*.test.ts'], environment: 'node' } },
      {
        plugins: [cloudflareTest({
          wrangler: { configPath: './wrangler.jsonc' },
          miniflare: {
            // This binding exists only in Miniflare. It lets the Workflow runtime be
            // introspected without adding a deployed binding or compiler database.
            workflows: {
              COMPILE_WORKFLOW: { name: 'aisles-compile-test', className: 'CompileWorkflow' },
            },
            bindings: {
              EDGE_CLIENT_KEYS: JSON.stringify({
                'key-a': { clientId: 'client-a', secret: 'synthetic-secret' },
                'key-b': { clientId: 'client-b', secret: 'other-synthetic-secret' },
              }),
              SHOPIFY_CLIENT_CONNECTORS: JSON.stringify({
                'client-a': {
                  shop: 'synthetic-shop.example',
                  clientId: 'synthetic-shopify-client',
                  clientSecret: 'synthetic-shopify-secret',
                  storefrontPrivateToken: 'synthetic-storefront-token',
                  apiVersion: '2026-07',
                  config: {
                    currency: 'USD',
                    priceBands: { budgetBelow: 1_000, midBelow: 5_000, premiumBelow: 10_000 },
                    attributes: {},
                    storefrontChannel: 'headless',
                  },
                  assignmentSalt: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                },
              }),
              STATE_SIGNING_KEYS: JSON.stringify([{
                kid: 'synthetic-edge-key',
                privateJwk: { kty: 'EC', crv: 'P-256', x: testSigningJwk.x, y: testSigningJwk.y, d: testSigningJwk.d },
              }]),
              TYPESAFE_API_KEY: 'synthetic-typesafe-key',
              STATE_SIGNING_ACTIVE_KID: 'synthetic-edge-key',
            },
          },
        })],
        test: { name: 'workers', include: ['test/workers/**/*.test.ts'] },
      },
    ],
  },
});
