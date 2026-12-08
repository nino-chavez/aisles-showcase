import { describe, expect, it } from 'vitest';

import { computeSampleSizeCheck } from '../src/analysis/sample-size.js';
import { hashLayoutTable } from '../src/compile/assemble.js';
import { ProgramLaunchEvidenceRequestSchema } from '../src/contracts/program-launch.js';
import { sampleCalculationCheckId } from '../src/contracts/sample-calculation.js';
import { readLaunchReadiness } from '../src/edge/protected-readers.js';
import { readProgramLaunchEvidence } from '../src/edge/program-launch-evidence.js';
import { configuredOrderSource } from '../src/edge/order-source.js';
import { checkKey, publishedTableKey } from '../src/edge/operator.js';
import { measurementInputKey, sampleCalculationReceiptKey } from '../src/edge/sample-calculation.js';

const request = { requestId: 'request-a', expectedSnapshotId: 'snapshot-a', runId: 'run-a', sampleCalculationRequestId: 'calculation-a', expectedProfileId: 'profile-a', expectedProfileDigest: 'a'.repeat(64), expectedCheckId: 'sample-a', expectedConfigVersion: 'config-a' };
const context = { clientId: 'client-a', userId: 'principal-a', sessionId: 'session-a', role: 'principal' } as const;
const encoder = new TextEncoder();

async function sha256(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
}
function r2(value: string, chunks = [encoder.encode(value)], size: unknown = encoder.encode(value).byteLength) {
  return { size, body: new ReadableStream<Uint8Array>({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); } }) };
}

