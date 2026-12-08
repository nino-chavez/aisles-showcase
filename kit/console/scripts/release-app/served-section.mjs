import assert from 'node:assert/strict';
import { createHmac, createHash } from 'node:crypto';

// Served half of the section journey. Everything here goes through the real Storefront worker, the real Core request hook,
// the real edge routes and the real Core queue consumer. The harness supplies only labelled test facilities:
//   - signed `simulated` marks (the traffic class a reference store's reads count; never `synthetic`, which is excluded)
//   - one explicit test clock (edge + storefront share it; it stays in the past so DB now() is always ahead of test time)
//   - a deterministic /classify answer, an in-process queue, and an in-memory Shopify cart response stand-in
//   - the warehouse order file (how a client's warehouse delivers orders) and the scheduled maturity job, run by hand
// No exposure, render report, cart link, order, outcome or section-run row is inserted by the harness.
const DAY = 86_400_000;
const HOST = 'https://kibble.signalx.studio';
const b64u = buffer => Buffer.from(buffer).toString('base64url');

export function assertSavedSectionComparisonDisclosure({ shown, counts, simulatedByArm, reportStatus }) {
	if (typeof reportStatus === 'string' && reportStatus.startsWith('blocked')) {
		assert.equal(counts, null, 'a blocked comparison cannot display a usable rate-comparison visitor count');
		assert.match(shown, /No usable order-rate estimate is available\./, 'blocked comparison names the unavailable estimate');
		if (reportStatus === 'blocked_srm') assert.match(shown, /The group split check failed\./, 'sample-ratio refusal remains visible');
		return { state: 'blocked', reason: reportStatus, visitorCountsShown: false };
	}
	assert.ok(counts && Number(counts[1]) <= (simulatedByArm.candidate ?? 0) && Number(counts[2]) <= (simulatedByArm.default ?? 0), 'the screen counts only simulated units');
	return { state: 'counted', visitorCountsShown: true };
}

export function createServedHarness({ runtime, sql, store, keys, objects, receipt, products }) {
	const storefront = runtime.getWorker('release-app-storefront');
	const edge = runtime.getWorker('release-app-local-edge');
	const clock = { offsetMs: 0 };
	const testNow = () => Date.now() + clock.offsetMs;
	const mark = (keyId, secret, traffic) => {
		const seconds = Math.floor(testNow() / 1000), message = `synthetic:${store}:${seconds}`;
		return `${keyId}.${seconds}.${b64u(createHmac('sha256', secret).update(message).digest())}`;
	};
	const setClock = async offsetMs => {
		clock.offsetMs = offsetMs;
		const body = JSON.stringify({ offsetMs });
		// Miniflare wraps an Undici stream without retaining its original fetch
		// response. Read each body immediately; waiting for the other fetch first
		// lets Undici's finalizer cancel the still-unread wrapped stream.
		const observation = async (handle, url, worker) => {
			const response = await handle.fetch(url, { method: 'POST', body });
			assert.equal(response.status, 200);
			const beforeRead = { bodyUsed: response.bodyUsed };
			try { const value = await response.json(); assert.ok(typeof value.now === 'string', `${worker} clock response names current time`); return value.now; }
			catch (error) { throw new Error(`${worker} test-clock response could not be read: ${JSON.stringify(beforeRead)}; ${error.message}`, { cause: error }); }
		};
		const [edgeNow, storefrontNow] = await Promise.all([observation(edge, 'https://edge.local/__acceptance/clock', 'edge'), observation(storefront, `${HOST}/__acceptance/clock`, 'storefront')]);
		return { edge: edgeNow, storefront: storefrontNow };
	};
	class Visitor {
		constructor(label, traffic = 'simulated') { this.label = label; this.traffic = traffic; this.cookies = new Map(); }
		async request(path, { method = 'GET', form = null, signed = true } = {}) {
			const headers = { 'user-agent': 'Mozilla/5.0 (release harness simulated shopper)', accept: 'text/html' };
			if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
			if (signed) headers['x-aisles-synthetic'] = this.traffic === 'synthetic' ? mark(keys.syntheticKeyId, keys.syntheticSecret) : mark(keys.simulatedKeyId, keys.simulatedSecret);
			let body;
			if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; headers.origin = HOST; headers['x-sveltekit-action'] = 'true'; body = new URLSearchParams(form).toString(); }
			const response = await storefront.fetch(`${HOST}${path}`, { method, headers, body, redirect: 'manual' });
			for (const line of response.headers.getSetCookie?.() ?? []) { const [pair] = line.split(';'); const at = pair.indexOf('='); this.cookies.set(pair.slice(0, at), pair.slice(at + 1)); }
			const text = await response.text();
			return { status: response.status, text, segment: response.headers.get('x-aisles-segment') };
		}
		visit(slug) { return this.request(`/product/${slug}`); }
		addToBag(slug) { return this.request(`/product/${slug}?/add`, { method: 'POST', form: { quantity: '1' } }); }
	}
	const count = async (traffic, extra = sql``) => (await sql`select count(*)::int as n from measurement.exposures where client_id=${store} and traffic=${traffic} ${extra}`)[0].n;
	const waitFor = async (read, done, label, ms = 30_000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { last = await read(); if (done(last)) return last; await new Promise(r => setTimeout(r, 250)); } throw new Error(`${label} did not settle: ${JSON.stringify(last)}`); };
	const dropOrders = async (name, rows) => {
		const body = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
		const put = await edge.fetch(`https://edge.local/__acceptance/object?key=${encodeURIComponent(`clients/${store}/inbound/orders/${name}.ndjson`)}`, { method: 'PUT', body });
		assert.equal(put.status, 201, await put.text());
		const pulled = await edge.fetch('https://edge.local/__acceptance/warehouse-pull', { method: 'POST' });
		assert.equal(pulled.status, 200, await pulled.text());
	};
	const carts = async () => (await (await storefront.fetch(`${HOST}/__acceptance/carts`)).json());
	const outbound = async () => (await (await storefront.fetch(`${HOST}/__acceptance/outbound`)).json());
	return { storefront, edge, clock, testNow, setClock, Visitor, count, waitFor, dropOrders, carts, outbound, products, DAY, mark };
}

import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

/** Labelled test credentials for the local edge/Storefront pair. Generated per run; never written to a receipt. */
export function servedSecrets() {
	const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	return {
		edgeKeyId: 'kibble-storefront-1', signingSecret: b64u(randomBytes(32)), assignmentSalt: b64u(randomBytes(32)),
		syntheticKeyId: 'kibble-suite-1', syntheticSecret: b64u(randomBytes(32)), simulatedKeyId: 'kibble-sim-1', simulatedSecret: b64u(randomBytes(32)),
		stateKey: { kid: 'served-1', privateJwk: privateKey.export({ format: 'jwk' }) },
	};
}
export function servedEdgeVars(secrets, store) {
	return {
		EDGE_CLIENT_KEYS: JSON.stringify({ [secrets.edgeKeyId]: { clientId: store, secret: secrets.signingSecret, kind: 'reference' } }),
		STATE_SIGNING_KEYS: JSON.stringify([secrets.stateKey]), STATE_SIGNING_ACTIVE_KID: secrets.stateKey.kid,
		// Present only because the edge refuses to start without it. The controlled provider never reads it and no model is called.
		TYPESAFE_API_KEY: 'controlled-provider-unused',
		WAREHOUSE_ORDER_CLIENTS: JSON.stringify({ [store]: { storefrontChannel: 'storefront', currency: 'USD', assignmentSalt: secrets.assignmentSalt } }),
	};
}

