import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

const controlsPath = (clientId) => `/stores/${clientId}/controls`;
const contextPath = (clientId) => `/api/stores/${clientId}/context`;
const programLaunchPath = (clientId) => `/api/stores/${clientId}/program-launch`;
const zoneRunPath = (clientId, runId) => `/stores/${clientId}/zone-tests?runId=${encodeURIComponent(runId)}`;

async function context(page, appUrl, clientId) {
	const response = await page.request.get(appUrl(contextPath(clientId)));
	assert.equal(response.status(), 200, 'protected context read');
	return response.json();
}

async function zoneRun(page, appUrl, clientId, runId) {
	const response = await page.request.get(appUrl(zoneRunPath(clientId, runId)));
	assert.equal(response.status(), 200, `protected section-run read ${runId}`);
	return (await response.json()).run;
}

async function zoneRunRead(page, appUrl, clientId, runId) {
	const response = await page.request.get(appUrl(zoneRunPath(clientId, runId)));
	assert.equal(response.status(), 200, `protected section-run result read ${runId}`);
	return response.json();
}

function controlsWrites(page, appUrl, clientId) {
	const writes = [];
	const record = (request) => {
		if (request.method() === 'POST' && new URL(request.url()).pathname === controlsPath(clientId)) writes.push(request.postData());
	};
	page.on('request', record);
	return { writes, stop: () => page.off('request', record) };
}

async function noWriteDismissal({ page, dialog, opener, writes, name }) {
	const before = writes.length;
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
	await dialog.waitFor({ state: 'hidden' });
	assert.equal(await opener.evaluate((element) => element === document.activeElement), true, `${name}: Cancel restores focus`);
	await opener.click();
	await dialog.waitFor();
	await page.keyboard.press('Escape');
	await dialog.waitFor({ state: 'hidden' });
	assert.equal(await opener.evaluate((element) => element === document.activeElement), true, `${name}: Escape restores focus`);
	assert.equal(writes.length, before, `${name}: Cancel and Escape send no control write`);
}

async function assertTerminalUnchanged({ page, appUrl, clientId, programRunId, sectionRunIds, expectedRunStatus, expectedRunEndedAt, expectedSections }) {
	const after = await context(page, appUrl, clientId);
	assert.equal(after.controls.pointer.program, 'off');
	assert.equal(after.controls.pointer.programRun, null);
	assert.deepEqual(after.controls.pointer.zoneTests, []);
	const program = await page.request.get(appUrl(`/api/stores/${clientId}/program-runs/${programRunId}`));
	assert.equal(program.status(), 200, 'terminal program-run read');
	const savedProgram = (await program.json()).run;
	assert.equal(savedProgram.status, expectedRunStatus);
	assert.equal(savedProgram.endedAt, expectedRunEndedAt, 'first program terminal time remains immutable');
	const savedSections = await Promise.all(sectionRunIds.map(runId => zoneRun(page, appUrl, clientId, runId)));
	for (const [index, savedSection] of savedSections.entries()) {
		assert.equal(savedSection.status, 'aborted');
		assert.deepEqual(savedSection, expectedSections[index], 'first terminal section record remains immutable');
	}
	return { pointer: after.controls.pointer, program: savedProgram, sections: savedSections };
}

async function assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label }) {
	assert.ok(priorTerminal?.runId, `${label}: prior terminal section test identity is required`);
	const pointer = (await context(page, appUrl, clientId)).controls.pointer;
	assert.equal(pointer.zoneTests.some(test => test.runId === priorTerminal.runId), false, `${label}: prior terminal section test remains absent from active pointer references`);
	const saved = priorTerminal.recordResponse
		? await zoneRunRead(page, appUrl, clientId, priorTerminal.runId)
		: await zoneRun(page, appUrl, clientId, priorTerminal.runId);
	assert.deepEqual(saved, priorTerminal.recordResponse ?? priorTerminal.record, `${label}: prior terminal section record remains byte-for-byte unchanged`);
	assert.equal(JSON.stringify(saved), priorTerminal.recordJson, `${label}: prior terminal section record serialization remains byte-for-byte unchanged`);
	if (priorTerminal.status === 'read') {
		assert.equal(saved.run.status, 'read', `${label}: completed prior section test stays read`);
		assert.equal(Object.hasOwn(saved.run, 'endedAt'), false, `${label}: completed prior section record has no endedAt field`);
		assert.equal(saved.result?.state, 'stored', `${label}: completed prior saved comparison remains readable`);
		assert.equal(saved.result.value.resultDigest, priorTerminal.resultDigests?.resultDigest, `${label}: completed prior result digest remains unchanged`);
		assert.equal(saved.result.value.sourceDigest, priorTerminal.resultDigests?.sourceDigest, `${label}: completed prior source digest remains unchanged`);
		return { runId: priorTerminal.runId, status: 'read', record: saved, pointer, storedResult: { resultDigest: saved.result.value.resultDigest, sourceDigest: saved.result.value.sourceDigest } };
	}
	return { runId: priorTerminal.runId, record: saved, pointer };
}

async function assertLaunchUiWithheld({ page, appUrl, clientId, label }) {
	assert.equal(await page.getByRole('button', { name: 'Launch measured run', exact: true }).count(), 0, `${label}: recovery page offers no launch action`);
	const originalUrl = page.url();
	const programPath = `/stores/${clientId}/program`;
	const changedRoute = new URL(originalUrl).pathname !== programPath;
	const dialog = page.getByRole('dialog');
	const wasOpen = await dialog.isVisible();
	if (wasOpen) await dialog.getByRole('button', { name: 'Dismiss', exact: true }).click();
	try {
		// sessionStorage belongs to the originating tab. Exercise actual dismissal
		// and route navigation there rather than an unrelated empty new tab.
		if (changedRoute) await page.goto(appUrl(programPath), { waitUntil: 'domcontentloaded' });
		const readiness = page.locator('section').filter({ hasText: 'Readiness check' });
		await readiness.first().waitFor();
		assert.equal(await readiness.getByRole('button', { name: 'Launch measured run', exact: true }).count(), 0, `${label}: Program offers no launch action`);
		const blockedMessage = 'An unresolved saved End or Close request must be reconciled before Launch.';
		await readiness.locator('.blocked').filter({ hasText: blockedMessage }).waitFor();
		return { launchButtonAvailable: false, programPath, originatingTabRouteChanged: changedRoute, dismissalDidNotClearRecovery: wasOpen, blockedMessage, independentTabOrOtherPrincipalProof: false };
	} finally {
		if (changedRoute) await page.goto(originalUrl, { waitUntil: 'domcontentloaded' });
		if (wasOpen) await page.getByRole('button', { name: 'View request status', exact: true }).click();
	}
}

// A returned readiness or Launch refusal stays recorded with its exact reason.
// This fixture has saved measurement inputs. Missing controls or an unreadable
// response leave the attempt unverified and fail the run; they cannot establish
// ineligibility or satisfy the later-Launch clause.
async function attemptLaterLaunch({ page, appUrl, clientId, oldProgram, oldSections, priorTerminal }) {
	await page.goto(appUrl(`/stores/${clientId}/program`), { waitUntil: 'domcontentloaded' });
	const readiness = page.locator('section').filter({ hasText: 'Readiness check' }).first();
	await readiness.waitFor({ timeout: 15_000 });
	const calculate = readiness.getByRole('button', { name: 'Calculate readiness', exact: true });
	await calculate.waitFor({ state: 'visible', timeout: 15_000 });
	const read = page.waitForResponse(response => response.request().method() === 'POST' && /\/(measurement-input|sample-calculations)$/.test(new URL(response.url()).pathname), { timeout: 30_000 });
	read.catch(() => {});
	const checked = page.waitForResponse(item => item.request().method() === 'GET' && new URL(item.url()).pathname === `/api/stores/${clientId}/launch-readiness`, { timeout: 15_000 });
	checked.catch(() => {});
	await calculate.click();
	const response = await read;
	const initial = await response.json().catch(() => null);
	assert.ok(initial && typeof initial.ok === 'boolean', 'later Launch requires a readable calculation response');
	if (response.status() !== 200) {
		assert.equal(initial.ok, false, 'failed calculation returns a refusal');
		assert.ok(typeof initial.reason === 'string' && initial.reason.length > 0, 'failed calculation names its refusal');
		return { attempted: true, launched: false, readinessStatus: response.status(), readiness: initial, reason: initial.reason };
	}
	assert.equal(initial.ok, true, 'successful calculation has a valid saved result');
	assert.ok(initial.check?.chosen, 'later Launch fixture has a chosen feasible calculation');
	let launchReadiness = null;
	if (response.status() === 200 && initial?.ok === true && initial.check?.chosen) {
		const checkedResponse = await checked;
		launchReadiness = { status: checkedResponse.status(), body: await checkedResponse.json().catch(() => null) };
		assert.ok(launchReadiness.body && typeof launchReadiness.body.ok === 'boolean', 'later Launch requires readable readiness');
		await readiness.getByRole('status').filter({ hasText: /current prerequisites passed|Launch is unavailable|Launch readiness could not be read|Launch readiness did not match/ }).waitFor({ timeout: 10_000 });
	}
	const launch = readiness.getByRole('button', { name: 'Launch measured run', exact: true });
	if (launchReadiness.body.ok === false) {
		assert.ok(typeof launchReadiness.body.reason === 'string' && launchReadiness.body.reason.length > 0, 'readiness refusal names its reason');
		await readiness.getByRole('status').filter({ hasText: `Launch is unavailable: ${launchReadiness.body.reason.replaceAll('_', ' ')}.` }).waitFor({ timeout: 10_000 });
		assert.equal(await launch.count(), 0, 'refused readiness withholds Launch');
		return { attempted: true, launched: false, readinessStatus: response.status(), readiness: initial, launchReadiness, reason: launchReadiness.body.reason };
	}
	assert.equal(launchReadiness.status, 200, 'passing readiness returns success');
	assert.equal(await launch.count(), 1, 'passing readiness exposes exactly one Launch control');
	assert.equal(await launch.isEnabled(), true, 'passing readiness enables Launch');
	const applied = page.waitForResponse(item => item.request().method() === 'POST' && new URL(item.url()).pathname === programLaunchPath(clientId), { timeout: 30_000 });
	applied.catch(() => {});
	await launch.click();
	const launchResponse = await applied;
	const launchBody = await launchResponse.json().catch(() => null);
	assert.ok(launchBody && typeof launchBody.ok === 'boolean', 'later Launch requires a readable response');
	if (launchResponse.status() !== 200) {
		assert.equal(launchBody.ok, false, 'failed Launch returns a refusal');
		assert.ok(typeof launchBody.reason === 'string' && launchBody.reason.length > 0, 'failed Launch names its refusal');
		return { attempted: true, launched: false, readinessStatus: response.status(), launchStatus: launchResponse.status(), launch: launchBody, reason: launchBody.reason };
	}
	assert.equal(launchBody.ok, true, 'successful Launch returns a protected receipt');
	const pointer = (await context(page, appUrl, clientId)).controls.pointer;
	assert.equal(pointer.program, 'on', 'a genuine later launch turns the program on');
	assert.ok(pointer.programRun?.runId, 'a genuine later launch has an active program identity');
	assert.notEqual(pointer.programRun.runId, oldProgram.runId, 'later launch creates a distinct program');
	assert.equal(pointer.programRun.runId, launchBody.runId, 'new pointer matches the protected Launch receipt');
	assert.deepEqual(pointer.zoneTests, [], 'a genuine later launch starts with no active references from the aborted pair');
	const newResponse = await page.request.get(appUrl(`/api/stores/${clientId}/program-runs/${pointer.programRun.runId}`));
	assert.equal(newResponse.status(), 200, 'later program can be read through protected Console');
	const newProgram = (await newResponse.json()).run;
	assert.equal(newProgram.status, 'running', 'later program is actually running');
	const oldResponse = await page.request.get(appUrl(`/api/stores/${clientId}/program-runs/${oldProgram.runId}`));
	assert.equal(oldResponse.status(), 200);
	assert.deepEqual((await oldResponse.json()).run, oldProgram, 'later Launch preserves the first terminal program record');
	for (const saved of oldSections) assert.deepEqual(await zoneRun(page, appUrl, clientId, saved.runId), saved, 'later Launch cannot revive or alter an aborted section test');
	await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: 'later Launch' });
	return { attempted: true, launched: true, readinessStatus: response.status(), launchReadiness, launchStatus: launchResponse.status(), newProgramRunId: pointer.programRun.runId, newProgramStatus: newProgram.status, pointerZoneTests: pointer.zoneTests, priorTerminalProgramAndSectionsPreserved: true };

}

async function assertLaterLaunchTerminalRecords({ page, appUrl, clientId, oldProgram, oldSections, priorTerminal, label }) {
	const terminal = await assertTerminalUnchanged({
		page, appUrl, clientId,
		programRunId: oldProgram.runId,
		sectionRunIds: oldSections.map(section => section.runId),
		expectedRunStatus: oldProgram.status,
		expectedRunEndedAt: oldProgram.endedAt,
		expectedSections: oldSections,
	});
	assert.deepEqual(terminal.program, oldProgram, `${label}: full original terminal program record remains unchanged`);
	const prior = await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label });
	return { terminal, prior };
}