/** Synthetic only: this fixture is deliberately not production measurement evidence. */
async function validFixture(calculationId = 'calculation-a') {
  const clientId = context.clientId, profileId = 'profile-a';
  const profile = { clientId, profileId, createdAt: '2026-10-05T12:00:00.000Z', approvedAt: '2026-10-05T12:05:00.000Z', approvedBy: 'synthetic-reviewer', sourceReferences: { baselineRate: 'synthetic-baseline', dailyEligibleVisitors: 'synthetic-traffic' }, baselineRate: 0.025, dailyEligibleVisitors: 5_000, minimumDetectableLift: 0.1, alpha: 0.05, power: 0.8, maxDays: 60 };
  const profileBody = JSON.stringify(profile), profileDigest = await sha256(profileBody), checkId = await sampleCalculationCheckId(clientId, calculationId);
  const check = computeSampleSizeCheck({ checkId, clientId, computedAt: '2026-10-05T12:10:00.000Z', computedBy: 'aisles-core/sample-calculation', baselineRate: profile.baselineRate, dailyEligibleVisitors: profile.dailyEligibleVisitors, minimumDetectableLift: profile.minimumDetectableLift, alpha: profile.alpha, power: profile.power, maxDays: profile.maxDays });
  const receipt = { schemaVersion: 1, request: { requestId: calculationId, profileId, expectedProfileDigest: profileDigest }, requester: { ...context }, computedAt: check.computedAt, profileDigest, check };
  const draft = { clientId, tableVersion: 'table-a', builtFrom: { manifestVersion: '1', configVersion: 'config-a', catalogSnapshot: 'synthetic', provider: { id: 'synthetic', version: '1' }, approvedCopySet: 'synthetic' }, review: { by: 'synthetic', at: '2026-10-05' }, rows: { home: { unclear: { zones: { hero: { offered: ['hero-a'], show: 'hero-a', reason: 'synthetic' } } } } }, productOrder: {}, zoneTests: [], validation: { structural: { passedAt: '2026-10-05', reportRef: 'synthetic' }, rendered: null } };
  const table = { ...draft, contentHash: hashLayoutTable(draft) };
  const config = { clientId, configVersion: 'config-a', intentStates: [{ id: 'unclear', label: 'Unclear', testSentence: 'synthetic', unclearRowIsDefault: true }], unclearBelow: 0.3, signals: [{ id: 'page', family: 'request', atLanding: true, values: ['home'], derivation: 'synthetic', meaning: 'synthetic', owner: 'synthetic', retentionDays: 1, consumer: 'synthetic', failureMeasure: 'synthetic' }, { id: 'referrer_class', family: 'external', atLanding: true, values: ['search'], derivation: 'synthetic', meaning: 'synthetic', owner: 'synthetic', retentionDays: 1, consumer: 'synthetic', failureMeasure: 'synthetic' }, { id: 'utm_source', family: 'external', atLanding: true, values: ['source'], derivation: 'synthetic', meaning: 'synthetic', owner: 'synthetic', retentionDays: 1, consumer: 'synthetic', failureMeasure: 'synthetic' }, { id: 'utm_medium', family: 'external', atLanding: true, values: ['medium'], derivation: 'synthetic', meaning: 'synthetic', owner: 'synthetic', retentionDays: 1, consumer: 'synthetic', failureMeasure: 'synthetic' }, { id: 'utm_campaign', family: 'external', atLanding: true, values: ['campaign'], derivation: 'synthetic', meaning: 'synthetic', owner: 'synthetic', retentionDays: 1, consumer: 'synthetic', failureMeasure: 'synthetic' }], cueSets: [], landing: { timeZone: 'America/Chicago', ownHosts: ['synthetic.example'], routes: [{ pattern: '^/$', template: '/', pageType: 'home' }], referrerClasses: [], utmAllow: { source: ['source'], medium: ['medium'], campaign: ['campaign'] }, searchCategories: [] }, barredTags: { unclear: [] }, policy: { agencyMaximum: { freedom: 'wide', capabilities: ['choose_candidate'] }, client: { freedom: 'wide', capabilities: ['choose_candidate'] }, pageTypes: { home: { freedom: 'wide', capabilities: ['choose_candidate'] } } }, consent: { required: true, source: { kind: 'cookie', name: 'synthetic-consent' } }, measurement: { holdoutShare: 0.1, saltRef: 'synthetic', conversionWindowDays: 14, refundWindowDays: 30, horizon: '2026-12-01', plannedZoneTests: 0 }, policies: [] };
  let pointer: unknown = { clientId, tableVersion: table.tableVersion, generation: 1, program: 'off', programRun: null, zones: {}, zoneTests: [], updatedAt: '2026-10-05T12:00:00.000Z', updatedBy: 'synthetic', snapshotId: 'snapshot-a' };
  let hold: unknown = { state: 'clear' }, pending = false;
  const objects = new Map<string, ReturnType<typeof r2>>([[sampleCalculationReceiptKey(clientId, calculationId), r2(JSON.stringify(receipt))], [checkKey(clientId, checkId), r2(JSON.stringify(check))], [measurementInputKey(clientId, profileId), r2(profileBody)], [publishedTableKey(clientId, table.tableVersion), r2(JSON.stringify(table))]]);
  const kv = new Map([[`clients/${clientId}/measurement-inputs/active`, profileId], [`clients/${clientId}/config/active`, 'config-a'], [`clients/${clientId}/configs/config-a.json`, JSON.stringify(config)]]);
  const env = { EDGE_R2: { get: async (key: string) => objects.get(key) ?? null }, EDGE_KV: { get: async (key: string) => kv.get(key) ?? null }, POINTER: { getByName: () => ({ readControlState: async () => ({ pointer, program: hold }), hasPendingTermination: async () => pending }) }, PROGRAM_READ_HYPERDRIVE: { connectionString: 'synthetic' }, SHOPIFY_CLIENT_CONNECTORS: JSON.stringify({ [clientId]: { shop: 'synthetic.example', clientId: 'id', clientSecret: 'secret', storefrontPrivateToken: 'token', apiVersion: '2026-01', config: { currency: 'USD', priceBands: { budgetBelow: 1, midBelow: 2, premiumBelow: 3 }, attributes: {}, storefrontChannel: 'storefront' }, assignmentSalt: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } }) };
  const launch = { ...request, sampleCalculationRequestId: calculationId, expectedProfileDigest: profileDigest, expectedCheckId: checkId };
  return { env, launch, check, receipt, profile, table, objects, kv, setPointer: (value: unknown) => { pointer = value; }, setHold: (value: unknown) => { hold = value; }, setPending: (value: boolean) => { pending = value; } };
}