const step = async (receipt, name, body) => {
	const entry = { name, startedAt: new Date().toISOString() };
	(receipt.servedSteps ??= []).push(entry);
	try { entry.result = await body(); entry.status = 'passed'; return entry.result; }
	catch (error) { entry.status = 'failed'; entry.error = String(error?.message ?? error).split('Call log:')[0].replace(/\s+/g, ' ').slice(0, 700); throw error; }
	finally { entry.finishedAt = new Date().toISOString(); }
};

export async function runSectionServed({ published, runtime, sql, store, served, objects, capture, receipt, OUTPUT, appUrl, beforeStart, afterResult, onRunning, onTerminal, priorTerminalState = 'aborted', multipleActive = false, programMaxDays = 60, initialDaysAgo = 20, terminalAtProgramEnd = false, terminalAtCurrentTime = false }) {
	assert.ok(['aborted', 'read'].includes(priorTerminalState), `unknown prior terminal state ${priorTerminalState}`);
	const catalog = JSON.parse(await readFile(resolve('.artifacts/storefront-copy/src/lib/brands/kibble/catalog/kibble.synthetic.json'), 'utf8'));
	const slugs = catalog.products.filter(product => product.inStock).map(product => product.slug);
	const categorySlug = catalog.products.find(product => product.inStock)?.category;
	if (multipleActive) assert.ok(categorySlug, 'multiple-active history needs a real catalog category');
	const keys = { syntheticKeyId: served.syntheticKeyId, syntheticSecret: served.syntheticSecret, simulatedKeyId: served.simulatedKeyId, simulatedSecret: served.simulatedSecret };
	const harness = createServedHarness({ runtime, sql, store, keys, objects, receipt, products: slugs });
	const { setClock, Visitor, count, waitFor, testNow } = harness;
	const published_ = published.published;
	receipt.served = { label: 'served half: real Storefront worker + real Core edge/consumer; test clock, controlled /classify answer, in-process queue, Shopify cart response stand-in and warehouse order file are harness facilities', store, tableVersion: published_.tableVersion };

	await step(receipt, `test clock starts ${initialDaysAgo} days in the past in both workers (DB now() stays ahead of test time)`, async () => setClock(-initialDaysAgo * DAY));

	const program = await step(receipt, 'SYNTHETIC PRECONDITION: running program on the really published table (not the launch journey)', async () => {
		const [{ config }] = await sql`select r.payload_json::jsonb->>'configJson' as config from private.copy_import_heads h join private.copy_import_requests r on r.import_id=h.import_id and r.client_id=h.client_id where h.client_id=${store}`;
		const parsed = JSON.parse(config);
		const table = JSON.parse(new TextDecoder().decode(await objects.get(`clients/${store}/tables/${published_.tableVersion}.json`)));
		assert.equal(table.builtFrom.configVersion, parsed.configVersion, 'the table was built from the imported configuration');
		const at = new Date(testNow()).toISOString();
		const profile = { profileId: 'profile-served', createdAt: at, approvedAt: at, approvedBy: 'operator-served', sourceReferences: { baselineRate: 'controlled sandbox history', dailyEligibleVisitors: 'controlled sandbox history' }, baselineRate: 0.25, dailyEligibleVisitors: 60, minimumDetectableLift: 1, alpha: 0.05, power: 0.8, maxDays: programMaxDays };
		// Completed-test traffic exceeds the old 2 MB total preflight budget (see
		// prior-read-report-source-sizing.json). Keep this fixture bounded below Core's 8/16 MiB caps.
		const reportBytes = onTerminal && priorTerminalState === 'read'
			? { maxEncodedBytesPerSource: 2 * 1024 * 1024, maxTotalEncodedBytes: 4 * 1024 * 1024 }
			: { maxEncodedBytesPerSource: 1000000, maxTotalEncodedBytes: 2000000 };
		const reportProfile = { profileId: 'report-profile-served', currency: 'USD', createdAt: at, approvedAt: at, approvedBy: 'synthetic-source-owner', sourceReference: 'Synthetic local acceptance report source', limits: { maxRowsPerSource: 1000, ...reportBytes, statementTimeoutMs: 5000, lockTimeoutMs: 1000, transactionTimeoutMs: 8000 } };
		const response = await harness.edge.fetch('https://edge.local/__acceptance/program-precondition', { method: 'POST', body: JSON.stringify({ clientId: store, runId: 'program-served', startedAt: at, ...(terminalAtProgramEnd || terminalAtCurrentTime ? { horizon: new Date(testNow() + programMaxDays * DAY).toISOString() } : {}), config: parsed, profile, reportProfile, holdoutShare: 0.1, conversionWindowDays: 1, refundWindowDays: 0 }) });
		const body = await response.json(); assert.equal(response.status, 200, JSON.stringify(body));
		return { startedAt: at, pointer: { program: body.pointer.program, programRun: body.pointer.programRun, tableVersion: body.pointer.tableVersion, zoneTests: body.pointer.zoneTests }, windows: { conversionWindowDays: 1, refundWindowDays: 0, label: 'test-only zero refund window so the scheduled maturity job can mature test-clock orders' } };
	});

	const first = await step(receipt, 'first simulated shopper visits the product page through the real Storefront; exposure and render report reach SQL through the real consumer', async () => {
		const visitor = new Visitor('probe-1');
		const page = await visitor.visit(slugs[0]);
		receipt.served.firstVisit = { status: page.status, segmentHeader: page.segment, cookies: [...visitor.cookies.keys()], htmlBytes: page.text.length };
		const rows = await waitFor(async () => ({ exposures: await count('simulated'), renders: (await sql`select count(*)::int as n from measurement.render_reports where client_id=${store}`)[0].n }), r => r.exposures >= 1 && r.renders >= 1, 'first exposure');
		const [exposure] = await sql`select traffic, "group", page_type, segment, outcome, default_because, at from measurement.exposures where client_id=${store} order by at desc limit 1`;
		return { status: page.status, segmentHeader: page.segment, rows, exposure, queue: await (await harness.edge.fetch('https://edge.local/__acceptance/queue-counters')).json(), outbound: await harness.outbound() };
	});

	// Shoppers: browse, some add to the bag (the real bag route over the cart-response stand-in writes the real cart link).
	const serve = async (label, total, buyEvery, traffic = 'simulated') => {
		const visitors = [];
		for (let index = 0; index < total; index++) visitors.push(new Visitor(`${label}-${index}`, traffic));
		for (const [index, visitor] of visitors.entries()) {
			if (multipleActive && label === 'history') {
				// The second page type requires its own eligible history. The same
				// shopper browses the real category before the product and cart routes;
				// Core's consumer and warehouse join create the measurement facts.
				const category = await visitor.request(`/category/${categorySlug}`);
				assert.equal(category.status, 200, `${label}-${index} category ${category.status}`);
			}
			const page = await visitor.visit(slugs[index % slugs.length]); assert.equal(page.status, 200, `${label}-${index} page ${page.status}`);
		}
		const buyers = visitors.filter((_, index) => buyEvery > 0 && index % buyEvery === 0);
		for (const [index, visitor] of buyers.entries()) { const added = await visitor.addToBag(slugs[(index * buyEvery) % slugs.length]); assert.ok(added.status < 400, `${visitor.label} add to bag ${added.status}: ${added.text.slice(0, 200)}`); }
		return { visitors, buyers };
	};
	const settle = async (traffic, expected, label) => waitFor(async () => count(traffic), n => n >= expected, label, 45_000);
	const placeOrders = async (name, knownCarts) => {
		const all = await harness.carts();
		const fresh = all.filter(cart => !knownCarts.has(cart.id) && cart.attributes.some(attribute => attribute.key === '__aisles_join'));
		const placedAt = new Date(testNow()).toISOString();
		const rows = fresh.map((cart, index) => ({ orderRef: `${name}-order-${index}`, placedAt, updatedAt: placedAt, currency: 'USD', total: '25.00', status: 'placed', channel: 'storefront', cartToken: cart.id, attributes: [{ name: '__aisles_join', value: cart.attributes.find(attribute => attribute.key === '__aisles_join').value }] }));
		for (const cart of fresh) knownCarts.add(cart.id);
		if (rows.length) await harness.dropOrders(name, rows);
		return rows.length;
	};
	const knownCarts = new Set();
	const outcomesNow = async () => (await sql`select count(*)::int as n, count(*) filter (where status='matured')::int as matured, count(*) filter (where joined_by='token' and "group"='kit')::int as joined_kit from measurement.outcomes where client_id=${store}`)[0];

	const history = await step(receipt, 'history: simulated shoppers browse; some add to the bag; the warehouse delivers their orders; the scheduled maturity job runs', async () => {
		const { visitors, buyers } = await serve('history', 40, 4);
		if (beforeStart) harness.evidenceVisitors = visitors;
		await settle('simulated', 1 + visitors.length * (multipleActive ? 2 : 1), 'history exposures');
		const pageHistory = await sql`select page_type, count(*)::int as n from measurement.exposures where client_id=${store} and traffic='simulated' group by 1 order by 1`;
		if (multipleActive) assert.ok(pageHistory.some(row => row.page_type === 'category-listing' && row.n >= visitors.length), 'actual category visits reach SQL through Core consumer');
		const groups = (await sql`select "group", count(*)::int as n from measurement.exposures where client_id=${store} and traffic='simulated' group by 1 order by 1`);
		const carts = await waitFor(() => harness.carts(), list => list.filter(cart => cart.attributes.some(attribute => attribute.key === '__aisles_join')).length >= 1, 'cart link join attributes');
		const placed = await placeOrders('history', knownCarts);
		await waitFor(outcomesNow, row => row.n >= placed, 'history outcomes');
		const [{ n: matured }] = await sql`select measurement.mature_outcomes() as n`;
		return { visitors: visitors.length, buyers: buyers.length, pageHistory, exposureGroups: groups, cartsWithJoin: carts.filter(cart => cart.attributes.length).length, ordersDelivered: placed, maturityJobMatured: Number(matured), outcomes: await outcomesNow(), cartLinks: (await sql`select traffic, "group", count(*)::int as n from measurement.cart_links where client_id=${store} group by 1,2`), testTime: new Date(testNow()).toISOString(), outbound: await harness.outbound() };
	});

	const page = published.pages.operator;
	const url = appUrl;
	const startBodies = [];
	page.on('request', request => { if (request.method() === 'POST' && /\/section-tests\/(sample|start|result)$/.test(new URL(request.url()).pathname)) startBodies.push({ path: new URL(request.url()).pathname, body: request.postData() }); });
	const post = async (path, label) => {
		const pending = page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === 'POST', { timeout: 30_000 });
		pending.catch(() => {}); // a click that never fires must fail the step, not crash the run with an unhandled rejection
		try { await page.getByRole('button', { name: label, exact: true }).click({ timeout: 15_000 }); }
		catch (error) { await page.screenshot({ path: resolve(OUTPUT, `failed-${label.replaceAll(' ', '-').toLowerCase()}.png`) }).catch(() => {}); throw new Error(`${label}: ${(await page.locator('section.section-tests').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 600)} :: ${String(error).slice(0, 200)}`); }
		const response = await pending; return { status: response.status(), body: await response.json(), command: response.request().postDataJSON() };
	};
	if (beforeStart) await beforeStart({ page, published, harness });
	const sample = await step(receipt, 'operator calculates the section sample from the served history (test clock advanced two days, still in the past)', async () => {
		const clockAt = await setClock(-(initialDaysAgo - 2) * DAY);
		await page.goto(url(`/stores/${store}/sections`), { waitUntil: 'domcontentloaded' });
		await page.getByRole('combobox', { name: 'Published definition' }).waitFor({ timeout: 15000 });
		const calculated = await post(`/api/stores/${store}/section-tests/sample`, 'Calculate section sample');
		await page.screenshot({ path: resolve(OUTPUT, 'section-sample-attempt.png') });
		assert.equal(calculated.status, 200, JSON.stringify(calculated.body)); assert.equal(calculated.body.ok, true, JSON.stringify(calculated.body));
		harness.lastSample = calculated.body;
		const text = await page.getByText(/The saved calculation requires/).first().innerText();
		return { clockAt, status: calculated.status, digest: calculated.body.digest, text: text.slice(0, 300) };
	});

	const get = async path => { const response = await page.request.get(url(path)); return { status: response.status(), body: await response.json().catch(() => null) }; };
	const crafted = async (path, data) => { const response = await page.request.post(url(path), { headers: { origin: url('/').slice(0, -1), 'content-type': 'application/json' }, data }); return { status: response.status(), body: await response.json().catch(() => null) }; };
	const pointerNow = async () => (await get(`/api/stores/${store}/context`)).body.controls.pointer;

	const negatives = await step(receipt, 'negative controls: crafted Start requests with a mismatched sample proof, an unpublished test and a stale pointer are refused and no run exists', async () => {
		// The body is built from the saved sample and the protected options read, not captured from a click: aborting a real Start would
		// register as a lost response and (by design) hold the panel in recovery.
		const optionsRead = (await get(`/api/stores/${store}/section-tests/options`)).body;
		const test = optionsRead.tests[0];
		const base = { requestId: `neg-base-${Date.now()}`, runId: `section-run-negative-${Date.now()}`, testId: test.testId ?? test.id, sampleCheckId: harness.lastSample.check.checkId, expectedSampleDigest: harness.lastSample.digest, expectedSnapshotId: optionsRead.snapshotId ?? null };
		const path = `/api/stores/${store}/section-tests/start`;
		const results = {
			mismatchedSampleDigest: await crafted(path, { ...base, requestId: `neg-digest-${Date.now()}`, expectedSampleDigest: '0'.repeat(64) }),
			unpublishedTest: await crafted(path, { ...base, requestId: `neg-test-${Date.now()}`, testId: 'not-a-published-test' }),
			stalePointerSnapshot: await crafted(path, { ...base, requestId: `neg-snapshot-${Date.now()}`, expectedSnapshotId: 'stale-snapshot-id' }),
		};
		for (const [name, result] of Object.entries(results)) assert.ok(result.status !== 200 || result.body?.ok === false, `${name} must be refused: ${JSON.stringify(result)}`);
		const pointer = await pointerNow(); assert.deepEqual(pointer.zoneTests, [], 'no run was admitted by any refused request');
		return { requestFields: Object.keys(base), refused: Object.fromEntries(Object.entries(results).map(([name, result]) => [name, { status: result.status, ok: result.body?.ok ?? null, reason: result.body?.reason ?? null }])), pointerZoneTests: pointer.zoneTests };
	});

	const started = await step(receipt, 'operator starts the section test from the saved sample; the actual Durable Object admits it', async () => {
		await page.reload({ waitUntil: 'domcontentloaded' });
		await page.getByRole('combobox', { name: 'Published definition' }).waitFor({ timeout: 15000 });
		// The saved calculation is held by the page, so a reload asks for it again (the same flow the partial journey used).
		const recalculated = await post(`/api/stores/${store}/section-tests/sample`, 'Calculate section sample');
		assert.equal(recalculated.status, 200, JSON.stringify(recalculated.body));
		harness.visitorsNeeded = recalculated.body.check.visitorsNeeded; harness.sampleCheck = recalculated.body.check;
		await page.getByText(/The saved calculation requires/).first().waitFor({ timeout: 10000 });
		const probeStarted = Date.now();
		const optionsProbe = await get(`/api/stores/${store}/section-tests/options`);
		receipt.served.optionsBeforeStart = { status: optionsProbe.status, ms: Date.now() - probeStarted, ok: optionsProbe.body?.ok ?? null, reason: optionsProbe.body?.reason ?? null, tests: optionsProbe.body?.tests?.length ?? null, savedRuns: optionsProbe.body?.savedRuns ?? null, programRunId: optionsProbe.body?.programRunId ?? null };
		await page.getByRole('button', { name: 'Start section test', exact: true }).waitFor({ timeout: 10_000 });
		await waitFor(() => page.getByRole('button', { name: 'Start section test', exact: true }).isEnabled(), enabled => enabled === true, 'Start enabled', 40_000);
		const result = await post(`/api/stores/${store}/section-tests/start`, 'Start section test');
		assert.equal(result.status, 200, JSON.stringify(result.body)); assert.equal(result.body.ok, true, JSON.stringify(result.body));
		await page.getByText(/^State: Running/).waitFor({ timeout: 15000 });
		const run = await get(`/stores/${store}/zone-tests?runId=${result.body.runId}`);
		assert.equal(run.body.run.status, 'running');
		const pointer = await pointerNow();
		assert.equal(pointer.zoneTests.length, 1);
		await capture(page, 'section-running-desktop', 1440, 900);
		const qualified = published.rendered.renderedZoneTests.find(item => item.testId === run.body.run.testId);
		assert.ok(qualified, 'the admitted test has exact qualification from saved HTML bytes');
		assert.equal(run.body.run.definitionHash, qualified.definitionHash);
		assert.deepEqual(run.body.run.armHashes, qualified.armHashes, 'the admitted arm hashes match Core exact evidence qualification');
		const armProof = { renderJobId: published.rendered.renderJobId, definitionHash: run.body.run.definitionHash, armHashes: run.body.run.armHashes, exactEvidenceReverifiedFromStoredBytes: published.rendered.exactEvidenceReverifiedFromStoredBytes, admissionMatchesQualifiedArmHashes: true };
		receipt.served.armProof = armProof;
		return { runId: result.body.runId, startedAt: run.body.run.startedAt, horizon: run.body.run.horizon, pointerZoneTests: pointer.zoneTests.length, armProof };
	});

	const priorTerminal = onTerminal && priorTerminalState === 'aborted' ? await step(receipt, 'operator ends the first browser-admitted section test, saves its complete terminal record, then samples and starts a distinct replacement test through the Console', async () => {
		await page.goto(url(`/stores/${store}/sections`), { waitUntil: 'domcontentloaded' });
		await page.getByRole('combobox', { name: 'Published definition' }).waitFor({ timeout: 15_000 });
		const running = page.getByRole('button', { name: /— Running/ }).first();
		await running.waitFor({ timeout: 20_000 });
		await running.click();
		const endButton = page.getByRole('button', { name: 'End section test', exact: true });
		await endButton.waitFor({ timeout: 20_000 });
		const stopped = await post(`/stores/${store}/controls`, 'End section test');
		assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
		assert.equal(stopped.body.ok, true, JSON.stringify(stopped.body));
		await page.getByText(/^State: Stopped early/).waitFor({ timeout: 15_000 });
		await capture(page, 'section-prior-terminal-desktop', 1440, 900);
		await capture(page, 'section-prior-terminal-phone', 390, 844);
		const priorRead = await get(`/stores/${store}/zone-tests?runId=${started.runId}`);
		assert.equal(priorRead.status, 200, 'prior terminal section test can be read');
		assert.equal(priorRead.body.run.status, 'aborted', 'first section test is ended through the visible control');
		const afterStopPointer = await pointerNow();
		assert.equal(afterStopPointer.zoneTests.some(test => test.runId === started.runId), false, 'first terminal section test is absent from active pointer references');

		await page.reload({ waitUntil: 'domcontentloaded' });
		await page.getByRole('combobox', { name: 'Published definition' }).waitFor({ timeout: 15_000 });
		const recalculated = await post(`/api/stores/${store}/section-tests/sample`, 'Calculate section sample');
		assert.equal(recalculated.status, 200, JSON.stringify(recalculated.body));
		assert.equal(recalculated.body.ok, true, JSON.stringify(recalculated.body));
		await page.getByText(/The saved calculation requires/).first().waitFor({ timeout: 10_000 });
		const replacement = await post(`/api/stores/${store}/section-tests/start`, 'Start section test');
		assert.equal(replacement.status, 200, JSON.stringify(replacement.body));
		assert.equal(replacement.body.ok, true, JSON.stringify(replacement.body));
		assert.notEqual(replacement.body.runId, started.runId, 'replacement section test has a distinct run identity');
		await page.getByText(/^State: Running/).waitFor({ timeout: 15_000 });
		const replacementRead = await get(`/stores/${store}/zone-tests?runId=${replacement.body.runId}`);
		assert.equal(replacementRead.status, 200, 'replacement section test can be read');
		assert.equal(replacementRead.body.run.status, 'running', 'replacement section test is running before the terminal action');
		const replacementPointer = await pointerNow();
		assert.equal(replacementPointer.zoneTests.length, 1, 'replacement is the one active section test');
		assert.equal(replacementPointer.zoneTests[0]?.runId, replacement.body.runId, 'active pointer names only the replacement section test');
		return {
			prior: { runId: started.runId, record: priorRead.body.run, recordJson: JSON.stringify(priorRead.body.run), pointerAfterStop: afterStopPointer },
			started: { runId: replacement.body.runId, startedAt: replacementRead.body.run.startedAt, horizon: replacementRead.body.run.horizon, pointerZoneTests: replacementPointer.zoneTests.length }
		};
	}) : null;

	if (terminalAtProgramEnd && priorTerminalState === 'aborted') await step(receipt, 'test clock returns to present after the prior test ended early and the replacement actual section test is running', async () => {
		const pointer = await pointerNow();
		const saved = await get(`/api/stores/${store}/program-runs/${pointer.programRun.runId}`);
		assert.equal(saved.status, 200);
		const run = saved.body.run;
		const target = Date.parse(run.horizon) + (run.refundWindowDays + 1) * DAY;
		assert.ok(target < Date.now(), 'test clock remains before real DB time');
		// Publication history was recorded before the historical shopper clock began.
		// Returning to real time keeps that authentic history inside the report's observation window.
		const clockAt = await setClock(0);
		return { savedHorizon: run.horizon, refundWindowDays: run.refundWindowDays, clockAt, label: 'explicit test clock; no terminal state inserted' };
	});
	const terminal = onTerminal && priorTerminalState === 'aborted' ? await step(receipt, 'terminal consequence is confirmed through the Console while the replacement actual section test is running', async () => onTerminal({ page, started: priorTerminal.started, priorTerminal: priorTerminal.prior, get, pointerNow, published, store, testClockOffsetMs: harness.clock.offsetMs })) : null;
	if (terminal?.terminal) return { program, first, history, sample, negatives, started, terminal, skippedAfterTerminal: 'Terminal action intentionally ended the running section test; traffic, maturity and result assertions do not continue.' };

	const activePublication = onRunning ? await step(receipt, 'active-test publication controls: compatible publication retains the test and incompatible publication is refused without an implicit abort', async () => {
		const beforeRun = await get(`/stores/${store}/zone-tests?runId=${started.runId}`);
		const value = await onRunning({ page, started, get, pointerNow, published, store });
		const run = await get(`/stores/${store}/zone-tests?runId=${started.runId}`);
		assert.equal(run.body.run.status, 'running', 'publication controls must not end the active test');
		assert.deepEqual(run.body.run, beforeRun.body.run, 'publication refusal and exact retry preserve the complete active section record');
		const pointer = await pointerNow();
		assert.equal(pointer.zoneTests.length, 1, 'publication controls must retain the active pointer reference');
		return { ...value, runStatus: run.body.run.status, completeRunUnchanged: true, pointerZoneTests: pointer.zoneTests };
	}) : null;

	const testTraffic = await step(receipt, 'test traffic: simulated shoppers are assigned to the candidate and default arms by the real hook; signed synthetic release visits ride along', async () => {
		await setClock(-(initialDaysAgo - 2) * DAY + 5 * 60_000); // past the Storefront pointer TTL in test time, so the started run is visible to the hook
		const before = await count('simulated');
		const sized = Math.ceil((harness.visitorsNeeded / 0.9) * 1.25); // kit visitors only reach the test; allow for the 10% holdout and a margin
		const { visitors, buyers } = await serve('test', sized, 4);
		const synthetic = await serve('suite', 6, 2, 'synthetic');
		await settle('simulated', before + visitors.length, 'test exposures');
		await settle('synthetic', 6, 'synthetic exposures');
		const arms = await sql`select traffic, z->>'arm' as arm, count(*)::int as n from measurement.exposures e cross join lateral jsonb_array_elements(e.zone_tests) z where e.client_id=${store} and z->>'runId'=${started.runId} group by 1,2 order by 1,2`;
		const placed = await placeOrders('test', knownCarts);
		await waitFor(outcomesNow, row => row.n >= 10 + placed, 'test outcomes');
		return { visitorsNeeded: harness.visitorsNeeded, sizedFromSample: sized, visitors: visitors.length, buyers: buyers.length, syntheticVisitors: synthetic.visitors.length, syntheticBuyers: synthetic.buyers.length, ordersDelivered: placed, zoneTestObservationsByTrafficAndArm: arms, outcomes: await outcomesNow(), outbound: await harness.outbound() };
	});

	const matured = await step(receipt, 'terminal maturity: the test clock passes the saved horizon and the conversion window; the scheduled maturity job runs', async () => {
		const run = await get(`/stores/${store}/zone-tests?runId=${started.runId}`);
		const horizonMs = Date.parse(run.body.run.horizon);
		const offset = horizonMs + 2 * DAY - Date.now();
		assert.ok(offset <= 0, `test time would pass real time (offset ${offset}); the database clock could not mature the orders`);
		const clockAt = await setClock(offset);
		const [{ n }] = await sql`select measurement.mature_outcomes() as n`;
		const after = await get(`/stores/${store}/zone-tests?runId=${started.runId}`);
		return { horizon: run.body.run.horizon, clockAt, maturityJobMatured: Number(n), runStatusBefore: run.body.run.status, runStatusAfter: after.body.run.status, outcomes: await outcomesNow() };
	});

	const result = await step(receipt, 'operator prepares and reads the stored section result in the browser', async () => {
		await page.goto(url(`/stores/${store}/sections`), { waitUntil: 'domcontentloaded' });
		await page.getByRole('combobox', { name: 'Published definition' }).waitFor({ timeout: 15000 });
		const state = (await page.locator('section.section-tests').innerText()).replace(/\s+/g, ' ');
		// The legitimate maturity path: Core's stopZoneTest keeps the finished observation only when the stop happens at or after the
		// saved cutoff ('read'); before the cutoff it aborts and no result exists. The test clock is already past the cutoff here.
		const endButton = page.getByRole('button', { name: 'End section test', exact: true });
		let ended = null;
		const running = page.getByRole('button', { name: /— Running/ }).first();
		await running.waitFor({ timeout: 20_000 }); await running.click();
		await endButton.waitFor({ timeout: 20_000 });
		if (await endButton.count()) {
			const response = await post(`/stores/${store}/controls`, 'End section test');
			assert.equal(response.status, 200, JSON.stringify(response.body)); assert.equal(response.body.ok, true, JSON.stringify(response.body));
			const run = await get(`/stores/${store}/zone-tests?runId=${started.runId}`);
			ended = { afterCutoff: true, runStatus: run.body.run.status, endedAt: run.body.run.endedAt };
			assert.equal(run.body.run.status, 'read', `ending after the cutoff must retain the finished observation: ${JSON.stringify(ended)}`);
			await page.reload({ waitUntil: 'domcontentloaded' });
			await page.getByRole('combobox', { name: 'Published definition' }).waitFor({ timeout: 15000 });
			const saved = page.getByRole('button', { name: /Observation finished/ }).first();
			await saved.waitFor({ timeout: 20_000 }); await saved.click();
		}
		const button = page.getByRole('button', { name: 'Prepare section result', exact: true });
		await button.waitFor({ timeout: 15000 }).catch(() => { throw new Error(`Prepare section result is not offered. Section panel: ${state.slice(0, 700)}`); });
		const prepared = await post(`/api/stores/${store}/section-tests/result`, 'Prepare section result');
		if (prepared.status !== 200) {
			// Core reports every SQL failure as source_unavailable. Replay the same read as the same function so the receipt names the cause (diagnostic only).
			const run = (await get(`/stores/${store}/zone-tests?runId=${started.runId}`)).body.run;
			const diag = { runWindow: { startedAt: run.startedAt, horizon: run.horizon }, admission: { tableVersion: run.admission?.tableVersion, tableContentHash: run.admission?.tableContentHash, treatmentByState: run.admission?.treatmentByState, programRunId: run.admission?.programRunId } };
			try { diag.load = await sql.begin(async tx => { await tx`select set_config('aisles.client_id', ${store}, true)`; const [row] = await tx`select private.load_zone_test_rows(${store}, ${run.runId}, ${tx.json(run)}) as source`; return { ok: true, sourceKeys: Object.keys(row.source ?? {}) }; }); }
			catch (error) { diag.load = { ok: false, message: String(error.message).slice(0, 300), code: error.code }; }
			diag.rows = await sql`select e.traffic, e."group", e.at, e.segment, e.pointer->>'tableContentHash' tch, e.page_type, e.default_because, z->>'arm' arm, z->'observation'->>'shownCandidate' shown, z->'observation'->>'state' ostate, z->'observation'->>'isDefault' oisdef, r.state rstate, r.zones->'routine-context' fact from measurement.exposures e cross join lateral jsonb_array_elements(e.zone_tests) z left join measurement.render_reports r on r.client_id=e.client_id and r.cache_key_hash=e.cache_key_hash and r.content_hash=e.content_hash where e.client_id=${store} and z->>'runId'=${run.runId} and e.traffic='simulated' order by e.at limit 4`;
			diag.counts = (await sql`select count(*)::int entries, count(distinct e.request_id)::int requests, count(*) filter (where r.request is null and r.state is null)::int no_render, count(*) filter (where e.segment <> (e.pointer->>'tableVersion')||'.'||(e.pointer->>'generation')||'.'||coalesce(r.state,'?')||'.'||(z->>'runId')||':'||(z->>'arm'))::int segment_mismatch, count(*) filter (where e."group"<>'kit')::int not_kit, count(*) filter (where e.default_because is not null)::int defaulted, count(*) filter (where e.at < ${run.startedAt}::timestamptz or e.at >= ${run.horizon}::timestamptz)::int outside_window from measurement.exposures e cross join lateral jsonb_array_elements(e.zone_tests) z left join (select *, null::text request from measurement.render_reports) r on r.client_id=e.client_id and r.cache_key_hash=e.cache_key_hash and r.content_hash=e.content_hash where e.client_id=${store} and z->>'runId'=${run.runId} and e.traffic='simulated'`)[0];
			receipt.served.resultDiagnostic = diag;
		}
		assert.equal(prepared.status, 200, JSON.stringify(prepared.body).slice(0, 600)); assert.equal(prepared.body.ok, true, JSON.stringify(prepared.body).slice(0, 600));
		assert.match(String(prepared.body.resultDigest ?? ''), /^[0-9a-f]{64}$/, 'a stored result carries its digest');
		await page.getByRole('heading', { name: 'Saved comparison' }).waitFor({ timeout: 20_000 });
		// Reload and read the saved result again: the screen must show it from stored state, not from the response that created it.
		await page.reload({ waitUntil: 'domcontentloaded' });
		await page.getByRole('combobox', { name: 'Published definition' }).waitFor({ timeout: 15000 });
		const finished = page.getByRole('button', { name: /Observation finished/ }).first(); await finished.waitFor({ timeout: 20_000 }); await finished.click();
		await page.getByRole('heading', { name: 'Saved comparison' }).waitFor({ timeout: 20_000 });
		const shown = (await page.locator('section.section-tests').innerText()).replace(/\s+/g, ' ');
		const usableComparison = !/No usable order-rate estimate/.test(shown);
		// Result-level negative control: replay the same SQL source the result used and show no synthetic unit is in it.
		const run = (await get(`/stores/${store}/zone-tests?runId=${started.runId}`)).body.run;
		const contamination = await sql.begin(async tx => {
			await tx`select set_config('aisles.client_id', ${store}, true)`;
			const [row] = await tx`select private.load_zone_test_rows(${store}, ${run.runId}, ${tx.json(run)}) as source`;
			const synthetic = await tx`select distinct coalesce(unit_hash, visitor_hash) as unit from measurement.exposures where client_id=${store} and traffic='synthetic'`;
			const simulated = await tx`select count(distinct coalesce(unit_hash, visitor_hash))::int as n from measurement.exposures e cross join lateral jsonb_array_elements(e.zone_tests) z where e.client_id=${store} and e.traffic='simulated' and z->>'runId'=${run.runId}`;
			const units = new Set((row.source.exposures ?? []).map(item => item.unit_key ?? item.unitKey));
   const [orderCounts] = await tx`select count(*)::int as all_orders,
    count(*) filter(where traffic='synthetic')::int as synthetic_orders,
    count(*) filter(where traffic is null)::int as unknown_orders,
    count(*) filter(where traffic in ('shopper','simulated'))::int as counted_orders
    from measurement.outcomes where client_id=${store} and "group"='kit' and placed_at>=${run.startedAt}::timestamptz
    and placed_at<${run.horizon}::timestamptz+make_interval(days=>${run.admission.refundWindowDays}::integer)`;
   assert.ok(orderCounts.synthetic_orders>0,'served synthetic orders must retain traffic provenance');
   assert.equal(orderCounts.unknown_orders,0,'every fresh joined order has provenance');
   assert.equal(row.source.orders.length,orderCounts.counted_orders,'known synthetic orders excluded from result diagnostics');
   return { sourceExposureUnits: units.size, simulatedTestUnits: simulated[0].n, syntheticUnits: synthetic.length, overlap: synthetic.filter(item => units.has(item.unit)).length, sourceOrders: (row.source.orders ?? []).length, orderCounts };
		});
		assert.equal(contamination.overlap, 0, 'no synthetic unit reaches the stored result source');
		await capture(page, 'section-result-desktop', 1440, 900);
		await capture(page, 'section-result-phone', 390, 844);
		await capture(page, 'section-result-phone-text200', 390, 844, 2);
		// Saved result through the protected run read (the result endpoint is POST-only): stored state, same digest, same counts as the screen.
		const savedRead = (await get(`/stores/${store}/zone-tests?runId=${started.runId}`)).body;
		assert.equal(savedRead.result?.state, 'stored', `saved result state: ${JSON.stringify(savedRead.result)?.slice(0, 200)}`);
		assert.equal(savedRead.result.value.resultDigest, prepared.body.resultDigest, 'the saved result is the one Prepare returned');
		const counts = /(\d+) candidate and (\d+) default visitors/.exec(shown);
		const dbUnits = await sql`select z->>'arm' as arm, count(distinct coalesce(e.unit_hash, e.visitor_hash))::int as n from measurement.exposures e cross join lateral jsonb_array_elements(e.zone_tests) z where e.client_id=${store} and e.traffic='simulated' and z->>'runId'=${started.runId} group by 1`;
		const syntheticUnitsCount = (await sql`select count(distinct coalesce(unit_hash, visitor_hash))::int as n from measurement.exposures where client_id=${store} and traffic='synthetic'`)[0].n;
		const simulatedByArm = Object.fromEntries(dbUnits.map(row => [row.arm, row.n]));
		const shownTotal = counts ? Number(counts[1]) + Number(counts[2]) : null;
		const countsCheck = { shownCandidate: counts && Number(counts[1]), shownDefault: counts && Number(counts[2]), simulatedUnitsByArm: simulatedByArm, syntheticUnits: syntheticUnitsCount, reportStatus: savedRead.result.value.report?.status ?? null };
		const disclosure = assertSavedSectionComparisonDisclosure({ shown, counts, simulatedByArm, reportStatus: countsCheck.reportStatus });
		void shownTotal;
		const stored = { status: 200, state: savedRead.result.state, digestMatchesPrepare: true, countsCheck, disclosure };
		return { ended, usableComparison, resultState: prepared.body.state, resultDigest: prepared.body.resultDigest, sourceDigest: prepared.body.sourceDigest, contamination, preparedKeys: Object.keys(prepared.body), state: prepared.body.result?.state ?? prepared.body.state ?? null, shown: shown.slice(0, 1200), stored };
	});

	if (afterResult) await afterResult({ page, started, result });
	const readTerminal = onTerminal && priorTerminalState === 'read' ? await step(receipt, 'operator preserves a completed section test and its stored result, then samples and starts a distinct replacement test through the Console', async () => {
		const priorRead = await get(`/stores/${store}/zone-tests?runId=${started.runId}`);
		assert.equal(priorRead.status, 200, 'completed prior section test can be read');
		assert.equal(priorRead.body.run.status, 'read', 'first section test ended after its cutoff through the visible control');
		assert.equal(Object.hasOwn(priorRead.body.run, 'endedAt'), false, 'section records do not manufacture an endedAt field');
		assert.equal(priorRead.body.result?.state, 'stored', 'completed prior section test has an actual stored result');
		assert.equal(priorRead.body.result.value.resultDigest, result.resultDigest, 'protected read preserves the Prepare result digest before replacement');
		assert.equal(priorRead.body.result.value.sourceDigest, result.sourceDigest, 'protected read preserves the Prepare source digest before replacement');
		const priorPointer = await pointerNow();
		assert.equal(priorPointer.zoneTests.some(test => test.runId === started.runId), false, 'completed prior section test is absent from active pointer references');
		if (terminalAtCurrentTime) {
			// Complete the prior read in the past, then admit the replacement at real
			// time. Its cutoff must not depend on a random earlier sample duration.
			await setClock(0);
		}

		await page.goto(url(`/stores/${store}/sections`), { waitUntil: 'domcontentloaded' });
		await page.getByRole('combobox', { name: 'Published definition' }).waitFor({ timeout: 15_000 });
		const recalculated = await post(`/api/stores/${store}/section-tests/sample`, 'Calculate section sample');
		assert.equal(recalculated.status, 200, JSON.stringify(recalculated.body));
		assert.equal(recalculated.body.ok, true, JSON.stringify(recalculated.body));
		await page.getByText(/The saved calculation requires/).first().waitFor({ timeout: 10_000 });
		const replacement = await post(`/api/stores/${store}/section-tests/start`, 'Start section test');
		assert.equal(replacement.status, 200, JSON.stringify(replacement.body));
		assert.equal(replacement.body.ok, true, JSON.stringify(replacement.body));
		assert.notEqual(replacement.body.runId, started.runId, 'replacement section test has a distinct run identity');
		await page.getByText(/^State: Running/).waitFor({ timeout: 15_000 });
		const replacementRead = await get(`/stores/${store}/zone-tests?runId=${replacement.body.runId}`);
		assert.equal(replacementRead.status, 200, 'replacement section test can be read');
		assert.equal(replacementRead.body.run.status, 'running', 'replacement section test is running before the terminal action');
			const replacementPointer = await pointerNow();
			assert.equal(replacementPointer.zoneTests.length, 1, 'replacement is the one active section test');
			assert.equal(replacementPointer.zoneTests[0]?.runId, replacement.body.runId, 'active pointer names only the replacement section test');
			if (multipleActive) {
				// The first same-page retry is deliberately real Console Start traffic. It
				// proves Core's page-type boundary before the distinct-page admission.
				const firstRun = replacementRead.body.run;
				await page.reload({ waitUntil: 'domcontentloaded' });
				await page.getByRole('combobox', { name: 'Published definition' }).waitFor({ timeout: 15_000 });
				await page.getByRole('combobox', { name: 'Published definition' }).selectOption(firstRun.testId);
				const samePageSample = await post(`/api/stores/${store}/section-tests/sample`, 'Calculate section sample');
				assert.equal(samePageSample.status, 200, JSON.stringify(samePageSample.body));
				const samePage = await post(`/api/stores/${store}/section-tests/start`, 'Start section test');
				assert.equal(samePage.status, 409, JSON.stringify(samePage.body));
				assert.equal(samePage.command?.testId, firstRun.testId, 'same-page negative actually requests the already-running definition');
				const refusedRunId = samePage.command?.runId;
				assert.ok(refusedRunId, 'same-page Start carries an exact proposed run identity');
				assert.equal((await get(`/stores/${store}/zone-tests?runId=${refusedRunId}`)).status, 404, 'same-page refusal creates no second running record');
				assert.equal(samePage.body.reason, 'zone_test_conflict', 'protected Core Start maps the pointer page-type refusal to the public zone-test conflict');
				assert.equal((await get(`/stores/${store}/zone-tests?runId=${replacement.body.runId}`)).body.run.status, 'running', 'same-page refusal preserves the first run');
				assert.deepEqual((await pointerNow()).zoneTests.map(test => test.runId), [replacement.body.runId], 'same-page refusal creates no active reference');

				const options = await get(`/api/stores/${store}/section-tests/options`);
				assert.equal(options.status, 200, JSON.stringify(options.body));
				const firstDefinition = options.body.tests.find(test => test.testId === firstRun.testId);
				assert.ok(firstDefinition, 'protected options identify the first real test definition');
				const secondDefinition = options.body.tests.find(test => test.pageType !== firstDefinition.pageType && test.testId !== firstRun.testId);
				assert.ok(secondDefinition, 'a protected options read exposes the second published page-type definition');
				await page.getByRole('combobox', { name: 'Published definition' }).selectOption(secondDefinition.testId);
				const secondSample = await post(`/api/stores/${store}/section-tests/sample`, 'Calculate section sample');
				assert.equal(secondSample.status, 200, JSON.stringify(secondSample.body));
				const secondStart = await post(`/api/stores/${store}/section-tests/start`, 'Start section test');
				assert.equal(secondStart.status, 200, JSON.stringify(secondStart.body));
				const secondRead = await get(`/stores/${store}/zone-tests?runId=${secondStart.body.runId}`);
				assert.equal(secondRead.status, 200); assert.equal(secondRead.body.run.status, 'running');
				const active = await pointerNow();
				const runIds = [replacement.body.runId, secondStart.body.runId];
				assert.notEqual(runIds[0], runIds[1], 'the protected Start receipts name distinct real runs');
				assert.deepEqual(new Set(active.zoneTests.map(test => test.runId)), new Set(runIds), 'pointer contains exactly the two cross-page active references');
				const proof = [firstRun, secondRead.body.run].map(run => {
					const definition = published.expectedDefinitions.find(item => item.testId === run.testId);
					assert.ok(definition, 'each real Start admits one exact saved definition');
					assert.equal(run.admission.pageType, definition.pageType); assert.equal(run.admission.zoneId, definition.zoneId);
					assert.deepEqual(run.admission.treatmentByState, definition.treatmentByState);
					const qualified = published.rendered.renderedZoneTests.find(item => item.testId === run.testId);
					assert.ok(qualified, 'each admitted test has exact saved-byte render qualification');
					assert.equal(run.definitionHash, qualified.definitionHash); assert.deepEqual(run.armHashes, qualified.armHashes);
					assert.ok(Object.keys(run.armHashes).length, 'render qualification includes actual state coverage');
					return { runId: run.runId, testId: run.testId, definition, pageType: run.admission.pageType, armHashes: run.armHashes, matchesExactSavedDefinitionAndRenderedHtml: true };
				});
				assert.deepEqual(new Set(proof.map(item => item.testId)), new Set(published.expectedDefinitions.map(item => item.testId)), 'the two admissions cover exactly the saved pair');
				await capture(page, 'multiple-active-section-running-desktop', 1440, 900);
				const prior = { runId: started.runId, status: 'read', recordResponse: priorRead.body, recordJson: JSON.stringify(priorRead.body), resultDigests: { resultDigest: priorRead.body.result.value.resultDigest, sourceDigest: priorRead.body.result.value.sourceDigest }, pointerAfterStop: priorPointer };
				const multipleStarted = { runId: runIds[0], runIds, startedAt: firstRun.startedAt, horizon: firstRun.horizon, pointerZoneTests: active.zoneTests.length, starts: [{ runId: runIds[0], testId: firstRun.testId }, { runId: runIds[1], testId: secondRead.body.run.testId }], samePageRefusal: { status: samePage.status, reason: samePage.body.reason, internalGuardSource: 'aisles-core/src/pointer/operations.ts page-type running-test guard', firstRunPreserved: true, noSecondActiveReference: true, noSecondRunningRecord: true, refusedRunId }, renderedArmProof: proof };
				if (terminalAtProgramEnd) await setClock(0);
				const terminal = await onTerminal({ page, started: multipleStarted, priorTerminal: prior, get, pointerNow, published, store, testClockOffsetMs: harness.clock.offsetMs });
				return { prior, started: multipleStarted, terminal };
			}

			if (terminalAtProgramEnd || terminalAtCurrentTime) {
			const saved = await get(`/api/stores/${store}/program-runs/${replacementPointer.programRun.runId}`);
			assert.equal(saved.status, 200);
			const target = Date.parse(saved.body.run.horizon) + (saved.body.run.refundWindowDays + 1) * DAY;
			if (terminalAtProgramEnd) assert.ok(target < Date.now(), 'test clock remains before real DB time');
			else {
				assert.ok(Date.parse(saved.body.run.horizon) > Date.now(), 'early End occurs before the planned program horizon');
				assert.ok(Date.parse(replacementRead.body.run.horizon) > Date.now(), 'early End occurs before the active section cutoff');
			}
			await setClock(0);
		}

		const prior = {
			runId: started.runId,
			status: 'read',
			recordResponse: priorRead.body,
			recordJson: JSON.stringify(priorRead.body),
			resultDigests: { resultDigest: priorRead.body.result.value.resultDigest, sourceDigest: priorRead.body.result.value.sourceDigest },
			pointerAfterStop: priorPointer,
		};
		const replacementStarted = { runId: replacement.body.runId, startedAt: replacementRead.body.run.startedAt, horizon: replacementRead.body.run.horizon, pointerZoneTests: replacementPointer.zoneTests.length };
		const terminal = await onTerminal({ page, started: replacementStarted, priorTerminal: prior, get, pointerNow, published, store, testClockOffsetMs: harness.clock.offsetMs });
		return { prior, started: replacementStarted, terminal };
	}) : null;
	if (readTerminal?.terminal?.terminal) return { program, first, history, sample, negatives, started, activePublication, testTraffic, matured, result, terminal: readTerminal.terminal, priorRead: readTerminal.prior, skippedAfterTerminal: 'Terminal action intentionally ended the running replacement section test; historical session assertions do not continue.' };

	// Historical browser view (non-fatal): open the session page of two ACTUAL kit exposures and record exactly what each shows:
	// one served before the test started (the program-precondition pointer) and one from the test period (Start's pointer).
	const openSession = async (label, row) => {
		const response = await page.goto(url(`/stores/${store}/sessions/${encodeURIComponent(row.session_id)}`), { waitUntil: 'domcontentloaded' });
		await page.getByText('What rendered, in order').first().waitFor({ timeout: 15_000 }).catch(() => {});
		// The page height can change while the reconstruction settles; capture only once it has held for a second.
		let last = -1, stable = 0;
		for (let tries = 0; tries < 40 && stable < 4; tries++) { const height = await page.evaluate(() => document.documentElement.scrollHeight); stable = height === last ? stable + 1 : 0; last = height; await page.waitForTimeout(250); }
		const text = (await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ');
		await capture(page, `session-trace-${label}-desktop`, 1440, 900);
		await capture(page, `session-trace-${label}-phone`, 390, 844);
		return { label, sessionId: row.session_id, traceTextSha256: createHash('sha256').update(text).digest('hex'), status: response?.status(), pointer: { generation: row.pointer.generation, snapshotId: row.pointer.snapshotId, publication: row.pointer.publication ?? null, tableVersion: row.pointer.tableVersion, hasZoneTests: row.has_zone_tests }, reconstructed: /Reconstructed from the saved published preview/.test(text), previewUnavailable: /preview could not be loaded|Trace unavailable|could not be reconstructed|unavailable because/i.test(text), text: text.slice(0, 700) };
	};
	const historical = await step(receipt, 'historical sessions: actual ingested kit exposures carry their publication identity and their session pages are opened in the browser', async () => {
		const [early] = await sql`select e.session_id, e.pointer, jsonb_array_length(e.zone_tests)>0 as has_zone_tests from measurement.exposures e where e.client_id=${store} and e.traffic='simulated' and e."group"='kit' and jsonb_array_length(e.zone_tests)=0 order by e.at limit 1`;
		const [test] = await sql`select e.session_id, e.pointer, jsonb_array_length(e.zone_tests)>0 as has_zone_tests from measurement.exposures e where e.client_id=${store} and e.traffic='simulated' and e."group"='kit' and jsonb_array_length(e.zone_tests)>0 order by e.at limit 1`;
		assert.ok(early && test, 'actual kit exposures exist before and during the test');
		const generations = (await sql`select (pointer->>'generation')::int as generation, pointer->>'snapshotId' as snapshot, count(*)::int as n from measurement.exposures where client_id=${store} and traffic='simulated' group by 1,2 order by 1`);
		const preStart = await openSession('prestart', early), duringTest = await openSession('test', test);
  for (const view of [preStart,duringTest]) { assert.equal(view.status,200);assert.equal(view.reconstructed,true);assert.equal(view.previewUnavailable,false); }
  return { pointerGenerationsSeen: generations, preStart, duringTest };
	});
	return { program, first, history, sample, negatives, started, activePublication, testTraffic, matured, result, historical };
}