async function holdAndApproveProgramForLaterLaunch({ merchantPage, page, capture, appUrl, clientId, oldProgram, oldSections, priorTerminal }) {
	assert.ok(merchantPage, 'later Launch merchant-approval recovery requires the authenticated same-store merchant page');
	await merchantPage.goto(appUrl(`/stores/${clientId}/program`), { waitUntil: 'domcontentloaded' });
	await merchantPage.getByRole('heading', { name: 'Program state', exact: true }).waitFor({ timeout: 15_000 });
	const hold = merchantPage.getByRole('button', { name: /^(Turn program off|Keep program off|Hold program off|New program hold)$/ });
	assert.equal(await hold.count(), 1, 'merchant Program exposes exactly one real hold control');
	const holdName = (await hold.textContent())?.trim();
	assert.ok(holdName && /^(Turn program off|Keep program off|Hold program off|New program hold)$/.test(holdName), 'merchant hold control has an expected label');
	await hold.click();
	const dialog = merchantPage.getByRole('dialog');
	await dialog.waitFor({ state: 'visible', timeout: 15_000 });
	const holdResponse = merchantPage.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === controlsPath(clientId), { timeout: 30_000 });
	holdResponse.catch(() => {});
	await dialog.getByRole('button', { name: holdName, exact: true }).click();
	const held = await holdResponse;
	const holdBody = await held.json().catch(() => null);
	assert.ok(holdBody && typeof holdBody.ok === 'boolean', 'merchant hold returns a readable controls response');
	assert.equal(held.status(), 200, JSON.stringify(holdBody));
	assert.equal(holdBody.ok, true, JSON.stringify(holdBody));
	const afterHold = await assertLaterLaunchTerminalRecords({ page, appUrl, clientId, oldProgram, oldSections, priorTerminal, label: 'merchant hold for later Launch' });
	await capture(merchantPage, 'later-launch-merchant-held-phone', 390, 844);

	await merchantPage.reload({ waitUntil: 'domcontentloaded' });
	const approve = merchantPage.getByRole('button', { name: 'Approve program resumption', exact: true });
	await approve.waitFor({ state: 'visible', timeout: 15_000 });
	const approvalResponse = merchantPage.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === controlsPath(clientId), { timeout: 30_000 });
	approvalResponse.catch(() => {});
	await approve.click();
	const approved = await approvalResponse;
	const approvalBody = await approved.json().catch(() => null);
	assert.ok(approvalBody && typeof approvalBody.ok === 'boolean', 'merchant approval returns a readable controls response');
	assert.equal(approved.status(), 200, JSON.stringify(approvalBody));
	assert.equal(approvalBody.ok, true, JSON.stringify(approvalBody));
	const afterApproval = await assertLaterLaunchTerminalRecords({ page, appUrl, clientId, oldProgram, oldSections, priorTerminal, label: 'merchant approval for later Launch' });
	await merchantPage.reload({ waitUntil: 'domcontentloaded' });
	await merchantPage.getByRole('heading', { name: 'Program state', exact: true }).waitFor();
	await capture(merchantPage, 'later-launch-merchant-approved-phone', 390, 844);

	return {
		storeId: clientId,
		hold: { button: holdName, status: held.status(), request: held.request().postData(), response: holdBody, pointer: afterHold.terminal.pointer },
		approval: { button: 'Approve program resumption', status: approved.status(), request: approved.request().postData(), response: approvalBody, pointer: afterApproval.terminal.pointer },
		programStayedOffUntilPrincipalLaunch: true,
		oldTerminalProgramAndAbortedSectionsPreserved: true,
		priorCompletedReadAndResultPreserved: true,
	};
}

async function runLaterLaunchAfterTerminalCleanup({ page, merchantPage, capture, appUrl, clientId, oldProgram, oldSections, priorTerminal }) {
	const initial = await attemptLaterLaunch({ page, appUrl, clientId, oldProgram, oldSections, priorTerminal });
	assert.equal(initial.launched, false, 'merchant later-Launch scenario first observes a genuine prerequisite refusal');
	const afterInitial = await assertLaterLaunchTerminalRecords({ page, appUrl, clientId, oldProgram, oldSections, priorTerminal, label: 'initial later Launch refusal' });
	if (initial.reason !== 'merchant_approval_required') return { initial, afterInitial, merchantWorkflow: null, final: null, clauseOpenReason: initial.reason ?? 'later_launch_not_admitted' };
	assert.equal(initial.launchReadiness?.status, 409, 'merchant approval prerequisite refusal comes from protected readiness');
	assert.deepEqual(initial.launchReadiness.body, { ok: false, eligibility: 'refused', reason: 'merchant_approval_required' }, 'exact merchant approval refusal precedes the real workflow');
	const merchantWorkflow = await holdAndApproveProgramForLaterLaunch({ merchantPage, page, capture, appUrl, clientId, oldProgram, oldSections, priorTerminal });
	const final = await attemptLaterLaunch({ page, appUrl, clientId, oldProgram, oldSections, priorTerminal });
	if (final.launched) { await page.goto(appUrl(`/stores/${clientId}/program`), { waitUntil: 'domcontentloaded' }); await page.getByRole('heading', { name: 'Program state', exact: true }).waitFor(); }
	await capture(page, 'later-launch-principal-final-desktop', 1440, 900);
	await capture(page, 'later-launch-principal-final-phone', 390, 844);
	const afterFinalRefusal = final.launched ? null : await assertLaterLaunchTerminalRecords({ page, appUrl, clientId, oldProgram, oldSections, priorTerminal, label: 'final later Launch refusal' });
	return {
		initial,
		afterInitial,
		merchantWorkflow,
		final,
		...(afterFinalRefusal ? { afterFinalRefusal } : {}),
		...(final.launched ? { laterLaunchVerified: true } : { clauseOpenReason: final.reason ?? 'later_launch_not_admitted' }),
	};
}

async function assertPendingTerminalWithholdsLaunch({ page, appUrl, clientId, before, programRunId, started, priorTerminal, partialContext, partialSection, partialProgram, rawTerminalStatus, terminalFault, command }) {
	const savedRequestId = JSON.parse(command).requestId;
	const pendingBefore = await terminalFault.call('operation', clientId, programRunId, savedRequestId);
	assert.equal(pendingBefore.status, 200);
	assert.equal(pendingBefore.body.present, true);
	assert.equal(pendingBefore.body.pending, true, 'original terminal intent is pending before the new launch attempt');
	const candidate = {
		requestId: `launch-withheld-${randomUUID()}`,
		runId: `run-withheld-${randomUUID()}`,
		sampleCalculationRequestId: 'withheld-sample-calculation',
		expectedSnapshotId: before.controls.pointer.snapshotId,
		expectedProfileId: 'withheld-profile',
		expectedProfileDigest: '0'.repeat(64),
		expectedCheckId: 'withheld-check',
		expectedConfigVersion: 'withheld-config',
	};
	const response = await page.request.post(appUrl(programLaunchPath(clientId)), {
		headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: candidate,
	});
	const body = await response.json();
	assert.equal(response.status(), 503, `pending terminal launch refusal: ${JSON.stringify(body)}`);
	assert.deepEqual(body, { ok: false, reason: 'launch_coordination_unavailable' }, 'schema-valid principal launch reaches Core pending-termination guard');
	const pendingAfter = await terminalFault.call('operation', clientId, programRunId, savedRequestId);
	assert.equal(pendingAfter.status, 200);
	assert.deepEqual(pendingAfter.body, pendingBefore.body, 'new launch refusal preserves the original SQLite terminal intent');
	const rawAfter = await terminalFault.call('status', clientId, programRunId);
	assert.equal(rawAfter.status, 200);
	assert.deepEqual(rawAfter.body.status, rawTerminalStatus, 'new launch refusal preserves the first raw terminal status, time and actor');
	const noRun = await page.request.get(appUrl(`/api/stores/${clientId}/program-runs/${candidate.runId}`));
	assert.equal(noRun.status(), 404, 'pending terminal launch refusal creates no candidate program run');
	assert.deepEqual((await context(page, appUrl, clientId)).controls.pointer, partialContext.controls.pointer, 'pending terminal launch refusal preserves pointer');
	assert.deepEqual(await zoneRun(page, appUrl, clientId, started.runId), partialSection, 'pending terminal launch refusal preserves active section test');
	const programResponse = await page.request.get(appUrl(`/api/stores/${clientId}/program-runs/${programRunId}`));
	assert.equal(programResponse.status(), 200, 'pending terminal launch refusal preserves original program read');
	assert.deepEqual(await programResponse.json(), partialProgram, 'pending terminal launch refusal preserves original program state');
	await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: 'pending terminal launch refusal' });
	const observed = await activity(page, appUrl, clientId);
	assert.equal(terminalAuditCount(observed, 'launch', candidate.requestId, 'launch_coordination_unavailable'), 1, 'pending terminal launch refusal is recorded without an applied launch');
	assert.equal(terminalAuditCount(observed, 'launch', candidate.requestId, 'applied'), 0, 'pending terminal launch refusal records no applied launch');
	return { request: candidate, status: response.status(), reason: body.reason, coreBoundary: 'reserveLaunch pending termination guard', candidateRunReadStatus: noRun.status(), noLaunchWriteOrRunCreated: true, pointerUnchanged: true, activeSectionUnchanged: true, originalProgramUnchanged: true, priorCompletedComparisonUnchanged: true, originalPendingIntentUnchanged: true, pendingIntent: pendingAfter.body, rawFirstTerminalStatusPreserved: rawAfter.body.status };
}

function priorTerminalReceipt(priorTerminal, afterAccepted, afterReplay) {
	if (priorTerminal.status === 'read') return {
		priorCompletedRead: {
			priorRunId: priorTerminal.runId,
			priorStatus: 'read',
			confirmationExcludedPriorRun: true,
			comparisonAndStoredResultPreserved: true,
			resultDigests: priorTerminal.resultDigests,
			afterAccepted,
			afterReplay,
		},
	};
	return {
		alreadyTerminalSeparateSection: { priorRunId: priorTerminal.runId, confirmationExcludedPriorRun: true, afterAccepted, afterReplay },
	};
}

async function runRestore({ page, appUrl, capture, clientId, started, priorTerminal, restoreTarget }) {
	assert.ok(restoreTarget?.published?.publicationId, 'Restore needs an earlier saved publication from the actual Console journey');
	const target = restoreTarget.published;
	const before = await context(page, appUrl, clientId);
	const runningBefore = await zoneRun(page, appUrl, clientId, started.runId);
	assert.equal(runningBefore.status, 'running');
	assert.equal(before.controls.pointer.zoneTests.length, 1, 'Restore precondition has one active section test');
	await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: 'Restore precondition' });

	await page.goto(appUrl(`/stores/${clientId}/versions`), { waitUntil: 'domcontentloaded' });
	const select = page.getByRole('button', { name: `Select ${target.tableVersion}`, exact: true });
	await select.waitFor({ timeout: 15_000 });
	await select.click();
	const opener = page.getByRole('button', { name: `Restore ${target.tableVersion}`, exact: true });
	await opener.waitFor({ timeout: 15_000 });
	const { writes, stop } = controlsWrites(page, appUrl, clientId);
	try {
		const dialog = page.getByRole('dialog', { name: 'Confirm restore' });
		await opener.click();
		await dialog.waitFor();
		await dialog.getByText(/^Replace live version /).waitFor({ timeout: 15_000 });
		const explanation = (await dialog.innerText()).replace(/\s+/g, ' ');
		assert.match(explanation, new RegExp(`Replace live version ${target.tableVersion === before.controls.pointer.tableVersion ? '.*' : before.controls.pointer.tableVersion} with ${target.tableVersion}`));
		assert.match(explanation, /These running section tests will abort and cannot be resumed:/);
		assert.match(explanation, new RegExp(started.runId));
		assert.doesNotMatch(explanation, new RegExp(priorTerminal.runId), 'Restore confirmation excludes the already-terminal section test');
		await capture(page, 'terminal-restore-confirm-desktop', 1440, 900);
		await capture(page, 'terminal-restore-confirm-phone', 390, 844);
		await noWriteDismissal({ page, dialog, opener, writes, name: 'Restore' });
		assert.deepEqual((await context(page, appUrl, clientId)).controls.pointer, before.controls.pointer, 'Restore Cancel/Escape retain pointer');
		assert.equal((await zoneRun(page, appUrl, clientId, started.runId)).status, 'running', 'Restore Cancel/Escape retain running section test');
		await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: 'Restore Cancel/Escape' });

		await opener.click();
		await dialog.waitFor();
		const response = page.waitForResponse((item) => item.request().method() === 'POST' && new URL(item.url()).pathname === controlsPath(clientId));
		response.catch(() => {});
		await dialog.getByRole('button', { name: 'Restore selected version', exact: true }).click();
		const accepted = await response;
		const body = await accepted.json();
		assert.equal(accepted.status(), 200, JSON.stringify(body));
		assert.equal(body.ok, true, JSON.stringify(body));
		assert.equal(body.state.pointer.tableVersion, target.tableVersion, 'actual Restore applies the earlier saved table');
		assert.deepEqual(body.state.pointer.zoneTests, [], 'actual Restore clears active section tests');
		const dismiss = dialog.getByRole('button', { name: 'Dismiss', exact: true });
		await Promise.race([
			dialog.waitFor({ state: 'hidden' }),
			dismiss.waitFor({ state: 'visible' }),
		]);
		if (await dismiss.isVisible()) {
			try { await dismiss.click(); }
			catch (error) { if (await dialog.isVisible()) throw error; }
		}
		await dialog.waitFor({ state: 'hidden' });
		await page.getByRole('button', { name: 'Read current history', exact: true }).click();
		await page.locator('ol li').first().getByText(target.tableVersion, { exact: true }).waitFor({ timeout: 15_000 });
		await page.locator('ol li').first().getByText('Live version · Current publication', { exact: true }).waitFor({ timeout: 15_000 });
		await capture(page, 'terminal-restore-accepted-desktop', 1440, 900);

		const after = await context(page, appUrl, clientId);
		assert.equal(after.controls.pointer.tableVersion, target.tableVersion);
		assert.deepEqual(after.controls.pointer.zoneTests, []);
		const terminal = await zoneRun(page, appUrl, clientId, started.runId);
		assert.equal(terminal.status, 'aborted');
		const priorAfterAccepted = await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: 'accepted Restore' });
		const replayBody = writes.at(-1);
		assert.ok(replayBody, 'actual Restore control body was observed');
		const replay = await page.request.post(appUrl(controlsPath(clientId)), { headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: JSON.parse(replayBody) });
		const replayBodyJson = await replay.json().catch(() => null);
		const replayAfter = await context(page, appUrl, clientId);
		const replayRun = await zoneRun(page, appUrl, clientId, started.runId);
		assert.equal(replayAfter.controls.pointer.tableVersion, target.tableVersion, 'replaying Restore cannot replace the restored target');
		assert.deepEqual(replayAfter.controls.pointer.zoneTests, [], 'replaying Restore cannot revive the affected test');
		assert.equal(replayRun.status, 'aborted');
		assert.deepEqual(replayRun, terminal, 'replaying Restore retains the complete first terminal section record');
		const priorAfterReplay = await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: 'Restore replay' });
		return { mode: 'restore', target: { publicationId: target.publicationId, tableVersion: target.tableVersion }, confirmation: explanation.slice(0, 700), cancelEscapeNoWrites: true, after: { pointer: after.controls.pointer, section: terminal }, replay: { status: replay.status(), ok: replayBodyJson?.ok ?? null, sectionStillAborted: true }, ...priorTerminalReceipt(priorTerminal, priorAfterAccepted, priorAfterReplay), terminal: true };
	} finally {
		stop();
	}
}

async function activity(page, appUrl, clientId) {
	const response = await page.request.get(appUrl(`/api/stores/${clientId}/activity?limit=100`));
	assert.equal(response.status(), 200, 'protected activity read');
	return response.json();
}

function terminalAuditCount(records, action, requestId, outcome) {
	return records.rows.filter((row) => row.action === action && row.outcome === outcome && row.args?.requestId === requestId).length;
}

function terminalFaultObservation(value, mode) {
	const fault = value?.fault;
	assert.equal(value?.ok, true, `terminal fault control: ${JSON.stringify(value)}`);
	assert.equal(fault?.mode, mode);
	assert.ok(['armed', 'write_applied_readback_blocked', 'readback_unavailable_observed', 'released'].includes(fault?.phase));
	return fault;
}

