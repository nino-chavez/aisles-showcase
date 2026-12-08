import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';
const { exactRenderedEvidenceExpectation, parseRenderedValidationJob, verifyExactRenderedDraftEvidence } = await tsImport('aisles-core', import.meta.url);

// First link of the section journey (J04/J06): a section-test definition is saved in the browser, carried through the
// real compile selection, rendered by the pinned Linux image, reviewed and published through the Console. Nothing is
// seeded: the published table, its zoneTests and the rendered arm proof all come from the same path a merchant uses.
// Auth is real local Auth; compile answers are the deterministic no-cost provider; the harness stays labelled synthetic.
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const SECTION = { pageType: 'product-detail', zoneId: 'routine-context', state: 'comparing', treatment: 'product-routine-compare-context' };
// AC-11.8 uses the same real publication path, but saves one valid definition for
// each permitted page type before compiling.  Core permits that pair to run
// concurrently; it refuses a second run on either individual page type.
export const MULTIPLE_ACTIVE_SECTIONS = [
	SECTION,
	{ pageType: 'category-listing', zoneId: 'routine-context', state: 'comparing', treatment: 'category-routine-compare-context' },
];
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function step(receipt, name, body) {
	const entry = { name, startedAt: new Date().toISOString() };
	(receipt.steps ??= []).push(entry);
	try { entry.result = await body(); entry.status = 'passed'; return entry.result; }
	catch (error) { entry.status = 'failed'; entry.error = String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 600); throw error; }
	finally { entry.finishedAt = new Date().toISOString(); }
}
async function waitJson(read, done, label, ms = 45_000) {
	const deadline = Date.now() + ms; let last;
	while (Date.now() < deadline) { last = await read(); if (done(last)) return last; await new Promise(resolve => setTimeout(resolve, 300)); }
	throw new Error(`${label} did not settle: ${JSON.stringify(last).slice(0, 300)}`);
}

