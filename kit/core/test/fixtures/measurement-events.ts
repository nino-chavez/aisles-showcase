import type { EventEnvelope } from '../../src/contracts/events.js';

const at = '2026-09-29T16:00:00.000Z';
const expiresAt = '2026-10-29T16:00:00.000Z';

export const measurementEvents: EventEnvelope[] = [
  {
    kind: 'session_record',
    event: {
      clientId: 'client-a',
      sessionId: 'session-1',
      visitorHash: 'visitor-hash-1',
      customerHash: null,
      group: 'kit',
      traffic: 'shopper',
      landing: {
        state: 'deciding',
        probabilities: { deciding: 0.8, exploring: 0.2 },
        certainty: 0.8,
        signals: [{ id: 'landing', value: 'home' }],
        configVersion: 'config-1',
        provider: { id: 'provider-1', version: '1.0.0' },
        outcome: 'ok',
        latencyMs: 12,
      },
      tableVersion: 'table-1',
      startedAt: at,
      expiresAt,
    },
  },
  {
    kind: 'exposure',
    event: {
      clientId: 'client-a',
      sessionId: 'session-1',
      requestId: 'request-1',
      visitorHash: 'visitor-hash-1',
      group: 'kit',
      pageType: 'home',
      urlClass: 'home',
      segment: 'table-1.1.deciding',
      traffic: 'shopper',
      pointer: {
        snapshotId: 'snapshot-1',
        tableVersion: 'table-1',
        generation: 1,
        program: 'on',
        zones: { hero: 'current' },
      },
      responseMs: 18,
      cacheStatus: 'miss',
      outcome: 'ok',
      adapterError: null,
      defaultBecause: null,
      zoneTests: [{ runId: 'run-1', testId: 'test-1', arm: 'candidate', observation: { schemaVersion: 1, clientId: 'client-a', programRunId: 'program-1', runId: 'run-1', testId: 'test-1', definitionHash: 'a'.repeat(64), tableVersion: 'table-1', tableContentHash: 'b'.repeat(64), pageType: 'home', zoneId: 'hero', state: 'deciding', arm: 'candidate', shownCandidate: 'hero-candidate', isDefault: false, renderFallback: null, responseContentHash: 'c'.repeat(64), cacheKeyHash: 'd'.repeat(64) }, observationDigest: 'e'.repeat(64) }],
      cacheKeyHash: 'cache-key-hash-1',
      contentHash: 'content-hash-1',
      at,
      expiresAt,
    },
  },
  {
    kind: 'render_report',
    event: {
      clientId: 'client-a',
      cacheKeyHash: 'cache-key-hash-1',
      contentHash: 'content-hash-1',
      renderedAt: at,
      tableVersion: 'table-1',
      generation: 1,
      pageType: 'home',
      state: 'deciding',
      zones: {
        hero: {
          shown: 'hero-candidate',
          copy: { headline: 'headline-1' },
          isDefault: false,
          renderFallback: null,
        },
      },
      renderMs: 8,
      expiresAt,
    },
  },
  {
    kind: 'reclassification',
    event: {
      clientId: 'client-a',
      sessionId: 'session-1',
      from: 'deciding',
      to: 'exploring',
      probabilities: { deciding: 0.2, exploring: 0.8 },
      traffic: 'shopper',
      usage: { inputTokens: 21, outputTokens: 13 },
      at,
      expiresAt,
    },
  },
  {
    kind: 'cart_link',
    event: {
      clientId: 'client-a',
      joinToken: 'join-token-1',
      cartKey: 'cart-key-hash-1',
      visitorHash: 'visitor-hash-1',
      group: 'kit',
      traffic: 'shopper',
      at,
      deleteAfter: expiresAt,
      expiresAt,
    },
  },
  {
    kind: 'outcome',
    event: {
      clientId: 'client-a',
      orderRef: 'order-hash-1',
      joinedBy: 'token',
      group: 'kit',
      visitorHash: 'visitor-hash-1',
      placedAt: at,
      value: 1299,
      currency: 'USD',
      status: 'pending',
      maturesAt: expiresAt,
      source: 'webhook',
      expiresAt,
    },
  },
];

export function clonedMeasurementEvents(): EventEnvelope[] {
  return structuredClone(measurementEvents);
}