const terminalKinds = {
	close: { action: 'finalClose', label: 'Close program run', name: 'Close', status: 'read', acceptedHeading: 'Program run closed', faultMode: 'close-status-ack-readback' },
	end: { action: 'endRun', label: 'End measured run', name: 'End', status: 'aborted', acceptedHeading: 'Measured run ended', faultMode: 'end-status-ack-readback' },
};

const bodyHash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function exactKeys(value, keys, label) {
	assert.ok(value && typeof value === 'object' && !Array.isArray(value), `${label} is a JSON object`);
	assert.deepEqual(Object.keys(value).sort(), [...keys].sort(), `${label} has no caller-added fields`);
}

function originalTerminalCommand({ bytes, action, clientId, runId, snapshotId, final, review }) {
	const body = JSON.parse(bytes);
	const label = `${action} original browser command`;
	exactKeys(body, action === 'endRun'
		? ['action', 'requestId', 'expectedSnapshotId', 'runId']
		: ['action', 'requestId', 'expectedSnapshotId', 'runId', 'reportId', 'reviewId'], label);
	assert.equal(body.action, action, label);
	assert.ok(typeof body.requestId === 'string' && /^[\w-]{1,128}$/.test(body.requestId), `${label} has a bounded request ID`);
	assert.equal(body.expectedSnapshotId, snapshotId, `${label} uses the current protected snapshot`);
	assert.equal(body.runId, runId, `${label} targets the active measured run`);
	if (action === 'finalClose') {
		assert.equal(body.reportId, final.reportId, 'Close original browser command uses the UI-prepared final report');
		assert.equal(body.reviewId, review.receipt.review_id, 'Close original browser command uses the principal UI review');
	}
	return { action, requestId: body.requestId, bytes, body, bodySha256: bodyHash(bytes) };
}

async function captureOriginalTerminalCommand({ page, appUrl, clientId, destination, label, dialogName }) {
	const capturePage = await page.context().newPage();
	const target = controlsPath(clientId);
	const captured = [];
	let resolveCapture, rejectCapture, captureTimeout;
	const captureComplete = new Promise((resolve, reject) => { resolveCapture = resolve; rejectCapture = reject; });
	captureComplete.catch(() => {});
	const handler = async (route) => {
		const request = route.request();
		if (request.method() !== 'POST' || new URL(request.url()).pathname !== target) return route.continue();
		try {
			assert.equal(await request.headerValue('origin'), new URL(appUrl('/')).origin, `${label} original browser request keeps the same-origin protected boundary`);
			const bytes = request.postData();
			assert.ok(bytes, `${label} original browser request has bytes`);
			captured.push(bytes);
			await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ ok: false, reason: 'fresh_admission_capture' }) });
			resolveCapture(bytes);
		} catch (error) {
			rejectCapture(error);
			await route.abort('failed').catch(() => {});
		}
	};
	try {
		await capturePage.route('**/*', handler);
		const response = await capturePage.goto(appUrl(destination), { waitUntil: 'domcontentloaded' });
		assert.equal(response?.status(), 200, `${label} original browser control page`);
		const opener = capturePage.getByRole('button', { name: label, exact: true });
		await opener.waitFor({ timeout: 15_000 });
		await opener.click();
		const dialog = capturePage.getByRole('dialog', { name: dialogName });
		await dialog.getByText(/^Measured run .* at /).waitFor({ timeout: 15_000 });
		captureTimeout = setTimeout(() => rejectCapture(new Error(`${label} original request capture timed out`)), 15_000);
		await dialog.getByRole('button', { name: label, exact: true }).click();
		const bytes = await captureComplete;
		assert.equal(captured.length, 1, `${label} captures exactly one original browser control body`);
		return bytes;
	} finally {
		clearTimeout(captureTimeout);
		await capturePage.unroute('**/*', handler);
		await capturePage.close();
	}
}

async function runFreshAdmissionRace({ page, appUrl, clientId, started, priorTerminal, before, programRunId, final, review, terminalFreshAdmission, beforeActivity }) {
	assert.ok(final?.reportId && review?.receipt?.review_id, 'fresh admission requires the UI-prepared final report and principal review');
	assert.equal(review.receipt.report_id, final.reportId, 'fresh admission review names the UI-prepared final report');
	const expectedSnapshotId = before.controls.pointer.snapshotId;
	assert.ok(expectedSnapshotId, 'fresh admission starts from an actual protected snapshot');
	const endBytes = await captureOriginalTerminalCommand({
		page, appUrl, clientId, destination: `/stores/${clientId}/program`, label: 'End measured run', dialogName: 'End measured run confirmation',
	});
	const closeBytes = await captureOriginalTerminalCommand({
		page, appUrl, clientId, destination: `/stores/${clientId}/reports?report=${final.reportId}`, label: 'Close program run', dialogName: 'Close program run confirmation',
	});
	const end = originalTerminalCommand({ bytes: endBytes, action: 'endRun', clientId, runId: programRunId, snapshotId: expectedSnapshotId, final, review });
	const close = originalTerminalCommand({ bytes: closeBytes, action: 'finalClose', clientId, runId: programRunId, snapshotId: expectedSnapshotId, final, review });
	assert.notEqual(end.requestId, close.requestId, 'fresh admission commands are distinct originals');
	assert.notEqual(end.bodySha256, close.bodySha256, 'fresh admission commands have distinct byte hashes');

	const readBoundary = async (label) => {
		const [journal, immutableLaunch, terminalStatus, state, activeSection] = await Promise.all([
			terminalFreshAdmission.readJournal({ clientId, runId: programRunId }),
			terminalFreshAdmission.readImmutableLaunch({ clientId, runId: programRunId }),
			terminalFreshAdmission.readTerminalStatus({ clientId, runId: programRunId }),
			context(page, appUrl, clientId),
			zoneRun(page, appUrl, clientId, started.runId),
		]);
		assert.equal(journal.count, 0, `${label}: the actual SQLite terminal journal has no saved intent`);
		assert.equal(journal.pending, 0, `${label}: the actual SQLite terminal journal has no pending intent`);
		assert.deepEqual(journal.operations, [], `${label}: the actual SQLite terminal journal is empty for this running run`);
		assert.equal(immutableLaunch.status, 'running', `${label}: immutable launch still says running`);
		assert.equal(immutableLaunch.endedAt, null, `${label}: immutable launch has no end time`);
		assert.equal(terminalStatus.status, 'running', `${label}: terminal status remains running before admission`);
		assert.deepEqual(state.controls.pointer, before.controls.pointer, `${label}: protected pointer remains the running snapshot`);
		assert.equal(activeSection.status, 'running', `${label}: active section test remains running`);
		const prior = await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label });
		return { journal, immutableLaunch, terminalStatus, pointer: state.controls.pointer, activeSection, priorCompletedRead: prior };
	};
	const postExact = (entry) => page.request.post(appUrl(controlsPath(clientId)), {
		headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: entry.bytes, timeout: terminalFreshAdmission.limits.timeoutMs + 5_000,
	});

	const beforeNegative = await readBoundary('fresh-admission missing-partner precondition');
	let negative;
	if (terminalFreshAdmission.negative) {
		const barrier = terminalFreshAdmission.arm({ clientId, expected: [end, close] });
		try {
			const rejected = await postExact(end);
			const body = await rejected.json();
			assert.equal(rejected.status(), 504, 'lone fresh End times out before proxy forwarding');
			assert.deepEqual(body, { ok: false, reason: 'terminal_concurrency_timeout' });
			await assert.rejects(barrier.wait(), /terminal_concurrency_timeout/);
			const observation = barrier.snapshot();
			assert.equal(observation.arrivals.length, 1, 'missing-partner gate observes one original request');
			assert.equal(observation.maximumInFlight, 0, 'missing-partner gate forwards no request');
			assert.equal(observation.arrivals[0].forwardStartedAt, undefined, 'missing-partner gate times out before forwarding');
			const after = await readBoundary('fresh-admission missing-partner result');
			negative = { mode: terminalFreshAdmission.negative, status: rejected.status(), firstRequestWasRejectedBeforeForward: true, observation, before: beforeNegative, after };
		} finally {
			barrier.cleanup();
		}
	}

	const barrier = terminalFreshAdmission.arm({
		clientId,
		expected: [end, close],
		beforeForward: () => readBoundary('fresh-admission release boundary'),
	});
	let observation;
	try {
		const ordered = terminalFreshAdmission.submissionOrder === 'close-first' ? [close, end] : [end, close];
		const [firstResponse, secondResponse, completed] = await Promise.all([postExact(ordered[0]), postExact(ordered[1]), barrier.wait()]);
		const [endResponse, closeResponse] = ordered[0].action === 'endRun' ? [firstResponse, secondResponse] : [secondResponse, firstResponse];
		observation = completed;
		assert.equal(observation.arrivals.length, 2, 'fresh pair reached the proxy barrier twice');
		assert.equal(observation.allArrivedBeforeForward, true, 'proxy held both original requests before first forwarding');
		assert.equal(observation.maximumInFlight, 2, 'fresh pair overlapped after the shared proxy release');
		assert.equal(observation.overlapObserved, true, 'fresh pair has overlapping protected request intervals');
		const results = await Promise.all([
			endResponse.json().then(body => ({ entry: end, response: endResponse, body })),
			closeResponse.json().then(body => ({ entry: close, response: closeResponse, body })),
		]);
		const winners = results.filter(result => result.response.status() === 200 && result.body?.ok === true);
		const losers = results.filter(result => result.response.status() !== 200 || result.body?.ok !== true);
		assert.equal(winners.length, 1, `fresh pair has one genuine terminal winner: ${JSON.stringify(results.map(result => ({ action: result.entry.action, status: result.response.status(), ok: result.body?.ok, reason: result.body?.reason })))}`);
		assert.equal(losers.length, 1, 'fresh pair has one losing opposite request');
		assert.equal(losers[0].response.status(), 409, `fresh losing opposite request is a protected refusal: ${JSON.stringify(losers[0].body)}`);
		const winner = winners[0], loser = losers[0];
		const expectedStatus = winner.entry.action === 'finalClose' ? 'read' : 'aborted';
		const [firstStatus, winnerOperation, loserOperation, journal, immutableLaunch, settledContext, settledProgramResponse, settledSection] = await Promise.all([
			terminalFreshAdmission.readTerminalStatus({ clientId, runId: programRunId }),
			terminalFreshAdmission.readOperation({ clientId, runId: programRunId, requestId: winner.entry.requestId }),
			terminalFreshAdmission.readOperation({ clientId, runId: programRunId, requestId: loser.entry.requestId }),
			terminalFreshAdmission.readJournal({ clientId, runId: programRunId }),
			terminalFreshAdmission.readImmutableLaunch({ clientId, runId: programRunId }),
			context(page, appUrl, clientId),
			page.request.get(appUrl(`/api/stores/${clientId}/program-runs/${programRunId}`)),
			zoneRun(page, appUrl, clientId, started.runId),
		]);
		assert.equal(firstStatus.status, expectedStatus, 'first saved terminal status belongs to the actual winning request');
		assert.ok(typeof firstStatus.endedAt === 'string' && Number.isFinite(Date.parse(firstStatus.endedAt)), 'first saved terminal time is recorded');
		assert.ok(typeof firstStatus.actor === 'string' && firstStatus.actor.length > 0, 'first saved terminal actor is recorded');
		assert.equal(winnerOperation.present, true, 'winning request saved one real SQLite terminal operation');
		assert.equal(winnerOperation.pending, false, 'winning SQLite terminal operation completed cleanup');
		assert.equal(winnerOperation.terminalStatus, expectedStatus, 'winning SQLite terminal operation matches the saved first status');
		assert.equal(winnerOperation.endedAt, firstStatus.endedAt, 'winning SQLite terminal time matches the saved first status');
		assert.equal(loserOperation.present, false, 'losing opposite request did not replace or create a terminal intent');
		assert.equal(journal.count, 1, 'exactly one terminal operation exists after the fresh race');
		assert.equal(journal.pending, 0, 'fresh race leaves no unfinished terminal operation');
		assert.equal(journal.operations[0].intentSha256, winnerOperation.intentSha256, 'journal exposes the winner intent bytes by exact digest');
		assert.equal(immutableLaunch.status, 'running', 'immutable launch stays running after the terminal decision');
		assert.equal(immutableLaunch.endedAt, null, 'immutable launch does not replace the saved terminal time');
		assert.equal(settledContext.controls.pointer.program, 'off', 'fresh winner turns the program off');
		assert.equal(settledContext.controls.pointer.programRun, null, 'fresh winner clears the active program run');
		assert.deepEqual(settledContext.controls.pointer.zoneTests, [], 'fresh winner clears active section-test references');
		assert.equal(settledProgramResponse.status(), 200, 'fresh winner protected program read');
		const settledProgram = (await settledProgramResponse.json()).run;
		assert.equal(settledProgram.status, expectedStatus, 'protected run read reconciles the winning terminal status');
		assert.equal(settledProgram.endedAt, firstStatus.endedAt, 'protected run read exposes the first terminal time');
		assert.equal(settledSection.status, 'aborted', 'fresh winner aborts the active section test');
		const savedSection = settledSection;
		const retry = await postExact(winner.entry);
		const retryBody = await retry.json();
		assert.equal(retry.status(), 200, `exact ${winner.entry.action} retry returns the saved result`);
		assert.equal(retryBody.ok, true, 'exact winner retry remains applied without a second terminal transition');
		const replay = await postExact(winner.entry);
		const replayBody = await replay.json();
		assert.equal(replay.status(), 200, `exact ${winner.entry.action} replay returns the saved result`);
		assert.equal(replayBody.ok, true, 'exact winner replay remains applied without a second terminal transition');
		const loserReplay = await postExact(loser.entry);
		const loserReplayBody = await loserReplay.json();
		assert.equal(loserReplay.status(), 409, 'exact losing opposite replay remains refused');
		assert.equal(loserReplayBody.ok, false, 'exact losing opposite replay cannot revive or replace the winner');
		const [afterRetryStatus, afterRetryOperation, replayState, priorAfterReplay, finalActivity] = await Promise.all([
			terminalFreshAdmission.readTerminalStatus({ clientId, runId: programRunId }),
			terminalFreshAdmission.readOperation({ clientId, runId: programRunId, requestId: winner.entry.requestId }),
			assertTerminalUnchanged({ page, appUrl, clientId, programRunId, sectionRunIds: [started.runId], expectedRunStatus: expectedStatus, expectedRunEndedAt: settledProgram.endedAt, expectedSections: [savedSection] }),
			assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: 'fresh-admission winner retry and replay' }),
			activity(page, appUrl, clientId),
		]);
		assert.deepEqual(afterRetryStatus, firstStatus, 'winner retry and replay preserve the first saved status, time and actor');
		assert.deepEqual(afterRetryOperation, winnerOperation, 'winner retry and replay preserve the saved SQLite intent bytes');
		assert.equal(terminalAuditCount(finalActivity, winner.entry.action, winner.entry.requestId, 'applied'), 1, 'one applied terminal audit survives fresh admission, retry, and replay');
		assert.equal(terminalAuditCount(finalActivity, loser.entry.action, loser.entry.requestId, 'applied'), 0, 'losing opposite request has no applied terminal audit');
		return {
			mode: 'fresh-admission-race',
			submissionOrder: terminalFreshAdmission.submissionOrder,
			limits: terminalFreshAdmission.limits,
			activity: { before: beforeActivity.rows.length, appliedWinner: terminalAuditCount(finalActivity, winner.entry.action, winner.entry.requestId, 'applied'), appliedLoser: terminalAuditCount(finalActivity, loser.entry.action, loser.entry.requestId, 'applied') },
			prerequisites: { finalReportId: final.reportId, principalReviewId: review.receipt.review_id, reportPreparedAndReviewedThroughExistingUi: true },
			originalRequests: [end, close].map(({ action, requestId, bodySha256 }) => ({ action, requestId, bodySha256, authenticatedBrowserControl: true })),
			negative,
			boundary: observation.beforeForwardObservation,
			transport: { observation, scope: 'overlapping protected endpoint requests at the Node proxy; not Durable Object scheduling order' },
			winner: { action: winner.entry.action, requestId: winner.entry.requestId, responseStatus: winner.response.status(), firstTerminalStatus: firstStatus, sqliteOperation: winnerOperation },
			loser: { action: loser.entry.action, requestId: loser.entry.requestId, responseStatus: loser.response.status(), reason: loser.body.reason, sqliteOperationAbsent: true, replayStatus: loserReplay.status(), replayReason: loserReplayBody.reason },
			cleanup: { completed: true, after: replayState },
			priorCompletedRead: priorAfterReplay,
			idempotency: { retryStatus: retry.status(), replayStatus: replay.status(), firstTerminalPreserved: true, intentBytesPreservedBySha256: true, oneAppliedAudit: true },
			limitations: ['Local isolated acceptance only; no hosted activation or production SQL.', 'The proxy establishes overlapping protected request intervals, not Durable Object scheduling order; submission order does not predetermine the accepted winner.', 'The immutable launch record remains running by design and is not used as the terminal authority.'],
			terminal: true,
		};
	} finally {
		barrier.cleanup();
	}
}

