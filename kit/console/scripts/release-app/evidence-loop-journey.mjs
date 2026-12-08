import assert from 'node:assert/strict';

/** Uses the existing served simulation and protected browser workflow. No measurement or result rows are seeded here. */
export function evidenceLoopJourney({ sql, store, appUrl, capture, receipt }) {
 let savedNote, savedCommand;
 const endpoint = `/api/stores/${store}/evidence-notes`;
 const context = async page => (await (await page.request.get(appUrl(`/api/stores/${store}/context`))).json()).controls.pointer;
 const submit = async (page, label) => {
  const responsePromise = page.waitForResponse(response => new URL(response.url()).pathname === endpoint && response.request().method() === 'POST');
  await page.getByRole('button', { name: label, exact: true }).click();
  const response = await responsePromise;
  const body = await response.json(); assert.equal(response.status(), 200, JSON.stringify(body)); assert.equal(body.ok, true);
  return { body, command: response.request().postDataJSON() };
 };
 return {
  beforeStart: async ({ page, published, harness }) => {
   const proposal = published.definitions.at(-1).receipt;
   const definition = proposal.definitions[0];
   // Revisit with the same simulated visitors after their initial classification. This adds observed page views, not new units or seeded rows.
   for (const visitor of harness.evidenceVisitors ?? []) await visitor.visit(harness.products[0]);
   const readSources = () => sql`select distinct e.session_id from measurement.exposures e join measurement.session_records s on s.client_id=e.client_id and s.session_id=e.session_id where e.client_id=${store} and e.page_type=${definition.pageType} and e.traffic='simulated' and s.traffic='simulated' and s.expires_at>clock_timestamp() and private.evidence_exposure_exists(${store},s.session_id,s.started_at,s.expires_at,s.traffic,s.table_version,s.landing->>'state',${definition.pageType}) and s.landing->>'state'=${Object.keys(definition.treatmentByState)[0]} order by e.session_id limit 2`;
   const sources = await harness.waitFor(readSources, rows=>rows.length===2, 'retained page evidence from the served simulated sessions');
   assert.equal(sources.length, 2, 'two retained sessions from actual served simulated visitors are available');
   await page.goto(appUrl(`/stores/${store}/sections`), { waitUntil: 'domcontentloaded' });
   await page.getByRole('button', { name: 'Read evidence', exact: true }).waitFor();
   await page.getByRole('button', { name: 'Read evidence', exact: true }).click();
   const select = page.getByLabel('Saved section-test proposal');
   await select.selectOption(`${proposal.proposal_id}:${proposal.revision}`);
   await page.getByLabel('Section comparison').selectOption(`${proposal.proposal_id}:${proposal.revision}:${definition.testId}`);
   await page.getByLabel('Session evidence', { exact: true }).fill(sources.map(row => row.session_id).join('\n'));
   await page.getByLabel('What you observed', { exact: true }).fill('The selected simulated sessions reached this product page. Their saved exposure identities provide a reference case for the section comparison.');
   await page.getByLabel('Why this change might help', { exact: true }).fill('The existing comparison component may make the product routine easier to understand. This is a hypothesis, not an observed cause.');
   await page.getByLabel('Expected outcome', { exact: true }).fill('Compare order rate at the planned cutoff while preserving the current delivery controls. Commercial improvement remains unmeasured.');
   await page.getByLabel('What would count against this explanation', { exact: true }).fill('An inconclusive or negative comparison, or invalid attribution, would not support keeping the proposed treatment.');
   const before = await context(page);
   const saved = await submit(page, 'Save evidence note'); savedNote = saved.body.note; savedCommand = saved.command;
   assert.equal(savedNote.proposalId, proposal.proposal_id); assert.equal(savedNote.proposalRevision, proposal.revision); assert.equal(savedNote.proposalDigest, proposal.digest);
   assert.equal(savedNote.testId, definition.testId); assert.ok(savedNote.sources.every(source => source.traffic === 'simulated'));
   assert.deepEqual(await context(page), before, 'recording evidence cannot change publication, program, or test controls');
   const headers = { origin: appUrl('/').slice(0, -1), 'content-type': 'application/json' };
   const replay = await page.request.post(appUrl(endpoint), { headers, data: saved.command });
   assert.equal(replay.status(), 200); assert.equal((await replay.json()).note.noteId, savedNote.noteId, 'lost-ack retry reuses the saved note');
   const conflict = await page.request.post(appUrl(endpoint), { headers, data: { ...saved.command, observation: 'A different claim under the same request.' } });
   assert.notEqual(conflict.status(), 200, 'a changed retry is refused');
   await page.getByText('Test traffic. This evidence can validate the process; it does not establish improvement for real shoppers.').first().waitFor();
   await capture(page, 'evidence-note-desktop', 1440, 900);
   await capture(page, 'evidence-note-phone', 390, 844);
   await capture(page, 'evidence-note-phone-text200', 390, 844, 2);
   await page.setViewportSize({ width: 1440, height: 900 });
   await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
   receipt.evidenceLoop = { simulated: true, realMerchantLift: 'not measured', noteId: savedNote.noteId, sourceSessions: sources.map(row=>row.session_id), exactProposal: { id: savedNote.proposalId, revision: savedNote.proposalRevision, digest: savedNote.proposalDigest }, duplicateRetryReplayed: true, conflictingRetryRefused: true, controlStateUnchanged: true };
  },
  afterResult: async ({ page, started, result }) => {
   assert.ok(savedNote, 'evidence was saved before starting the section comparison');
   const before = await context(page);
   await page.getByRole('button', { name: 'Read evidence', exact: true }).click();
   await page.getByLabel('Evidence note awaiting a decision').selectOption(savedNote.noteId);
   await page.getByLabel('Completed section run', { exact: true }).fill(started.runId);
   await page.getByRole('button', { name: 'Read saved result', exact: true }).click();
   await page.getByText(`Saved result read for ${started.runId}. The server will verify its link to this evidence note.`).waitFor();
   await page.getByRole('combobox', { name: /^Decision/ }).selectOption('investigate');
   await page.getByLabel('Reason for the decision', { exact: true }).fill('The saved simulated comparison proves that this local process can be completed. It does not establish real shopper benefit; review merchant evidence before a commercial decision.');
   const saved = await submit(page, 'Record decision');
   assert.equal(saved.body.note.noteId, savedNote.noteId); assert.equal(saved.body.note.decision.runId, started.runId);
   assert.equal(saved.body.note.decision.resultDigest, result.resultDigest);
   assert.deepEqual(saved.body.note.decision.trafficCounted, ['shopper', 'simulated']);
   assert.deepEqual(await context(page), before, 'recording a decision cannot activate or restore a treatment');
   // Two real HTTP transactions compete for a separate undecided note. No result or decision is inserted by the harness.
   const headers = { origin: appUrl('/').slice(0,-1), 'content-type':'application/json' };
   const raceNoteResponse = await page.request.post(appUrl(endpoint), { headers, data: { ...savedCommand, requestId: crypto.randomUUID() } });
   assert.equal(raceNoteResponse.status(),200);
   const raceNote = (await raceNoteResponse.json()).note;
   const races = await Promise.all([1,2].map(async index => {
    const response = await page.request.post(appUrl(endpoint), { headers, data: { action:'decide',requestId:crypto.randomUUID(),noteId:raceNote.noteId,runId:started.runId,resultDigest:result.resultDigest,disposition:'investigate',reason:`Concurrent simulated review ${index}; no commercial conclusion.` } });
    return { status:response.status(),body:await response.json() };
   }));
   assert.equal(races.filter(value=>value.status===200).length,1,'exactly one concurrent decision is recorded');
   assert.equal(races.filter(value=>value.status===409).length,1,'the losing decision is a deterministic conflict');
   await page.reload({ waitUntil: 'domcontentloaded' });
   await page.getByRole('heading', { name: 'Evidence and decisions', exact: true }).waitFor();
   await page.getByRole('button', { name: 'Read evidence', exact: true }).waitFor();
   const details = page.locator(`#evidence-notes details[data-note-id="${savedNote.noteId}"]`);
   await details.locator(':scope > summary').click();
   await details.getByText(/Traffic allowed in this result: Shopper, Simulated/).waitFor();
   const reference = details.locator('details.result-reference');
   await reference.locator('summary').click();
   await reference.getByText(`Run ${started.runId}`, {exact:true}).waitFor();
   await reference.getByText(`Result digest ${result.resultDigest}`, {exact:true}).waitFor();
   await reference.locator('summary').click();
   await capture(page, 'evidence-decision-desktop', 1440, 900);
   await capture(page, 'evidence-decision-phone', 390, 844);
   await capture(page, 'evidence-decision-phone-text200', 390, 844, 2);
   await page.setViewportSize({ width: 1440, height: 900 });
   await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
   receipt.evidenceLoop.decision = { runId: started.runId, resultDigest: result.resultDigest, disposition: saved.body.note.decision.disposition, trafficCounted: saved.body.note.decision.trafficCounted, reloadedFromDatabase: true, controlStateUnchanged: true, concurrentDecisions:{recorded:1,conflicted:1} };
  }
 };
}
