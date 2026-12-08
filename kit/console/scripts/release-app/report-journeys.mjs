import assert from 'node:assert/strict';
import { captureDialog } from './dialog-capture.mjs';

// Real browser actions over a synthetic, already-mature local run. No paid calls. Authority stays in the services.
const controlsWrite = (request, clientId) => request.method() === 'POST' && new URL(request.url()).pathname === `/stores/${clientId}/controls`;

async function readContext(page, url, clientId) {
	const response = await page.request.get(url(`/api/stores/${clientId}/context`)); assert.equal(response.status(), 200);
	return response.json();
}
async function readRun(page, url, clientId, runId) {
	const response = await page.request.get(url(`/api/stores/${clientId}/program-runs/${runId}`)); assert.equal(response.status(), 200);
	return (await response.json()).run;
}

/** Cancel (button and Escape) and keyboard behavior of a native End/Close confirmation. Returns what was observed. */
async function confirmationCases({ page, clientId, url, runId, label, tag, output, receipt, writes }) {
	const opener = page.getByRole('button', { name: label, exact: true });
	const dialog = page.getByRole('dialog', { name: `${label} confirmation` });
	const before = await readContext(page, url, clientId);
	const runBefore = await readRun(page, url, clientId, runId);
	const reads = []; const onResponse = response => { if (new URL(response.url()).pathname === `/api/stores/${clientId}/context`) reads.push(response.status()); };
	page.on('response', onResponse);
	await opener.click(); await dialog.waitFor();
	await dialog.getByText(/^Measured run .* at /).waitFor({ timeout: 10000 });
	page.off('response', onResponse);
	const text = (await dialog.innerText()).replace(/\s+/g, ' ');
	assert.match(text, tag === 'end' ? /End aborts the measured run before a reviewed final report\. Close is separate: it finishes the run after a saved final report review\./ : /Close finishes the run after final report review\. End is separate: it aborts measurement without that reviewed close\./, `${tag}: finished-after-review vs aborted explanation`);
	assert.match(text, tag === 'end' ? /The saved run becomes aborted\./ : /\(saved status: read\)/, `${tag}: stored status stays named`);
	const dangerColor = await dialog.getByRole('button', { name: label, exact: true }).evaluate(el => getComputedStyle(el).backgroundColor);
	assert.equal(dangerColor, 'rgb(142, 45, 29)', `${tag}: submit uses the existing danger color`);
	const cancel = dialog.getByRole('button', { name: 'Cancel' });
	const cancelFocused = await cancel.evaluate(el => el === document.activeElement);
	const submit = dialog.getByRole('button', { name: label, exact: true });
	const submitEnabled = await submit.isEnabled();
	await page.keyboard.press('Tab');
	const tabReachesSubmit = await submit.evaluate(el => el === document.activeElement);
	await page.keyboard.press('Tab');
	const tabWrapsToCancel = await cancel.evaluate(el => el === document.activeElement);
	await page.keyboard.press('Shift+Tab');
	const shiftTabWrapsToSubmit = await submit.evaluate(el => el === document.activeElement);
	await cancel.focus();
	const geometries = {
		desktop: await captureDialog({ page, dialog, name: `${tag}-confirm-desktop`, width: 1440, height: 900, output, receipt }),
		phone: await captureDialog({ page, dialog, name: `${tag}-confirm-phone`, width: 390, height: 844, output, receipt }),
		phone200: await captureDialog({ page, dialog, name: `${tag}-confirm-phone-text200`, width: 390, height: 844, scale: 2, output, receipt }),
	};
	const writesBefore = writes.length;
	await cancel.click(); await dialog.waitFor({ state: 'hidden' });
	const focusAfterCancel = await opener.evaluate(el => el === document.activeElement);
	await opener.click(); await dialog.getByText(/^Measured run .* at /).waitFor({ timeout: 10000 });
	await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
	const focusAfterEscape = await opener.evaluate(el => el === document.activeElement);
	assert.equal(writes.length, writesBefore, `${tag}: Cancel and Escape made no /controls write`);
	const after = await readContext(page, url, clientId); const runAfter = await readRun(page, url, clientId, runId);
	assert.deepEqual(after.controls.pointer, before.controls.pointer, `${tag}: pointer unchanged after Cancel/Escape`);
	assert.equal(runAfter.status, runBefore.status); assert.equal(runAfter.status, 'running');
	return { text: text.slice(0, 600), dangerColor, reads, cancelFocused, submitEnabled, tabReachesSubmit, tabWrapsToCancel, shiftTabWrapsToSubmit, focusAfterCancel, focusAfterEscape, geometries, pointerUnchanged: true, runStatusAfterCancel: runAfter.status, activeSectionLine: /No active section tests were found in this read\./.test(text) ? 'empty: "No active section tests were found in this read."' : (/These active section tests will abort/.test(text) ? 'active: tests listed' : 'neither line shown') };
}

