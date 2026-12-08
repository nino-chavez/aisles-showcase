// Live-database probe for the section-test traffic contract (J04/J06 prerequisite).
//
// Question: which traffic classes can reach a section-test sample on a reference store?
// The same four visitor units, one converted order and the same frozen context are written for three otherwise
// identical reference stores, differing only in the exposure/cart-link `traffic` class. Rows go in through the real
// Core consumer (consumeMeasurementBatch), orders through the real warehouse puller, and the sample is read by the
// real private.load_zone_test_sample_rows as a restricted reporter. Nothing is inserted by hand.
//
// Labelled test-only: the events are built from test-constructed values (not by a served Storefront), and the frozen
// context is assembled here, not by Core's frozenSourceContext. This probe therefore proves the SQL/ingestion
// traffic contract only. It is NOT a served-journey, Start, or result proof.
//
// Run: PROBE_PHASE=before-migration node --import tsx scripts/release-app/section-traffic-probe.mjs
import assert from 'node:assert/strict';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import { tsImport } from 'tsx/esm/api';

const STATUS_PATH = process.env.AISLES_ACCEPTANCE_STATUS ?? './.acceptance/local-status.json';
const LEASE_MARKER = resolve('.artifacts/db-lease-ready');
const PHASE = process.env.PROBE_PHASE ?? 'unlabelled';
const OUTPUT = resolve(process.env.AISLES_PROBE_OUTPUT ?? 'docs/reviews/2026-10-07-section-journey');
const sha = value => createHash('sha256').update(value).digest('hex');
const DAY = 86_400_000;

await access(LEASE_MARKER).catch(() => { throw new Error(`database lease marker is required: ${LEASE_MARKER}`); });
const status = JSON.parse(await readFile(STATUS_PATH, 'utf8'));
const dbUrl = status.DB_URL;
if (typeof dbUrl !== 'string' || !dbUrl.includes('127.0.0.1:55481')) throw new Error('probe refuses a non-isolated database');
await mkdir(OUTPUT, { recursive: true });

const core = rel => resolve('node_modules/aisles-core', rel);
const { consumeMeasurementBatch } = await tsImport(core('src/edge/event-consumer.ts'), import.meta.url);
const { createPostgresMeasurementDatabase } = await tsImport(core('src/edge/measurement-database.ts'), import.meta.url);
const { pullWarehouseOrders } = await tsImport(core('src/edge/warehouse-feed.ts'), import.meta.url);
const { kibbleBrandConfig } = await tsImport(core('fixtures/reference/kibble/brand-config.ts'), import.meta.url);

const admin = postgres(dbUrl, { max: 1, prepare: false });
const suffix = randomUUID().slice(0, 8);
const roles = [];
const roleUrl = (role, password) => { const url = new URL(dbUrl); url.username = role; url.password = password; return url.toString(); };
async function makeRole(prefix, group) {
	const role = `${prefix}_${suffix}_${randomUUID().replaceAll('-', '').slice(0, 8)}`, password = randomUUID();
	await admin.unsafe(`create role ${role} login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${password}'`);
	await admin.unsafe(`grant ${group} to ${role}`); roles.push({ role, group });
	return roleUrl(role, password);
}

const now = Date.now();
const iso = ms => new Date(ms).toISOString();
const cutoff = iso(now - 1000);
const startedAt = iso(now - 30 * DAY);
const exposureAt = now - 5 * DAY;
const salt = new Uint8Array(32).fill(7);
const tableVersion = 'table-probe', generation = 1, tableContentHash = sha('probe-table'), runId = 'program-probe', testId = 'hero-test';
const definition = { testId, pageType: 'product', zoneId: 'hero', treatmentByState: { returning: 'candidate-a' } };
const visitors = ['probe-v1', 'probe-v2', 'probe-v3', 'probe-v4'];

