// Local-only synthetic clock and input setup. All run authority, admission,
// terminal transitions and result production use the installed Core services.
import { PointerObject } from '../../node_modules/aisles-core/src/edge/workers/pointer-object';
import { generateZoneTestResult, readStoredZoneTestResult } from '../../node_modules/aisles-core/src/edge/zone-test-result';
import { calculateZoneTestSample } from '../../node_modules/aisles-core/src/edge/zone-test-sample';
import { control } from '../../node_modules/aisles-core/src/edge/operator';
import { hashZoneTestDefinition } from '../../node_modules/aisles-core/src/pointer/operations';
import { kibbleBrandConfig } from '../../node_modules/aisles-core/fixtures/reference/kibble/brand-config';
import { publishedTableKey, programRunKey, programRunStatusKey } from '../../node_modules/aisles-core/src/edge/operator';
import { measurementInputKey } from '../../node_modules/aisles-core/src/edge/sample-calculation';

const NativeDate = Date;
let fixtureTime: number | null = null;
// Clock control lives exclusively in this test entrypoint. No application
// binding, source file, stored run or admission is modified to advance time.
globalThis.Date = new Proxy(NativeDate, {
  construct(target, args, newTarget) { return Reflect.construct(target, args.length ? args : [fixtureTime ?? NativeDate.now()], newTarget); },
  get(target, key, receiver) { return key === 'now' ? () => fixtureTime ?? NativeDate.now() : Reflect.get(target, key, receiver); },
});
function clock(value: string) {
  const parsed = NativeDate.parse(value);
  if (!Number.isFinite(parsed)) throw new Error('invalid fixture clock');
  fixtureTime = parsed;
  return new Date().toISOString();
}
// Adds clock control only. Every inherited production method is unchanged.
export class SectionProofPointer extends PointerObject {
  setFixtureClock(value: string) { return clock(value); }
}
const sha = async (value: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(v => v.toString(16).padStart(2, '0')).join('');
export default {
  async fetch(request: Request, env: any) {
    const input = await request.json() as any;
    const clientId = input.context.clientId;
    const object = env.POINTER.getByName(clientId);
    clock(input.now);
    const objectClock = await object.setFixtureClock(input.now);
    if (objectClock !== new Date().toISOString()) throw new Error('fixture clock did not reach actual Durable Object');
    if (input.action === 'seed') {
      const at = '2026-01-01T00:00:00.000Z';
      const definition = { testId: 'hero-test', pageType: 'product', zoneId: 'hero', treatmentByState: { returning: 'candidate-a' } };
      const config = { ...kibbleBrandConfig, clientId, configVersion: 'config-a', measurement: { ...kibbleBrandConfig.measurement, plannedZoneTests: 1 } };
      const profile = { clientId, profileId: 'profile-a', createdAt: at, approvedAt: at, approvedBy: 'operator-a', sourceReferences: { baselineRate: 'synthetic history', dailyEligibleVisitors: 'synthetic history' }, baselineRate: 0.3, dailyEligibleVisitors: 100, minimumDetectableLift: 1, alpha: 0.05, power: 0.8, maxDays: 3660 };
      const table = { clientId, tableVersion: 'table-a', contentHash: '9'.repeat(64), builtFrom: { manifestVersion: 'manifest-a', configVersion: 'config-a', catalogSnapshot: 'catalog-a', provider: { id: 'synthetic', version: '1' }, approvedCopySet: 'copy-a' }, review: { by: 'operator-a', at }, rows: { product: { returning: { zones: { hero: { offered: ['candidate-a'], show: 'candidate-a', reason: 'synthetic' } } }, unclear: { zones: { hero: { offered: [], show: 'none', reason: 'synthetic default' } } } } }, productOrder: {}, zoneTests: [definition], validation: { structural: { passedAt: at, reportRef: 'synthetic' }, rendered: null } };
      const raw = JSON.stringify(table), rawSourceSha256 = await sha(raw);
      await env.EDGE_KV.put(`clients/${clientId}/config/active`, 'config-a');
      await env.EDGE_KV.put(`clients/${clientId}/configs/config-a.json`, JSON.stringify(config));
      await env.EDGE_KV.put(`clients/${clientId}/measurement-inputs/active`, 'profile-a');
      await env.EDGE_R2.put(measurementInputKey(clientId, 'profile-a'), JSON.stringify(profile));
      await env.EDGE_KV.put(`clients/${clientId}/report-sources/active`, 'report-eur');
      await env.EDGE_R2.put(`clients/${clientId}/report-sources/report-eur.json`, JSON.stringify({ clientId, profileId: 'report-eur', currency: 'EUR', createdAt: at, approvedAt: at, approvedBy: 'synthetic-reviewer', sourceReference: 'synthetic-currency-source', limits: { maxRowsPerSource: 1000, maxEncodedBytesPerSource: 100000, maxTotalEncodedBytes: 200000, statementTimeoutMs: 1000, lockTimeoutMs: 100, transactionTimeoutMs: 2000 } }));
      await env.EDGE_R2.put(publishedTableKey(clientId, 'table-a'), raw);
      // Trusted synthetic publication admission is the starting boundary here;
      // real compile/render/review qualification is exercised by the browser lane.
      const source = { clientId, compileJobId: '10000000-0000-4000-8000-000000000001', tableVersion: 'table-a', contentHash: table.contentHash, sourceDigest: 'b'.repeat(64), artifactKey: `clients/${clientId}/drafts/table-a.json`, rawSourceSha256 };
      const review = { reviewId: '30000000-0000-4000-8000-000000000001', requestId: 'review-proof', render: { source, renderRequestId: '20000000-0000-4000-8000-000000000001', evidenceDigest: 'c'.repeat(64) }, reviewerUserId: input.context.userId, reviewerSessionId: input.context.sessionId, reviewedAt: at, attestation: { scope: 'entire-exact-render-bundle', accepted: true } };
      const command = { action: 'publish', requestId: 'publish-proof', expectedSnapshotId: null, reviewId: review.reviewId, source };
      const reserved = await object.reservePublication({ schemaVersion: 1, actor: input.context, command, review, table, renderedZoneTests: [{ testId: definition.testId, definitionHash: hashZoneTestDefinition(definition), armHashes: { returning: { candidate: 'd'.repeat(64), default: 'e'.repeat(64) } } }] });
      if (!reserved.ok) throw new Error(`publication reservation: ${reserved.reason}`);
      const published = await object.completePublication(input.context, command);
      if (!published.ok) throw new Error(`publication application: ${published.reason}`);
      const run = { clientId, runId: 'program-a', checkId: 'check-a', holdoutShare: 0.1, conversionWindowDays: 1, refundWindowDays: 1, startedAt: at, horizon: '2099-01-01T00:00:00.000Z', plannedReports: 1, launchedBy: 'operator-a', status: 'running', endedAt: null };
      await env.EDGE_R2.put(programRunKey(clientId, run.runId), JSON.stringify(run));
      await env.EDGE_R2.put(programRunStatusKey(clientId, run.runId), JSON.stringify({ status: 'running', at, actor: run.launchedBy }));
      const current = published.state.pointer;
      // Existing program is a synthetic precondition; never seed a section run.
      const seeded = await object.compareAndSet(current.snapshotId, { ...current, program: 'on', programRun: { runId: run.runId, holdoutShare: run.holdoutShare }, snapshotId: 'running-program-proof' });
      if (!seeded.ok) throw new Error('program precondition failed');
      return Response.json({ pointer: await object.read(), table, publicationId: reserved.publicationId, clock: objectClock });
    }
    if (input.action === 'sample') return Response.json(await calculateZoneTestSample(env, input.context, input.request));
    if (input.action === 'start') return Response.json(await object.startZoneTest(input.context, input.request));
    if (input.action === 'control') return Response.json(await control(env, input.context, input.request));
    if (input.action === 'generate') return Response.json(await generateZoneTestResult(env, input.context, input.request));
    if (input.action === 'read') {
      const observed = await object.readZoneTestRun(input.context, input.request);
      return Response.json(observed.ok ? { ...observed, result: await readStoredZoneTestResult(env, clientId, observed.run) } : observed);
    }
    if (input.action === 'inspect') return Response.json({ pointer: await object.read(), history: await object.history(100), clock: objectClock });
    if (input.action === 'corrupt-source') {
      const key = publishedTableKey(clientId, 'table-a');
      const raw = await env.EDGE_R2.get(key).then((o: any) => o.text());
      await env.EDGE_R2.put(key, raw + ' ');
      return Response.json({ changed: true });
    }
    if (input.action === 'restore-source') {
      await env.EDGE_R2.put(publishedTableKey(clientId, 'table-a'), JSON.stringify(input.table));
      return Response.json({ restored: true });
    }
    return new Response('unknown fixture action', { status: 400 });
  },
};