async function readTerminalRoleDenialBoundary({ page, appUrl, clientId, programRunId, priorTerminal, terminalRoleDenial, label }) {
	const [state, programResponse, terminalAuthority, journal, controlResponse] = await Promise.all([
		context(page, appUrl, clientId),
		page.request.get(appUrl(`/api/stores/${clientId}/program-runs/${programRunId}`)),
		terminalRoleDenial.readTerminalAuthority({ clientId, runId: programRunId }),
		terminalRoleDenial.readJournal({ clientId, runId: programRunId }),
		page.request.get(appUrl(controlsPath(clientId))),
	]);
	assert.equal(controlResponse.status(), 200, `${label}: protected complete control-state read`);
	const controlState = await controlResponse.json();
	assert.deepEqual(controlState.pointer, state.controls.pointer, `${label}: full control-state pointer matches Console context`);
	assert.equal(programResponse.status(), 200, `${label}: protected program read`);
	const program = (await programResponse.json()).run;
	assert.equal(program.status, 'running', `${label}: protected program remains running`);
	assert.equal(program.endedAt, null, `${label}: protected program has no terminal time`);
	assert.equal(terminalAuthority.status, 'running', `${label}: raw terminal authority remains running`);
	assert.equal(Object.hasOwn(terminalAuthority, 'endedAt'), false, `${label}: running raw status has no terminal time field`);
	assert.equal(journal.pending, 0, `${label}: no terminal intent is pending`);
	const activeTests = await Promise.all(state.controls.pointer.zoneTests.map(async (test) => ({
		runId: test.runId,
		testId: test.testId,
		record: await zoneRunRead(page, appUrl, clientId, test.runId),
	})));
	assert.ok(activeTests.length > 0, `${label}: every active test record is observed`);
	for (const active of activeTests) assert.equal(active.record.run.status, 'running', `${label}: active section test ${active.runId} remains running`);
	const priorCompleted = await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label });
	return {
		controlState,
		pointer: state.controls.pointer,
		program: { status: program.status, endedAt: program.endedAt },
		rawTerminalAuthority: terminalAuthority,
		activeTests,
		priorCompleted,
		journal,
	};
}

async function runTerminalRoleDenial({ page, rolePages, appUrl, clientId, started, priorTerminal, before, programRunId, final, review, terminalRoleDenial }) {
	const originalUrl = page.url();
	const auditAuthorityRaces = await terminalRoleDenial.verifyAuditRaces();
	assert.equal(priorTerminal.status, 'read', 'role denial requires the actual prior completed read section');
	assert.ok(final?.reportId && review?.receipt?.review_id, 'role denial prepares and reviews a real final report before Close');
	assert.equal(review.receipt.report_id, final.reportId, 'role-denial review names the prepared final report');
	assert.ok(rolePages?.principal && rolePages?.operator && rolePages?.merchant, 'role denial requires real authenticated principal, operator, and merchant pages');
	const expectedSnapshotId = before.controls.pointer.snapshotId;
	assert.ok(expectedSnapshotId, 'role denial uses the current protected snapshot');
	const end = originalTerminalCommand({
		bytes: await captureOriginalTerminalCommand({ page: rolePages.principal, appUrl, clientId, destination: `/stores/${clientId}/program`, label: 'End measured run', dialogName: 'End measured run confirmation' }),
		action: 'endRun', clientId, runId: programRunId, snapshotId: expectedSnapshotId, final, review,
	});
	const close = originalTerminalCommand({
		bytes: await captureOriginalTerminalCommand({ page: rolePages.principal, appUrl, clientId, destination: `/stores/${clientId}/reports?report=${final.reportId}`, label: 'Close program run', dialogName: 'Close program run confirmation' }),
		action: 'finalClose', clientId, runId: programRunId, snapshotId: expectedSnapshotId, final, review,
	});
	assert.notEqual(end.requestId, close.requestId, 'role-denial originals use separate request IDs');
	const attempts = [
		...['operator', 'merchant'].map(role => ({ role, original: end, expectedStatus: 409, expectedReason: 'principal_role_required', boundary: 'Core protected terminal control returned a role refusal; Console forwarded schema-valid End.' })),
		...['operator', 'merchant'].map(role => ({ role, original: close, expectedStatus: 403, expectedReason: 'principal_role_required', boundary: 'Console principal-role gate refused Close before final-report loading or Core terminal admission.' })),
	];
	const outcomes = [];
	for (const attempt of attempts) {
		const requestId = randomUUID();
		const command = { ...attempt.original.body, requestId };
		const beforeAttempt = await readTerminalRoleDenialBoundary({ page, appUrl, clientId, programRunId, priorTerminal, terminalRoleDenial, label: `${attempt.role} ${attempt.original.action} before refusal` });
		const beforeActivity = await activity(page, appUrl, clientId);
		assert.deepEqual(await terminalRoleDenial.readConsoleRefusal({ clientId, requestId }), [], 'fresh role-denial request has no prior Console refusal receipt');
		const response = await rolePages[attempt.role].request.post(appUrl(controlsPath(clientId)), {
			headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' },
			data: command,
		});
		const body = await response.json();
		assert.equal(response.status(), attempt.expectedStatus, `${attempt.role} ${attempt.original.action} refusal status: ${JSON.stringify(body)}`);
		assert.deepEqual(body, { ok: false, reason: attempt.expectedReason, ...(attempt.original.action === 'endRun' ? { state: beforeAttempt.controlState } : {}) }, `${attempt.role} ${attempt.original.action} matches the actual public refusal contract`);
		const [afterAttempt, operation, afterActivity] = await Promise.all([
			readTerminalRoleDenialBoundary({ page, appUrl, clientId, programRunId, priorTerminal, terminalRoleDenial, label: `${attempt.role} ${attempt.original.action} after refusal` }),
			terminalRoleDenial.readOperation({ clientId, runId: programRunId, requestId }),
			activity(page, appUrl, clientId),
		]);
		assert.deepEqual(operation, { present: false }, `${attempt.role} ${attempt.original.action} creates no terminal operation or pending intent`);
		assert.deepEqual(afterAttempt.controlState, beforeAttempt.controlState, `${attempt.role} ${attempt.original.action} preserves the full control state`);
		assert.deepEqual(afterAttempt.pointer, beforeAttempt.pointer, `${attempt.role} ${attempt.original.action} preserves the full current pointer`);
		assert.deepEqual(afterAttempt.program, beforeAttempt.program, `${attempt.role} ${attempt.original.action} preserves protected program status and endedAt`);
		assert.deepEqual(afterAttempt.rawTerminalAuthority, beforeAttempt.rawTerminalAuthority, `${attempt.role} ${attempt.original.action} preserves the raw terminal authority/status object`);
		assert.deepEqual(afterAttempt.activeTests, beforeAttempt.activeTests, `${attempt.role} ${attempt.original.action} preserves every active saved test record`);
		assert.deepEqual(afterAttempt.priorCompleted, beforeAttempt.priorCompleted, `${attempt.role} ${attempt.original.action} preserves the completed prior result`);
		assert.deepEqual(afterAttempt.journal, beforeAttempt.journal, `${attempt.role} ${attempt.original.action} preserves the terminal journal`);
		assert.equal(terminalAuditCount(afterActivity, attempt.original.action, requestId, 'applied'), 0, `${attempt.role} ${attempt.original.action} has no applied terminal audit`);
		const coreRefusalAuditCount = terminalAuditCount(afterActivity, attempt.original.action, requestId, attempt.expectedReason);
		if (attempt.original.action === 'endRun') assert.equal(coreRefusalAuditCount, 1, `${attempt.role} End has one saved Core refusal audit`);
		const consoleRefusals = await terminalRoleDenial.readConsoleRefusal({ clientId, requestId });
		if (attempt.original.action === 'finalClose') {
			assert.equal(consoleRefusals.length, 1, `${attempt.role} Close has one actual durable Console refusal receipt`);
			const row = consoleRefusals[0];
			assert.equal(Object.keys(row).length, 9, 'minimal Console receipt contains no protected report/review/evidence fields');
			assert.equal(row.client_id, clientId);
			assert.equal(row.actor_user_id, terminalRoleDenial.expectedActor(attempt.role));
			assert.ok(/^[0-9a-f-]{36}$/i.test(row.refusal_id) && /^[0-9a-f-]{36}$/i.test(row.actor_session_id));
			assert.equal(row.source, 'authenticated_rpc', 'receipt is a database role-check record, not independent HTTP-event proof');
			assert.equal(row.action, 'finalClose');
			assert.equal(row.reason, attempt.expectedReason);
			assert.equal(row.request_id, requestId);
			assert.ok(Number.isFinite(Date.parse(row.refused_at)));
			const replay = await rolePages[attempt.role].request.post(appUrl(controlsPath(clientId)), {
				headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: command,
			});
			assert.equal(replay.status(), 403);
			assert.deepEqual(await replay.json(), { ok: false, reason: attempt.expectedReason });
			assert.deepEqual(await terminalRoleDenial.readConsoleRefusal({ clientId, requestId }), consoleRefusals, 'exact Close refusal replay preserves one original audit receipt');
			assert.deepEqual(await readTerminalRoleDenialBoundary({ page, appUrl, clientId, programRunId, priorTerminal, terminalRoleDenial, label: 'Close refusal replay' }), afterAttempt, 'exact refusal replay leaves all protected state unchanged');
		} else assert.deepEqual(consoleRefusals, [], 'Core End refusal is not mislabeled as a Console Close refusal');
		outcomes.push({
			role: attempt.role,
			action: attempt.original.action,
			requestId,
			originalRequestId: attempt.original.requestId,
			originalBodySha256: attempt.original.bodySha256,
			status: response.status(),
			reason: body.reason,
			boundary: attempt.boundary,
			operationAbsent: true,
			appliedTerminalAudit: 0,
			coreRefusalAuditCount,
			coreRefusalAuditable: coreRefusalAuditCount > 0,
			consoleRefusalAuditVerified: attempt.original.action === 'finalClose',
			consoleRefusals,
			consoleReceiptProvenance: 'authenticated_rpc role check; HTTP refusal separately observed by this local run',
			refusalAuditDelta: afterActivity.rows.length - beforeActivity.rows.length,
		});
	}
	await page.goto(originalUrl, { waitUntil: 'domcontentloaded' });
	return {
		mode: 'same-store-unauthorized-terminal-role-denial',
		auditAuthorityRaces,
		prerequisites: { priorCompletedRead: true, finalReportId: final.reportId, principalReviewId: review.receipt.review_id, finalReportPreparedAndReviewedBeforeClose: true },
		originalCommands: [end, close].map(({ action, requestId, bodySha256 }) => ({ action, requestId, bodySha256, capturedFromPrincipalBrowser: true })),
		denials: outcomes,
		limits: [terminalRoleDenial.limits.transport, 'A finalClose refusal at 403 is the Console role boundary. End returns Core\'s public role refusal at 409; neither result is a substitute for the later principal terminal action.'],
	};
}

function refusalBody(responseText) {
	try { return JSON.parse(responseText); }
	catch { return null; }
}

export function assertNoProtectedResponse(text, protectedValues, label) {
	for (const value of protectedValues.filter(value => typeof value === 'string' && value.length > 0)) {
		assert.equal(text.includes(value), false, `${label}: refusal does not expose protected identifier ${value}`);
	}
}

async function terminalBoundarySnapshot({ page, appUrl, clientId, programRunId, sectionRunIds, priorTerminal, transport }) {
	const [store, programResponse, rawTerminal, journal, sections, prior, history] = await Promise.all([
		context(page, appUrl, clientId),
		page.request.get(appUrl(`/api/stores/${clientId}/program-runs/${programRunId}`)),
		transport.readTerminalStatus({ clientId, runId: programRunId }),
		transport.readJournal({ clientId, runId: programRunId }),
		Promise.all(sectionRunIds.map(runId => zoneRunRead(page, appUrl, clientId, runId))),
		priorTerminal ? zoneRunRead(page, appUrl, clientId, priorTerminal.runId) : Promise.resolve(null),
		activity(page, appUrl, clientId),
	]);
	assert.equal(programResponse.status(), 200, 'request-boundary protected program read');
	return {
		pointer: store.controls.pointer,
		program: (await programResponse.json()).run,
		rawTerminal,
		journal,
		sections,
		priorCompletedRead: prior,
		receiptHistory: history,
	};
}

export function assertTerminalBoundaryStatePreserved(before, after, label) {
	assert.deepEqual(after.pointer, before.pointer, `${label}: pointer is unchanged`);
	assert.deepEqual(after.program, before.program, `${label}: terminal program object is unchanged`);
	assert.deepEqual(after.rawTerminal, before.rawTerminal, `${label}: raw terminal status object is unchanged`);
	assert.deepEqual(after.journal, before.journal, `${label}: terminal request journal is unchanged`);
	assert.deepEqual(after.sections, before.sections, `${label}: active terminal objects are unchanged`);
	assert.deepEqual(after.priorCompletedRead, before.priorCompletedRead, `${label}: prior completed read record is unchanged`);
	const retainedRows = new Set(after.receiptHistory.rows.map(row => JSON.stringify(row)));
	for (const row of before.receiptHistory.rows) assert.ok(retainedRows.has(JSON.stringify(row)), `${label}: prior audit history is unchanged`);
}