function eventsFor(clientId, traffic) {
	const events = [];
	visitors.forEach((visitor, index) => {
		const request = `${visitor}-req`, cacheKeyHash = sha(`/${request}`), contentHash = sha(`content-${request}`);
		const at = iso(exposureAt + index * 60_000);
		events.push({ kind: 'exposure', event: {
			clientId, sessionId: `session-${visitor}`, requestId: request, visitorHash: visitor, assignmentUnit: 'visitor', group: 'kit',
			pageType: 'product', urlClass: 'product', segment: `${tableVersion}.${generation}.returning`, traffic,
			pointer: { snapshotId: 'snap-probe', tableVersion, generation, program: 'on', programRun: { runId, holdoutShare: 0.1 }, tableContentHash, zones: {} },
			responseMs: 1, cacheStatus: 'bypass', outcome: 'ok', adapterError: null, defaultBecause: null, zoneTests: [],
			cacheKeyHash, contentHash, at, expiresAt: '2099-01-01T00:00:00.000Z' } });
		events.push({ kind: 'render_report', event: {
			clientId, cacheKeyHash, contentHash, renderedAt: at, tableVersion, generation, pageType: 'product', state: 'returning',
			zones: { hero: { shown: 'candidate-a', copy: {}, isDefault: false, renderFallback: null } }, renderMs: 1, expiresAt: '2099-01-01T00:00:00.000Z' } });
	});
	// One visitor adds to a bag: the cart link carries the same traffic class as the exposures it joins.
	events.push({ kind: 'cart_link', event: {
		clientId, joinToken: `join-${clientId}`, cartKey: null, visitorHash: visitors[0], assignmentUnit: 'visitor', group: 'kit', traffic,
		at: iso(exposureAt + 3_600_000), deleteAfter: '2099-01-01T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' } });
	return events;
}

const config = clientId => ({ ...kibbleBrandConfig, clientId, measurement: { ...kibbleBrandConfig.measurement, conversionWindowDays: 1, refundWindowDays: 1 } });
const messages = bodies => { const state = { acked: 0, retried: 0 }; return { state, list: bodies.map(body => ({ body, ack: () => { state.acked++; }, retry: () => { state.retried++; } })) }; };
const consumerLog = [];

async function ingest(database, clientId, traffic) {
	const batch = messages(eventsFor(clientId, traffic).map(envelope => ({ clientId, envelope })));
	await consumeMeasurementBatch(batch.list, database, line => consumerLog.push(line), {
		activeConfig: async id => config(id), shopifyConnector: () => undefined, assignmentSalt: () => salt });
	return batch.state;
}

