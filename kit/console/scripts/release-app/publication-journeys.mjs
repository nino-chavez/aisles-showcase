import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';
import { captureDialog as captureEveryDialogPart } from './dialog-capture.mjs';

// J02/J03 real-browser publication and rollback. Browser actions use the real Console, real local
// Auth sessions (cookies set by the real magic-link callback), the real CompileWorkflow, the real
// Linux renderer image, the real Core Durable Object pointer and the real restricted SQL ledgers.
// Anything not a browser action is labelled `transport` in the receipt.
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
// Negative controls: each mutation breaks exactly one assertion's premise so the run must fail there.
const mutation = process.env.AISLES_PUBLICATION_MUTATION ?? '';
export const namesBlocker = text => /\b(review|reviewed|attest\w*)\b/i.test(text.replace(/Publish reviewed source/i, ''));
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function recordCriterion(receipt, id, status, note, evidence = []) {
	assert.ok(['passed', 'failed', 'open', 'blocked'].includes(status), `bad status ${status}`);
	((receipt.criteria ??= {})[id] ??= []).push({ status, note, evidence });
}

/** Run a named step; a failure is recorded with its error and does not hide later independent steps. */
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

export async function runPublicationJourneys(h) {
	assert.equal(namesBlocker('Publication changes the store selected table. Publish Preview 1'), false, 'self-test: Preview alone must not count as naming a review blocker');
	assert.equal(namesBlocker('Save your review before publishing.'), true, 'self-test: a named review blocker must be detected');
	const { browser, appUrl, login, labels, users, storeA, sql, objects, renderer, capture, receipt, OUTPUT } = h;
	const store = storeA;
	receipt.mutation = mutation || null;
	const pages = {}; const contexts = {};
	const readContext = async role => { const response = await pages[role].request.get(appUrl(`/api/stores/${store}/context`)); assert.equal(response.status(), 200); return (await response.json()); };
	const pointerOf = async role => (await readContext(role)).controls.pointer;
	const history = async role => { const response = await pages[role].request.get(appUrl(`/api/stores/${store}/publication-history?limit=16`)); return { status: response.status(), body: await response.json() }; };
	const activity = async role => { const response = await pages[role].request.get(appUrl(`/api/stores/${store}/activity`)); return { status: response.status(), body: await response.json().catch(() => null) }; };
	const post = async (page, suffix, click) => {
		const wait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith(suffix) && response.request().method() === 'POST');
		try {
			const [response] = await Promise.all([wait, click()]);
			return { status: response.status(), body: await response.json().catch(() => null) };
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
	// A modal <dialog> scrolls inside itself: every overlapping scroll position is captured by the shared helper.
	const captureDialog = (page, name, width, height, scale = 1) => captureEveryDialogPart({ page, dialog: page.getByRole('dialog', { name: 'Confirm restore' }), name, width, height, scale, output: OUTPUT, receipt });
	const sessionOf = async role => { const [row] = await sql`select id from auth.sessions where user_id=${users[role]} order by created_at desc limit 1`; assert.ok(row, `${role} has a real Auth session`); return row.id; };
	// Browser control: the ready draft page's "Request rendered preview" records the real queue request through
	// POST /stores/:id/render-jobs (the protected SQL request RPC). No second SQL request is issued by the harness.
	const requestRender = async (compileJobId, label) => {
		const page = pages.operator;
		await open(page, `/stores/${store}/drafts/${compileJobId}`);
		const control = page.getByRole('button', { name: 'Request rendered preview' });
		await control.waitFor({ timeout: 8000 });
		await capture(page, `render-request-${label}-desktop`, 1440, 900);
		const requested = await post(page, `/stores/${store}/render-jobs`, () => control.click());
		assert.equal(requested.status, 200, JSON.stringify(requested.body)); assert.equal(requested.body.ok, true);
		const job = requested.body.job; assert.ok(job && uuidPattern.test(job.job_id), 'browser render request returned a job id');
		assert.equal(job.status, 'pending', 'the request is queued, not rendered, until the Linux renderer processes it');
		await page.waitForURL(url => url.searchParams.get('renderRequest') === job.job_id, { timeout: 8000 });
		return job;
	};
	// After the Linux renderer completes the SAME job: Check preview request (GET ?jobId=) then Open rendered preview.
	const checkAndOpenRender = async (compileJobId, jobId) => {
		const page = pages.operator;
		const read = page.waitForResponse(response => { const url = new URL(response.url()); return url.pathname === `/stores/${store}/render-jobs` && url.searchParams.get('jobId') === jobId && response.request().method() === 'GET'; });
		await page.getByRole('button', { name: 'Check preview request' }).click();
		const response = await read; assert.equal(response.status(), 200);
		await page.getByRole('link', { name: 'Open rendered preview' }).waitFor({ timeout: 8000 });
		const href = await page.getByRole('link', { name: 'Open rendered preview' }).getAttribute('href');
		assert.equal(href, `/stores/${store}/renders/${jobId}`);
		const statusLine = (await page.locator('section[aria-labelledby="render-request-title"]').innerText()).replace(/\s+/g, ' ');
		// The saved request URL (?renderRequest=) must restore the same job after a reload.
		await page.reload({ waitUntil: 'domcontentloaded' });
		await page.getByRole('link', { name: /Open (rendered|saved) preview/ }).first().waitFor({ timeout: 8000 });
		return { href, statusLine: statusLine.slice(0, 400), savedUrlQuery: new URL(page.url()).searchParams.get('renderRequest') };
	};

	// Real sign-in for each browser actor.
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

	// Saved change -> merchant approval -> exact compile input -> real workflow compile.
	const compile = async (round) => step(receipt, `compile ${round}: exact input to completed real workflow`, async () => {
		const page = pages.principal;
		await open(page, `/stores/${store}/changes`, 'Saved changes and compile inputs');
		await page.getByRole('button', { name: 'Read current inputs' }).click();
		const choice = page.getByLabel('Saved input');
		const value = await choice.locator('option').filter({ hasText: 'Configuration' }).first().getAttribute('value');
		assert.ok(value, 'a saved configuration input must be selectable');
		await choice.selectOption(value);
		const prepared = await post(page, `/stores/${store}/compile-inputs`, () => page.getByRole('button', { name: 'Prepare exact compile input' }).click());
		assert.equal(prepared.status, 200, JSON.stringify(prepared.body)); assert.equal(prepared.body.ok, true);
		const requested = await post(page, `/stores/${store}/compile-jobs`, () => page.getByRole('button', { name: 'Request compile' }).click());
		assert.equal(requested.status, 200, JSON.stringify(requested.body)); assert.equal(requested.body.dispatch, 'accepted');
		const jobId = requested.body.job.job_id;
		const polled = await waitJson(async () => (await (await page.request.get(appUrl(`/stores/${store}/compile-jobs?jobId=${encodeURIComponent(jobId)}`))).json()).job, job => ['compiled', 'failed'].includes(job.status), 'compile');
		assert.equal(polled.status, 'compiled', JSON.stringify(polled).slice(0, 400));
		return { jobId, tableVersion: polled.table_version, contentHash: polled.content_hash, sourceDigest: polled.source_digest, artifactKey: polled.artifact_key, provider: 'synthetic deterministic no-cost answers; real CompileWorkflow and restricted SQL' };
	});

	await step(receipt, 'operator saves a configuration proposal in the browser; merchant approval control is used when the Console offers one', async () => {
		const operator = pages.operator;
		await open(operator, `/stores/${store}/changes`, 'Saved changes and compile inputs');
		await operator.getByRole('button', { name: 'Read current source' }).click();
		await operator.getByLabel('Replacement text').fill('Synthetic operator-reviewed measurement label for the publication journey.');
		const proposed = await post(operator, `/stores/${store}/configuration-proposals`, () => operator.getByRole('button', { name: 'Save configuration proposal' }).click());
		assert.equal(proposed.status, 200, JSON.stringify(proposed.body)); assert.equal(proposed.body.ok, true);
		const merchant = pages.merchant;
		await open(merchant, `/stores/${store}/changes`, 'Saved changes and compile inputs');
		await merchant.getByRole('button', { name: 'Reload' }).first().click();
		const approve = merchant.getByRole('button', { name: /Approve configuration proposal/ });
		let merchantApproval = 'no merchant approval control offered for configuration proposals';
		if (await approve.count()) { const approved = await post(merchant, `/stores/${store}/configuration-proposals`, () => approve.first().click()); assert.equal(approved.body.ok, true); merchantApproval = 'merchant approved in the browser'; }
		return { proposalId: proposed.body.receipt.proposal_id, merchantApproval };
	});

	const first = await compile(1);
	const render = async (compileJob, label) => step(receipt, `render ${label}: browser render request, real Linux image render of that job, Check preview request, Open rendered preview`, async () => {
		const job = await requestRender(compileJob.jobId, label);
		assert.ok(uuidPattern.test(job.job_id), 'render job id');
		const { completion, physicalRenders } = await renderer.render(job.job_id);
		const opened = await checkAndOpenRender(compileJob.jobId, job.job_id);
		await capture(pages.operator, `render-ready-${label}-desktop`, 1440, 900); await capture(pages.operator, `render-ready-${label}-phone`, 390, 844); await capture(pages.operator, `render-ready-${label}-phone-text200`, 390, 844, 2);
		const [saved] = await sql`select status,result->>'resultDigest' as result_digest,raw_source_sha256,evidence_version from private.render_validation_jobs j left join private.render_validation_results r using(job_id) where j.job_id=${job.job_id}`.catch(() => [null]);
		return { renderJobId: job.job_id, requestedThrough: 'browser POST /render-jobs; same job processed by the real Linux renderer; read through Check preview request', opened, physicalRenders, resultDigest: completion.resultDigest, rawSourceSha256: completion.rawSourceSha256, resultReference: completion.resultReference, savedStatus: saved?.status ?? null };
	});
	const render1 = await render(first, 'first');

	const preview1 = await step(receipt, 'operator opens the exact first preview in the browser', async () => {
		const page = pages.operator;
		await open(page, `/stores/${store}/renders/${render1.renderJobId}`, 'Review this preview');
		await page.getByText('Preview 1', { exact: false }).first().waitFor();
		await page.getByText(`Table ${first.tableVersion}`).first().waitFor();
		const options = await page.locator('#render-page option').count();
		assert.ok(options >= 2, `preview lists ${options} pages`);
		const frame = await page.locator('iframe').first().getAttribute('src');
		const served = await pages.operator.request.get(appUrl(frame));
		assert.equal(served.status(), 200);
		const bytes = new Uint8Array(await served.body());
		const evidence = JSON.parse(new TextDecoder().decode(await objects.get(`clients/${store}/rendered-validation/${render1.renderJobId}/evidence.json`)));
		const listed = JSON.stringify(evidence).includes(sha(bytes));
		receipt.evidenceManifestKeys = Object.keys(evidence);
		await capture(page, 'j02-preview1-desktop', 1440, 900); await capture(page, 'j02-preview1-phone', 390, 844); await capture(page, 'j02-preview1-phone-text200', 390, 844, 2);
		return { pages: options, servedPage: frame, servedSha256: sha(bytes), servedShaListedInEvidenceManifest: listed, evidenceDigest: sha(await objects.get(`clients/${store}/rendered-validation/${render1.renderJobId}/evidence.json`)) };
	});

	const bodies = []; // real request bodies the browser sent, kept for the crafted-request controls
	for (const role of ['operator', 'principal']) pages[role].on('request', request => { if (request.method() === 'POST' && /\/(controls|publication-reviews)$/.test(new URL(request.url()).pathname)) bodies.push({ role, path: new URL(request.url()).pathname, body: request.postData() }); });
	const crafted = async (role, path, data) => {
		const response = await contexts[role].request.post(appUrl(path), { headers: { origin: appUrl().slice(0, -1) }, data, maxRedirects: 0 });
		return { status: response.status(), body: await response.json().catch(() => null) };
	};
	const stripPointer = pointer => pointer && ({ tableVersion: pointer.tableVersion, snapshotId: pointer.snapshotId, generation: pointer.generation, program: pointer.program, programRun: pointer.programRun, publication: pointer.publication ? { publicationId: pointer.publication.publicationId, action: pointer.publication.action, rawSourceSha256: pointer.publication.rawSourceSha256, renderRequestId: pointer.publication.renderRequestId } : null });
	const attestAndReview = async (page, jobId) => {
		await open(page, `/stores/${store}/renders/${jobId}`, 'Review this preview');
		await page.getByRole('checkbox').check();
		const saved = await post(page, '/publication-reviews', () => page.getByRole('button', { name: 'Save my review' }).click());
		assert.equal(saved.status, 200, JSON.stringify(saved.body)); assert.equal(saved.body.ok, true);
		await page.getByText('Your review is saved for this exact preview.').waitFor();
		return saved.body.review;
	};

	// AC-02.3: before any review, publish is blocked. Does the control name why?
	await step(receipt, 'before review: publish is blocked and the blocker is (or is not) named', async () => {
		const page = pages.operator;
		await open(page, `/stores/${store}/renders/${render1.renderJobId}`, 'Review this preview');
		const button = page.getByRole('button', { name: /^Publish Preview 1$/ });
		assert.equal(await button.isDisabled(), true, 'publish must be disabled without a saved review');
		const panel = (await page.locator('.publish').innerText()).replace(/\s+/g, ' ');
		// Word-boundary match (see namesBlocker): "review" also occurs inside "Preview", which once made this check unable to fail.
		const names = namesBlocker(panel);
		await capture(page, 'j02-publish-blocked-no-review-desktop', 1440, 900); await capture(page, 'j02-publish-blocked-no-review-phone', 390, 844);
		recordCriterion(receipt, 'AC-02.3', names ? 'passed' : 'failed', names ? 'the disabled Publish control names the missing review' : 'Publish is disabled with no review, but the control text names no blocker (UI gap, not a service defect)', [panel.slice(0, 300)]);
		return { disabled: true, namesBlocker: names, panelText: panel.slice(0, 300) };
	}).catch(() => {});

	const review1 = await step(receipt, 'operator records the exact review and publishes preview 1 through the browser', async () => {
		const page = pages.operator;
		const beforePointer = await pointerOf('operator');
		const review = await attestAndReview(page, render1.renderJobId);
		const published = await post(page, '/controls', () => page.getByRole('button', { name: /^Publish Preview 1$/ }).click());
		assert.equal(published.status, 200, JSON.stringify(published.body)); assert.equal(published.body.ok, true);
		await page.getByRole('button', { name: 'Published' }).waitFor();
		const pointer = await pointerOf('operator');
		assert.equal(pointer.tableVersion, first.tableVersion); assert.ok(pointer.publication?.publicationId);
		assert.equal(pointer.publication.rawSourceSha256, render1.rawSourceSha256);
		const hist = await history('operator'); assert.equal(hist.status, 200); assert.equal(hist.body.entries[0].publicationId, pointer.publication.publicationId);
		const act = await activity('operator'); assert.equal(act.status, 200);
		const [row] = await sql`select reviewer_user_id, raw_source_sha256, render_request_id, table_version from private.publication_reviews where review_id=${review.reviewId}`;
		assert.equal(row.render_request_id, render1.renderJobId); assert.equal(row.table_version, first.tableVersion);
		const stored = await objects.get(`clients/${store}/tables/${first.tableVersion}.json`);
		assert.ok(stored, 'published table bytes exist in the live R2 key'); assert.equal(sha(stored), mutation === 'published-bytes-wrong' ? '0'.repeat(64) : render1.rawSourceSha256, 'published bytes are exactly the reviewed Linux render source');
		await capture(page, 'j02-published1-desktop', 1440, 900); await capture(page, 'j02-published1-phone', 390, 844); await capture(page, 'j02-published1-phone-text200', 390, 844, 2);
		const evidence = { before: stripPointer(beforePointer), after: stripPointer(pointer), history0: { publicationId: hist.body.entries[0].publicationId, action: hist.body.entries[0].action, appliedAt: hist.body.entries[0].appliedAt }, activityStatus: act.status, activityEntries: Array.isArray(act.body?.entries) ? act.body.entries.length : (act.body ? Object.keys(act.body) : null), reviewRow: { render_request_id: row.render_request_id, table_version: row.table_version }, publishedBytesSha256: sha(stored) };
		const afterText = (await page.locator('.publish').innerText()).replace(/\s+/g, ' ');
		const programLink = await page.locator('.publish a[href$="/program"]').count();
		const statesDefault = /program is off/i.test(afterText) && /no measured run/i.test(afterText) && /default experience/i.test(afterText) && programLink === 1 && /launch readiness/i.test(afterText);
		const serviceHalf = pointer.program === 'off' && pointer.programRun === null;
		recordCriterion(receipt, 'AC-02.9', serviceHalf && statesDefault ? 'passed' : 'failed', `service: program ${pointer.program}, run ${JSON.stringify(pointer.programRun)} after the first publication, nothing launched (${serviceHalf}). Screen: names off program and absent run, says shoppers still receive the default experience, links launch readiness (${statesDefault}); text: "${afterText.slice(0, 420)}"`, [JSON.stringify(stripPointer(pointer))]);
		return evidence;
	});

	// Second version, published through a LOST RESPONSE: the server applies, the browser never hears.
	const second = await compile(2);
	await step(receipt, 'AC-02.1: existing DraftReview comparison for compile 2 while compile 1 is live', async () => {
		const page = pages.operator;
		const live = await pointerOf('operator'); assert.equal(live.tableVersion, first.tableVersion, 'first version is live while the second draft is inspected');
		await open(page, `/stores/${store}/drafts/${second.jobId}`);
		await page.waitForTimeout(1200);
		await page.locator('details.identifiers summary').click();
		const exactFacts = (await page.locator('details.identifiers').innerText()).replace(/\s+/g, ' ');
		await capture(page, 'j02-draft-review-details-open-desktop', 1440, 900);
		const cell = page.getByRole('button', { name: /^Open .*Deciding/ }).first(); const cellOpened = await cell.count() ? (await cell.click(), true) : false;
		await page.waitForTimeout(500);
		const afterCell = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
		await capture(page, 'j02-draft-review-cell-open-desktop', 1440, 900); await capture(page, 'j02-draft-review-cell-open-phone-text200', 390, 844, 2);
		const text = (await page.locator('#store-main').innerText()).replace(/\s+/g, ' ');
		const facets = { exactFacts: exactFacts.slice(0, 300), draftVersionInDetails: exactFacts.includes(second.tableVersion), liveVersionNamedAnywhere: text.includes(first.tableVersion) || exactFacts.includes(first.tableVersion), differingCells: (text.match(/(\d+) of (\d+) cells differ/) ?? []).slice(1), changeListShown: /Live and draft choices/.test(text), cellOpened, afterCell: afterCell.slice(0, 200), liveVersion: text.includes(first.tableVersion), draftVersion: text.includes(second.tableVersion), liveAndDraftChoices: /\bLive\b/.test(text) && /\bDraft\b/i.test(text), changed: /changed|change/i.test(text), cause: /because|cause|reason/i.test(text), copyEligibility: /eligib|approved|copy/i.test(text), missingEvidence: /missing|not available|unavailable|evidence/i.test(text) };
		await capture(page, 'j02-draft-review-live-vs-draft-desktop', 1440, 900); await capture(page, 'j02-draft-review-live-vs-draft-phone', 390, 844); await capture(page, 'j02-draft-review-live-vs-draft-phone-text200', 390, 844, 2);
		(receipt.draftReviewComparison ??= {}).text = text.slice(0, 3000); receipt.draftReviewComparison.facets = facets;
		return { facets, textHead: text.slice(0, 500) };
	});
	const render2 = await render(second, 'second');
	await step(receipt, 'second version: lost publish response, then exact same-request reconciliation', async () => {
		const page = pages.operator;
		await open(page, `/stores/${store}/renders/${render2.renderJobId}`, 'Review this preview');
		const review = await attestAndReview(page, render2.renderJobId);
		const before = await pointerOf('operator');
		let dropped = 0;
		await page.route('**/stores/*/controls', async route => { await route.fetch(); dropped++; await route.abort('connectionreset'); });
		await page.getByRole('button', { name: /^Publish Preview \d+$/ }).click();
		await page.getByRole('button', { name: 'Check publication' }).waitFor({ timeout: 15000 });
		await page.unroute('**/stores/*/controls');
		const unknownText = (await page.locator('[role=status]').last().innerText()).replace(/\s+/g, ' ');
		const afterLoss = await pointerOf('operator');
		assert.equal(afterLoss.tableVersion, second.tableVersion, 'the server really applied the publish whose response was lost');
		assert.notEqual(before.snapshotId, afterLoss.snapshotId);
		await capture(page, 'j02-lost-response-unknown-desktop', 1440, 900); await capture(page, 'j02-lost-response-unknown-phone', 390, 844);
		const countBefore = (await history('operator')).body.entries.length;
		const retried = await post(page, '/controls', () => page.getByRole('button', { name: 'Check publication' }).click());
		assert.equal(retried.status, 200, JSON.stringify(retried.body)); assert.equal(retried.body.ok, true);
		await page.getByRole('button', { name: 'Published' }).waitFor();
		const afterRetry = await pointerOf('operator'); const hist = await history('operator');
		assert.equal(afterRetry.publication.publicationId, afterLoss.publication.publicationId, 'same-request retry reconciled the original publication');
		assert.equal(hist.body.entries.length, countBefore, 'retry did not add a second application');
		recordCriterion(receipt, 'AC-02.6', 'open', 'lost-response reconciliation proven; the pointer-refusal-after-storage-success case was not exercised in this slice', []);
		return { dropped, unknownText: unknownText.slice(0, 240), reviewId: review.reviewId, publicationId: afterRetry.publication.publicationId, entriesBefore: countBefore, entriesAfter: hist.body.entries.length, pointer: stripPointer(afterRetry) };
	});

	// A newer render of the FIRST compile makes preview 1 historical; it must keep its own evidence and review.
	const render3 = await render(first, 'newer-of-first');
	await step(receipt, 'historical preview stays pinned; the newer preview has no inherited review', async () => {
		const page = pages.operator;
		await open(page, `/stores/${store}/renders/${render1.renderJobId}`, 'Review this preview');
		await page.getByText('A newer preview exists.', { exact: false }).waitFor();
		await page.getByText('Preview 1', { exact: false }).first().waitFor();
		await capture(page, 'j02-historical-preview1-desktop', 1440, 900); await capture(page, 'j02-historical-preview1-phone', 390, 844);
		await page.getByRole('link', { name: 'Open the newer preview' }).click();
		await page.waitForURL(new RegExp(`/renders/${render3.renderJobId}`));
		await page.getByRole('heading', { name: 'Review this preview' }).waitFor();
		const newerLabel = (await page.locator('.shell > .identity > strong').first().innerText()).trim();
		assert.match(newerLabel, /^Preview \d+$/);
		assert.equal(new URL(page.url()).pathname, `/stores/${store}/renders/${render3.renderJobId}`);
		assert.equal(await page.getByRole('button', { name: 'Save my review' }).count(), 1, 'the newer preview starts without the earlier review');
		assert.equal(await page.getByRole('button', { name: /^Publish Preview \d+$/ }).isDisabled(), true);
		const [{ n }] = await sql`select count(*)::int n from private.publication_reviews where render_request_id=${render3.renderJobId}`;
		assert.equal(n, 0);
		await capture(page, 'j02-newer-preview3-desktop', 1440, 900); await capture(page, 'j02-newer-preview3-phone-text200', 390, 844, 2);
		return { historicalJob: render1.renderJobId, newerJob: render3.renderJobId, newerLabel, reviewsOnNewer: n, physicalRenders: render3.physicalRenders };
	});

	// Preview & explain now reads the compile-written configuration from R2. No seed of any kind is applied: the real compile output must make it work.
	await step(receipt, 'Preview & explain: read compile-written inputs from R2 with NO seed, read the comparison surface', async () => {
		const { manifestKey, copySetKey } = await tsImport('aisles-core', import.meta.url);
		const draft = JSON.parse(new TextDecoder().decode(await objects.get(`clients/${store}/drafts/${first.tableVersion}.json`)));
		const keys = { manifest: manifestKey(store, draft.builtFrom.manifestVersion), copySet: copySetKey(store, draft.builtFrom.approvedCopySet), config: `clients/${store}/configs/${draft.builtFrom.configVersion}.json` };
		const presence = { r2Manifest: Boolean(await objects.get(keys.manifest)), r2CopySet: Boolean(await objects.get(keys.copySet)), r2Config: Boolean(await objects.get(keys.config)), kvConfig: (await objects.kvGet(keys.config)) !== null };
		const page = pages.operator; const read = async (label, job, view) => {
			const response = await page.goto(appUrl(`/stores/${store}/preview?render=${job}&view=${view}`), { waitUntil: 'domcontentloaded' });
			await page.waitForTimeout(800);
			return { label, status: response?.status(), text: (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 2600), links: await page.locator('a[href*="renders/"], a[href*="preview"], a[href*="drafts/"]').evaluateAll(nodes => nodes.slice(0, 14).map(node => ({ text: node.textContent?.trim().slice(0, 60), href: node.getAttribute('href')?.slice(0, 170) }))), selects: await page.locator('select').evaluateAll(nodes => nodes.map(node => ({ label: node.getAttribute('aria-label') ?? node.id, options: [...node.options].slice(0, 8).map(option => option.textContent?.trim()) }))) };
		};
		const before = await read('no-seed', render1.renderJobId, 'page');
		const unavailableBefore = /Preview unavailable/.test(before.text);
		await capture(page, 'j02-explain-no-seed-desktop', 1440, 900);
		const seeded = false;
		if (unavailableBefore) (receipt.crossBoundaryFindings ??= []).push({ id: 'PREVIEW-CONFIG-R2', owner: 'Codex', evidence: 'with no KV seed, Preview & explain still reads "Preview unavailable" for the exact verified render although R2 holds the compile-written inputs', presence });
		const after = {};
		for (const [label, job, view] of [['page', render1.renderJobId, 'page'], ['side', render1.renderJobId, 'side'], ['walkthrough', render3.renderJobId, 'walkthrough']]) { after[label] = await read(label, job, view); await capture(page, `j02-explain-${label}-desktop`, 1440, 900); await capture(page, `j02-explain-${label}-phone`, 390, 844); }
		receipt.explainSurface = { presence, keys: { manifest: keys.manifest.replace(store, '<store>'), copySet: keys.copySet.replace(store, '<store>'), config: keys.config.replace(store, '<store>') }, unavailableBefore, seeded, before, after };
		assert.equal(unavailableBefore, false, 'Preview & explain must work from compile-written R2 inputs without a seed');
		assert.equal(presence.kvConfig, false, 'no KV configuration was seeded by the harness');
		return { presence, unavailableBefore, seeded, afterStatus: Object.fromEntries(Object.entries(after).map(([k, v]) => [k, v.status])) };
	});

	await step(receipt, 'AC-02.2: page and shopper selection survive opening the exact preview and returning', async () => {
		const page = pages.operator;
		await page.goto(appUrl(`/stores/${store}/preview?render=${render1.renderJobId}&view=page`), { waitUntil: 'domcontentloaded' });
		await page.getByRole('link', { name: 'Start the routine' }).first().click(); await page.waitForURL(/[?&]page=/);
		await page.getByRole('link', { name: 'Deciding shoppers' }).first().click(); await page.waitForURL(/[?&]shopper=/);
		const selected = new URL(page.url()).searchParams;
		await page.getByRole('link', { name: 'Open this exact preview for review' }).click(); await page.waitForURL(/\/renders\//);
		const exactUrl = new URL(page.url()); const exactSelect = await page.locator('#render-page').inputValue();
		await capture(page, 'j02-explain-to-exact-desktop', 1440, 900);
		await page.getByRole('link', { name: /Back to Preview/ }).click(); await page.waitForURL(/\/preview/);
		const returned = new URL(page.url()).searchParams;
		const kept = Object.fromEntries(['render', 'page', 'shopper', 'view'].map(key => [key, selected.get(key) === returned.get(key)]));
		const exactKeptPage = exactSelect.includes('start-the-routine') || exactUrl.searchParams.get('page') === selected.get('page');
		const preserved = Object.values(kept).every(Boolean);
		await capture(page, 'j02-explain-returned-desktop', 1440, 900);
		recordCriterion(receipt, 'AC-02.2', preserved ? 'passed' : 'failed', preserved ? 'selection survived the round trip' : `selection did not survive: before ${JSON.stringify(Object.fromEntries(selected))}; after return ${JSON.stringify(Object.fromEntries(returned))}; exact preview opened on its own first page (${exactSelect.slice(0, 60)}), selection carried: ${exactKeptPage}`, [JSON.stringify(kept)]);
		return { selected: Object.fromEntries(selected), returned: Object.fromEntries(returned), kept, exactSelect: exactSelect.slice(0, 80), exactKeptPage };
	}).catch(() => recordCriterion(receipt, 'AC-02.2', 'open', 'the selection round trip could not be driven; see the failed step', []));
	recordCriterion(receipt, 'AC-02.1', 'open', 'existing DraftReview comparison (/drafts/:compileJobId) captured with the first version live; keyword facets in receipt.draftReviewComparison are a probe only. The verdict is set by reading the captures j02-draft-review-live-vs-draft-*', []);

	// Crafted writes with REAL session cookies: the page is not the only way to send a request.
	await step(receipt, 'crafted wrong-identity, wrong-role and stale writes are refused and the pointer is unchanged', async () => {
		const reviewBody = bodies.filter(b => b.role === 'operator' && b.path.endsWith('/publication-reviews')).map(b => JSON.parse(b.body));
		assert.ok(reviewBody.length >= 2, 'captured both real review requests');
		const [r1, r2] = reviewBody; const before = await pointerOf('operator');
		const results = {};
		const reviews = (await sql`select review_id, render_request_id from private.publication_reviews where client_id=${store}`);
		const review1Id = reviews.find(row => row.render_request_id === render1.renderJobId).review_id;
		// 1. A real review of preview 1 cannot publish preview 2's source.
		results.mixedIdentity = await crafted('operator', `/stores/${store}/controls`, { action: 'publish', requestId: `crafted-${randomUUID()}`, reviewId: review1Id, source: r2.render.source, expectedSnapshotId: before.snapshotId });
		// 2. A merchant cannot publish even with a real review id and the matching source.
		results.merchantRole = await crafted('merchant', `/stores/${store}/controls`, { action: 'publish', requestId: `crafted-${randomUUID()}`, reviewId: review1Id, source: r1.render.source, expectedSnapshotId: before.snapshotId });
		// 3. A source naming a different store than the URL.
		results.foreignStoreIdentity = await crafted('operator', `/stores/${store}/controls`, { action: 'publish', requestId: `crafted-${randomUUID()}`, reviewId: mutation === 'crafted-valid-request' ? (reviews.find(row => row.render_request_id === render2.renderJobId)).review_id : review1Id, source: mutation === 'crafted-valid-request' ? r2.render.source : { ...r1.render.source, clientId: randomUUID() }, expectedSnapshotId: before.snapshotId });
		// 4. A stale snapshot id (state moved since the page loaded).
		results.staleSnapshot = await crafted('operator', `/stores/${store}/controls`, { action: 'publish', requestId: `crafted-${randomUUID()}`, reviewId: review1Id, source: r1.render.source, expectedSnapshotId: randomUUID() });
		// Crafted REVIEW writes: wrong role, tampered evidence identity, and a store other than the one named in the body.
		const reviewsBefore = (await sql`select count(*)::int n from private.publication_reviews where client_id=${store}`)[0].n;
		results.reviewMerchantRole = await crafted('merchant', `/api/stores/${store}/publication-reviews`, { ...r2, requestId: `crafted-${randomUUID()}` });
		results.reviewTamperedEvidence = await crafted('operator', `/api/stores/${store}/publication-reviews`, { ...r2, requestId: `crafted-${randomUUID()}`, render: { ...r2.render, evidenceDigest: 'f'.repeat(64) } });
		results.reviewOtherStoreUrl = await crafted('operator', `/api/stores/${randomUUID()}/publication-reviews`, { ...r2, requestId: `crafted-${randomUUID()}` });
		const reviewsAfter = (await sql`select count(*)::int n from private.publication_reviews where client_id=${store}`)[0].n;
		assert.equal(reviewsAfter, reviewsBefore, 'no crafted review may be saved');
		const after = await pointerOf('operator');
		for (const [name, result] of Object.entries(results)) assert.notEqual(result.body?.ok, true, `${name} must be refused: ${JSON.stringify(result)}`);
		assert.equal(after.snapshotId, before.snapshotId, 'pointer must be unchanged after crafted writes');
		assert.equal(after.publication.publicationId, before.publication.publicationId);
		recordCriterion(receipt, 'AC-02.5', 'passed', 'crafted publish (mixed identity, merchant, foreign store, stale snapshot) and crafted review (merchant, tampered evidence digest, other-store URL) requests were refused with real session cookies; no review row was added and the pointer snapshot is unchanged', Object.entries(results).map(([name, result]) => `${name}: ${result.status} ${result.body?.reason ?? ''}`));
		recordCriterion(receipt, 'AC-02.4', 'open', 'stale snapshot and mixed evidence refused by the service; the UI-level "require a fresh comparison" prompt was not shown or tested in this slice', []);
		return Object.fromEntries(Object.entries(results).map(([name, result]) => [name, { status: result.status, ok: result.body?.ok ?? null, reason: result.body?.reason ?? null }]));
	});

	await step(receipt, 'J03 rollback: history selection, saved render, restore, pointer/history/activity readback', async () => {
		const page = pages.operator;
		await open(page, `/stores/${store}/versions`, 'Publication history');
		await page.locator('section[aria-labelledby="history-title"] ol li').first().waitFor({ timeout: 10000 }); // the intro text varies: the page restores a session-stored selection
		const listed = (await page.locator('section[aria-labelledby="history-title"] ol li').allInnerTexts()).map(text => text.replace(/\s+/g, ' '));
		const hist = await history('operator'); assert.equal(hist.body.entries.length, 2);
		await capture(page, 'j03-history-desktop', 1440, 900); await capture(page, 'j03-history-phone', 390, 844);
		await page.getByRole('button', { name: `Select ${first.tableVersion}` }).click();
		await page.getByText('This applied publication is selected.', { exact: false }).waitFor();
		const link = await page.getByRole('link', { name: 'Read the saved render' }).getAttribute('href');
		assert.equal(link, `/stores/${store}/renders/${render1.renderJobId}`, 'history selection links the exact saved render of that publication');
		const selectedPanel = (await page.locator('.selected').innerText()).replace(/\s+/g, ' ');
		await capture(page, 'j03-selected-desktop', 1440, 900); await capture(page, 'j03-selected-phone', 390, 844); await capture(page, 'j03-selected-phone-text200', 390, 844, 2);
		const opener = page.getByRole('button', { name: `Restore ${first.tableVersion}` });
		const dialog = page.getByRole('dialog', { name: 'Confirm restore' });
		assert.equal(await dialog.isVisible(), false, 'no confirmation is open before the first click');
		const controlWrites = []; const onRequest = request => { if (new URL(request.url()).pathname.endsWith('/controls') && request.method() === 'POST') controlWrites.push(request.url()); };
		page.on('request', onRequest);
		const before = await pointerOf('operator'); const countBefore = (await history('operator')).body.entries.length;
		// Case 1: the first click opens a confirmation and makes NO write; Cancel closes it with NO write and returns focus.
		const readsOnOpen = []; const onResponse = response => { const url = new URL(response.url()); if (url.pathname.endsWith('/context') || url.pathname.endsWith('/publication-history')) readsOnOpen.push(`${url.pathname.split('/').pop()}${url.searchParams.get('selectedPublicationId') ? '?selected' : ''}`); };
		page.on('response', onResponse);
		await opener.click(); await dialog.waitFor();
		await dialog.getByText('Replace live version').waitFor({ timeout: 10000 });
		page.off('response', onResponse);
		const dialogText = (await dialog.innerText()).replace(/\s+/g, ' ');
		const cancelFocused = await dialog.getByRole('button', { name: 'Cancel' }).evaluate(el => el === document.activeElement);
		const submitName = 'Restore selected version';
		const submitEnabled = await dialog.getByRole('button', { name: submitName }).isEnabled();
		const appliedLine = dialogText.match(/The selected publication was applied on (.+?) UTC\./)?.[1];
		const expectedApplied = new Date(hist.body.entries[1].appliedAt).toLocaleString('en-US', { timeZone: 'UTC' });
		assert.equal(appliedLine, expectedApplied, 'the dialog names the selected publication\'s actual applied date');
		assert.equal(await dialog.getByRole('button', { name: submitName, exact: true }).evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(142, 45, 29)', 'Restore submit uses the existing danger color');
		assert.equal(await dialog.getByRole('button', { name: `Restore ${first.tableVersion}` }).count(), 0, 'inside the dialog the submit is not named like the outer opener');
		const namesConsequence = /Acceptance A/.test(dialogText) && dialogText.includes(second.tableVersion) && dialogText.includes(first.tableVersion) && /(running section tests|No running section tests)/.test(dialogText);
		const geometries = { desktop: await captureDialog(page, 'j03-restore-confirm-desktop', 1440, 900), phone: await captureDialog(page, 'j03-restore-confirm-phone', 390, 844), phone200: await captureDialog(page, 'j03-restore-confirm-phone-text200', 390, 844, 2) };
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await dialog.waitFor({ state: 'hidden' });
		const openerFocusedAfterCancel = await opener.evaluate(el => el === document.activeElement);
		const afterCancel = await pointerOf('operator'); const histAfterCancel = await history('operator');
		assert.equal(controlWrites.length, 0, 'opening and cancelling the confirmation made no write');
		assert.equal(afterCancel.snapshotId, before.snapshotId, 'Cancel left the pointer unchanged'); assert.equal(histAfterCancel.body.entries.length, countBefore, 'Cancel added no history');
		// Case 1b: Escape cancels the same way.
		await opener.click(); await dialog.getByText('Replace live version').waitFor({ timeout: 10000 });
		await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
		assert.equal(controlWrites.length, 0, 'Escape made no write');
		const openerFocusedAfterEscape = await opener.evaluate(el => el === document.activeElement);
		const confirmationCriterionOk = namesConsequence && cancelFocused && submitEnabled && openerFocusedAfterCancel && openerFocusedAfterEscape;
		recordCriterion(receipt, 'AC-03.1', 'open', `history lists ${listed.length} applied versions; live/not-live and current/earlier shown: ${/Live version/.test(listed.join(' ')) && /Not live/.test(listed.join(' ')) ? 'yes (Live version / Not live; Current publication / Earlier publication; saved evidence link)' : 'NO'}. Open: exactly-one-live case read here; the unavailable-state wording was not driven`, listed.map(text => text.slice(0, 200)));
		recordCriterion(receipt, 'AC-03.2', confirmationCriterionOk ? 'passed' : 'failed', `native two-click Restore. Dialog read fresh context+history (${readsOnOpen.join(', ')}) before enabling submit; names store, live ${second.tableVersion}, target ${first.tableVersion} and running tests: ${namesConsequence}; Cancel focused on open: ${cancelFocused}; Cancel and Escape made zero /controls writes and left pointer and history unchanged; focus returned to the opener (Cancel ${openerFocusedAfterCancel}, Escape ${openerFocusedAfterEscape}); phone and phone 200% dialogs have no horizontal overflow`, [dialogText.slice(0, 500), JSON.stringify(geometries)]);
		// Case 2: second click, scoped to the dialog, applies exactly once.
		await opener.click(); await dialog.getByText('Replace live version').waitFor({ timeout: 10000 });
		const restored = await post(page, '/controls', () => dialog.getByRole('button', { name: submitName }).click());
		page.off('request', onRequest);
		assert.equal(controlWrites.length, 1, 'exactly one write after the second click');
		assert.equal(restored.status, 200, JSON.stringify(restored.body)); assert.equal(restored.body.ok, true);
		await page.getByText('The service accepted the restore.', { exact: false }).waitFor();
		await capture(page, 'j03-restore-accepted-desktop', 1440, 900);
		// After an accepted restore the history re-reads and the dialog may already be closed; record which.
		const dialogOpenAfterAccept = await dialog.isVisible();
		if (dialogOpenAfterAccept) { assert.equal(await dialog.getByRole('button', { name: 'Close confirmation' }).count(), 0, 'sent confirmation has no Close confirmation button'); await dialog.getByRole('button', { name: 'Dismiss', exact: true }).click(); await dialog.waitFor({ state: 'hidden' }); }
		const after = await pointerOf('operator'); const histAfter = await history('operator'); const act = await activity('operator');
		assert.equal(after.tableVersion, first.tableVersion, 'target version is live again');
		assert.notEqual(after.snapshotId, before.snapshotId);
		assert.equal(histAfter.body.entries[0].action, 'rollback'); assert.equal(histAfter.body.entries.length, 3);
		assert.equal(after.programRun, null); assert.deepEqual(after.zoneTests ?? [], [], 'no test is revived');
		const stored = await objects.get(`clients/${store}/tables/${first.tableVersion}.json`); assert.equal(sha(stored), render1.rawSourceSha256);
		await page.getByRole('button', { name: 'Read current history' }).click();
		await page.getByText('Restored', { exact: false }).first().waitFor();
		await capture(page, 'j03-restored-desktop', 1440, 900); await capture(page, 'j03-restored-phone', 390, 844);
		recordCriterion(receipt, 'AC-03.4', 'open', 'target live and no zone test revived (none existed); the "affected running tests are terminal-aborted" half needs a running section test and is blocked on the Codex section-authority checkpoint', [JSON.stringify(stripPointer(after))]);
		return { listed, selectedPanel: selectedPanel.slice(0, 300), dialogText: dialogText.slice(0, 400), cancelFocused, openerFocusedAfterCancel, openerFocusedAfterEscape, dialogOpenAfterAccept, before: stripPointer(before), after: stripPointer(after), historyActions: histAfter.body.entries.map(entry => entry.action), activityStatus: act.status, restoredBytesSha256: sha(stored) };
	});

	await step(receipt, 'J03 second rollback through a LOST response: unknown state, re-read, exact retry, one application', async () => {
		const page = pages.operator;
		await open(page, `/stores/${store}/versions`, 'Publication history');
		await page.locator('section[aria-labelledby="history-title"] ol li').first().waitFor({ timeout: 10000 }); // the intro text varies: the page restores a session-stored selection
		await page.getByRole('button', { name: `Select ${second.tableVersion}` }).first().click();
		await page.getByText('This applied publication is selected.', { exact: false }).waitFor();
		const before = await pointerOf('operator'); const countBefore = (await history('operator')).body.entries.length;
		const dialog = page.getByRole('dialog', { name: 'Confirm restore' });
		const openerName = `Restore ${second.tableVersion}`, submitName = 'Restore selected version';
		const sent = []; const recordSent = request => { if (new URL(request.url()).pathname.endsWith('/controls') && request.method() === 'POST') sent.push(request.postData()); }; page.on('request', recordSent);
		await page.route('**/stores/*/controls', async route => { await route.fetch(); await route.abort('connectionreset'); });
		await page.getByRole('button', { name: openerName }).first().click();
		await dialog.getByText('Replace live version').waitFor({ timeout: 10000 });
		await dialog.getByRole('button', { name: submitName, exact: true }).click();
		await dialog.getByRole('button', { name: 'Check current state' }).waitFor({ timeout: 15000 });
		await page.unroute('**/stores/*/controls');
		const afterLoss = await pointerOf('operator');
		assert.equal(afterLoss.tableVersion, second.tableVersion, 'the server really applied the rollback whose response was lost');
		assert.notEqual(afterLoss.snapshotId, before.snapshotId);
		const unknownText = (await dialog.innerText()).replace(/\s+/g, ' ');
		assert.equal(await dialog.getByRole('button', { name: 'Retry exact saved request' }).count(), 0, 'retry is not offered until current state AND history are re-read');
		await captureDialog(page, 'j03-lost-response-unknown-desktop', 1440, 900); await captureDialog(page, 'j03-lost-response-unknown-phone', 390, 844); await captureDialog(page, 'j03-lost-response-unknown-phone-text200', 390, 844, 2);
		assert.equal(sent.length, 1, 'one Restore request was sent before the response was lost');
		assert.equal(await dialog.getByRole('button', { name: 'Dismiss', exact: true }).count(), 1, 'an unknown Restore offers Dismiss');
		assert.equal(await dialog.getByRole('button', { name: /Close confirmation|^Cancel$/ }).count(), 0, 'no Close confirmation or Cancel once sent');
		// Reload: the original auto-restored selection brings the saved request back. No Select click: that would pick a different publication.
		await page.reload({ waitUntil: 'domcontentloaded' });
		const viewRestore = page.getByRole('button', { name: 'View restore request' });
		await viewRestore.waitFor({ timeout: 15000 });
		await viewRestore.click(); await dialog.waitFor();
		await dialog.getByRole('button', { name: 'Check current state' }).waitFor({ timeout: 10000 });
		const afterReloadText = (await dialog.innerText()).replace(/\s+/g, ' ');
		assert.match(afterReloadText, /may already have applied/);
		assert.equal(await dialog.getByRole('button', { name: 'Retry exact saved request' }).count(), 0, 'retry is not offered after reload until the state is re-read');
		await captureDialog(page, 'j03-lost-response-unknown-after-reload-phone-text200', 390, 844, 2);
		await dialog.getByRole('button', { name: 'Check current state' }).click();
		await dialog.getByRole('button', { name: 'Retry exact saved request' }).waitFor({ timeout: 10000 });
		const retried = await post(page, '/controls', () => dialog.getByRole('button', { name: 'Retry exact saved request' }).click());
		page.off('request', recordSent);
		assert.equal(sent.length, 2, 'exactly one retry after the original request'); assert.equal(sent[1], sent[0], 'the retry after reload carries the exact original request ID and body');
		assert.equal(retried.status, 200, JSON.stringify(retried.body)); assert.equal(retried.body.ok, true);
		const afterRetry = await pointerOf('operator'); const hist = await history('operator');
		assert.equal(afterRetry.publication.publicationId, afterLoss.publication.publicationId, 'exact retry reconciled the original rollback');
		assert.equal(hist.body.entries.length, countBefore + 1, 'exactly one additional application');
		const showsLastKnownLive = unknownText.includes(before.tableVersion) || /last known|live version/i.test(unknownText);
		recordCriterion(receipt, 'AC-03.5', showsLastKnownLive ? 'passed' : 'failed', `lost rollback response labelled unknown (${/may already have applied|unknown/i.test(unknownText)}); recovery text shows the last known live version: ${showsLastKnownLive}; no retry offered until Check current state re-read context and history; exact retry applied once. Not driven: retry refused by changed state, history-unreadable block, reload of an unknown Restore was driven: View restore request returned the saved request, retry carried the identical body, history grew once`, [unknownText.slice(0, 400)]);
		return { unknownText: unknownText.slice(0, 300), afterReloadText: afterReloadText.slice(0, 300), publicationId: afterRetry.publication.publicationId, entries: hist.body.entries.length, pointer: stripPointer(afterRetry) };
	});

	await step(receipt, 'AC-03.3: rollback to a publication this store never applied is refused', async () => {
		const before = await pointerOf('operator');
		const result = await crafted('operator', `/stores/${store}/controls`, { action: 'rollback', requestId: `crafted-${randomUUID()}`, publicationId: randomUUID(), expectedSnapshotId: before.snapshotId });
		assert.notEqual(result.body?.ok, true, JSON.stringify(result));
		const after = await pointerOf('operator'); assert.equal(after.snapshotId, before.snapshotId);
		recordCriterion(receipt, 'AC-03.3', 'passed', 'crafted rollback to a never-applied publication id refused; pointer snapshot unchanged (foreign-store target not exercised: no second published store)', [`${result.status} ${result.body?.reason ?? ''}`]);
		return { status: result.status, reason: result.body?.reason ?? null };
	});

	// Two real, authorized actors race on the same expected snapshot.
	await step(receipt, 'two authorized actors publish the same preview at once: exactly one applies, the other is refused', async () => {
		const reviewIds = {};
		for (const role of ['operator', 'principal']) reviewIds[role] = (await attestAndReview(pages[role], render3.renderJobId)).reviewId;
		const source = bodies.map(b => b.body && JSON.parse(b.body)).find(b => b?.render?.renderRequestId === render3.renderJobId).render.source;
		const before = await pointerOf('operator'); const countBefore = (await history('operator')).body.entries.length;
		const [a, b] = await Promise.all(['operator', 'principal'].map(role => crafted(role, `/stores/${store}/controls`, { action: 'publish', requestId: `race-${role}-${randomUUID()}`, reviewId: reviewIds[role], source, expectedSnapshotId: before.snapshotId })));
		const applied = [a, b].filter(result => result.body?.ok === true); const refused = [a, b].filter(result => result.body?.ok !== true);
		const after = await pointerOf('operator'); const hist = await history('operator');
		assert.equal(applied.length, 1, `exactly one concurrent publish applies: ${JSON.stringify([a, b])}`);
		assert.equal(refused.length, 1);
		assert.equal(hist.body.entries.length, countBefore + 1, 'one new application, no silent overwrite');
		assert.equal(after.publication.rawSourceSha256, render3.rawSourceSha256);
		recordCriterion(receipt, 'AC-02.7', 'passed', `operator and principal raced one expected snapshot: one applied, the other refused (${refused[0].body?.reason ?? refused[0].status}); history gained one entry`, [JSON.stringify({ operator: { status: a.status, ok: a.body?.ok, reason: a.body?.reason }, principal: { status: b.status, ok: b.body?.ok, reason: b.body?.reason } })]);
		return { operator: { status: a.status, ok: a.body?.ok ?? null, reason: a.body?.reason ?? null }, principal: { status: b.status, ok: b.body?.ok ?? null, reason: b.body?.reason ?? null }, entriesBefore: countBefore, entriesAfter: hist.body.entries.length };
	});

	// AC-06.2 on the REAL published store: no launched program, so the missing prerequisites must be named and no start success path may appear.
	await step(receipt, 'AC-06.2: Sections on the real published store with no running program names the missing start prerequisites', async () => {
		const page = pages.operator;
		await open(page, `/stores/${store}/sections`);
		await page.getByRole('heading', { name: 'Section tests' }).waitFor({ timeout: 8000 });
		await page.getByRole('button', { name: 'Read published definitions' }).click();
		await page.waitForTimeout(1500);
		const panel = (await page.locator('section.section-tests').innerText()).replace(/\s+/g, ' ');
		const startButton = page.getByRole('button', { name: 'Start section test' });
		const startDisabled = (await startButton.count()) ? await startButton.first().isDisabled() : null;
		const optionsResponse = await page.request.get(appUrl(`/api/stores/${store}/section-tests/options`));
		const options = await optionsResponse.json().catch(() => null);
		await capture(page, 'j06-sections-no-program-desktop', 1440, 900); await capture(page, 'j06-sections-no-program-phone', 390, 844); await capture(page, 'j06-sections-no-program-phone-text200', 390, 844, 2);
		const pointer = await pointerOf('operator');
		const namesPrereq = /running measured program|published (test )?definition|sample/i.test(panel);
		const noSuccessPath = startDisabled !== false && !/Request accepted|started|Running/i.test(panel.replace(/A running measured program[^.]*\./i, ''));
		recordCriterion(receipt, 'AC-06.2', namesPrereq && noSuccessPath ? 'passed' : 'failed', `real published store, program ${pointer.program}, run ${JSON.stringify(pointer.programRun)}: panel names missing prerequisites (${namesPrereq}) and Start is ${startDisabled === null ? 'absent' : startDisabled ? 'disabled' : 'ENABLED'}; no start success text. Only the no-running-program/no-sample case was driven: missing rendered hashes, non-unique run and page-type availability cases were not (they need an admitted program run)`, [panel.slice(0, 500), JSON.stringify({ status: optionsResponse.status(), ok: options?.ok, tests: options?.tests?.length ?? null, programRunId: options?.programRunId ?? null, reason: options?.reason ?? null })]);
		return { panel: panel.slice(0, 500), startDisabled, optionsStatus: optionsResponse.status(), optionsOk: options?.ok ?? null, tests: options?.tests?.length ?? null, programRunId: options?.programRunId ?? null, reason: options?.reason ?? null };
	}).catch(() => {});

	await step(receipt, 'revoked authority 1: a deleted Auth session cannot publish a saved review', async () => {
		const page = pages.principal;
		await open(page, `/stores/${store}/renders/${render1.renderJobId}`, 'Review this preview');
		await page.getByRole('checkbox').check();
		const saved = await post(page, '/publication-reviews', () => page.getByRole('button', { name: 'Save my review' }).click());
		assert.equal(saved.body.ok, true);
		const before = await pointerOf('operator');
		const session = await sessionOf('principal');
		await sql`delete from auth.sessions where id=${session}`;
		const wait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/controls') && response.request().method() === 'POST', { timeout: 15000 }).catch(() => null);
		await page.getByRole('button', { name: /^Publish Preview \d+$/ }).click();
		const response = await wait; const body = await response?.json().catch(() => null);
		const after = await pointerOf('operator');
		assert.notEqual(body?.ok, true, `revoked session must not publish: ${JSON.stringify(body)}`);
		assert.equal(after.snapshotId, before.snapshotId, 'pointer unchanged after revoked-session publish');
		const message = (await page.locator('[role=status]').last().innerText().catch(() => '')).replace(/\s+/g, ' ');
		await capture(page, 'j02-revoked-session-publish-desktop', 1440, 900); await capture(page, 'j02-revoked-session-publish-phone', 390, 844);
		return { status: response?.status() ?? null, reason: body?.reason ?? null, uiMessage: message.slice(0, 240) };
	});

	await step(receipt, 'revoked authority 2: a removed membership cannot publish a saved review', async () => {
		const page = pages.operator;
		await open(page, `/stores/${store}/renders/${render2.renderJobId}`, 'Review this preview');
		await page.getByRole('checkbox').check();
		const saved = await post(page, '/publication-reviews', () => page.getByRole('button', { name: 'Save my review' }).click());
		assert.equal(saved.body.ok, true);
		await sql`delete from public.memberships where client_id=${store} and user_id=${users.operator}`;
		const wait = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/controls') && response.request().method() === 'POST', { timeout: 15000 }).catch(() => null);
		await page.getByRole('button', { name: /^Publish Preview \d+$/ }).click();
		const response = await wait; const body = await response?.json().catch(() => null);
		assert.notEqual(body?.ok, true, `removed member must not publish: ${JSON.stringify(body)}`);
		// Read the unchanged pointer through the DB-independent Core state, as the only remaining live actor in this store is the merchant.
		const merchantContext = await readContext('merchant'); const live = merchantContext.controls.pointer;
		assert.equal(live.publication.rawSourceSha256, render3.rawSourceSha256, 'live publication is still the one the race applied');
		const message = (await page.locator('[role=status]').last().innerText().catch(() => '')).replace(/\s+/g, ' ');
		await capture(page, 'j02-removed-member-publish-desktop', 1440, 900);
		recordCriterion(receipt, 'AC-02.5', 'passed', 'a session deleted and a membership removed between a saved review and the publish click each produced a refused write with the live publication unchanged', []);
		return { status: response?.status() ?? null, reason: body?.reason ?? null, uiMessage: message.slice(0, 240) };
	});

	recordCriterion(receipt, 'AC-02.8', 'blocked', 'needs an admitted running section test on THIS store pointer. The parent section proof (section-lifecycle-journey.mjs) uses a separate Core runtime with a synthetic program and publication seed; this browser harness has no launched program run and no test-only adapter that starts a real section test on the Console store pointer. Not stubbed, no row fabricated.', []);
	recordCriterion(receipt, 'AC-03.4', 'blocked', 'the aborted-tests half needs the same admitted running section test as AC-02.8; only the target-live and no-revival halves were observed (no test existed)', []);
	return { first, second, render1, render2, render3, review1 };
}
