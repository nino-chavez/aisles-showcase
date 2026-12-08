import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { captureDialog } from './dialog-capture.mjs';

/** Synthetic shopper history for the sample calculation, written to the disposable database the same way the
 * Core proof does: shaped exposure, render-report and matured-outcome rows. Labeled synthetic; not measured traffic. */
export async function seedSectionShopperHistory({ sql, clientId, pointer }) {
	const responseHash = 'a'.repeat(64);
	const cacheHash = request => createHash('sha256').update('/' + request).digest('hex');
	const exposurePointer = { clientId, program: 'on', programRun: pointer.programRun, tableVersion: pointer.tableVersion, tableContentHash: '9'.repeat(64), generation: pointer.generation, snapshotId: pointer.snapshotId, zones: {}, zoneTests: [] };
	const rows = [['hist-one', 'visitor-one', '2026-01-02T00:00:00.000Z'], ['hist-same-unit-later', 'visitor-one', '2026-01-03T00:00:00.000Z'], ['hist-two', 'visitor-two', '2026-01-03T00:00:00.000Z'], ['hist-three', 'visitor-three', '2026-01-03T00:00:00.000Z']];
	for (const [request, visitor, at] of rows) {
		await sql`insert into measurement.exposures(client_id,session_id,request_id,page_type,url_class,segment,pointer,response_ms,cache_status,outcome,default_because,zone_tests,cache_key_hash,content_hash,at,expires_at,traffic,"group",visitor_hash,assignment_unit,unit_hash)
			values(${clientId},${'session-' + request},${request},'product','product',${`${pointer.tableVersion}.${pointer.generation}.returning`},${sql.json(exposurePointer)},1,'hit','ok',null,${sql.json([])},${cacheHash(request)},${responseHash},${at},'2099-01-01T00:00:00.000Z','shopper','kit',${visitor},'visitor',null)`;
		await sql`insert into measurement.render_reports(client_id,cache_key_hash,content_hash,rendered_at,table_version,generation,page_type,state,zones,render_ms,expires_at)
			values(${clientId},${cacheHash(request)},${responseHash},'2026-01-03T00:00:00.000Z',${pointer.tableVersion},${pointer.generation},'product','returning',${sql.json({ hero: { shown: 'previous-candidate', isDefault: false, renderFallback: null } })},1,'2099-01-01T00:00:00.000Z')`;
	}
	await sql`insert into measurement.outcomes(client_id,order_ref,joined_by,"group",visitor_hash,placed_at,value,currency,status,matures_at,source,expires_at,assignment_unit,unit_hash)
		values(${clientId},'hist-order-one','token','kit','visitor-one','2026-01-02T12:00:00.000Z',10,'USD','matured','2026-01-03T12:00:00.000Z','webhook','2099-01-01T00:00:00.000Z','visitor',null)`;
	return { exposures: rows.length, uniqueUnits: 3, maturedOrders: 1, label: 'synthetic shopper history, not measured traffic' };
}

// Real browser actions over actual Core section authority. Starting program, publication admission, measurement inputs
// and clock are synthetic (section-seed.ts). No section-run row is written by the harness: the browser samples, starts
// and stops, and the installed Durable Object admits or refuses each step.
const controlsWrite = (request, clientId) => request.method() === 'POST' && new URL(request.url()).pathname === `/stores/${clientId}/controls`;