// Orders arrive as a warehouse file through the real puller; the harness only supplies the file and a queue sink.
async function deliverOrder(database, clientId) {
	const files = new Map([[`clients/${clientId}/inbound/orders/probe.ndjson`, JSON.stringify({
		orderRef: `order-${clientId}`, placedAt: iso(exposureAt + 2 * 3_600_000), updatedAt: iso(exposureAt + 2 * 3_600_000), currency: 'USD', total: '25.00',
		status: 'placed', channel: 'probe-feed', cartToken: null, attributes: [{ name: '__aisles_join', value: `join-${clientId}` }] }) + '\n']]);
	const queued = [];
	const pulled = await pullWarehouseOrders({
		clients: { [clientId]: { storefrontChannel: 'probe-feed', currency: 'USD', assignmentSalt: 'unused-by-puller' } },
		orders: {
			get: async key => files.has(key) ? { text: async () => files.get(key) } : null,
			put: async (key, body) => { files.set(key, body); },
			list: async ({ prefix }) => ({ objects: [...files.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false }) },
		events: { sendBatch: async items => { queued.push(...items); } } });
	const batch = messages(queued.map(item => item.body));
	await consumeMeasurementBatch(batch.list, database, line => consumerLog.push(line), {
		activeConfig: async id => config(id), shopifyConnector: () => undefined, assignmentSalt: () => salt });
	return { pulled, ...batch.state };
}

const contextFor = clientId => {
	const digest = tag => sha(`${tag}:${clientId}`);
	return {
		schema_version: 1, client_id: clientId, program_run_id: runId, test_id: testId, source_cutoff: cutoff,
		pointer: { clientId, program: 'on', programRun: { runId, holdoutShare: 0.1 }, tableVersion, tableContentHash, generation, snapshotId: 'snap-probe', zones: {}, zoneTests: [] },
		program: { run: { clientId, runId, status: 'running', startedAt, conversionWindowDays: 1, refundWindowDays: 1, launchedBy: 'probe' }, status: { status: 'running', at: startedAt, actor: 'probe' } },
		config: { version: 'config-probe', digest: digest('config'), json: { clientId, configVersion: 'config-probe', measurement: { plannedZoneTests: 1 } } },
		profile: { id: 'profile-probe', digest: digest('profile'), json: { clientId, profileId: 'profile-probe', minimumDetectableLift: 0.5, maxDays: 60 } },
		table: { digest: digest('table'), contentHash: tableContentHash, json: { clientId, tableVersion, zoneTests: [definition] } } };
};

async function readSample(reporterUrl, clientId) {
	const reporter = postgres(reporterUrl, { max: 1, prepare: false });
	try {
		const rows = await reporter.begin('read only', async tx => {
			await tx`select set_config('aisles.client_id', ${clientId}, true)`;
			return tx`select private.load_zone_test_sample_rows(${clientId}, ${runId}, ${testId}, ${tx.json(contextFor(clientId))}) as source`;
		});
		const source = rows[0]?.source ?? null;
		return source === null ? { counted: false, eligible: 0, converted: 0 } : { counted: true, eligible: source.eligible_visitors, converted: source.converted_visitors };
	} finally { await reporter.end({ timeout: 2 }); }
}

const receipt = { probe: 'section-traffic-probe', phase: PHASE, startedAt: iso(now), synthetic: true,
	label: 'test-constructed events through the real Core consumer and real SQL; NOT a served Storefront journey, NOT Start, NOT a result',
	break: process.env.PROBE_BREAK ?? null, sources: {}, stores: {}, checks: [], consumerLogLines: 0 };
try {
	receipt.sources = {
		consoleHead: execFileSync('git', ['rev-parse', 'HEAD']).toString().trim(),
		migrations: Number((await admin`select count(*)::int as n from supabase_migrations.schema_migrations`.catch(() => [{ n: null }]))[0].n),
		appliedSectionLoaderSha256: sha((await admin`select pg_get_functiondef('private.load_zone_test_sample_rows(text,text,text,jsonb)'::regprocedure) as d`)[0].d),
		appliedLatestMigration: (await admin`select max(version) as v from supabase_migrations.schema_migrations`.catch(() => [{ v: null }]))[0].v,
		corePackageArchiveSha256: sha(await readFile(JSON.parse(await readFile('package.json', 'utf8')).dependencies['aisles-core'].replace(/^file:/, ''))),
		migrationFilesOnDisk: execFileSync('sh', ['-c', 'ls supabase/migrations | wc -l']).toString().trim(),
	};
	const ingestUrl = await makeRole('probe_ingest', 'aisles_ingest');
	const reporterUrl = await makeRole('probe_reporter', 'aisles_reporter');
	const database = createPostgresMeasurementDatabase(ingestUrl);
	const stores = {};
	for (const traffic of ['shopper', 'simulated', 'synthetic']) {
		const clientId = `probe-${traffic}-${suffix}`;
		await admin`insert into public.clients(id,name,kind) values(${clientId},${`Traffic probe ${traffic} · Mock — synthetic data`},'reference')`;
		// PROBE_BREAK=synthetic-as-shopper mislabels the synthetic store's rows once, so the exclusion check can be seen to fail.
		const sent = process.env.PROBE_BREAK === 'synthetic-as-shopper' && traffic === 'synthetic' ? 'shopper' : traffic;
		const exposures = await ingest(database, clientId, sent);
		const order = await deliverOrder(database, clientId);
		stores[traffic] = { clientId, sent, exposures, order };
	}
	// The scheduled maturity job, run by hand at the explicit time of this probe (orders were placed days ago).
	receipt.maturedByJob = Number((await admin`select measurement.mature_outcomes() as n`)[0].n);
	await database.close?.();
	for (const [traffic, store] of Object.entries(stores)) {
		const rows = await admin`select (select count(*)::int from measurement.exposures where client_id=${store.clientId} and traffic=${store.sent}) as exposures, (select count(*)::int from measurement.render_reports where client_id=${store.clientId}) as renders, (select count(*)::int from measurement.cart_links where client_id=${store.clientId} and traffic=${store.sent}) as links, (select count(*)::int from measurement.outcomes where client_id=${store.clientId} and status='matured' and joined_by='token') as matured_joined`;
		store.stored = rows[0];
		store.sample = await readSample(reporterUrl, store.clientId);
	}
	receipt.stores = stores;
	// Negative control from the contract: a client-kind store refuses simulated rows (three independent barriers).
	const clientStore = `probe-clientkind-${suffix}`;
	await admin`insert into public.clients(id,name,kind) values(${clientStore},'Traffic probe client-kind · Mock — synthetic data','client')`;
	const refusingDatabase = createPostgresMeasurementDatabase(ingestUrl);
	const refused = await ingest(refusingDatabase, clientStore, 'simulated'); await refusingDatabase.close?.();
	const [{ n: clientKindRows }] = await admin`select count(*)::int as n from measurement.exposures where client_id=${clientStore}`;
	receipt.clientKindSimulated = { acked: refused.acked, retried: refused.retried, exposureRowsStored: clientKindRows };
	receipt.consumerLogLines = consumerLog.length;

	const shopper = stores.shopper.sample, simulated = stores.simulated.sample, synthetic = stores.synthetic.sample;
	const check = (name, ok, detail) => receipt.checks.push({ name, ok, detail });
	check('control: ingestion stored all four exposures, four renders, the link and the joined matured order for each class', Object.values(stores).every(store => store.stored.exposures === 4 && store.stored.renders === 4 && store.stored.links === 1 && store.stored.matured_joined === 1), Object.fromEntries(Object.entries(stores).map(([k, v]) => [k, v.stored])));
	check('shopper traffic on a reference store reaches the section sample', shopper.counted && shopper.eligible === 4 && shopper.converted === 1, shopper);
	check('synthetic release traffic never reaches the section sample (required negative control)', !synthetic.counted, synthetic);
	check('simulated traffic on a reference store reaches the section sample (04-contracts: a reference store\'s read counts simulated)', simulated.counted && simulated.eligible === 4 && simulated.converted === 1, simulated);
	check('client-kind store refuses simulated rows (DB barrier)', clientKindRows === 0 && refused.retried > 0, receipt.clientKindSimulated);
	receipt.outcome = receipt.checks.every(item => item.ok) ? 'passed' : 'failed';
} catch (error) {
	receipt.outcome = 'error'; receipt.error = String(error).replace(/\s+/g, ' ').slice(0, 600);
	throw error;
} finally {
	for (const { role, group } of roles.reverse()) { await admin.unsafe(`revoke ${group} from ${role}`).catch(() => {}); await admin.unsafe(`drop role if exists ${role}`).catch(() => {}); }
	await admin.end({ timeout: 2 });
	receipt.finishedAt = iso(Date.now());
	receipt.cleanup = 'probe roles dropped; probe store rows retained in the task-owned disposable database (immutable audit tables)';
	await writeFile(resolve(OUTPUT, `traffic-probe-${PHASE}${process.env.PROBE_BREAK ? '-mutated' : ''}.json`), JSON.stringify(receipt, null, 2));
	console.log(JSON.stringify({ phase: PHASE, outcome: receipt.outcome, checks: receipt.checks.map(c => ({ name: c.name.slice(0, 90), ok: c.ok })) }, null, 1));
}
