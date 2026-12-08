// Harness-only starting facts for the section join. The program, publication admission and measurement inputs are
// synthetic and stated as such; they are written through the installed Core Durable Object methods. No section-run
// row is written here: the browser calls sample, start and stop, and Core admits or refuses each.
import { hashZoneTestDefinition } from '../../node_modules/aisles-core/src/pointer/operations.js';
import { kibbleBrandConfig } from '../../node_modules/aisles-core/fixtures/reference/kibble/brand-config.js';
import { programRunKey, programRunStatusKey } from '../../node_modules/aisles-core/src/edge/operator.js';
import { measurementInputKey } from '../../node_modules/aisles-core/src/edge/sample-calculation.js';
import { publishedTableKey } from '../../node_modules/aisles-core/src/publication/published-table.js';

const sha = async (value: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(v => v.toString(16).padStart(2, '0')).join('');

export async function seedSectionStore(env: any, input: { clientId: string; userId: string; sessionId: string; role: 'operator'; runId?: string }) {
	const { runId, ...actor } = input;
	const clientId = actor.clientId;
	const object = env.POINTER.getByName(clientId);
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
	await env.EDGE_R2.put(publishedTableKey(clientId, 'table-a'), raw);
	const source = { clientId, compileJobId: '10000000-0000-4000-8000-000000000001', tableVersion: 'table-a', contentHash: table.contentHash, sourceDigest: 'b'.repeat(64), artifactKey: `clients/${clientId}/drafts/table-a.json`, rawSourceSha256 };
	const review = { reviewId: '30000000-0000-4000-8000-000000000001', requestId: 'review-proof', render: { source, renderRequestId: '20000000-0000-4000-8000-000000000001', evidenceDigest: 'c'.repeat(64) }, reviewerUserId: actor.userId, reviewerSessionId: actor.sessionId, reviewedAt: at, attestation: { scope: 'entire-exact-render-bundle', accepted: true } };
	const command = { action: 'publish', requestId: 'publish-proof', expectedSnapshotId: null, reviewId: review.reviewId, source };
	const reserved = await object.reservePublication({ schemaVersion: 1, actor, command, review, table, renderedZoneTests: [{ testId: definition.testId, definitionHash: hashZoneTestDefinition(definition), armHashes: { returning: { candidate: 'd'.repeat(64), default: 'e'.repeat(64) } } }] });
	if (!reserved.ok) throw new Error(`publication reservation: ${reserved.reason}`);
	const published = await object.completePublication(actor, command);
	if (!published.ok) throw new Error(`publication application: ${published.reason}`);
	const run = { clientId, runId: runId ?? 'program-a', checkId: 'check-a', holdoutShare: 0.1, conversionWindowDays: 1, refundWindowDays: 1, startedAt: at, horizon: '2099-01-01T00:00:00.000Z', plannedReports: 1, launchedBy: 'operator-a', status: 'running', endedAt: null };
	await env.EDGE_R2.put(programRunKey(clientId, run.runId), JSON.stringify(run));
	await env.EDGE_R2.put(programRunStatusKey(clientId, run.runId), JSON.stringify({ status: 'running', at, actor: run.launchedBy }));
	const current = published.state.pointer;
	const seeded = await object.compareAndSet(current.snapshotId, { ...current, program: 'on', programRun: { runId: run.runId, holdoutShare: run.holdoutShare }, snapshotId: 'running-program-proof' });
	if (!seeded.ok) throw new Error('program precondition failed');
	return { runId: run.runId, tableVersion: 'table-a', testId: definition.testId, pointer: await object.read() };
}