export function refusalAuditObservation({ before, after, action, requestId, reason, consoleRefusals, expectedActor, boundaryEvents = [], boundaryEventId, expectedClientId, privateEvent = false }) {
	const priorMaximumSeq = Math.max(-1, ...before.receiptHistory.rows.map(row => row.seq ?? -1));
	const hasRequestId = typeof requestId === 'string';
	const matchedRows = after.receiptHistory.rows.filter(row => row.action === action && (hasRequestId
		? row.args?.requestId === requestId
		: expectedActor && row.actor === expectedActor.userId && Number.isSafeInteger(row.seq) && row.seq > priorMaximumSeq));
	for (const row of matchedRows) {
		assert.notEqual(row.outcome, 'applied', 'a refused request cannot have an applied audit observation');
		if (typeof reason === 'string') assert.equal(row.outcome, reason, 'refusal audit outcome matches the observed refusal');
		// Console's protected activity projection deliberately omits session IDs.
		// Bind the visible actor here; do not invent session proof from this API.
		if (expectedActor) assert.equal(row.actor, expectedActor.userId);
	}
	for (const row of consoleRefusals) {
		assert.equal(row.action, action); assert.equal(row.request_id, requestId); assert.equal(row.reason, reason); assert.equal(row.source, 'authenticated_rpc');
		if (expectedActor) { assert.equal(row.actor_user_id, expectedActor.userId); assert.equal(row.actor_session_id, expectedActor.sessionId); }
	}
	const activityRows = matchedRows.filter(row => typeof reason === 'string' && row.outcome === reason);
	if (boundaryEventId) {
		assert.equal(boundaryEvents.length, 1, 'HTTP refusal event resolves to exactly one private audit record');
		const row = boundaryEvents[0];
		assert.equal(row.event_id, boundaryEventId, 'audit ID matches the HTTP response');
		assert.equal(row.source, 'console_http');
		assert.equal(row.actor_user_id, expectedActor.userId);
		assert.equal(row.actor_session_id, expectedActor.sessionId);
		assert.equal(row.attempted_client_id, expectedClientId);
		assert.ok(Number.isFinite(Date.parse(row.refused_at)), 'audit has a server timestamp');
		assert.equal(row.activity_client_id, privateEvent ? null : expectedClientId);
		assert.equal(row.action, privateEvent || reason === 'invalid_request' ? 'controls_request' : action);
		assert.equal(row.reason, privateEvent ? 'store_authority_refused' : reason === 'final_report_evidence_refused' ? 'final_close_evidence_refused' : reason);
		const projected = after.receiptHistory.rows.filter(item => item.eventKey === `console.refusal_audit:${boundaryEventId}`);
		if (privateEvent) assert.equal(projected.length, 0, 'private denial is absent from store Activity');
		else {
			assert.equal(projected.length, 1, 'safe same-store summary is visible');
			assert.equal(projected[0].source, 'console.refusal_audit');
			assert.equal(projected[0].eventReference, boundaryEventId, 'visible event matches the HTTP refusal header');
			assert.equal(projected[0].actor, expectedActor.userId);
			assert.equal(projected[0].action, row.action);
			assert.equal(projected[0].outcome, row.reason);
			assert.deepEqual(projected[0].args, {});
			assert.equal(projected[0].fromSnapshotId, null); assert.equal(projected[0].toSnapshotId, null);
			assert.equal('seq' in projected[0], false, 'Console does not invent a Core sequence');
			for (const key of ['actor_session_id', 'attempted_client_id', 'requested_activity_client_id', 'sessionId']) assert.equal(key in projected[0], false);
			assert.equal(JSON.stringify(projected[0]).includes(expectedActor.sessionId), false, 'session stays private');
		}
	} else assert.equal(boundaryEvents.length, 0, 'a private row without HTTP correlation cannot prove this refusal');
	const auditable = activityRows.length > 0 || consoleRefusals.length > 0 || Boolean(boundaryEventId);
	return {
		auditable,
		activityRows: [...activityRows, ...after.receiptHistory.rows.filter(row => boundaryEventId && row.eventKey === `console.refusal_audit:${boundaryEventId}`)],
		consoleRefusals,
		boundaryEvents,
		boundaryEventId: boundaryEventId ?? null,
		visibility: boundaryEventId ? privateEvent ? 'private' : 'safe store Activity' : 'Core or legacy audit',
		auditCorrelation: boundaryEventId ? 'server event UUID from this HTTP response' : hasRequestId ? 'request ID' : 'new actor/action activity row within this serial request window; no request ID',
		activitySessionBinding: activityRows.length || (boundaryEventId && !privateEvent) ? 'not exposed by protected activity projection' : 'no matching activity receipt',
		consoleSessionBinding: consoleRefusals.length || boundaryEvents.length ? 'verified against the selected Auth session' : 'no matching Console refusal receipt',
		gap: auditable ? null : 'No durable refusal receipt was observable in the protected Activity or Console refusal journals for this direct refusal. This is a local evidence gap; it does not pass AC-14.7 or AC-14.15.',
		activityHistoryPreserved: before.receiptHistory.rows.length === after.receiptHistory.rows.length && JSON.stringify(before.receiptHistory.rows) === JSON.stringify(after.receiptHistory.rows),
	};
}

export async function withMembershipRestoration(observe, restore) {
	let result, failure, failed = false;
	try { result = await observe(); }
	catch (error) { failure = error; failed = true; }
	try { await restore(); }
	catch (restoreError) {
		if (failed) throw new AggregateError([failure, restoreError], `${failure?.message ?? failure}; membership restoration also failed: ${restoreError?.message ?? restoreError}`, { cause: failure });
		throw restoreError;
	}
	if (failed) throw failure;
	return result;
}

export function terminalRequestBoundaryVerdict(attempts) {
	const required = ['endRun', 'finalClose'].flatMap(action => [
		...['array_body', 'invalid_run_id', 'injected_authority_field'].map(shape => `${action}:malformed:${shape}`),
		...['cross_store', 'swapped_protected_object', 'withdrawn_membership'].map(kind => `${action}:${kind}:`),
	]).sort();
	assert.deepEqual(attempts.map(item => `${item.action}:${item.kind}:${item.shape ?? ''}`).sort(), required, 'every required request-boundary cell is observed once');
	const missingAudit = attempts.filter(item => !item.audit.auditable).map(({ action, kind, shape, requestId }) => ({ action, kind, shape: shape ?? null, requestId }));
	return { outcome: missingAudit.length ? 'blocked' : 'passed', mutationSafety: 'supported by the saved local snapshots', durableRefusalAudit: missingAudit.length ? 'incomplete' : 'supported locally', missingAudit, productionCriteriaAccepted: false, browserClearingProven: false };
}

async function runTerminalRequestBoundaries({ page, appUrl, clientId, programRunId, started, priorTerminal, before, final, review, transport }) {
	assert.ok(final?.reportId && review?.receipt?.review_id, 'request-boundary mode prepares and reviews a real final report before capturing Close');
	assert.ok(transport?.crossStore?.clientId && transport?.crossStore?.runId && transport?.crossStore?.snapshotId, 'request-boundary mode requires the second synthetic store target');
	const originalUrl = page.url();
	const activeRunIds = started.runIds ?? [started.runId];
	const end = originalTerminalCommand({
		bytes: await captureOriginalTerminalCommand({ page, appUrl, clientId, destination: `/stores/${clientId}/program`, label: 'End measured run', dialogName: 'End measured run confirmation' }),
		action: 'endRun', clientId, runId: programRunId, snapshotId: before.controls.pointer.snapshotId, final, review,
	});
	const close = originalTerminalCommand({
		bytes: await captureOriginalTerminalCommand({ page, appUrl, clientId, destination: `/stores/${clientId}/reports?report=${final.reportId}`, label: 'Close program run', dialogName: 'Close program run confirmation' }),
		action: 'finalClose', clientId, runId: programRunId, snapshotId: before.controls.pointer.snapshotId, final, review,
	});
	const originals = [end, close];
	assert.notEqual(end.requestId, close.requestId, 'request-boundary End and Close originals have distinct identities');
	const ownSnapshot = () => terminalBoundarySnapshot({ page, appUrl, clientId, programRunId, sectionRunIds: activeRunIds, priorTerminal, transport });
	const crossSnapshot = () => terminalBoundarySnapshot({ page: transport.observerPage, appUrl, clientId: transport.crossStore.clientId, programRunId: transport.crossStore.runId, sectionRunIds: [], priorTerminal: null, transport });
	const post = (requestPage, storeId, body) => requestPage.request.post(appUrl(controlsPath(storeId)), {
		headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: body,
	});
	const attempts = [];

	for (const original of originals) {
		for (const [shape, command] of [
			['array_body', []],
			['invalid_run_id', { ...original.body, requestId: randomUUID(), runId: '' }],
			['injected_authority_field', { ...original.body, requestId: randomUUID(), actorUserId: randomUUID() }],
		]) {
			const beforeAttempt = await ownSnapshot();
			const response = await post(page, clientId, command);
			const text = await response.text();
			const body = refusalBody(text);
			assert.equal(response.status(), 400, `${original.action} ${shape}: malformed request is refused before Core mutation`);
			assert.deepEqual(body, { ok: false, reason: 'invalid_request' }, `${original.action} ${shape}: public malformed-request contract`);
			assertNoProtectedResponse(text, [programRunId, priorTerminal.runId, final.reportId, review.receipt.review_id], `${original.action} ${shape}`);
			const boundaryEventId = response.headers()['x-aisles-refusal-event'];
			const boundaryEvents = await transport.readBoundaryAudit(boundaryEventId);
			const afterAttempt = await ownSnapshot();
			assertTerminalBoundaryStatePreserved(beforeAttempt, afterAttempt, `${original.action} ${shape}`);
			const requestId = typeof command === 'object' && command !== null && !Array.isArray(command) ? command.requestId : null;
			const consoleRefusals = original.action === 'finalClose' && requestId ? await transport.readConsoleRefusal({ clientId, requestId }) : [];
			attempts.push({ kind: 'malformed', shape, action: original.action, requestId, status: response.status(), reason: body?.reason ?? null, before: beforeAttempt, after: afterAttempt, audit: refusalAuditObservation({ before: beforeAttempt, after: afterAttempt, action: original.action, requestId, reason: body?.reason ?? null, consoleRefusals, expectedActor: transport.expectedActor, boundaryEventId, boundaryEvents, expectedClientId: clientId }) });
		}
	}

	for (const original of originals) {
		const command = { ...original.body, requestId: randomUUID(), expectedSnapshotId: transport.crossStore.snapshotId, runId: transport.crossStore.runId };
		const relatedBefore = await ownSnapshot();
		const beforeAttempt = await crossSnapshot();
		const response = await post(page, transport.crossStore.clientId, command);
		const text = await response.text();
		assert.ok([401, 403].includes(response.status()), `${original.action} cross-store request is denied by current store authority`);
		assertNoProtectedResponse(text, [transport.crossStore.runId, transport.crossStore.snapshotId], `${original.action} cross-store`);
		const retry = await post(page, transport.crossStore.clientId, command);
		const retryText = await retry.text();
		assert.equal(retry.status(), response.status(), `${original.action} cross-store exact retry preserves refusal status`);
		assert.equal(refusalBody(retryText)?.reason, refusalBody(text)?.reason, `${original.action} cross-store exact retry preserves refusal reason`);
		const boundaryEventId = response.headers()['x-aisles-refusal-event'];
		const boundaryEvents = await transport.readBoundaryAudit(boundaryEventId);
		const retryBoundaryEventId = retry.headers()['x-aisles-refusal-event'];
		const retryBoundaryEvents = await transport.readBoundaryAudit(retryBoundaryEventId);
		const afterAttempt = await crossSnapshot();
		assertTerminalBoundaryStatePreserved(beforeAttempt, afterAttempt, `${original.action} cross-store`);
		const relatedAfter = await ownSnapshot();
		assertTerminalBoundaryStatePreserved(relatedBefore, relatedAfter, `${original.action} cross-store preserves original store`);
		const consoleRefusals = original.action === 'finalClose' ? await transport.readConsoleRefusal({ clientId: transport.crossStore.clientId, requestId: command.requestId }) : [];
				if (boundaryEventId) assert.equal(refusalAuditObservation({ before: beforeAttempt, after: afterAttempt, action: original.action, requestId: command.requestId, reason: refusalBody(retryText)?.reason ?? null, consoleRefusals: [], expectedActor: transport.expectedActor, boundaryEventId: retryBoundaryEventId, boundaryEvents: retryBoundaryEvents, expectedClientId: transport.crossStore.clientId, privateEvent: true }).auditable, true, 'retry has its own durable event');
attempts.push({ kind: 'cross_store', action: original.action, requestId: command.requestId, status: response.status(), reason: refusalBody(text)?.reason ?? null, exactRetry: { status: retry.status(), requestIdentityPreserved: true, boundaryEventId: retryBoundaryEventId ?? null, boundaryEvents: retryBoundaryEvents }, before: beforeAttempt, after: afterAttempt, relatedStore: { before: relatedBefore, after: relatedAfter }, audit: refusalAuditObservation({ before: beforeAttempt, after: afterAttempt, action: original.action, requestId: command.requestId, reason: refusalBody(text)?.reason ?? null, consoleRefusals, expectedActor: transport.expectedActor, boundaryEventId, boundaryEvents, expectedClientId: transport.crossStore.clientId, privateEvent: true }) });
	}

	for (const original of originals) {
		const command = { ...original.body, requestId: randomUUID(), runId: transport.crossStore.runId };
		const relatedBefore = await crossSnapshot();
		const beforeAttempt = await ownSnapshot();
		const response = await post(page, clientId, command);
		const text = await response.text();
		assert.ok([400, 403, 409].includes(response.status()), `${original.action} swapped cross-store object is authoritatively refused`);
		assert.equal(refusalBody(text)?.ok, false, `${original.action} swapped cross-store object cannot report success`);
		assertNoProtectedResponse(text, [transport.crossStore.runId, transport.crossStore.snapshotId], `${original.action} swapped cross-store object`);
		const retry = await post(page, clientId, command);
		const retryText = await retry.text();
		assert.equal(retry.status(), response.status(), `${original.action} swapped-object exact retry preserves refusal status`);
		assert.equal(refusalBody(retryText)?.reason, refusalBody(text)?.reason, `${original.action} swapped-object exact retry preserves refusal reason`);
		const boundaryEventId = response.headers()['x-aisles-refusal-event'];
		const boundaryEvents = await transport.readBoundaryAudit(boundaryEventId);
		const retryBoundaryEventId = retry.headers()['x-aisles-refusal-event'];
		const retryBoundaryEvents = await transport.readBoundaryAudit(retryBoundaryEventId);
		const afterAttempt = await ownSnapshot();
		assertTerminalBoundaryStatePreserved(beforeAttempt, afterAttempt, `${original.action} swapped cross-store object`);
		const relatedAfter = await crossSnapshot();
		assertTerminalBoundaryStatePreserved(relatedBefore, relatedAfter, `${original.action} swapped object preserves second store`);
		const consoleRefusals = original.action === 'finalClose' ? await transport.readConsoleRefusal({ clientId, requestId: command.requestId }) : [];
				if (boundaryEventId) assert.equal(refusalAuditObservation({ before: beforeAttempt, after: afterAttempt, action: original.action, requestId: command.requestId, reason: refusalBody(retryText)?.reason ?? null, consoleRefusals: [], expectedActor: transport.expectedActor, boundaryEventId: retryBoundaryEventId, boundaryEvents: retryBoundaryEvents, expectedClientId: clientId, privateEvent: false }).auditable, true, 'retry has its own durable event');
attempts.push({ kind: 'swapped_protected_object', action: original.action, requestId: command.requestId, status: response.status(), reason: refusalBody(text)?.reason ?? null, exactRetry: { status: retry.status(), requestIdentityPreserved: true, boundaryEventId: retryBoundaryEventId ?? null, boundaryEvents: retryBoundaryEvents }, before: beforeAttempt, after: afterAttempt, relatedStore: { before: relatedBefore, after: relatedAfter }, audit: refusalAuditObservation({ before: beforeAttempt, after: afterAttempt, action: original.action, requestId: command.requestId, reason: refusalBody(text)?.reason ?? null, consoleRefusals, expectedActor: transport.expectedActor, boundaryEventId, boundaryEvents, expectedClientId: clientId, privateEvent: false }) });
	}

	const restored = await transport.withdrawPrincipalMembership();
	await withMembershipRestoration(async () => {
		for (const original of originals) {
			const command = { ...original.body, requestId: randomUUID() };
			const beforeAttempt = await terminalBoundarySnapshot({ page: transport.observerPage, appUrl, clientId, programRunId, sectionRunIds: activeRunIds, priorTerminal, transport });
			const response = await post(page, clientId, command);
			const text = await response.text();
			assert.ok([401, 403].includes(response.status()), `${original.action} withdrawn-membership request is denied`);
			assertNoProtectedResponse(text, [programRunId, priorTerminal.runId, final.reportId, review.receipt.review_id], `${original.action} withdrawn membership`);
			const boundaryEventId = response.headers()['x-aisles-refusal-event'];
			const boundaryEvents = await transport.readBoundaryAudit(boundaryEventId);
			const afterAttempt = await terminalBoundarySnapshot({ page: transport.observerPage, appUrl, clientId, programRunId, sectionRunIds: activeRunIds, priorTerminal, transport });
			assertTerminalBoundaryStatePreserved(beforeAttempt, afterAttempt, `${original.action} withdrawn membership`);
			const consoleRefusals = original.action === 'finalClose' ? await transport.readConsoleRefusal({ clientId, requestId: command.requestId }) : [];
			attempts.push({ kind: 'withdrawn_membership', action: original.action, requestId: command.requestId, status: response.status(), reason: refusalBody(text)?.reason ?? null, retry: 'not sent after authority was withdrawn', before: beforeAttempt, after: afterAttempt, audit: refusalAuditObservation({ before: beforeAttempt, after: afterAttempt, action: original.action, requestId: command.requestId, reason: refusalBody(text)?.reason ?? null, consoleRefusals, expectedActor: transport.expectedActor, boundaryEventId, boundaryEvents, expectedClientId: clientId, privateEvent: true }), browserClearing: 'not asserted by this service-boundary observation' });
		}
	}, restored);
	const restoredActivity = await activity(page, appUrl, clientId);
	for (const attempt of attempts.filter(item => item.audit.visibility === 'private')) {
		assert.equal(restoredActivity.rows.some(row => row.eventKey === `console.refusal_audit:${attempt.audit.boundaryEventId}`), false, 'private denial stays absent after membership restoration');
	}
	await page.goto(appUrl(`/stores/${clientId}/activity`), { waitUntil: 'domcontentloaded' });
	await transport.captureActivity(page);
	await page.goto(originalUrl, { waitUntil: 'domcontentloaded' });
	return {
		mode: 'terminal-request-boundaries',
		originalCommands: originals.map(({ action, requestId, bodySha256 }) => ({ action, requestId, bodySha256, capturedFromPrincipalBrowser: true })),
		secondSyntheticStore: { clientId: transport.crossStore.clientId, runId: transport.crossStore.runId, snapshotId: transport.crossStore.snapshotId, principalAuthorized: false },
		attempts,
		afterMembershipRestoration: restoredActivity,
		verdict: terminalRequestBoundaryVerdict(attempts),
		limitations: [transport.limits, 'Membership withdrawal proves the next direct protected request is denied and leaves service state unchanged as observed by an authorized operator. It does not prove browser memory, form input, or navigation clearing.', 'Any attempt with audit.gap remains an exact gap, not an auditable-refusal claim.'],
	};
}