export async function runReportJourney({ page, clientId, url, capture, receipt, output }) {
	const post = async (path, label) => {
		const pending = page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === 'POST');
		await page.getByRole('button', { name: label, exact: true }).click();
		const response = await pending; const body = await response.json();
		assert.equal(response.status(), 200, JSON.stringify(body)); assert.equal(body.ok, true, JSON.stringify(body)); return body;
	};
	await page.goto(url(`/stores/${clientId}/program`), { waitUntil: 'domcontentloaded' });
	await page.getByRole('button', { name: 'Prepare monthly report', exact: true }).waitFor();
	const onWhileOn = await page.getByRole('button', { name: 'Turn program on', exact: true }).count();
	assert.equal(onWhileOn, 0, 'no fresh Turn program on is offered while the program is already on');
	assert.equal((await readContext(page, url, clientId)).controls.pointer.program, 'on');
	const monthly = await post(`/api/stores/${clientId}/program-reports`, 'Prepare monthly report');
	const final = await post(`/api/stores/${clientId}/program-reports`, 'Prepare final report');
	assert.notEqual(monthly.reportId, final.reportId);
	receipt.positiveJourneys ??= [];
	receipt.positiveJourneys.push({ name: 'principal prepared monthly and final reports through actual browser/Core/SQL', observed: true, monthlyReportId: monthly.reportId, finalReportId: final.reportId, clock: 'Synthetic January run is mature at the actual October clock', observations: 'zero; no measured lift claim' });
	await capture(page, 'report-schedule-desktop', 1440, 900);
	await capture(page, 'report-schedule-phone-text200', 390, 844, 2);
	await page.locator(`a[href="/stores/${clientId}/reports?report=${final.reportId}"]`).click();
	await page.getByRole('button', { name: 'Record final report review', exact: true }).waitFor();
	const reportText = (await page.locator('#store-main').innerText()).replace(/\s+/g, ' ');
	assert.match(reportText, /No (?:visitors|buying locations|visitors and buying locations) were counted in this final report\. There is no group comparison to check\./, 'zero-count final report says nothing was counted');
	assert.doesNotMatch(reportText, /split check passed|Passed: observed/i, 'zero-count final report never claims a passed split check');
	receipt.positiveJourneys ??= []; receipt.positiveJourneys.push({ name: 'zero-count FINAL report wording', observed: true, sentence: reportText.match(/No [^.]* were counted in this final report\. There is no group comparison to check\./)?.[0] });
	await capture(page, 'final-report-desktop', 1440, 900);
	await capture(page, 'final-report-phone-text200', 390, 844, 2);
	const beforeClose = await readContext(page, url, clientId); const runId = beforeClose.controls.pointer.programRun?.runId; assert.ok(runId);
	assert.equal((await readRun(page, url, clientId, runId)).status, 'running');
	receipt.positiveJourneys.push({ name: 'preparing, saving and opening reports left the run running until explicit Close', observed: true, runId });
	await post(`/api/stores/${clientId}/reports/${final.reportId}/review`, 'Record final report review');
	const label = 'Close program run';
	await page.getByRole('button', { name: label, exact: true }).waitFor();
	await capture(page, 'reviewed-final-report-phone', 390, 844);
	const writes = []; const onRequest = request => { if (controlsWrite(request, clientId)) writes.push(request.url()); }; page.on('request', onRequest);
	const cases = await confirmationCases({ page, clientId, url, runId, label, tag: 'close', output, receipt, writes });
	// Second click, scoped to the dialog: exactly one write.
	const dialog = page.getByRole('dialog', { name: `${label} confirmation` });
	await page.getByRole('button', { name: label, exact: true }).click();
	await dialog.getByText(/^Measured run .* at /).waitFor({ timeout: 10000 });
	let releaseHeaderRead, finishHeaderRead; let headerReadError = null;
	const headerReadGate = new Promise(resolve => releaseHeaderRead = resolve);
	const headerReadFinished = new Promise(resolve => finishHeaderRead = resolve);
	await page.route(`**/api/stores/${clientId}/context`, async route => { await headerReadGate; try { await route.continue(); } catch (error) { headerReadError = error; } finally { finishHeaderRead(); } });
	const pending = page.waitForResponse(r => controlsWrite(r.request(), clientId));
	await dialog.getByRole('button', { name: label, exact: true }).click();
	const closeResponse = await pending; const closeBody = await closeResponse.json();
	assert.equal(closeResponse.status(), 200, JSON.stringify(closeBody)); assert.equal(closeBody.ok, true, JSON.stringify(closeBody));
	page.off('request', onRequest);
	assert.equal(writes.length, 1, 'exactly one Close write after the second click');
	await dialog.getByRole('button', { name: 'Dismiss', exact: true }).waitFor({ timeout: 10000 });
	assert.equal(await dialog.getByRole('button', { name: 'Close confirmation' }).count(), 0, 'sent confirmation has no Close confirmation button');
	assert.equal(await dialog.getByRole('button', { name: 'Cancel' }).count(), 0, 'sent confirmation has no Cancel button');
	try {
		await page.getByText('principal · Checking program state', { exact: true }).waitFor({ timeout: 3000 });
		await captureDialog({ page, dialog, name: 'close-accepted-refreshing-desktop', width: 1440, height: 900, output, receipt });
		receipt.closePendingHeader = 'Checking program state while the protected re-read is deliberately held';
	} finally { releaseHeaderRead(); await Promise.race([headerReadFinished, new Promise(resolve => setTimeout(resolve, 1000))]); await page.unroute(`**/api/stores/${clientId}/context`); }
	assert.equal(headerReadError, null, 'held header read was released exactly once');
	await page.waitForFunction(() => document.querySelector('.store-view > header')?.textContent?.includes('Program off'), null, { timeout: 5000 }).catch(async error => {
		receipt.closeHeaderMismatch = { header: await page.locator('.store-view > header').innerText(), protectedContext: await readContext(page, url, clientId) };
		throw error;
	});
	const acceptedDialog = { desktop: await captureDialog({ page, dialog, name: 'close-accepted-dialog-desktop', width: 1440, height: 900, output, receipt }), phone200: await captureDialog({ page, dialog, name: 'close-accepted-dialog-phone-text200', width: 390, height: 844, scale: 2, output, receipt }) };
	await capture(page, 'close-accepted-desktop', 1440, 900);
	const state = await readContext(page, url, clientId);
	assert.equal(state.controls.pointer.program, 'off'); assert.equal(state.controls.pointer.programRun, null);
	const closedRun = await readRun(page, url, clientId, runId); assert.equal(closedRun.status, 'read'); assert.ok(closedRun.endedAt);
	receipt.positiveJourneys.push({ name: 'principal reviewed the immutable final report and closed through the native two-click Close confirmation', observed: true, reportId: final.reportId, runId, cases, readback: 'program off, run cleared from actual Durable Object, saved run read with terminal time; Cancel and Escape made zero writes first', acceptedDialog });
	await page.goto(url(`/stores/${clientId}/program`), { waitUntil: 'domcontentloaded' });
	await page.getByRole('button', { name: 'Turn program on', exact: true }).waitFor({ timeout: 10000 });
	const closedText = (await page.locator('#store-main').innerText()).replace(/\s+/g, ' ');
	assert.match(closedText, /No active run/); assert.doesNotMatch(closedText, /None recorded/);
	assert.equal(await page.getByRole('button', { name: label, exact: true }).count(), 0, 'no stale Close action after the run closed');
	assert.doesNotMatch(closedText, /before closing the run/, 'no stale instruction to Close');
	assert.match(closedText, /saved run outcomes and reports/);
	receipt.positiveJourneys.push({ name: 'closed program page: Turn program on offered only when off, no active run labeled, no stale Close instruction', observed: true });
	await capture(page, 'closed-program-desktop', 1440, 900);
	await capture(page, 'closed-program-phone-text200', 390, 844, 2);
}