export async function runSectionPublication(h, runOptions = {}) {
	const { browser, appUrl, login, labels, storeA: store, objects, renderer, capture, receipt } = h;
	const pages = {}, contexts = {};
	const post = async (page, suffix, click) => {
		const wait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith(suffix) && response.request().method() === 'POST');
		try {
			const [response] = await Promise.all([wait, click()]);
			return { status: response.status(), body: await response.json().catch(() => null), request: response.request().postDataJSON() };
		} catch (error) {
			wait.catch(() => {});
			(receipt.failureSnapshots ??= []).push({ after: suffix, path: new URL(page.url()).pathname, text: (await page.locator('body').innerText().catch(() => '')).slice(0, 4000) });
			throw error;
		}
	};
	const open = async (page, path, heading) => {
		const response = await page.goto(appUrl(path), { waitUntil: 'domcontentloaded' });
		assert.equal(response?.status(), 200, `${path} ${response?.status()}`);
		if (heading) await page.getByRole('heading', { name: heading }).first().waitFor({ timeout: 8000 });
	};
	const pointerOf = async role => { const response = await pages[role].request.get(appUrl(`/api/stores/${store}/context`)); assert.equal(response.status(), 200); return (await response.json()).controls.pointer; };

	await step(receipt, 'real magic-link sign-in for operator, merchant and principal', async () => {
		for (const role of ['operator', 'merchant', 'principal']) {
			contexts[role] = await browser.newContext({ viewport: { width: 1440, height: 900 } }); contexts[role].setDefaultTimeout(10_000);
			pages[role] = await contexts[role].newPage(); pages[role].on('pageerror', error => (receipt.pageErrors ??= []).push(String(error).slice(0, 300)));
			await login(pages[role], labels[role]);
			await pages[role].getByRole('link', { name: /Acceptance A/ }).click();
			await pages[role].getByRole('heading', { name: /Acceptance A/ }).waitFor({ timeout: 8000 });
		}
		return { roles: ['operator', 'merchant', 'principal'], localAuthOnly: true };
	});

	const definitions = await step(receipt, runOptions.multipleActive ? 'operator saves the first definition in the browser, then revises the protected proposal with a distinct-page pair' : 'operator saves a section-test definition in the browser (Sections page, Save definition)', async () => {
		const page = pages.operator;
		await open(page, `/stores/${store}/sections`, 'Section tests');
		await page.getByRole('button', { name: 'Read current source' }).click();
		await page.getByRole('button', { name: 'Save definition' }).waitFor({ timeout: 10_000 });
		const target = MULTIPLE_ACTIVE_SECTIONS[0];
		await page.getByLabel('Current section').selectOption(`${target.pageType}:${target.zoneId}`);
		await page.getByLabel('Shopper state').selectOption(target.state);
		await page.getByLabel('Offered treatment').selectOption(target.treatment);
		const choice = { section: await page.getByLabel('Current section').inputValue(), state: await page.getByLabel('Shopper state').inputValue(), treatment: await page.getByLabel('Offered treatment').inputValue() };
		const saved = await post(page, `/stores/${store}/zone-test-definitions`, () => page.getByRole('button', { name: 'Save definition' }).click());
		assert.equal(saved.status, 200, JSON.stringify({ body: saved.body, choice })); assert.equal(saved.body.ok, true, JSON.stringify(saved.body));
		const choices = [{ choice, receipt: saved.body.receipt ?? null }];
		if (runOptions.multipleActive) {
			// The present Console form saves one definition. Its returned, immutable
			// proposal is revised through the same authenticated Console endpoint with
			// the pair as one compile selection; no run or pointer is seeded here.
			const first = saved.body.receipt;
			assert.ok(first?.proposal_id && Number.isSafeInteger(first?.revision) && Array.isArray(first?.definitions) && first.definitions.length === 1, 'browser Save returns an exact revisable first definition');
			const secondTarget = MULTIPLE_ACTIVE_SECTIONS[1];
			const second = { testId: `test-${randomUUID()}`, pageType: secondTarget.pageType, zoneId: secondTarget.zoneId, treatmentByState: { [secondTarget.state]: secondTarget.treatment } };
			const command = { requestId: `multiple-active-definition-${randomUUID()}`, proposalId: first.proposal_id, expectedRevision: first.revision, expectedImportId: first.base_import_id, definitions: [...first.definitions, second] };
			const response = await page.request.post(appUrl(`/stores/${store}/zone-test-definitions`), { headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: command });
			const body = await response.json();
			assert.equal(response.status(), 200, JSON.stringify(body)); assert.equal(body.ok, true, JSON.stringify(body));
			assert.equal(body.receipt.proposal_id, first.proposal_id); assert.equal(body.receipt.revision, first.revision + 1); assert.deepEqual(body.receipt.definitions, command.definitions, 'protected revision saves both exact definitions as one selected compile input');
			choices.push({ choice: { section: `${second.pageType}:${second.zoneId}`, state: secondTarget.state, treatment: secondTarget.treatment }, receipt: body.receipt });
		}
		receipt.sectionChoices = choices.map(({ choice }) => choice);
		return choices;
	});

	const expectedDefinitionReceipt = definitions.at(-1).receipt;
	const expectedDefinitions = expectedDefinitionReceipt.definitions;
	const compiled = await step(receipt, 'principal prepares the saved definition as the exact compile input and the real workflow compiles it', async () => {
		const page = pages.principal;
		await open(page, `/stores/${store}/changes`, 'Saved changes and compile inputs');
		await page.getByRole('button', { name: 'Read current inputs' }).click();
		const choose = page.getByLabel('Saved input');
		const option = runOptions.multipleActive
			? choose.locator(`option[value="zone_tests:${expectedDefinitionReceipt.proposal_id}"]`)
			: choose.locator('option').filter({ hasText: 'Section test definition' }).first();
		await option.waitFor({ state: 'attached', timeout: 10_000 });
		const optionText = (await option.innerText()).replace(/\s+/g, ' ');
		if (runOptions.multipleActive) assert.match(optionText, new RegExp(`revision ${expectedDefinitionReceipt.revision}(?:\\s|$)`), 'selected compile proposal is the exact revision that saved the pair');
		await choose.selectOption(await option.getAttribute('value'));
		const prepared = await post(page, `/stores/${store}/compile-inputs`, () => page.getByRole('button', { name: 'Prepare exact compile input' }).click());
		assert.equal(prepared.status, 200, JSON.stringify(prepared.body)); assert.equal(prepared.body.ok, true, JSON.stringify(prepared.body));
		if (runOptions.multipleActive) {
			assert.deepEqual(prepared.body.preparedInput.snapshot.selection, { kind: 'zone_tests', proposalId: expectedDefinitionReceipt.proposal_id, revision: expectedDefinitionReceipt.revision, digest: expectedDefinitionReceipt.digest }, 'prepared compile freezes the exact protected revision');
			assert.deepEqual(prepared.body.preparedInput.snapshot.zoneTests, expectedDefinitions, 'prepared compile preserves all exact definition fields');
		}
		const requested = await post(page, `/stores/${store}/compile-jobs`, () => page.getByRole('button', { name: 'Request compile' }).click());
		assert.equal(requested.status, 200, JSON.stringify(requested.body)); assert.equal(requested.body.dispatch, 'accepted');
		const jobId = requested.body.job.job_id;
		const job = await waitJson(async () => (await (await page.request.get(appUrl(`/stores/${store}/compile-jobs?jobId=${encodeURIComponent(jobId)}`))).json()).job, item => ['compiled', 'failed'].includes(item.status), 'compile');
		assert.equal(job.status, 'compiled', JSON.stringify(job).slice(0, 400));
		return { jobId, optionText, tableVersion: job.table_version, contentHash: job.content_hash, provider: 'synthetic deterministic no-cost answers; real CompileWorkflow and restricted SQL' };
	});

	const rendered = await step(receipt, 'operator requests the preview; the pinned Linux image renders that same job', async () => {
		const page = pages.operator;
		await open(page, `/stores/${store}/drafts/${compiled.jobId}`);
		const control = page.getByRole('button', { name: 'Request rendered preview' });
		await control.waitFor({ timeout: 8000 });
		const requested = await post(page, `/stores/${store}/render-jobs`, () => control.click());
		assert.equal(requested.status, 200, JSON.stringify(requested.body));
		const job = requested.body.job; assert.ok(job && uuidPattern.test(job.job_id));
		const { completion, physicalRenders } = await renderer.render(job.job_id);
		await page.waitForURL(url => url.searchParams.get('renderRequest') === job.job_id, { timeout: 8000 });
		await page.getByRole('button', { name: 'Check preview request' }).click();
		await page.getByRole('link', { name: 'Open rendered preview' }).waitFor({ timeout: 10_000 });
		const savedResponse = await page.request.get(appUrl(`/stores/${store}/render-jobs?jobId=${job.job_id}`));
		assert.equal(savedResponse.status(), 200, 'protected render job is readable after real completion');
		const saved = parseRenderedValidationJob((await savedResponse.json()).job, { clientId: store, jobId: job.job_id });
		assert.ok(saved, 'protected render job matches Core contract');
		return { renderJobId: job.job_id, physicalRenders, resultDigest: completion.resultDigest, rawSourceSha256: completion.rawSourceSha256, protectedJob: saved };
	});

	const published = await step(receipt, 'operator records the exact review and publishes through the Console', async () => {
		const page = pages.operator;
		await open(page, `/stores/${store}/renders/${rendered.renderJobId}`, 'Review this preview');
		if (process.env.AISLES_DEMO_CAPTURE === '1') {
			await page.frameLocator('iframe').locator('h1').first().waitFor({ state: 'visible', timeout: 15_000 });
			await capture(page, 'demo-review-before-approval', 1440, 900);
		}
		await page.getByRole('checkbox').check();
		const review = await post(page, '/publication-reviews', () => page.getByRole('button', { name: 'Save my review' }).click());
		assert.equal(review.status, 200, JSON.stringify(review.body)); assert.equal(review.body.ok, true);
		if (process.env.AISLES_DEMO_CAPTURE === '1') await capture(page, 'demo-review-saved', 1440, 900);
		// The legacy protected job read omits raw source SHA. The protected review
		// supplies that immutable identity; never substitute an uploaded assertion.
		const expected = exactRenderedEvidenceExpectation({ ...rendered.protectedJob, raw_source_sha256: review.body.review.render.source.rawSourceSha256 });
		assert.ok(expected, 'only a passed immutable completion plus protected exact-source review qualifies evidence');
		assert.deepEqual(expected.render, review.body.review.render, 'protected job completion and protected review bind the same exact source and render');
		const bucket = { get: async key => { const bytes = await objects.get(key); return bytes ? { size: bytes.length, body: new Response(bytes).body } : null; } };
		if (runOptions.multipleActive) {
			const negative = await verifyExactRenderedDraftEvidence({ get: key => key === expected.resultReference ? Promise.resolve(null) : bucket.get(key) }, expected);
			assert.equal(negative.ok, false, 'missing immutable evidence must fail qualification');
		}
		const qualified = await verifyExactRenderedDraftEvidence(bucket, expected);
		assert.equal(qualified.ok, true, `Core re-reads and hashes the actual saved HTML: ${JSON.stringify(qualified).slice(0, 200)}`);
		rendered.renderedZoneTests = qualified.artifact.renderedZoneTests;
		rendered.exactEvidenceReverifiedFromStoredBytes = true;
		rendered.missingEvidenceNegativeControl = Boolean(runOptions.multipleActive);
		let publish;
  if (process.env.AISLES_PUBLICATION_FAILURE === '1') {
   const before = await pointerOf('operator');
   const writes = []; const record = request => { if (new URL(request.url()).pathname.endsWith('/controls') && request.method() === 'POST') writes.push(request.postDataJSON()); };
   page.on('request', record);
   const armed = await h.runtime.getWorker('release-app-local-edge').fetch('https://edge.local/__acceptance/publication-failure', { method: 'POST', body: JSON.stringify({clientId:store}) });
   assert.equal(armed.status,200);
   const failed = await post(page, '/controls', () => page.getByRole('button', { name: /^Publish Preview 1$/ }).click());
   assert.equal(failed.body.ok,false,'fault must prevent completion');
   await page.getByText('Saved, but not live',{exact:true}).waitFor();
   assert.deepEqual(await pointerOf('operator'),before,'storage success must leave the prior pointer unchanged');
   const savedBytes = await objects.get(`clients/${store}/tables/${compiled.tableVersion}.json`);
   assert.ok(savedBytes); assert.equal(sha(savedBytes),rendered.rawSourceSha256);
   await capture(page,'publication-saved-not-live-desktop',1440,900);
   await capture(page,'publication-saved-not-live-phone',390,844);
   const checked = await post(page,'/controls/recovery',()=>page.getByRole('button',{name:'Check publication',exact:true}).click());
   assert.equal(checked.status,200);assert.equal(checked.body.outcome,'saved_but_not_live');assert.equal(checked.body.retryable,true);
   assert.equal(checked.body.savedTableVersion,compiled.tableVersion);assert.equal(checked.body.priorLive.tableVersion,before?.tableVersion ?? null);
   assert.equal(writes.length,1,'checking recovery must not write again');
   publish = await post(page,'/controls',()=>page.getByRole('button',{name:'Retry exact saved request',exact:true}).click());
   assert.equal(writes.length,2);assert.deepEqual(writes[1],writes[0],'retry must reuse the entire saved command');page.off('request',record);
   const after = await pointerOf('operator');assert.equal(after.generation,(before?.generation ?? 0)+1,'one pointer application');
   const faultReceipt = { fault:'test-only one-shot completion RPC failure after real storage and durable marker', failedStatus:failed.status, recovery:checked.body, priorSnapshot:before?.snapshotId ?? null, appliedSnapshot:after.snapshotId, generationBefore:before?.generation ?? 0,generationAfter:after.generation, exactRetry:true, storageSha256:sha(savedBytes), readDidNotWrite:true };
   (receipt.partialPublications ??= []).push(faultReceipt); receipt.partialPublication = faultReceipt;
		} else publish = await post(page, '/controls', () => page.getByRole('button', { name: /^Publish Preview 1$/ }).click());
		if (runOptions.expectPublishRefusal) {
			assert.equal(publish.status, 409, JSON.stringify(publish.body));
			assert.equal(publish.body?.ok, false, JSON.stringify(publish.body));
			assert.equal(publish.body?.reason, runOptions.expectPublishRefusal, JSON.stringify(publish.body));
			const current = await pointerOf('operator');
			assert.equal(current.tableVersion, runOptions.activeTableVersion, 'refused publication must retain the active table');
			assert.deepEqual(current.zoneTests, runOptions.activeZoneTests, 'refused publication must retain active test references');
			const recoveryResponse = await page.request.post(appUrl(`/stores/${store}/controls/recovery`), { headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: publish.request });
			const recovery = await recoveryResponse.json();
			assert.equal(recoveryResponse.status(), 200, JSON.stringify(recovery));
			assert.equal(recovery.outcome, 'saved_but_not_live');
			assert.equal(recovery.retryable, false);
			assert.equal(recovery.terminalReason, runOptions.expectPublishRefusal);
			assert.deepEqual(recovery.command, publish.request, 'recovery identifies the exact refused request');
			const refusalMessage = runOptions.expectPublishRefusal === 'running_test_changed'
				? 'This table was saved, but it was not made live because this version changes a running section test. This request is closed. It did not change the live version or the running test. Compare with the current live version before starting a new request.'
				: `This table was saved, but publication was refused (${runOptions.expectPublishRefusal}). This request is closed. Compare with the current live version before starting a new request.`;
			await page.getByText(refusalMessage, { exact: true }).waitFor({ timeout: 10_000 });
			if (runOptions.expectPublishRefusal === 'running_test_changed') assert.equal(await page.getByText('running_test_changed', { exact: true }).count(), 0, 'merchant-facing refusal must not expose the machine reason');
			const retry = await page.request.post(appUrl(`/stores/${store}/controls`), { headers: { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' }, data: publish.request });
			const retryBody = await retry.json();
			assert.equal(retry.status(), 409, JSON.stringify(retryBody));
			assert.equal(retryBody.reason, runOptions.expectPublishRefusal);
			assert.deepEqual(await pointerOf('operator'), current, 'exact refused retry retains the whole live pointer');
			await capture(page, 'publication-refused-running-test-desktop', 1440, 900);
			await capture(page, 'publication-refused-running-test-phone', 390, 844);
			return {
				applied: false,
				reason: publish.body.reason,
				recovery: { outcome: recovery.outcome, retryable: recovery.retryable, terminalReason: recovery.terminalReason },
				exactRetry: { status: retry.status(), reason: retryBody.reason, pointerUnchanged: true },
				tableVersion: compiled.tableVersion,
				activeTableVersion: current.tableVersion,
				activeZoneTests: current.zoneTests,
				reviewId: review.body.review?.reviewId ?? null,
			};
		}
		assert.equal(publish.status, 200, JSON.stringify(publish.body)); assert.equal(publish.body.ok, true, JSON.stringify(publish.body));
		await page.getByRole('button', { name: 'Published' }).waitFor();
		if (process.env.AISLES_DEMO_CAPTURE === '1') await capture(page, 'demo-published', 1440, 900);
		const pointer = await pointerOf('operator');
		assert.equal(pointer.tableVersion, compiled.tableVersion); assert.equal(pointer.publication.rawSourceSha256, rendered.rawSourceSha256);
		const fenceReference = 'local-only-no-legacy-render-writer: the isolated acceptance runtime has one restricted local renderer bridge and no legacy preview writer binding';
		const cutover = await renderer.recordPreviewCutover({
			compileJobId: compiled.jobId,
			tableVersion: compiled.tableVersion,
			contentHash: rendered.protectedJob.content_hash,
			sourceDigest: rendered.protectedJob.source_digest,
			fenceReference
		});
		const stored = await objects.get(`clients/${store}/tables/${compiled.tableVersion}.json`);
		assert.ok(stored); assert.equal(sha(stored), rendered.rawSourceSha256, 'published bytes are exactly the reviewed Linux render source');
		const table = JSON.parse(new TextDecoder().decode(stored));
		assert.ok(Array.isArray(table.zoneTests) && table.zoneTests.length >= (runOptions.multipleActive ? 2 : 1), 'the published table carries every saved section-test definition');
		if (runOptions.multipleActive) assert.deepEqual(table.zoneTests, expectedDefinitions, 'the published table preserves the exact protected definition pair');
		await open(page, `/stores/${store}`);
		await page.getByRole('link', { name: 'Open preview evidence' }).click();
		await page.waitForURL(url => url.pathname.endsWith('/preview') && url.searchParams.get('render') === rendered.renderJobId, { timeout: 10_000 });
		await page.getByRole('link', { name: 'Page', exact: true }).waitFor();
		await page.getByRole('link', { name: 'Side by side', exact: true }).click();
		await page.waitForURL(url => url.searchParams.get('view') === 'side', { timeout: 10_000 });
		await page.locator('iframe').first().waitFor({ state: 'visible', timeout: 10_000 });
		receipt.previewCutover = { fenceReference, cutover, navigation: 'store home -> Open preview evidence -> Page -> Side by side' };
		return {
			applied: true,
			tableVersion: compiled.tableVersion,
			publicationId: pointer.publication.publicationId,
			program: pointer.program,
			zoneTests: table.zoneTests,
			pointerZoneTests: pointer.zoneTests,
			reviewId: review.body.review?.reviewId ?? null,
			source: publish.request.source,
			cutover,
		};
	});

	const options = await step(receipt, 'Sections reads the published definition and its rendered arm proof from protected state', async () => {
		const page = pages.operator;
		await open(page, `/stores/${store}/sections`, 'Section tests');
		await page.getByRole('button', { name: 'Read published definitions' }).click();
		await page.waitForTimeout(1500);
		const response = await page.request.get(appUrl(`/api/stores/${store}/section-tests/options`));
		const body = await response.json().catch(() => null);
		await capture(page, 'section-published-options-desktop', 1440, 900);
		return { status: response.status(), ok: body?.ok ?? null, reason: body?.reason ?? null, tests: body?.tests?.length ?? null, programRunId: body?.programRunId ?? null };
	});
	return { compiled, rendered, published, definitions, expectedDefinitions, definition: definitions[0], options, pages, contexts };
}
