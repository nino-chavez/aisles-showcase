import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

describe('Workers runtime harness', () => {
  it('runs inside workerd and reaches the edge Worker', async () => {
    const response = await exports.default.fetch('https://edge.test/unknown');
    expect(response.status).toBe(404);
  });
});