export async function runEndJourney({ page, clientId, runId, url, capture, receipt, output }) {
	await page.goto(url(`/stores/${clientId}/program`), { waitUntil: 'domcontentloaded' });
	const label = 'End measured run';
	const dialog = page.getByRole('dialog', { name: `${label} confirmation` });
	const writes = []; const onRequest = request => { if (controlsWrite(request, clientId)) writes.push(request.url()); }; page.on('request', onRequest);
	await page.getByRole('button', { name: label, exact: true }).waitFor();
	await capture(page, 'end-before-desktop', 1440, 900);
	const cases = await confirmationCases({ page, clientId, url, runId, label, tag: 'end', output, receipt, writes });
	// Stale/unavailable read: the fresh protected read fails, so the confirmation must block and offer no write.
	await page.route(`**/api/stores/${clientId}/context`, route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false}' }));
	await page.getByRole('button', { name: label, exact: true }).click(); await dialog.waitFor();
	await dialog.getByText(/could not be read/).waitFor({ timeout: 10000 });
	const blockedText = (await dialog.innerText()).replace(/\s+/g, ' ');
	const submit = dialog.getByRole('button', { name: label, exact: true });
	// The confirmation renders Cancel only when the fresh read fails: no submit exists to click.
	const blockedSubmitOffered = await submit.count();
	await captureDialog({ page, dialog, name: 'end-read-unavailable-phone-text200', width: 390, height: 844, scale: 2, output, receipt });
	await page.unroute(`**/api/stores/${clientId}/context`);
	await dialog.getByRole('button', { name: 'Cancel' }).click(); await dialog.waitFor({ state: 'hidden' });
	assert.equal(blockedSubmitOffered, 0, 'an unavailable read offers no End submit'); assert.equal(writes.length, 0, 'the blocked read made no write');
	// Lost response: the service applies End, the browser never hears.
	await page.getByRole('button', { name: label, exact: true }).click();
	await dialog.getByText(/^Measured run .* at /).waitFor({ timeout: 10000 });
	await page.route(`**/stores/${clientId}/controls`, async route => { await route.fetch(); await route.abort('connectionreset'); });
	await submit.click();
	await dialog.getByRole('button', { name: 'Check current state' }).waitFor({ timeout: 15000 });
	await page.unroute(`**/stores/${clientId}/controls`);
	assert.equal(writes.length, 1, 'one End request was sent');
	const serverApplied = await readRun(page, url, clientId, runId); assert.equal(serverApplied.status, 'aborted'); assert.ok(serverApplied.endedAt);
	const appliedContext = await readContext(page, url, clientId); assert.equal(appliedContext.controls.pointer.programRun, null);
	const unknownText = (await dialog.innerText()).replace(/\s+/g, ' ');
	assert.equal(await dialog.getByRole('button', { name: 'Retry exact saved request' }).count(), 0, 'retry is not offered before the state is re-read');
	assert.equal(await dialog.getByRole('button', { name: 'Dismiss', exact: true }).count(), 1, 'an unknown request offers Dismiss, not Cancel');
	assert.equal(await dialog.getByRole('button', { name: /Close confirmation/ }).count(), 0, 'no Close confirmation button');
	assert.equal(await dialog.getByRole('button', { name: 'Cancel' }).count(), 0, 'no Cancel once a request was sent');
	await captureDialog({ page, dialog, name: 'end-unknown-desktop', width: 1440, height: 900, output, receipt });
	await captureDialog({ page, dialog, name: 'end-unknown-phone-text200', width: 390, height: 844, scale: 2, output, receipt });
	// Reload with the unknown request: the exact saved request must survive and name the run.
	await page.reload({ waitUntil: 'domcontentloaded' });
	await page.getByRole('button', { name: 'View request status', exact: true }).click(); await dialog.waitFor();
	await dialog.getByText(runId, { exact: false }).first().waitFor({ timeout: 10000 });
	const reloadText = (await dialog.innerText()).replace(/\s+/g, ' ');
	await captureDialog({ page, dialog, name: 'end-unknown-after-reload-phone', width: 390, height: 844, output, receipt });
	await dialog.getByRole('button', { name: 'Check current state' }).click();
	const retry = dialog.getByRole('button', { name: 'Retry exact saved request' });
	await retry.waitFor({ timeout: 10000 });
	const pending = page.waitForResponse(r => controlsWrite(r.request(), clientId));
	await retry.click(); const response = await pending; const body = await response.json();
	page.off('request', onRequest);
	assert.equal(response.status(), 200, JSON.stringify(body)); assert.equal(body.ok, true, JSON.stringify(body));
	assert.equal(writes.length, 2, 'exactly one retry of the same request after the original');
	const finalContext = await readContext(page, url, clientId); assert.equal(finalContext.controls.pointer.program, 'off'); assert.equal(finalContext.controls.pointer.programRun, null);
	const saved = await readRun(page, url, clientId, runId); assert.equal(saved.status, 'aborted'); assert.ok(saved.endedAt);
	assert.equal(saved.endedAt, serverApplied.endedAt, 'the retry reconciled the original End; it did not end the run a second time');
	const resultFields = Object.keys(saved).filter(key => /result|lift|winner|uplift/i.test(key));
	// End clears the active pointer, but its accepted receipt must remain visible.
	await dialog.getByRole('button', { name: 'Dismiss', exact: true }).waitFor({ timeout: 10000 });
	const dialogOpenAfterAcceptedRetry = await dialog.isVisible();
	assert.equal(dialogOpenAfterAcceptedRetry, true, 'accepted End receipt survives refreshed cleared run pointer');
	await dialog.getByRole('heading', { name: 'Measured run ended', exact: true }).waitFor();
	await dialog.getByText(runId, { exact: true }).waitFor();
	assert.match(await dialog.getByRole('status').innerText(), /accepted|saved|ended/i, 'accepted End outcome remains readable');
	assert.equal(await dialog.getByRole('button', { name: /Close confirmation/ }).count(), 0, 'no Close confirmation button after retry accepted');
	await captureDialog({ page, dialog, name: 'end-accepted-dialog-desktop', width: 1440, height: 900, output, receipt });
	await captureDialog({ page, dialog, name: 'end-accepted-dialog-phone-text200', width: 390, height: 844, scale: 2, output, receipt });
	await dialog.getByRole('button', { name: 'Dismiss', exact: true }).click();
	await page.getByRole('button', { name: 'View saved result', exact: true }).click();
	await dialog.getByRole('button', { name: 'Dismiss', exact: true }).waitFor();
	const acceptedRetryObservation = { dialogOpenAfterAcceptedRetry, pageStatusText: ((await page.getByRole('status').allInnerTexts()).join(' | ')).replace(/\s+/g, ' ').slice(0, 300) };
	await capture(page, 'end-final-desktop', 1440, 900);
	receipt.positiveJourneys.push({ name: 'principal ended a run through the native confirmation: Cancel, unavailable read, lost response, reload, exact retry', observed: true, runId, cases, blockedText: blockedText.slice(0, 300), unknownText: unknownText.slice(0, 400), reloadText: reloadText.slice(0, 400), terminal: { status: saved.status, endedAt: saved.endedAt, sameEndedAtAfterRetry: true, invented_result_fields: resultFields }, readback: 'program off, run pointer cleared, saved run aborted with one terminal time', acceptedRetryObservation, limit: 'Synthetic local run; empty section consequence only. Active section consequences need the section join.' });
	await page.goto(url(`/stores/${clientId}/program`), { waitUntil: 'domcontentloaded' });
	await capture(page, 'ended-program-phone', 390, 844);
}
