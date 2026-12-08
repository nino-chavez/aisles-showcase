import { computeZoneTestRead } from '../../src/analysis/zone-test.js';
import { describe, expect, it } from 'vitest';
import { ZoneTestSqlSourceSchema } from '../../src/contracts/zone-test-result.js';
import { loadZoneTestResultSourceProfile, zoneTestResultMatureAt } from '../../src/edge/zone-test-result.js';
import type { ZoneTestExposure } from '../../src/analysis/zone-test.js';
import type { ZoneTestRun } from '../../src/contracts/layout-table-and-pointer.js';

const encoder = new TextEncoder();
const object = (value: unknown) => {
  const bytes = encoder.encode(JSON.stringify(value));
  return { size: bytes.byteLength, body: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } }) };
};
const sourceProfile = (clientId: string, profileId = 'profile-eur') => ({
  clientId, profileId, currency: 'EUR', createdAt: '2026-01-01T00:00:00.000Z', approvedAt: '2026-01-01T00:00:00.000Z', approvedBy: 'owner', sourceReference: 'approved-source',
  limits: { maxRowsPerSource: 100, maxEncodedBytesPerSource: 10_000, maxTotalEncodedBytes: 20_000, statementTimeoutMs: 100, lockTimeoutMs: 100, transactionTimeoutMs: 200 },
});
const run: ZoneTestRun = {
  runId: 'zone-run', clientId: 'client-a', testId: 'hero-test', definitionHash: 'a'.repeat(64), armHashes: { focused: { candidate: 'candidate-proof', default: 'default-proof' } }, saltRef: 'salt',
  startedAt: '2026-01-01T00:00:00.000Z', horizon: '2026-01-03T00:00:00.000Z', status: 'read',
  admission: { tableVersion: 'table-1', contentHash: 'content', programRunId: 'program-1', pageType: 'category', zoneId: 'hero', treatmentByState: { focused: 'candidate-a' }, sampleCheckId: 'sample-1', sampleDigest: 'b'.repeat(64), alpha: 0.025, plannedZoneTests: 2, allocation: 0.5, conversionWindowDays: 1, refundWindowDays: 1, admittedBy: 'operator', admittedSessionId: 'session' },
};
function exposure(arm: 'candidate' | 'default', unitKey: string): ZoneTestExposure {
  const isDefault = arm === 'default'; const shownCandidate = isDefault ? 'default' : 'candidate-a';
  return {
    pointer: { tableVersion: 'table-1', tableContentHash: 'content', program: 'on', programRun: { runId: 'program-1' } },
    zoneTests: { runId: run.runId, testId: run.testId, arm, observation: { schemaVersion: 1, clientId: run.clientId, programRunId: 'program-1', runId: run.runId, testId: run.testId, definitionHash: run.definitionHash, tableVersion: 'table-1', tableContentHash: 'content', pageType: 'category', zoneId: 'hero', state: 'focused', arm, shownCandidate, isDefault, renderFallback: null, responseContentHash: `content-${unitKey}`, cacheKeyHash: `cache-${unitKey}` }, observationDigest: 'proof' },
    visitorHash: unitKey, unitKey, assignmentUnit: 'visitor', entryAt: run.startedAt, pageType: 'category', cacheKeyHash: `cache-${unitKey}`, contentHash: `content-${unitKey}`, segment: 'focused', outcome: 'ok', defaultBecause: null,
    render: { zoneId: 'hero', shownCandidate, isDefault, renderFallback: false },
  };
}

const sqlSource = (traffic_counted: unknown = ['shopper']) => ({
  source_digest: 'c'.repeat(64), client_id: run.clientId, program_run_id: 'program-1', test_id: run.testId,
  table_version: 'table-1', definition_hash: run.definitionHash, traffic_counted,
  exposures: [exposure('candidate', 'kit'), exposure('default', 'control')].map(row => ({
    ...row,
    pointer: { ...row.pointer, tableContentHash: 'e'.repeat(64) },
    zoneTests: {
      ...row.zoneTests,
      observation: {
        ...row.zoneTests.observation,
        tableContentHash: 'e'.repeat(64),
        responseContentHash: 'f'.repeat(64),
        cacheKeyHash: 'b'.repeat(64),
      },
      observationDigest: 'd'.repeat(64),
    },
  })),
  orders: [], cart_links: [],
});

