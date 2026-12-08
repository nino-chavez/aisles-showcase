import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

interface WranglerConfig {
  name: string;
  main: string;
  compatibility_date: string;
  compatibility_flags: string[];
  vars: Record<string, string>;
  secrets: { required: string[] };
  triggers: { crons: string[] };
  kv_namespaces: unknown;
  r2_buckets: unknown;
  queues: { producers: unknown; consumers?: unknown };
  durable_objects: { bindings: Array<{ name: string; [key: string]: unknown }> };
  migrations: unknown;
  hyperdrive?: unknown;
}

function readJsonc(relativePath: string): WranglerConfig {
  const source = readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');
  return JSON.parse(source.replace(/^\s*\/\/.*$/gm, '')) as WranglerConfig;
}

const primary = readJsonc('../../wrangler.jsonc');

describe('degraded edge Wrangler configurations', () => {
  it.each([
    ['down', 'aisles-edge-degraded', 'https://model-unreachable.invalid/v1/systemone'],
    ['slow', 'aisles-edge-degraded-slow', 'https://httpbin.org/delay/3'],
  ])('keeps %s isolated but able to produce measurement events', (kind, name, endpoint) => {
    const config = readJsonc(`../../scripts/degraded-edges/${kind}.wrangler.jsonc`);

    expect(config.name).toBe(name);
    expect(config.main).toBe('../../src/edge/worker.ts');
    expect(config.compatibility_date).toBe(primary.compatibility_date);
    expect(config.compatibility_flags).toEqual(primary.compatibility_flags);
    expect(config.vars).toEqual({ ...primary.vars, TYPESAFE_ENDPOINT: endpoint });
    expect(config.secrets).toEqual({
      required: ['EDGE_CLIENT_KEYS', 'STATE_SIGNING_KEYS', 'TYPESAFE_API_KEY'],
    });
    expect(config.triggers).toEqual({ crons: [] });
    expect(config.queues).toEqual({ producers: [{ binding: 'EVENTS', queue: 'aisles-events' }] });
    expect(config.queues.consumers).toBeUndefined();
    expect(config.hyperdrive).toBeUndefined();
    expect(config.kv_namespaces).toEqual(primary.kv_namespaces);
    expect(config.r2_buckets).toEqual(primary.r2_buckets);
    // Pointers come from the real edge, so every store's live table, program and run reach a degraded run.
    expect(config.durable_objects).toEqual({
      bindings: primary.durable_objects.bindings.map((binding: { name: string }) =>
        binding.name === 'POINTER' ? { ...binding, script_name: 'aisles-edge' } : binding),
    });
    expect(config.migrations).toEqual(primary.migrations);
  });
});
