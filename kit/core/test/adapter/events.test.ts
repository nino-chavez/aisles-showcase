import { describe, expect, it } from 'vitest';

import { buildExposureEvent } from '../../src/adapter/events.js';

describe('exposure event producer', () => {
  it('preserves the immutable publication identity alongside the saved pointer identity', async () => {
    const publication = {
      publicationId: '10000000-0000-4000-8000-000000000001',
      rawSourceSha256: 'a'.repeat(64),
    };
    const exposure = await buildExposureEvent({
      clientId: 'kibble-and-co',
      requestId: 'request-1',
      decision: {
        sessionId: 'session-1', group: 'kit', traffic: 'shopper', state: 'deciding', pageType: 'home', segment: 'kibble-draft-6.118.deciding',
        arms: {}, defaultBecause: null, adapterError: null, setCookies: [], background: [],
        pointer: { clientId: 'kibble-and-co', tableVersion: 'kibble-draft-6', generation: 118, program: 'on', programRun: null, publication, zones: {}, zoneTests: [], snapshotId: 'snapshot-118' },
        table: { contentHash: 'b'.repeat(64) },
      } as never,
      url: new URL('https://store.invalid/'), responseMs: 3, outcome: 'ok', contentHash: 'rendered',
      at: '2026-10-07T01:00:00.000Z', expiresAt: '2026-10-30T01:00:00.000Z',
    });

    expect(exposure).toMatchObject({
      kind: 'exposure',
      event: { pointer: { snapshotId: 'snapshot-118', generation: 118, tableContentHash: 'b'.repeat(64), publication } },
    });
  });
});