export async function runSectionJourney({ page, clientId, url, capture, receipt, output }) {
	const get = async path => { const response = await page.request.get(url(path)); return { status: response.status(), body: await response.json() }; };
	const writes = []; const onRequest = request => { if (controlsWrite(request, clientId)) writes.push(request.url()); }; page.on('request', onRequest);
	const post = async (path, label, scope = page) => {
		const pending = page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === 'POST');
		await scope.getByRole('button', { name: label, exact: true }).click();
		const response = await pending; const body = await response.json();
		assert.equal(response.status(), 200, JSON.stringify(body)); assert.equal(body.ok, true, JSON.stringify(body)); return body;
	};
	const out = { steps: [] };
	await page.goto(url(`/stores/${clientId}/sections`), { waitUntil: 'domcontentloaded' });
	await page.getByRole('combobox', { name: 'Published definition' }).waitFor({ timeout: 15000 });
	out.definitionOption = await page.getByRole('combobox', { name: 'Published definition' }).innerText();
	assert.match(out.definitionOption, /hero-test/);
	// Without a saved sample the panel renders its reason and no Start button.
	out.startOfferedBeforeSample = await page.getByRole('button', { name: 'Start section test', exact: true }).count();
	assert.equal(out.startOfferedBeforeSample, 0); await page.getByText('A saved feasible sample calculation is required before Start.').waitFor();
	await capture(page, 'section-options-desktop', 1440, 900);
	await capture(page, 'section-options-phone-text200', 390, 844, 2);
	const sample = await post(`/api/stores/${clientId}/section-tests/sample`, 'Calculate section sample');
	await page.getByText(/The saved calculation requires/).waitFor({ timeout: 10000 });
	out.sampleText = (await page.getByText(/The saved calculation requires/).innerText()).slice(0, 300);
	out.sampleDigest = sample.digest;
	// First test: started, then stopped from the section card.
	const started1 = await post(`/api/stores/${clientId}/section-tests/start`, 'Start section test');
	await page.getByText(/^State: Running/).waitFor({ timeout: 15000 });
	const run1 = started1.runId;
	let read1 = await get(`/stores/${clientId}/zone-tests?runId=${run1}`);
	assert.equal(read1.status, 200); assert.equal(read1.body.run.status, 'running');
	assert.equal((await get(`/api/stores/${clientId}/context`)).body.controls.pointer.zoneTests.length, 1);
	await capture(page, 'section-running-desktop', 1440, 900);
	// No catch: a horizontal overflow at 390px / 200% text fails the run.
	await capture(page, 'section-running-phone-text200', 390, 844, 2);
	await capture(page, 'section-running-phone', 390, 844);
	out.phone200NoHorizontalOverflow = true;
	const stop = await post(`/stores/${clientId}/controls`, 'End section test');
	await page.getByText(/^State: Stopped early/).waitFor({ timeout: 15000 });
	read1 = await get(`/stores/${clientId}/zone-tests?runId=${run1}`);
	assert.equal(read1.body.run.status, 'aborted');
	out.stoppedFromCard = { runId: run1, status: read1.body.run.status, resultFieldsInRun: Object.keys(read1.body.run).filter(k => /result|lift|winner/i.test(k)) };
	assert.equal(await page.getByRole('button', { name: 'Prepare section result', exact: true }).count(), 0, 'an aborted test offers no result');
	await capture(page, 'section-stopped-desktop', 1440, 900);
	// An overflow here is recorded as a FAILED check and the journey continues only to collect the remaining evidence;
	// the run still ends failed (see the assert at the end). It is never reported as passed.
	try { await capture(page, 'section-stopped-phone-text200', 390, 844, 2); }
	catch (error) {
		if (!/horizontal overflow/.test(String(error))) throw error;
		(out.failedChecks ??= []).push({ id: 'SECTIONS-STOPPED-PHONE-TEXT200-OVERFLOW', capture: 'section-stopped-phone-text200', dimensions: receipt.overflowDimensions, widest: (receipt.overflow ?? []).filter(n => n.right > 390).map(n => `${n.tag}.${n.classes}: ${String(n.text).slice(0, 40)}`).slice(0, 6) });
		delete receipt.overflowDimensions; delete receipt.overflow;
		await page.evaluate(() => { document.documentElement.style.fontSize = ''; window.scrollTo(0, 0); });
	}
	const refusedResult = await page.request.post(url(`/api/stores/${clientId}/section-tests/result`), { headers: { origin: url('/').slice(0, -1), 'content-type': 'application/json' }, data: { requestId: `section-result-${Date.now()}`, runId: run1 } });
	out.resultForAborted = { status: refusedResult.status(), body: await refusedResult.json() };
	assert.notEqual(out.resultForAborted.status, 200);
	// Second test: left running, then the program End consequence lists it and aborts it.
	await page.reload({ waitUntil: 'domcontentloaded' });
	await page.getByRole('combobox', { name: 'Published definition' }).waitFor({ timeout: 15000 });
	await post(`/api/stores/${clientId}/section-tests/sample`, 'Calculate section sample');
	await page.getByText(/The saved calculation requires/).waitFor({ timeout: 10000 });
	const started2 = await post(`/api/stores/${clientId}/section-tests/start`, 'Start section test');
	const run2 = started2.runId; assert.notEqual(run2, run1);
	await page.getByText(/^State: Running/).waitFor({ timeout: 15000 });
	await page.goto(url(`/stores/${clientId}/program`), { waitUntil: 'domcontentloaded' });
	const label = 'End measured run';
	const dialog = page.getByRole('dialog', { name: `${label} confirmation` });
	await page.getByRole('button', { name: label, exact: true }).click(); await dialog.waitFor();
	await dialog.getByText(/^Measured run .* at /).waitFor({ timeout: 10000 });
	const dialogText = (await dialog.innerText()).replace(/\s+/g, ' ');
	assert.match(dialogText, /These active section tests will abort/); assert.match(dialogText, /hero-test/);
	out.endDialogText = dialogText.slice(0, 700);
	await captureDialog({ page, dialog, name: 'section-end-consequence-desktop', width: 1440, height: 900, output, receipt });
	await captureDialog({ page, dialog, name: 'section-end-consequence-phone', width: 390, height: 844, output, receipt });
	await captureDialog({ page, dialog, name: 'section-end-consequence-phone-text200', width: 390, height: 844, scale: 2, output, receipt });
	const before = writes.length;
	await dialog.getByRole('button', { name: 'Cancel' }).click(); await dialog.waitFor({ state: 'hidden' });
	assert.equal(writes.length, before, 'Cancel made no write');
	assert.equal((await get(`/stores/${clientId}/zone-tests?runId=${run2}`)).body.run.status, 'running', 'Cancel left the section test running');
	await page.getByRole('button', { name: label, exact: true }).click(); await dialog.getByText(/^Measured run .* at /).waitFor({ timeout: 10000 });
	const pending = page.waitForResponse(r => controlsWrite(r.request(), clientId));
	await dialog.getByRole('button', { name: label, exact: true }).click(); const response = await pending; const body = await response.json();
	assert.equal(response.status(), 200, JSON.stringify(body)); assert.equal(body.ok, true, JSON.stringify(body));
	page.off('request', onRequest);
	const run2After = await get(`/stores/${clientId}/zone-tests?runId=${run2}`);
	assert.equal(run2After.body.run.status, 'aborted', 'End aborted the running section test in the actual Durable Object');
	const ctx = (await get(`/api/stores/${clientId}/context`)).body;
	assert.equal(ctx.controls.pointer.programRun, null); assert.deepEqual(ctx.controls.pointer.zoneTests, []);
	const run1Still = await get(`/stores/${clientId}/zone-tests?runId=${run1}`); assert.equal(run1Still.body.run.status, 'aborted');
	out.endAbortedRunningTest = { runId: run2, status: run2After.body.run.status, endedAt: run2After.body.run.endedAt, programRun: ctx.controls.pointer.programRun, zoneTests: ctx.controls.pointer.zoneTests, resultFieldsInRun: Object.keys(run2After.body.run).filter(k => /result|lift|winner/i.test(k)) };
	await capture(page, 'section-after-program-end-desktop', 1440, 900);
	receipt.positiveJourneys.push({ name: 'operator-grade principal sampled, started and stopped a section test, then ended the program with a second test running', observed: true, ...out,
		limit: 'Starting program run, publication admission (synthetic review), measurement inputs and clock are synthetic; the published definition and arm hashes are synthetic, not from the Linux render bridge. No section result was generated: neither run reached its cutoff. The Close-with-active-tests path, Restore aborting tests, and publish refusal while tests are active (AC02.8) are not exercised here.' });
	if (out.failedChecks?.length) { receipt.sectionFailedChecks = out.failedChecks; assert.fail(`section journey evidence collected, but failed checks remain: ${out.failedChecks.map(c => c.id).join(', ')}`); }
}