async function runTerminal({ mode, page, merchantPage, rolePages, terminalRequestBoundaries, appUrl, capture, clientId, started, priorTerminal, terminalFault, terminalRestart, terminalConcurrency, terminalFreshAdmission, terminalRoleDenial, qualifiedClose, terminalLaterLaunch, testClockOffsetMs }) {
	const terminal = terminalKinds[mode];
	assert.ok(terminal, `unknown terminal mode ${mode}`);
	if (terminalConcurrency) assert.equal(priorTerminal.status, 'read', 'terminal concurrency requires the actual prior completed read section');
	const before = await context(page, appUrl, clientId);
	const programRunId = before.controls.pointer.programRun?.runId;
	assert.ok(programRunId, `${terminal.name} needs the active program run`);
	const activeRunIds = started.runIds ?? [started.runId];
	if (terminalFault) assert.equal(activeRunIds.length, 1, 'fault recovery is limited to one active test; multiple-active mode is refused before runtime');
	const activeBefore = await Promise.all(activeRunIds.map(runId => zoneRun(page, appUrl, clientId, runId)));
	for (const run of activeBefore) assert.equal(run.status, 'running');
	assert.deepEqual(new Set(before.controls.pointer.zoneTests.map(test => test.runId)), new Set(activeRunIds), 'protected precondition pointer contains exactly the active test set');
	let earlyEndWindow = null, lateEndWindow = null;
	if (mode === 'end') {
		const response = await page.request.get(appUrl(`/api/stores/${clientId}/program-runs/${programRunId}`));
		assert.equal(response.status(), 200);
		const run = (await response.json()).run;
		assert.equal(run.status, 'running');
		if (qualifiedClose) {
			assert.ok(Date.parse(run.horizon) < Date.now(), 'qualified End is tested after the planned program horizon');
			lateEndWindow = { observedAt: new Date().toISOString(), programHorizon: run.horizon, replacementSectionHorizon: started.horizon, afterProgramHorizon: true, replacementStillRunning: true };
		} else {
			assert.ok(Date.parse(run.horizon) > Date.now(), 'End is tested before the planned program end');
			assert.ok(Date.parse(started.horizon) > Date.now(), 'End is tested before the replacement test cutoff');
			earlyEndWindow = { observedAt: new Date().toISOString(), programHorizon: run.horizon, replacementSectionHorizon: started.horizon, beforeBothCutoffs: true };
		}
	}
	await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: `${terminal.name} precondition` });
	await page.goto(appUrl(`/stores/${clientId}/program`), { waitUntil: 'domcontentloaded' });
	const requestReport = async (label) => {
		const pending = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/stores/${clientId}/program-reports`, { timeout: 30_000 });
		pending.catch(() => {});
		await page.getByRole('button', { name: label, exact: true }).click();
		const response = await pending;
		const body = await response.json();
		assert.equal(response.status(), 200, JSON.stringify(body));
		assert.equal(body.ok, true, JSON.stringify(body));
		return body;
	};
	const final = mode === 'close' || qualifiedClose ? await requestReport('Prepare final report') : null;
	let review = null;
	if (final) {
		assert.ok(final.reportId, 'saved final report id');
		await page.locator(`a[href="/stores/${clientId}/reports?report=${final.reportId}"]`).click();
		await page.getByRole('button', { name: 'Record final report review', exact: true }).waitFor({ timeout: 15_000 });
		const reviewPending = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/stores/${clientId}/reports/${final.reportId}/review`);
		reviewPending.catch(() => {});
		await page.getByRole('button', { name: 'Record final report review', exact: true }).click();
		const reviewResponse = await reviewPending;
		review = await reviewResponse.json();
		assert.equal(reviewResponse.status(), 200, JSON.stringify(review));
		assert.equal(review.ok, true, JSON.stringify(review));
		if (qualifiedClose) await page.goto(appUrl(`/stores/${clientId}/program`), { waitUntil: 'domcontentloaded' });
	}
	const roleDenial = terminalRoleDenial
		? await runTerminalRoleDenial({ page, rolePages, appUrl, clientId, started, priorTerminal, before, programRunId, final, review, terminalRoleDenial })
		: null;
	const requestBoundaries = terminalRequestBoundaries
		? await runTerminalRequestBoundaries({ page, appUrl, clientId, programRunId, started, priorTerminal, before, final, review, transport: terminalRequestBoundaries })
		: null;

	const label = terminal.label;
	const opener = page.getByRole('button', { name: label, exact: true });
	await opener.waitFor({ timeout: 15_000 });
	const dialog = page.getByRole('dialog', { name: `${label} confirmation` });
	const { writes, stop } = controlsWrites(page, appUrl, clientId);
	try {
		await opener.click();
		await dialog.getByText(/^Measured run .* at /).waitFor({ timeout: 15_000 });
		const exactIds = dialog.locator('summary').filter({ hasText: 'Show exact test and run IDs' });
		await exactIds.click();
		const explanation = (await dialog.innerText()).replace(/\s+/g, ' ');
		assert.match(explanation, mode === 'close'
			? /Close finishes the run after final report review/
			: /End aborts (?:measurement|the measured run)/);
		if (mode === 'end') assert.doesNotMatch(explanation, /before a reviewed final report/);
		assert.match(explanation, mode === 'close' ? /saved status: read/ : /The saved run becomes aborted/);
		assert.match(explanation, /These active section tests will abort/);
			for (const runId of activeRunIds) assert.match(explanation, new RegExp(runId));
		assert.doesNotMatch(explanation, new RegExp(priorTerminal.runId), `${terminal.name} confirmation excludes the already-terminal section test`);
		await exactIds.click();
		await capture(page, `terminal-${mode}-confirm-desktop`, 1440, 900);
		await capture(page, `terminal-${mode}-confirm-phone`, 390, 844);
		await noWriteDismissal({ page, dialog, opener, writes, name: terminal.name });
		assert.deepEqual((await context(page, appUrl, clientId)).controls.pointer, before.controls.pointer, `${terminal.name} Cancel/Escape retain pointer`);
			for (const runId of activeRunIds) assert.equal((await zoneRun(page, appUrl, clientId, runId)).status, 'running', `${terminal.name} Cancel/Escape retain running section test`);
		await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: `${terminal.name} Cancel/Escape` });

		await opener.click();
		await dialog.getByText(/^Measured run .* at /).waitFor({ timeout: 15_000 });
		const beforeActivity = await activity(page, appUrl, clientId);
		if (terminalFreshAdmission) return await runFreshAdmissionRace({ page, appUrl, clientId, started, priorTerminal, before, programRunId, final, review, terminalFreshAdmission, beforeActivity });
		const unrelated = terminalFault ? await terminalFault.call('reject-unrelated', clientId, programRunId) : null;
		if (unrelated) {
			assert.equal(unrelated.status, 400, JSON.stringify(unrelated.body));
			assert.equal(unrelated.body?.reason, 'invalid_terminal_fault_target');
		}
		const armed = terminalFault ? await terminalFault.call('arm', clientId, programRunId) : null;
		if (armed) {
			assert.equal(armed.status, 200, JSON.stringify(armed.body));
			assert.equal(terminalFaultObservation(armed.body, terminal.faultMode).phase, 'armed');
		}
		const response = page.waitForResponse((item) => item.request().method() === 'POST' && new URL(item.url()).pathname === controlsPath(clientId));
		response.catch(() => {});
		await dialog.getByRole('button', { name: label, exact: true }).click();
		let accepted = await response;
		let body = await accepted.json();
		let faultResult = null;
		if (terminalFault) {
			assert.equal(accepted.status(), 409, JSON.stringify(body));
			assert.equal(body.ok, false, `faulted ${terminal.name} must not claim terminal success`);
			assert.equal(body.reason, 'end_run_coordination_unavailable');
			const command = writes.at(-1);
			assert.ok(command, `faulted ${terminal.name} body was observed from the actual UI write`);
			const faultAfterFirst = await terminalFault.call('status', clientId, programRunId);
			assert.equal(faultAfterFirst.status, 200, JSON.stringify(faultAfterFirst.body));
			const observedFault = terminalFaultObservation(faultAfterFirst.body, terminal.faultMode);
			assert.equal(observedFault.phase, 'readback_unavailable_observed');
			assert.deepEqual(observedFault.hits, { conditionalStatusWrites: 1, acknowledgementLosses: 1, readbackUnavailable: 1 });
			assert.equal(faultAfterFirst.body?.status?.present, true, 'target terminal status object remains readable through the fixture diagnostic');
			assert.equal(faultAfterFirst.body?.status?.value?.status, terminal.status, 'the actual conditional R2 terminal status write applied before its acknowledgement was lost');
			const launchStatus = await terminalFault.call('launch-status', clientId, programRunId);
			assert.equal(launchStatus.status, 200, JSON.stringify(launchStatus.body));
			assert.equal(launchStatus.body.status, 'running', 'the immutable launch record still says running during terminal reconciliation');
			assert.equal(launchStatus.body.endedAt, null);
			const partialContext = await context(page, appUrl, clientId);
			const partialSection = await zoneRun(page, appUrl, clientId, started.runId);
			const partialProgramResponse = await page.request.get(appUrl(`/api/stores/${clientId}/program-runs/${programRunId}`));
			assert.equal(partialProgramResponse.status(), 200, 'protected partial program read');
			const partialProgram = await partialProgramResponse.json();
			assert.deepEqual(partialContext.controls.pointer, before.controls.pointer, 'pending terminal intent does not complete the pointer transaction');
			assert.deepEqual(partialSection, activeBefore[0], 'pending terminal intent does not alter the active section test');
			await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: `faulted ${terminal.name} partial state` });
			const savedBodies = () => page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('aisles-action-v1:')).map(key => JSON.parse(sessionStorage.getItem(key)).body));
			assert.ok((await savedBodies()).some(saved => JSON.stringify(saved) === command), `the browser retains the exact ${terminal.name} body`);
			let oppositeAction = null;
			if (mode === 'close') {
				const oppositeCommand = { action: 'endRun', requestId: `opposite-${JSON.parse(command).requestId}`, expectedSnapshotId: before.controls.pointer.snapshotId, runId: programRunId };
				const opposite = await page.request.post(appUrl(controlsPath(clientId)), { headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: oppositeCommand });
				const oppositeBody = await opposite.json();
				assert.equal(opposite.status(), 409, JSON.stringify(oppositeBody));
				assert.equal(oppositeBody.reason, 'request_conflict', 'an opposite End cannot replace the pending Close intent');
				oppositeAction = { direction: 'End during pending Close', status: opposite.status(), reason: oppositeBody.reason, pendingIntentConflictChecked: true, transport: 'protected endpoint; not a browser End action' };
			} else if (qualifiedClose) {
				assert.ok(final?.reportId && review?.receipt?.review_id, 'qualified Close needs the actual Console-created final report and review');
				assert.equal(review.receipt.report_id, final.reportId, 'the principal review names the actual prepared final report');
				const operationBefore = await terminalFault.call('operation', clientId, programRunId, JSON.parse(command).requestId);
				assert.equal(operationBefore.status, 200);
				assert.equal(operationBefore.body.present, true);
				assert.equal(operationBefore.body.pending, true, 'original End intent is incomplete before qualified Close');
				const oppositeCommand = { action: 'finalClose', requestId: `opposite-${JSON.parse(command).requestId}`, expectedSnapshotId: before.controls.pointer.snapshotId, runId: programRunId, reportId: final.reportId, reviewId: review.receipt.review_id };
				const invalidReviewResponse = await page.request.post(appUrl(controlsPath(clientId)), { headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: { ...oppositeCommand, requestId: `invalid-${JSON.parse(command).requestId}`, reviewId: '22222222-2222-4222-8222-222222222222' } });
				const invalidReview = await invalidReviewResponse.json();
				assert.equal(invalidReviewResponse.status(), 403);
				assert.equal(invalidReview.reason, 'final_report_evidence_refused', 'a missing review must stop at Console rather than count as qualified conflict proof');
				const opposite = await page.request.post(appUrl(controlsPath(clientId)), { headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: oppositeCommand });
				const oppositeBody = await opposite.json();
				assert.equal(opposite.status(), 409, JSON.stringify(oppositeBody));
				assert.equal(oppositeBody.reason, 'request_conflict', 'a qualified Close reaches Core and cannot replace the pending End intent');
				const operationAfter = await terminalFault.call('operation', clientId, programRunId, JSON.parse(command).requestId);
				assert.equal(operationAfter.status, 200);
				assert.deepEqual(operationAfter.body, operationBefore.body, 'qualified opposite Close preserves the actual pending End intent bytes');
				oppositeAction = { direction: 'qualified Close during pending End', status: opposite.status(), reason: oppositeBody.reason, pendingIntentConflictChecked: true, command: oppositeCommand, reportId: final.reportId, reviewId: review.receipt.review_id, finalReportReviewReceipt: review.receipt, pendingSqliteIntent: { before: operationBefore.body, after: operationAfter.body, preserved: true }, missingReviewControl: { status: invalidReviewResponse.status(), reason: invalidReview.reason, reachedCore: false }, transport: 'authenticated page.request protected endpoint; distinct from the actual UI End and its UI retry' };
			} else {
				// Console loads the principal's stored final report review before sending
				// finalClose to Core. These absent IDs test that real prerequisite boundary
				// without creating a report or claiming a review before early-End cutoffs.
				const reportId = '11111111-1111-4111-8111-111111111111';
				const reviewId = '22222222-2222-4222-8222-222222222222';
				const oppositeCommand = {
					action: 'finalClose', requestId: `opposite-${JSON.parse(command).requestId}`, expectedSnapshotId: before.controls.pointer.snapshotId, runId: programRunId, reportId, reviewId,
				};
				const opposite = await page.request.post(appUrl(controlsPath(clientId)), { headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: oppositeCommand });
				const oppositeBody = await opposite.json();
				assert.equal(opposite.status(), 403, JSON.stringify(oppositeBody));
				assert.equal(oppositeBody.reason, 'final_report_evidence_refused', 'the absent stored final-report review prevents an End-pending conflict check');
				oppositeAction = { direction: 'Close during pending End', status: opposite.status(), reason: oppositeBody.reason, pendingIntentConflictChecked: false, limit: 'Console requires a stored principal final-report review before forwarding finalClose to Core; no final report or review was created before the early-End cutoffs.', transport: 'protected endpoint; not a browser Close action' };
			}
			const afterOpposite = await terminalFault.call('status', clientId, programRunId);
			assert.deepEqual(afterOpposite.body.status, faultAfterFirst.body.status, `opposite ${oppositeAction.direction} preserves the first actual terminal status, time and actor`);
			assert.deepEqual((await context(page, appUrl, clientId)).controls.pointer, partialContext.controls.pointer, `opposite ${oppositeAction.direction} preserves the pending pointer`);
			assert.deepEqual(await zoneRun(page, appUrl, clientId, started.runId), partialSection, `opposite ${oppositeAction.direction} preserves the active section test`);
			await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: `opposite ${oppositeAction.direction}` });
			oppositeAction = { ...oppositeAction, firstTerminalRawStatusPreserved: true, pointerUnchanged: true, activeSectionUnchanged: true, priorSectionUnchanged: true };
			let restart = null;
			if (terminalRestart) {
				assert.ok(terminalFault, 'terminal restart requires the admitted terminal fault transport');
				assert.equal(typeof testClockOffsetMs, 'number', 'terminal restart receives the currently applied served test clock');
				const savedBeforeRestart = await savedBodies();
				restart = await terminalRestart.reload({ testClockOffsetMs, clientId, runId: programRunId, requestId: JSON.parse(command).requestId });
				const faultAfterRestart = await terminalFault.call('status', clientId, programRunId);
				assert.equal(faultAfterRestart.status, 200, JSON.stringify(faultAfterRestart.body));
				assert.deepEqual(faultAfterRestart.body.fault, observedFault, 'restart preserves the diagnostic fault target, phase and hits');
				assert.deepEqual(faultAfterRestart.body.status, faultAfterFirst.body.status, 'restart preserves the raw R2 terminal status, time and actor');
				const contextAfterRestart = await context(page, appUrl, clientId);
				const sectionAfterRestart = await zoneRun(page, appUrl, clientId, started.runId);
				const programAfterRestartResponse = await page.request.get(appUrl(`/api/stores/${clientId}/program-runs/${programRunId}`));
				assert.equal(programAfterRestartResponse.status(), 200, 'protected program read after local Worker reload');
				const programAfterRestart = await programAfterRestartResponse.json();
				assert.deepEqual(contextAfterRestart.controls.pointer, partialContext.controls.pointer, 'restart retains the pending pointer');
				assert.deepEqual(sectionAfterRestart, partialSection, 'restart retains the active partial section record');
				assert.deepEqual(programAfterRestart, partialProgram, 'restart retains the protected partial program read');
				const priorAfterRestart = await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: `restarted faulted ${terminal.name}` });
				assert.deepEqual(await savedBodies(), savedBeforeRestart, 'restart leaves the saved browser request bytes unchanged');
				restart = { ...restart, durableState: { faultTargetPhaseHitsPreserved: true, rawR2Status: faultAfterRestart.body.status, pointer: contextAfterRestart.controls.pointer, activeSection: sectionAfterRestart, protectedProgram: programAfterRestart.run ?? programAfterRestart, priorSection: priorAfterRestart, browserSavedRequestBytesUnchanged: true } };
			}
			const pendingText = (await dialog.innerText()).replace(/\s+/g, ' ');
			assert.doesNotMatch(pendingText, /The run is marked closed|The measured run is aborted|The program will turn off/i, 'unknown recovery does not repeat consequence text as a known outcome');
			await dialog.getByRole('heading', { name: `${terminal.name} request status`, exact: true }).waitFor();
			assert.doesNotMatch(pendingText, mode === 'close' ? /Program run closed|The run is closed after final report review/ : /Measured run ended|The measured run is aborted/, `faulted ${terminal.name} page must not present terminal success`);
			assert.match(pendingText, /request may have applied/i, 'partial terminal failure remains uncertain');
			assert.doesNotMatch(pendingText, /service refused/i);
			const pendingFacts = dialog.getByRole('region', { name: 'Saved request status', exact: true });
			await pendingFacts.waitFor();
			assert.match(await pendingFacts.innerText(), new RegExp(programRunId));
			assert.match(await pendingFacts.innerText(), /unknown until current state is read/);
			assert.equal(await dialog.getByRole('region', { name: 'Observations from this read', exact: true }).count(), 0);
			await dialog.getByRole('button', { name: 'Check current state', exact: true }).waitFor();
			assert.equal(await dialog.getByRole('button', { name: 'Retry exact saved request', exact: true }).count(), 0, 'exact retry requires a protected reread');
			const launchWhilePending = await assertPendingTerminalWithholdsLaunch({ page, appUrl, clientId, before, programRunId, started, priorTerminal, partialContext, partialSection, partialProgram, rawTerminalStatus: faultAfterFirst.body.status, terminalFault, command });
			const launchUiWhilePending = await assertLaunchUiWithheld({ page, appUrl, clientId, label: 'pending terminal request' });
			await capture(page, `terminal-${mode}-pending-desktop`, 1440, 900);
			await capture(page, `terminal-${mode}-pending-phone`, 390, 844);
			await capture(page, `terminal-${mode}-pending-phone-text200`, 390, 844, 2);
			await page.reload({ waitUntil: 'domcontentloaded' });
			await page.getByRole('button', { name: 'View request status', exact: true }).click();
			await dialog.getByText(/request may have applied/i).waitFor();
			assert.equal(await dialog.getByRole('button', { name: 'Retry exact saved request', exact: true }).count(), 0, 'reload does not bypass protected reread');
			const launchUiAfterReload = await assertLaunchUiWithheld({ page, appUrl, clientId, label: 'reloaded pending terminal request' });
			const writesBeforeRead = writes.length;
			const readProtectedFacts = async () => {
				const pending = page.waitForResponse(item => item.request().method() === 'GET' && new URL(item.url()).pathname === contextPath(clientId));
				pending.catch(() => {});
				await dialog.getByRole('button', { name: 'Check current state', exact: true }).click();
				const response = await pending;
				assert.equal(response.status(), 200);
				const fresh = await response.json();
				assert.equal(fresh.store.clientId, clientId);
				assert.equal(fresh.store.role, 'principal');
				assert.equal(fresh.controls.status, 'available');
				await dialog.getByRole('button', { name: 'Retry exact saved request', exact: true }).waitFor();
				const region = dialog.getByRole('region', { name: 'Observations from this read', exact: true });
				await region.waitFor();
				const values = region.locator('dd');
				assert.equal(await values.nth(0).innerText(), fresh.controls.pointer.program === 'on' ? 'On' : 'Off');
				assert.equal(await values.nth(1).innerText(), fresh.controls.pointer.programRun?.runId ?? 'None');
				const shownTests = (await values.nth(2).locator('li').allTextContents()).map(text => text.trim()).sort();
				assert.deepEqual(shownTests, fresh.controls.pointer.zoneTests.map(test => `${test.testId} · ${test.runId}`).sort());
				if (!shownTests.length) assert.equal(await values.nth(2).innerText(), 'None');
				const text = (await region.innerText()).replace(/\s+/g, ' ');
				assert.ok(text.includes(`Saved ${terminal.name} request for measured run ${programRunId}.`), 'protected facts retain the original saved request identity');
				assert.match(text, /do not show whether the saved request applied/i);
				assert.match(text, /status and result/);
				assert.match(text, /whether cleanup is complete/);
				return { protectedResponseStatus: response.status(), program: fresh.controls.pointer.program, activeRunId: fresh.controls.pointer.programRun?.runId ?? null, activeSectionReferences: fresh.controls.pointer.zoneTests.map(({runId, testId}) => ({runId, testId})), displayedText: text, terminalOutcomeAndCleanupRemainUnknown: true };
			};
			const firstFacts = await readProtectedFacts();
			const rereadPattern = url => new URL(url).pathname === contextPath(clientId);
			let failedReadHits = 0;
			const failedRead = async route => { failedReadHits++; await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ok: false, reason: 'acceptance_reread_unavailable'}) }); };
			await page.route(rereadPattern, failedRead);
			try {
				await dialog.getByRole('button', { name: 'Check current state', exact: true }).click();
				await dialog.getByText('Current store state could not be verified. Retry remains unavailable.', { exact: true }).waitFor();
				assert.equal(failedReadHits, 1);
				assert.equal(await dialog.getByRole('region', { name: 'Observations from this read', exact: true }).count(), 0, 'failed new reread clears prior observations');
				assert.equal(await dialog.getByRole('button', { name: 'Retry exact saved request', exact: true }).count(), 0);
				assert.ok((await savedBodies()).some(saved => JSON.stringify(saved) === command));
			} finally { await page.unroute(rereadPattern, failedRead); }
			const launchUiAfterFailedReread = await assertLaunchUiWithheld({ page, appUrl, clientId, label: 'failed protected reread during terminal recovery' });
			const feedbackFacts = await readProtectedFacts();
			assert.deepEqual(feedbackFacts, firstFacts);
			const feedback = { ...feedbackFacts, failedRereadControl: { source: 'parent Playwright transport override returning 503; not an actual permission or backend failure', hits: failedReadHits, staleFactsCleared: true, retryWithheld: true, originalRequestRetained: true } };
			assert.equal(writes.length, writesBeforeRead, `protected reread is not another ${terminal.name} submission`);
			assert.ok((await savedBodies()).some(saved => JSON.stringify(saved) === command), 'reload and reread preserve the exact body');
			await capture(page, `terminal-${mode}-retry-ready-desktop`, 1440, 900);
			await capture(page, `terminal-${mode}-retry-ready-phone`, 390, 844);
			await capture(page, `terminal-${mode}-retry-ready-phone-text200`, 390, 844, 2);
			const releaseFault = async () => {
				const released = await terminalFault.call('release', clientId, programRunId);
				assert.equal(released.status, 200, JSON.stringify(released.body));
				assert.equal(terminalFaultObservation(released.body, terminal.faultMode).phase, 'released');
				return released.body.fault.releasedAt;
			};
			if (!terminalConcurrency) await releaseFault();
			let retry;
			let concurrencyResult = null;
			if (terminalConcurrency) {
				const exact = JSON.parse(command);
				const expected = [
					{ requestId: exact.requestId, action: terminal.action, bytes: command },
					{ requestId: exact.requestId, action: terminal.action, bytes: command },
				];
				let opposite = null;
				if (mode === 'close') {
					const oppositeBody = JSON.stringify({ action: 'endRun', requestId: randomUUID(), expectedSnapshotId: before.controls.pointer.snapshotId, runId: programRunId });
					const parsedOpposite = JSON.parse(oppositeBody);
					expected.push({ requestId: parsedOpposite.requestId, action: parsedOpposite.action, bytes: oppositeBody });
					opposite = { body: oppositeBody, requestId: parsedOpposite.requestId };
				}
				if (terminalConcurrency.negative) {
					const negative = terminalConcurrency.arm({ clientId, expected: expected.slice(0, 2) });
					try {
						const rejected = await page.request.post(appUrl(controlsPath(clientId)), { headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: command, timeout: terminalConcurrency.limits.timeoutMs + 5_000 });
						assert.equal(rejected.status(), 504, `${terminalConcurrency.negative} concurrency control must not forward a lone exact retry`);
						const rejectedBody = await rejected.json();
						assert.equal(rejectedBody.reason, 'terminal_concurrency_timeout');
						await assert.rejects(negative.wait(), /terminal_concurrency_timeout/);
						const observation = negative.snapshot();
						assert.equal(observation.arrivals.length, 1, `${terminalConcurrency.negative} concurrency control observed only the first request`);
						assert.equal(observation.maximumInFlight, 0, `${terminalConcurrency.negative} concurrency control forwarded nothing`);
						assert.deepEqual((await context(page, appUrl, clientId)).controls.pointer, partialContext.controls.pointer, `${terminalConcurrency.negative} concurrency control preserves the pending pointer`);
						concurrencyResult = { negativeControl: { mode: terminalConcurrency.negative, firstRequestWasRejectedBeforeForward: true, observation } };
					} finally { negative.cleanup(); }
				}
				const barrier = terminalConcurrency.arm({ clientId, expected, beforeForward: async () => {
					const pendingSqliteIntent = await terminalConcurrency.readPending({ clientId, runId: programRunId, requestId: exact.requestId });
					assert.equal(pendingSqliteIntent.present, true, 'saved terminal intent exists at the concurrent release boundary');
					assert.equal(pendingSqliteIntent.pending, true, 'saved terminal intent is still pending at the concurrent release boundary');
					const checkedAt = new Date().toISOString();
					const faultReleasedAt = await releaseFault();
					return { checkedAt, pendingSqliteIntent, faultReleasedAt };
				} });
				try {
					const uiRetryResponse = page.waitForResponse((item) => item.request().method() === 'POST' && new URL(item.url()).pathname === controlsPath(clientId));
					uiRetryResponse.catch(() => {});
					const uiRetryClick = dialog.getByRole('button', { name: 'Retry exact saved request', exact: true }).click({ noWaitAfter: true });
					const apiRetry = page.request.post(appUrl(controlsPath(clientId)), { headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: command, timeout: terminalConcurrency.limits.timeoutMs + 5_000 });
					const oppositeRequest = opposite
						? page.request.post(appUrl(controlsPath(clientId)), { headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: opposite.body, timeout: terminalConcurrency.limits.timeoutMs + 5_000 })
						: null;
					await uiRetryClick;
					const [uiResponse, apiResponse, oppositeResponse] = await Promise.all([uiRetryResponse, apiRetry, oppositeRequest]);
					const observation = await barrier.wait();
					assert.equal(observation.arrivals.length, expected.length, 'all expected protected endpoint requests arrived before forwarding');
					assert.equal(observation.allArrivedBeforeForward, true, 'recorded arrivals precede every forward start');
					const completedSqliteIntent = await terminalConcurrency.readPending({ clientId, runId: programRunId, requestId: exact.requestId });
					assert.equal(completedSqliteIntent.pending, false, 'concurrent recovery completed the original SQLite intent');
					assert.equal(completedSqliteIntent.intentSha256, observation.beforeForwardObservation.pendingSqliteIntent.intentSha256, 'concurrent completion preserves the saved intent bytes');
					assert.ok(observation.maximumInFlight >= expected.length, 'proxy forwarded the protected endpoint requests while all expected requests were in flight');
					assert.equal(writes.length, writesBeforeRead + 1, 'the actual UI sends exactly one retry');
					assert.equal(writes.at(-1), command, 'the actual UI retry sends the saved original request bytes');
					body = await uiResponse.json();
					const apiBody = await apiResponse.json();
					assert.equal(uiResponse.status(), 200, JSON.stringify(body));
					assert.equal(body.ok, true, JSON.stringify(body));
					assert.equal(apiResponse.status(), 200, JSON.stringify(apiBody));
					assert.equal(apiBody.ok, true, JSON.stringify(apiBody));
					assert.deepEqual(apiBody, body, 'the two byte-identical exact retries receive the same idempotent terminal result');
					if (oppositeResponse) {
						const oppositeBody = await oppositeResponse.json();
						assert.equal(oppositeResponse.status(), 409, JSON.stringify(oppositeBody));
						assert.ok(['request_conflict', 'program_run_not_running'].includes(oppositeBody.reason), `concurrent opposite End records its actual terminal timing: ${JSON.stringify(oppositeBody)}`);
						opposite = { ...opposite, transport: 'authenticated page.request endpoint', status: oppositeResponse.status(), reason: oppositeBody.reason, timing: observation.arrivals.find((arrival) => arrival.requestId === opposite.requestId) };
					}
					retry = uiResponse;
					accepted = uiResponse;
					concurrencyResult = {
						...concurrencyResult,
						limits: terminalConcurrency.limits,
						observation,
						completedSqliteIntent,
						transports: {
							uiExactRetry: { transport: 'actual UI Retry exact saved request button', status: uiResponse.status(), requestId: exact.requestId, originalBytesRetained: true },
							apiExactRetry: { transport: 'authenticated page.request endpoint', status: apiResponse.status(), requestId: exact.requestId, originalBytesRetained: true },
							...(opposite ? { oppositeEnd: opposite } : {}),
						},
					};
				} finally { barrier.cleanup(); }
			} else {
				const retryResponse = page.waitForResponse((item) => item.request().method() === 'POST' && new URL(item.url()).pathname === controlsPath(clientId));
				retryResponse.catch(() => {});
				await dialog.getByRole('button', { name: 'Retry exact saved request', exact: true }).click();
				retry = await retryResponse;
				assert.equal(writes.length, writesBeforeRead + 1, 'the UI sends exactly one retry');
				assert.equal(writes.at(-1), command, 'the UI retry sends the original request bytes');
				body = await retry.json();
				accepted = retry;
				assert.equal(retry.status(), 200, JSON.stringify(body));
				assert.equal(body.ok, true, JSON.stringify(body));
			}
			faultResult = {
				mode: terminal.faultMode,
				unrelatedTargetRejected: true,
				firstResponse: { status: 409, reason: 'end_run_coordination_unavailable', ok: false },
				fault: observedFault,
				actualStatusObservation: faultAfterFirst.body.status,
				immutableLaunchObservation: { status: launchStatus.body.status, endedAt: launchStatus.body.endedAt },
				...(mode === 'close' ? { oppositeEnd: { status: oppositeAction.status, reason: oppositeAction.reason, firstTerminalPreserved: true, transport: oppositeAction.transport } } : { oppositeClose: oppositeAction }),
				...(restart ? { restart } : {}),
				partial: { pointerUnchanged: true, replacementSectionStatus: partialSection.status, protectedProgram: partialProgram.run ?? partialProgram },
				ui: { pendingScreenCaptured: true, reportedState: pendingText.slice(0, 700), supportedExactRetry: true, restoredAfterReload: true, protectedRereadRequired: true, retryReadyScreensCaptured: true, launchWithheld: { pending: launchUiWhilePending, afterReload: launchUiAfterReload, afterFailedProtectedReread: launchUiAfterFailedReread } },
				launchWithheld: launchWhilePending,
				feedback,
				browserExactRetry: { status: retry.status(), sameRequestBody: true, replacementSectionAborted: 'after released browser exact retry' },
				...(concurrencyResult ? { concurrency: concurrencyResult } : {}),
			};
			await dialog.getByRole('heading', { name: terminal.acceptedHeading, exact: true }).waitFor();
			assert.equal((await savedBodies()).some(saved => JSON.stringify(saved) === command), false, `accepted ${terminal.name} clears its recovery record`);
			await capture(page, `terminal-${mode}-accepted-desktop`, 1440, 900);
			await capture(page, `terminal-${mode}-accepted-phone`, 390, 844);
			await capture(page, `terminal-${mode}-accepted-phone-text200`, 390, 844, 2);
		}
		assert.equal(accepted.status(), 200, JSON.stringify(body));
		assert.equal(body.ok, true, JSON.stringify(body));
		assert.equal(body.state.pointer.program, 'off');
		assert.equal(body.state.pointer.programRun, null);
		assert.deepEqual(body.state.pointer.zoneTests, []);
		if (terminalFault) {
			await page.goto(appUrl(`/stores/${clientId}/program`), { waitUntil: 'domcontentloaded' });
			await page.getByText('No active run', { exact: false }).first().waitFor({ timeout: 15_000 });
			await capture(page, `terminal-${mode}-recovered-desktop`, 1440, 900);
			await capture(page, `terminal-${mode}-recovered-phone`, 390, 844);
		} else await capture(page, `terminal-${mode}-accepted-desktop`, 1440, 900);

		const terminalProgram = await page.request.get(appUrl(`/api/stores/${clientId}/program-runs/${programRunId}`));
		assert.equal(terminalProgram.status(), 200);
		const savedProgram = (await terminalProgram.json()).run;
		assert.equal(savedProgram.status, terminal.status);
		assert.ok(savedProgram.endedAt, `${terminal.name} records a first terminal time for the run`);
		if (faultResult) assert.equal(savedProgram.endedAt, faultResult.actualStatusObservation.value.endedAt, 'recovery preserves the first actual R2 terminal time');
			const savedSections = await Promise.all(activeRunIds.map(runId => zoneRun(page, appUrl, clientId, runId)));
			for (const savedSection of savedSections) assert.equal(savedSection.status, 'aborted');
		if (faultResult) {
			const rawAfter = await terminalFault.call('status', clientId, programRunId);
			assert.equal(rawAfter.status, 200);
			assert.deepEqual(rawAfter.body.status, faultResult.actualStatusObservation, 'completion preserves the raw first terminal status, time and actor');
			faultResult.rawAfterCompletion = rawAfter.body.status;
		}
		const priorAfterAccepted = await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: `accepted ${terminal.name}` });
		const replayBody = writes.at(-1);
		assert.ok(replayBody, `actual ${terminal.name} control body was observed`);
		const replay = await page.request.post(appUrl(controlsPath(clientId)), { headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: JSON.parse(replayBody) });
		const replayJson = await replay.json().catch(() => null);
			const replayState = await assertTerminalUnchanged({ page, appUrl, clientId, programRunId, sectionRunIds: activeRunIds, expectedRunStatus: terminal.status, expectedRunEndedAt: savedProgram.endedAt, expectedSections: savedSections });
		const priorAfterReplay = await assertPriorTerminalUnchanged({ page, appUrl, clientId, priorTerminal, label: `${terminal.name} replay` });
		if (faultResult) {
			const rawReplay = await terminalFault.call('status', clientId, programRunId);
			assert.equal(rawReplay.status, 200);
			assert.deepEqual(rawReplay.body.status, faultResult.actualStatusObservation, 'replay preserves the raw first terminal status, time and actor');
			faultResult.rawAfterReplay = rawReplay.body.status;
		}
		const finalActivity = await activity(page, appUrl, clientId);
		const exactRequestId = JSON.parse(replayBody).requestId;
		assert.equal(terminalAuditCount(finalActivity, terminal.action, exactRequestId, 'applied'), 1, 'one terminal completion audit is retained across protected retry and replay');
		assert.equal(terminalAuditCount(finalActivity, terminal.action, exactRequestId, 'end_run_coordination_unavailable'), terminalFault ? 1 : 0, 'only the faulted first response records an unavailable terminal observation');
			const laterLaunch = terminalLaterLaunch ? await runLaterLaunchAfterTerminalCleanup({ page, merchantPage, capture, appUrl, clientId, oldProgram: replayState.program, oldSections: replayState.sections, priorTerminal }) : activeRunIds.length > 1 ? await attemptLaterLaunch({ page, appUrl, clientId, oldProgram: replayState.program, oldSections: replayState.sections, priorTerminal }) : null;
			return { mode, ...(earlyEndWindow ? { earlyEndWindow } : {}), ...(lateEndWindow ? { lateEndWindow } : {}), ...(final ? { reportId: final.reportId, reviewId: review?.receipt?.review_id ?? null } : {}), ...(roleDenial ? { roleDenial } : {}), ...(requestBoundaries ? { requestBoundaries } : {}), confirmation: explanation.slice(0, 700), activeRunIds, cancelEscapeNoWrites: true, activity: { before: beforeActivity.rows.length, appliedExactRequest: terminalAuditCount(finalActivity, terminal.action, exactRequestId, 'applied'), unavailableExactRequest: terminalAuditCount(finalActivity, terminal.action, exactRequestId, 'end_run_coordination_unavailable') }, fault: faultResult, after: replayState, replay: { status: replay.status(), ok: replayJson?.ok ?? null, programFirstTerminalPreserved: true, sectionFirstTerminalPreserved: true }, laterLaunch, ...priorTerminalReceipt(priorTerminal, priorAfterAccepted, priorAfterReplay), terminal: true };
	} finally {
		stop();
	}
}

