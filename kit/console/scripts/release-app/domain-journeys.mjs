import assert from 'node:assert/strict';

const id = prefix => `${prefix}-${crypto.randomUUID()}`;
const positive = (receipt, name, detail = {}) => (receipt.positiveJourneys ??= []).push({ name, observed: true, ...detail });

async function responseJson(wait) { const response = await wait; return { status: response.status(), body: await response.json() }; }
async function post(page, suffix, click) {
	const wait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith(suffix) && response.request().method() === 'POST');
	const [result] = await Promise.all([responseJson(wait), click()]); assert.equal(result.status, 200, `${suffix}: ${JSON.stringify(result.body)}`); return result;
}
async function open(page, url, heading) {
	const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
	assert.equal(response?.status(), 200, `${url} did not render`);
	await page.getByRole('heading', { name: heading }).waitFor({ timeout: 5000 });
}

/** Real browser actions only.  The caller writes receipts after each assertion. */
export async function runPositiveDomainJourneys({ page, clientId, role, url, capture, receipt }) {
	if (role === 'operator') {
		await open(page, url(`/stores/${clientId}/program`), 'Readiness and program controls');
		await page.getByRole('button', { name: 'Read saved inputs' }).click();
		await page.getByText('A saved, reviewed measurement profile is selected.').waitFor();
		const calculation = await post(page, `/api/stores/${clientId}/sample-calculations`, () => page.getByRole('button', { name: 'Calculate readiness' }).click());
		assert.equal(calculation.status, 200); assert.equal(calculation.body.ok, true);
		positive(receipt, 'operator saved measurement profile to Calculate readiness', { receiptKey: calculation.body.receiptKey, checkKey: calculation.body.checkKey });
		await capture(page, 'positive-operator-program-desktop', 1440, 900);
		await capture(page, 'positive-operator-program-phone', 390, 844);
		await capture(page, 'positive-operator-program-phone-text200', 390, 844, 2);
		await open(page, url(`/stores/${clientId}/changes`), 'Saved changes and compile inputs');
		const inventoryWait=page.waitForResponse(response=>new URL(response.url()).pathname.endsWith(`/stores/${clientId}/workflow-inventory`));
		const [inventoryResponse]=await Promise.all([inventoryWait,page.getByRole('button', { name: 'Read current source' }).click()]);
		assert.equal(inventoryResponse.status(),200,'current source read: '+JSON.stringify(await inventoryResponse.json()));
		await page.getByLabel('Replacement text').fill('Synthetic operator-reviewed measurement label.');
		const configuration = await post(page, `/stores/${clientId}/configuration-proposals`, () => page.getByRole('button', { name: 'Save configuration proposal' }).click());
		assert.equal(configuration.status, 200); assert.equal(configuration.body.ok, true);
		positive(receipt, 'operator saved configuration proposal', { proposalId: configuration.body.receipt.proposal_id });
		const freedom = await post(page, `/stores/${clientId}/freedom-proposals`, () => page.getByRole('button', { name: /Propose medium freedom/ }).click());
		assert.equal(freedom.status, 200); assert.equal(freedom.body.ok, true);
		positive(receipt, 'operator proposed section freedom', { proposalId: freedom.body.receipt.proposal_id });
		await open(page, url(`/stores/${clientId}/copy`), 'Copy review');
		const candidate = page.getByLabel('Validated copy candidate');
		await candidate.selectOption('two');
		const submitted = await post(page, `/stores/${clientId}/copy`, () => page.getByRole('button', { name: 'Submit validated copy' }).click());
		positive(receipt, 'operator submitted exact validated copy', { submissionId: submitted.body.receipt?.submission_id });
		return;
	}
	if (role === 'merchant') {
		await open(page, url(`/stores/${clientId}/program`), 'Readiness and program controls');
		await page.getByRole('heading', {name: 'Program state', exact:true}).waitFor();
		positive(receipt, 'merchant read program state');
		await page.getByRole('button', { name: /^(Turn program off|Keep program off|Hold program off|New program hold)$/ }).click();
		const held = await post(page, `/stores/${clientId}/controls`, () => page.getByRole('dialog').getByRole('button', { name: /^(Turn program off|Keep program off|Hold program off|New program hold)$/ }).click());
		assert.equal(held.body.ok, true); positive(receipt, 'merchant turned off program and created current hold');
		await page.reload({waitUntil:'domcontentloaded'});
		const resumed = await post(page, `/stores/${clientId}/controls`, () => page.getByRole('button', { name: 'Approve program resumption' }).click());
		assert.equal(resumed.body.ok, true); positive(receipt, 'merchant approved current program hold');
		await open(page, url(`/stores/${clientId}/changes`), 'Saved changes and compile inputs');
		await page.getByRole('button', { name: 'Reload' }).last().click();
		const approval = await post(page, `/stores/${clientId}/freedom-proposals`, () => page.getByRole('button', { name: 'Approve freedom proposal' }).click());
		assert.equal(approval.status, 200); assert.equal(approval.body.ok, true);
		positive(receipt, 'merchant approved saved freedom proposal', { proposalId: approval.body.receipt.proposal_id });
		await capture(page, 'positive-merchant-changes-desktop', 1440, 900);
		await capture(page, 'positive-merchant-changes-phone', 390, 844);
		await capture(page, 'positive-merchant-changes-phone-text200', 390, 844, 2);
		await open(page, url(`/stores/${clientId}/copy`), 'Copy review');
		await page.getByLabel('Review by (UTC)').fill('2027-01-01');
		await capture(page, 'merchant-copy-before-decision-desktop',1440,900);
		await capture(page, 'merchant-copy-before-decision-phone',390,844);
		await capture(page, 'merchant-copy-before-decision-phone-text200',390,844,2);
		const copy = await post(page, `/stores/${clientId}/copy`, () => page.getByRole('button', { name: 'Approve copy', exact: true }).click());
		assert.equal(copy.body.ok, true); await page.getByText('Copy approval saved. It is not live.').waitFor(); positive(receipt, 'merchant approved exact browser-submitted copy');
		await capture(page, 'positive-merchant-copy-desktop', 1440, 900);
		await capture(page, 'positive-merchant-copy-phone', 390, 844);
		await capture(page, 'positive-merchant-copy-phone-text200', 390, 844, 2);
		return;
	}
	await open(page, url(`/stores/${clientId}/program`), 'Readiness and program controls');
	await page.getByRole('button', { name: 'Read saved inputs' }).click();
	await page.getByText('A saved, reviewed measurement profile is selected.').waitFor();
	const calculation = await post(page, `/api/stores/${clientId}/sample-calculations`, () => page.getByRole('button', { name: 'Calculate readiness' }).click());
	assert.equal(calculation.status, 200); assert.equal(calculation.body.ok, true);
	await page.getByRole('button', { name: 'Check saved calculation for launch' }).click();
	await page.getByText('The saved calculation and current prerequisites passed.').waitFor({ timeout: 5000 });
	const launch = await post(page, `/api/stores/${clientId}/program-launch`, () => page.getByRole('button', { name: 'Launch measured run' }).click());
	assert.equal(launch.status, 200); assert.equal(launch.body.ok, true);
	positive(receipt, 'principal launched measured run from saved readiness', { runId: launch.body.runId ?? null });
	await page.getByRole('link', { name: 'Read the updated Program page' }).click();
	await page.getByText('Active measured run', {exact:true}).waitFor();
	positive(receipt, 'principal read saved run calendar and program state');
	await open(page, url(`/stores/${clientId}/changes`), 'Saved changes and compile inputs');
	await page.getByRole('button', { name: 'Read current inputs' }).click();
	const choice = page.getByLabel('Saved input');
	const selectedFreedom = await choice.locator('option').filter({ hasText: 'Section freedom' }).getAttribute('value');
	assert.ok(selectedFreedom); await choice.selectOption(selectedFreedom);
	const prepared = await post(page, `/stores/${clientId}/compile-inputs`, () => page.getByRole('button', { name: 'Prepare exact compile input' }).click());
	assert.equal(prepared.status, 200); assert.equal(prepared.body.ok, true);
	positive(receipt, 'operator/principal prepared exact compile input', { inputId: prepared.body.preparedInput.input_id });
	const requested = await post(page, `/stores/${clientId}/compile-jobs`, () => page.getByRole('button', { name: 'Request compile' }).click());
	assert.equal(requested.status, 200); assert.equal(requested.body.ok, true);
	assert.notEqual(requested.body.job.status, 'compiled', 'a local dispatcher is not evidence of a compiled draft');
	positive(receipt, 'operator/principal requested compile', { jobId: requested.body.job.job_id, status: requested.body.job.status, dispatch: requested.body.dispatch });
	const jobId = requested.body.job.job_id;
	assert.equal(requested.body.dispatch, 'accepted', 'the real local workflow must accept the job');
	let polled; const deadline = Date.now() + 30000;
	do {
	 const poll = await page.request.get(url(`/stores/${clientId}/compile-jobs?jobId=${encodeURIComponent(jobId)}`));
	 assert.equal(poll.status(), 200); polled = await poll.json(); assert.equal(polled.job.job_id, jobId);
	 if (polled.job.status === 'compiled' || polled.job.status === 'failed') break;
	 await new Promise(resolve => setTimeout(resolve, 250));
	} while (Date.now() < deadline);
	assert.equal(polled.job.status, 'compiled', JSON.stringify(polled.job));
	await page.getByRole('button', { name: 'Read compile status' }).click();
	positive(receipt, 'browser requested job completed through actual Worker workflow and restricted SQL', { jobId, status: polled.job.status, provider: 'synthetic deterministic answers; no paid calls' });
	await capture(page, 'positive-principal-changes-desktop', 1440, 900);
	await capture(page, 'positive-principal-changes-phone', 390, 844);
	await capture(page, 'positive-principal-changes-phone-text200', 390, 844, 2);
	await page.goto(url(`/stores/${clientId}/drafts/${jobId}`), {waitUntil:'domcontentloaded'});
	await page.getByText('Draft review', {exact:false}).first().waitFor();
	positive(receipt, 'browser opened its actual completed draft review', {jobId});
	await capture(page, 'positive-principal-draft-desktop', 1440, 900);
	await capture(page, 'positive-principal-draft-phone', 390, 844);
}

export function recordPublicationRollbackBoundary(receipt, fixture) {
	if (!fixture?.source || !fixture?.render || !fixture?.review) {
		(receipt.positiveJourneys ??= []).push({ name: 'publication history to selected rollback', observed: false, skipped: 'No actual source, rendered bytes, and review fixture were available; rollback was not attempted.' });
		return false;
	}
	return true;
}