describe('program launch evidence boundary', () => {
  it('accepts a valid maximum-length saved calculation ID through launch readiness', async () => {
    const calculationId = 'c'.repeat(128), f = await validFixture(calculationId);
    // Readiness reads the saved receipt and then the independent evidence reader rereads it.
    f.env.EDGE_R2.get = async (key: string) => {
      const object = f.objects.get(key);
      if (!object) return null;
      const [body, retained] = object.body.tee(); object.body = retained;
      return { ...object, body };
    };
    await expect(readLaunchReadiness(f.env, context, { sampleCalculationRequestId: calculationId }, { now: () => Date.parse('2026-10-05T15:00:00.000Z'), readJoinProof: async () => ({ token: true, cartKey: false }) }))
      .resolves.toMatchObject({ ok: true, eligibility: 'eligible', sampleCalculationRequestId: calculationId, checkId: f.check.checkId });
  });

  it('observes a complete synthetic fixture and returns its exact saved computed check', async () => {
    const f = await validFixture();
    await expect(readProgramLaunchEvidence(f.env, context, f.launch, { now: () => Date.parse('2026-10-05T15:00:00.000Z'), readJoinProof: async () => ({ token: true, cartKey: false }) }))
      .resolves.toMatchObject({ ok: true, observation: 'not_durable_launch_admission', checkId: f.check.checkId, check: f.check, profileId: f.profile.profileId, pointer: { snapshotId: 'snapshot-a', tableVersion: 'table-a' } });
  });

  it('refuses a parseable table whose bytes do not match the new pointer publication hash', async () => {
    const f = await validFixture();
    f.setPointer({ clientId: context.clientId, tableVersion: f.table.tableVersion, generation: 1, program: 'off', programRun: null,
      publication: { publicationId: crypto.randomUUID(), rawSourceSha256: '0'.repeat(64) }, zones: {}, zoneTests: [],
      updatedAt: '2026-10-05T12:00:00.000Z', updatedBy: 'synthetic', snapshotId: 'snapshot-a' });
    await expect(readProgramLaunchEvidence(f.env, context, f.launch, { now: () => Date.parse('2026-10-05T15:00:00.000Z'), readJoinProof: async () => ({ token: true, cartKey: false }) }))
      .resolves.toEqual({ ok: false, reason: 'prerequisite_invalid' });
  });

  it('accepts only a current held approval and refuses unknown, absent, malformed, or newer holds', async () => {
    for (const hold of [{ state: 'held', offActionId: 'off-current', approval: { approvalId: 'approval-current', userId: 'synthetic-merchant' } }]) {
      const f = await validFixture(); f.setHold(hold);
      await expect(readProgramLaunchEvidence(f.env, context, f.launch, { now: () => Date.parse('2026-10-05T15:00:00.000Z'), readJoinProof: async () => ({ token: true, cartKey: false }) })).resolves.toMatchObject({ ok: true });
    }
    for (const hold of [{ state: 'unknown' }, { state: 'held', offActionId: 'off-current', approval: null }, { state: 'held', offActionId: 'off-current', approval: { approvalId: 'missing-user' } }, { state: 'held', offActionId: 'off-newer', approval: null }]) {
      const f = await validFixture(); f.setHold(hold);
      await expect(readProgramLaunchEvidence(f.env, context, f.launch, { now: () => Date.parse('2026-10-05T15:00:00.000Z'), readJoinProof: async () => ({ token: true, cartKey: false }) })).resolves.toMatchObject({ ok: false });
    }
  });

  it.each(['receipt', 'check', 'profile', 'table', 'head', 'config', 'binding'])('refuses a synthetic %s mismatch from the passing fixture', async (caseName) => {
    const f = await validFixture();
    if (caseName === 'receipt') f.objects.set(sampleCalculationReceiptKey(context.clientId, f.receipt.request.requestId), r2(JSON.stringify({ ...f.receipt, requester: { ...f.receipt.requester, clientId: 'other-client' } })));
    if (caseName === 'check') f.objects.set(checkKey(context.clientId, f.check.checkId), r2(JSON.stringify({ ...f.check, alpha: 0.1 })));
    if (caseName === 'profile') f.objects.set(measurementInputKey(context.clientId, f.profile.profileId), r2(JSON.stringify({ ...f.profile, approvedAt: '2099-01-01T00:00:00.000Z' })));
    if (caseName === 'table') f.objects.set(publishedTableKey(context.clientId, f.table.tableVersion), r2(JSON.stringify({ ...f.table, contentHash: 'wrong' })));
    if (caseName === 'head') f.kv.set(`clients/${context.clientId}/measurement-inputs/active`, 'stale-profile');
    if (caseName === 'config') f.kv.set(`clients/${context.clientId}/configs/config-a.json`, JSON.stringify({ clientId: 'other-client' }));
    if (caseName === 'binding') (f.env as { SHOPIFY_CLIENT_CONNECTORS?: unknown }).SHOPIFY_CLIENT_CONNECTORS = undefined;
    await expect(readProgramLaunchEvidence(f.env, context, f.launch, { now: () => Date.parse('2026-10-05T15:00:00.000Z'), readJoinProof: async () => ({ token: true, cartKey: false }) })).resolves.toMatchObject({ ok: false });
  });

  it.each(['foreign', 'malformed'])('refuses %s pointers through PointerSchema before proof', async (caseName) => {
    const f = await validFixture(); f.setPointer(caseName === 'foreign' ? { clientId: 'other-client' } : { clientId: context.clientId, tableVersion: 'table-a' });
    await expect(readProgramLaunchEvidence(f.env, context, f.launch, { now: () => Date.parse('2026-10-05T15:00:00.000Z'), readJoinProof: async () => ({ token: true, cartKey: false }) })).resolves.toMatchObject({ ok: false });
  });

  it.each(['pointer', 'hold', 'head', 'termination'])('rechecks final %s after awaiting proof', async (caseName) => {
    const f = await validFixture(); let release!: () => void, entered!: () => void; const gate = new Promise<void>((done) => { release = done; }), proofEntered = new Promise<void>((done) => { entered = done; });
    const result = readProgramLaunchEvidence(f.env, context, f.launch, { now: () => Date.parse('2026-10-05T15:00:00.000Z'), readJoinProof: async () => { entered(); await gate; return { token: true, cartKey: false }; } });
    await proofEntered;
    if (caseName === 'pointer') f.setPointer({ clientId: context.clientId, tableVersion: 'table-a', generation: 2, program: 'off', programRun: null, zones: {}, zoneTests: [], updatedAt: '2026-10-05', updatedBy: 'synthetic', snapshotId: 'snapshot-new' });
    if (caseName === 'hold') f.setHold({ state: 'held', offActionId: 'off-new', approval: null });
    if (caseName === 'head') f.kv.set(`clients/${context.clientId}/measurement-inputs/active`, 'profile-new');
    if (caseName === 'termination') f.setPending(true);
    release(); await expect(result).resolves.toEqual({ ok: false, reason: 'stale' });
  });
  it('rejects spoofed, unknown, and path-bearing requests before an edge read', async () => {
    expect(ProgramLaunchEvidenceRequestSchema.safeParse({ ...request, actor: 'principal' }).success).toBe(false);
    expect(ProgramLaunchEvidenceRequestSchema.safeParse({ ...request, runId: '../run' }).success).toBe(false);
    let reads = 0;
    const env = {
      EDGE_R2: { get: async () => { reads++; return null; } },
      EDGE_KV: { get: async () => { reads++; return null; } },
      POINTER: { getByName: () => { reads++; return {}; } },
      PROGRAM_READ_HYPERDRIVE: { connectionString: 'not-used' },
    };
    await expect(readProgramLaunchEvidence(env, { clientId: 'client-a', userId: 'merchant-a', sessionId: 'session-a', role: 'merchant' }, request))
      .resolves.toEqual({ ok: false, reason: 'principal_role_required' });
    await expect(readProgramLaunchEvidence(env, { clientId: 'client-a', userId: 'principal-a', sessionId: 'session-a', role: 'principal' }, { ...request, joins: { token: true } }))
      .resolves.toEqual({ ok: false, reason: 'invalid_request' });
    expect(reads).toBe(0);
  });

  it('rejects absent, malformed, and conflicting complete order-source settings', () => {
    const warehouse = { storefrontChannel: 'feed', currency: 'USD', assignmentSalt: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
    const checkout = { shop: 'shop.invalid', clientId: 'id', clientSecret: 'secret', storefrontPrivateToken: 'token', apiVersion: '2026-01', config: { currency: 'USD', priceBands: { budgetBelow: 100, midBelow: 200, premiumBelow: 300 }, attributes: {}, storefrontChannel: 'storefront' }, assignmentSalt: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
    expect(configuredOrderSource({}, 'client-a')).toBeNull();
    expect(configuredOrderSource({ SHOPIFY_CLIENT_CONNECTORS: '{bad', WAREHOUSE_ORDER_CLIENTS: undefined }, 'client-a')).toBeNull();
    expect(configuredOrderSource({ SHOPIFY_CLIENT_CONNECTORS: JSON.stringify({ 'client-a': checkout }), WAREHOUSE_ORDER_CLIENTS: JSON.stringify({ 'client-a': warehouse }) }, 'client-a')).toBeNull();
    expect(configuredOrderSource({ SHOPIFY_CLIENT_CONNECTORS: JSON.stringify({ 'client-a': checkout }), WAREHOUSE_ORDER_CLIENTS: undefined }, 'client-a')).toBe('checkout');
    expect(configuredOrderSource({ SHOPIFY_CLIENT_CONNECTORS: undefined, WAREHOUSE_ORDER_CLIENTS: JSON.stringify({ 'client-a': warehouse }) }, 'client-a')).toBe('warehouse');
  });

  it('returns promptly for a hung R2 read and retains all eight admissions until the reads settle', async () => {
    let resolve: ((value: null) => void) | undefined;
    const held = new Promise<null>((done) => { resolve = done; });
    let r2Reads = 0;
    const env = {
      EDGE_R2: { get: async () => { r2Reads += 1; return held; } },
      EDGE_KV: { get: async () => null },
      POINTER: { getByName: () => ({ readControlState: async () => ({ pointer: null, program: { state: 'clear' } }) }) },
      PROGRAM_READ_HYPERDRIVE: { connectionString: 'not-used' },
    };
    const context = { clientId: 'client-a', userId: 'principal-a', sessionId: 'session-a', role: 'principal' };
    const eight = await Promise.all(Array.from({ length: 8 }, () => readProgramLaunchEvidence(env, context, request, { timeoutMs: 10 })));
    expect(eight).toEqual(Array.from({ length: 8 }, () => ({ ok: false, reason: 'read_unavailable' })));
    await expect(readProgramLaunchEvidence(env, context, request, { timeoutMs: 10 })).resolves.toEqual({ ok: false, reason: 'read_unavailable' });
    expect(r2Reads).toBe(8); // Regression: the old Date.now check admitted a ninth request after timeout.
    resolve!(null);
    await new Promise((done) => setTimeout(done, 0));
  });

  it('cancels a hung body stream at the deadline', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    const env = {
      EDGE_R2: { get: async () => ({ size: 1, body }) },
      EDGE_KV: { get: async () => null },
      POINTER: { getByName: () => ({ readControlState: async () => ({ pointer: null, program: { state: 'clear' } }) }) },
      PROGRAM_READ_HYPERDRIVE: { connectionString: 'not-used' },
    };
    await expect(readProgramLaunchEvidence(env, { clientId: 'client-a', userId: 'principal-a', sessionId: 'session-a', role: 'principal' }, request, { timeoutMs: 10 }))
      .resolves.toEqual({ ok: false, reason: 'read_unavailable' });
    await new Promise((done) => setTimeout(done, 0));
    expect(cancelled).toBe(true);
  });

  it('refuses zero-byte chunks and invalid object sizes before allocating a body', async () => {
    const zero = await validFixture();
    zero.objects.set(sampleCalculationReceiptKey(context.clientId, zero.receipt.request.requestId), r2('{}', [new Uint8Array()]));
    await expect(readProgramLaunchEvidence(zero.env, context, zero.launch, { now: () => Date.parse('2026-10-05T15:00:00.000Z'), readJoinProof: async () => ({ token: true, cartKey: false }) })).resolves.toMatchObject({ ok: false });
    const invalid = await validFixture();
    invalid.objects.set(sampleCalculationReceiptKey(context.clientId, invalid.receipt.request.requestId), r2('{}', [], Number.NaN));
    await expect(readProgramLaunchEvidence(invalid.env, context, invalid.launch, { now: () => Date.parse('2026-10-05T15:00:00.000Z'), readJoinProof: async () => ({ token: true, cartKey: false }) })).resolves.toMatchObject({ ok: false });
  });
});