/**
 * Runs one opt-in browser terminal consequence against an actually admitted section test.
 * It never seeds the admitted store's publication, run, exposure, report or
 * terminal state. Request-boundary mode receives a separately labelled second
 * synthetic-store fixture from the runner only to test cross-store refusal.
 */
export async function runTerminalConsequences({ mode, page, merchantPage = null, rolePages = null, terminalRequestBoundaries = null, appUrl, capture, clientId, started, priorTerminal, restoreTarget, receipt, terminalFault = null, terminalRestart = null, terminalConcurrency = null, terminalFreshAdmission = null, terminalRoleDenial = null, qualifiedClose = false, terminalLaterLaunch = false, testClockOffsetMs = null }) {
	assert.ok(['restore', 'close', 'end'].includes(mode), `unknown AISLES_TERMINAL_CASE ${mode}`);
	assert.ok(priorTerminal?.runId && (priorTerminal?.recordResponse ?? priorTerminal?.record) && priorTerminal?.recordJson, 'terminal consequences require an already-terminal section record established through the Console');
	const result = mode === 'restore'
		? await runRestore({ page, appUrl, capture, clientId, started, priorTerminal, restoreTarget })
		: await runTerminal({ mode, page, merchantPage, rolePages, terminalRequestBoundaries, appUrl, capture, clientId, started, priorTerminal, terminalFault, terminalRestart, terminalConcurrency, terminalFreshAdmission, terminalRoleDenial, qualifiedClose, terminalLaterLaunch, testClockOffsetMs });
	receipt.terminalConsequences = result;
	return result;
}