describe('zone-test result action maturity', () => {
  it('waits for both frozen windows after the horizon', () => {
    const matureAt = zoneTestResultMatureAt({
      horizon: '2026-01-03T00:00:00.000Z',
      admission: { conversionWindowDays: 2, refundWindowDays: 1 },
    });
    expect(new Date(matureAt!).toISOString()).toBe('2026-01-06T00:00:00.000Z');
    expect(Date.parse('2026-01-05T23:59:59.999Z') < matureAt!).toBe(true);
    expect(Date.parse('2026-01-06T00:00:00.000Z') >= matureAt!).toBe(true);
  });

  it('refuses an invalid fixed horizon', () => {
    expect(zoneTestResultMatureAt({ horizon: 'not-a-time', admission: { conversionWindowDays: 2, refundWindowDays: 1 } })).toBeNull();
  });

  it('uses the protected report-source currency instead of silently dropping EUR outcomes', () => {
    const source = {
      exposures: [exposure('candidate', 'kit'), exposure('default', 'control')], cartLinks: [],
      orders: [{ unitKey: 'kit', group: 'kit' as const, placedAt: '2026-01-01T01:00:00.000Z', value: 12, currency: 'EUR', status: 'matured' as const, maturesAt: '2026-01-02T00:00:00.000Z' }],
    };
    const legacyUsd = computeZoneTestRead({ run, source, asOf: '2026-01-04T00:00:00.000Z', currency: 'USD' });
    const approvedEur = computeZoneTestRead({ run, source, asOf: '2026-01-04T00:00:00.000Z', currency: 'EUR' });
    expect(legacyUsd?.arms.kit.converters).toBe(0);
    expect(approvedEur?.arms.kit.converters).toBe(1);
    expect(approvedEur?.arms.kit.revenueSum).toBe(12);
  });

  it('requires canonical frozen traffic scope on the production SQL source', () => {
    const reference = ZoneTestSqlSourceSchema.safeParse(sqlSource(['shopper', 'simulated']));
    expect(reference.success).toBe(true);
    expect(ZoneTestSqlSourceSchema.safeParse(sqlSource()).success).toBe(true);
    const missing = sqlSource(); delete (missing as { traffic_counted?: unknown }).traffic_counted;
    expect(ZoneTestSqlSourceSchema.safeParse(missing).success).toBe(false);
    expect(ZoneTestSqlSourceSchema.safeParse(sqlSource(['shopper', 'shopper'])).success).toBe(false);
    expect(ZoneTestSqlSourceSchema.safeParse(sqlSource(['synthetic'])).success).toBe(false);
    expect(ZoneTestSqlSourceSchema.safeParse(sqlSource(['simulated'])).success).toBe(false);
  });

  it('returns unavailable when a profile-head read exceeds its deadline', async () => {
    const controller = new AbortController();
    const pending = loadZoneTestResultSourceProfile({ EDGE_KV: { get: async () => new Promise(() => {}) }, EDGE_R2: { get: async () => null } }, 'client-a', controller.signal);
    controller.abort();
    await expect(pending).resolves.toEqual({ ok: false, reason: 'source_unavailable' });
  });

  it('loads only the active, same-client approved report source profile', async () => {
    const clientId = 'client-a'; const profile = sourceProfile(clientId);
    const env = {
      EDGE_KV: { get: async (key: string) => key.endsWith('/active') ? profile.profileId : null },
      EDGE_R2: { get: async (key: string) => key === `clients/${clientId}/report-sources/${profile.profileId}.json` ? object(profile) : null },
    };
    const loaded = await loadZoneTestResultSourceProfile(env, clientId, new AbortController().signal);
    expect(loaded).toMatchObject({ ok: true, profile: { clientId, profileId: profile.profileId, currency: 'EUR' } });
    if (loaded.ok) expect(loaded.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects missing, wrong-store, and malformed report source profiles', async () => {
    const signal = new AbortController().signal;
    const unavailable = await loadZoneTestResultSourceProfile({ EDGE_KV: { get: async () => null }, EDGE_R2: { get: async () => null } }, 'client-a', signal);
    expect(unavailable).toEqual({ ok: false, reason: 'source_unavailable' });
    const wrongStore = await loadZoneTestResultSourceProfile({
      EDGE_KV: { get: async () => 'profile-eur' },
      EDGE_R2: { get: async () => object(sourceProfile('other-client')) },
    }, 'client-a', signal);
    expect(wrongStore).toEqual({ ok: false, reason: 'source_invalid' });
    const malformed = await loadZoneTestResultSourceProfile({
      EDGE_KV: { get: async () => 'profile-eur' },
      EDGE_R2: { get: async () => object({ clientId: 'client-a', profileId: 'profile-eur', currency: 'EUR' }) },
    }, 'client-a', signal);
    expect(malformed).toEqual({ ok: false, reason: 'source_invalid' });
  });
});
