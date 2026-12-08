import { commands, page, userEvent } from 'vitest/browser';
import { afterEach, beforeAll, afterAll, expect, it, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import type { ComponentProps } from 'svelte';
import ExactPreviewReview from './ExactPreviewReview.svelte';

declare module 'vitest/internal/browser' {
 interface BrowserCommands {
  servePublicationPreviewFrames(): Promise<void>;
  clearPublicationPreviewFrames(): Promise<void>;
  capturePublicationScreen(name: string): Promise<void>;
 }
}
beforeAll(() => commands.servePublicationPreviewFrames());
afterAll(() => commands.clearPublicationPreviewFrames());
afterEach(() => { cleanup(); vi.restoreAllMocks(); sessionStorage.clear(); });
const jobId = '10000000-0000-4000-8000-000000000003';
const userId = '10000000-0000-4000-8000-000000000001';
const source = { clientId: 'synthetic-client', compileJobId: '10000000-0000-4000-8000-000000000004', tableVersion: 'saved-draft-6', contentHash: 'a'.repeat(64), sourceDigest: 'b'.repeat(64), rawSourceSha256: 'c'.repeat(64), artifactKey: 'clients/synthetic-client/drafts/saved-draft-6.json' };
const identity = { source, renderRequestId: jobId, evidenceDigest: 'd'.repeat(64) };
const review = { reviewId: '10000000-0000-4000-8000-000000000005', requestId: 'synthetic-review', render: identity, reviewerUserId: userId, reviewerSessionId: 'session-1', reviewedAt: '2026-10-06T14:00:00.000Z', attestation: { scope: 'entire-exact-render-bundle' as const, accepted: true as const } };
const applied = { publicationId: '10000000-0000-4000-8000-000000000007', previousPublicationId: '10000000-0000-4000-8000-000000000006', reviewId: review.reviewId, renderRequestId: jobId, action: 'publish' as const };
const pointer = { clientId: source.clientId, tableVersion: 'previous-draft', generation: 1, program: 'off' as const, programRun: null, zones: {}, zoneTests: [], updatedAt: '2026-10-06T13:00:00Z', updatedBy: userId, snapshotId: 'snapshot-before', publication: { publicationId: '10000000-0000-4000-8000-000000000006', rawSourceSha256: 'e'.repeat(64) } };
function data(): ComponentProps<typeof ExactPreviewReview>['data'] {
 return { clientId: source.clientId, jobId, userId, role: 'operator', review: null, pointer, publication: null, controlAvailable: true, selectedPath: null, reviewUnavailable: false,
  preview: { kind: 'ready', requestSequence: '6', selectedRenderRequestId: '10000000-0000-4000-8000-000000000009', artifact: { render: identity, checkedAt: '2026-10-06T14:00:00Z', limitations: ['Mock — synthetic data. Every identity in this screen test is invented; do not quote it.'], renderedZoneTests: [], coverage: ['home', 'category-listing', 'product-detail', 'search'].flatMap(pageType => ['exploring', 'comparing', 'deciding', 'hesitating', 'restocking', 'unclear'].flatMap(state => (pageType === 'search' ? ['results', 'empty'] as const : ['page'] as const).map(variant => ({ coverageVersion: 1 as const, kind: 'ordinary' as const, pageType, state, variant })))) } } };
}
function mount(next = data()) { return render(ExactPreviewReview, { data: next }); }

it('requires explicit whole-preview review, retries the same request after a lost reply, and publishes separately', async () => {
 await page.viewport(1440, 1000); mount();
 const calls: { url: string; body: Record<string, unknown> }[] = [];
 let loseReply = true;
 vi.spyOn(window, 'fetch').mockImplementation(async (input, options) => {
  calls.push({ url: String(input), body: JSON.parse(String(options?.body)) });
  if (loseReply) { loseReply = false; throw new Error('synthetic lost acknowledgement'); }
  if (String(input).includes('publication-reviews')) return Response.json({ ok: true, review });
  return Response.json({ ok: true, state: { publication: applied, pointer: { ...pointer, tableVersion: source.tableVersion, snapshotId: 'snapshot-after', generation: 2, publication: { publicationId: '10000000-0000-4000-8000-000000000007', rawSourceSha256: source.rawSourceSha256 } } } });
 });
 await expect.element(page.getByRole('button', { name: 'Save my review' })).toBeDisabled();
 await expect.element(page.getByRole('button', { name: 'Publish Preview 6' })).toBeDisabled();
 await expect.element(page.getByText('Save your review of this exact preview before publishing.')).toBeVisible();
 await expect.element(page.getByText(/A newer preview exists/)).toBeVisible();
 expect(document.querySelector('iframe')?.getAttribute('sandbox')).toBe('');
 expect(document.querySelector('iframe')?.getAttribute('src')).toContain(`/renders/${jobId}/pages/previews/pages/`);
 await page.getByRole('checkbox').click();
 await page.getByRole('button', { name: 'Save my review' }).click();
 await expect.element(page.getByText(/We do not yet know whether your review was saved/)).toBeVisible();
 await commands.capturePublicationScreen('unknown-desktop');
 await page.getByRole('button', { name: 'Check saved review' }).click();
 await expect.element(page.getByText('Review saved', { exact: true })).toBeVisible();
 expect(calls[0].body).toEqual(calls[1].body);
 expect(calls).toHaveLength(2);
 await page.getByRole('button', { name: 'Publish Preview 6' }).click();
 await expect.element(page.getByText(/Publication was applied/)).toBeVisible();
 expect(calls[2].body).toMatchObject({ action: 'publish', reviewId: review.reviewId, source, expectedSnapshotId: 'snapshot-before' });
 await expect.element(page.getByRole('button', { name: 'Published' })).toBeDisabled();
 await expect.element(page.getByRole('button', { name: 'Roll back this change' })).toBeEnabled();
 await commands.capturePublicationScreen('published-desktop');
});

it('keeps merchant inspection read-only and source-pinned at phone width', async () => {
 await page.viewport(390, 844); mount({ ...data(), role: 'merchant' });
 const fetch = vi.spyOn(window, 'fetch');
 await expect.element(page.getByText(/You can inspect this preview/)).toBeInTheDocument();
 expect(page.getByRole('checkbox').elements()).toHaveLength(0);
 expect(page.getByRole('button').elements()).toHaveLength(0);
 await expect.poll(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).toBe(0);
 const probe = document.createElement('div'); probe.style.cssText = 'width:1000px;height:1px'; document.body.appendChild(probe);
 expect(document.documentElement.scrollWidth - document.documentElement.clientWidth).toBeGreaterThan(0); probe.remove();
 await expect.poll(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).toBe(0);
 await commands.capturePublicationScreen('merchant-phone');
 expect(fetch).not.toHaveBeenCalled();
});

it('clears local approval when moving to another render and refuses storage failure before sending', async () => {
 await page.viewport(1440, 1000); const first = mount();
 await page.getByRole('checkbox').click(); first.unmount();
 const next = data(); next.jobId = '10000000-0000-4000-8000-000000000008'; mount(next);
 await expect.element(page.getByRole('checkbox')).not.toBeChecked();
 vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable'); });
 const fetch = vi.spyOn(window, 'fetch');
 await page.getByRole('checkbox').click(); await page.getByRole('button', { name: 'Save my review' }).click();
 await expect.element(page.getByText(/No action was sent/)).toBeVisible(); expect(fetch).not.toHaveBeenCalled();
});

it('shows an unavailable render without a substitute or an approval button', async () => {
 mount({ ...data(), preview: { kind: 'invalid' } });
 await expect.element(page.getByRole('heading', { name: 'This exact preview is unavailable' })).toBeVisible();
 expect(document.querySelector('iframe')).toBeNull(); expect(page.getByRole('button').elements()).toHaveLength(0);
});


it('retains the exact publication request when storage is unavailable after admission', async () => {
 await page.viewport(1440, 1000); mount({ ...data(), review });
 const bodies: unknown[] = [];
 vi.spyOn(window, 'fetch').mockImplementation(async (_input, options) => {
  const command = JSON.parse(String(options?.body));
  if (String(_input).endsWith('/recovery')) return Response.json(recoveryFor(command));
  bodies.push(JSON.parse(String(options?.body)));
  return Response.json({ ok: false, reason: 'publication_unavailable' }, { status: 409 });
 });
 await page.getByRole('button', { name: 'Publish Preview 6' }).click();
 await expect.element(page.getByRole('button', { name: 'Check publication' })).toBeEnabled();
 await page.getByRole('button', { name: 'Check publication' }).click();
 await page.getByRole('button', { name: 'Retry exact saved request' }).click();
 expect(bodies).toHaveLength(2); expect(bodies[0]).toEqual(bodies[1]);
});

it('keeps publication approval usable at phone width with the whole rendered coverage', async () => {
 await page.viewport(390, 844); mount();
 await expect.element(page.getByText('Pages included in this review (30)')).toBeInTheDocument();
 await commands.capturePublicationScreen('operator-phone-top');
 await page.getByRole('checkbox').click();
 await expect.element(page.getByRole('button', { name: 'Save my review' })).toBeEnabled();
 await commands.capturePublicationScreen('operator-phone-review');
 await expect.poll(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).toBe(0);
});


it('keeps keyboard approval and 200 percent text inside the phone viewport', async () => {
 await page.viewport(390, 844);
 const next = data(); next.clientId = '12345678-1234-4321-8765-123456789012'; mount(next);
 const before = document.documentElement.style.fontSize;
 try {
  document.documentElement.style.fontSize = '200%';
  await expect.poll(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).toBe(0);
  const checkbox = page.getByRole('checkbox'); checkbox.element().focus();
  await expect.element(checkbox).toHaveFocus();
  await userEvent.keyboard('[Space]');
  await expect.element(checkbox).toBeChecked();
  await userEvent.keyboard('[Tab]');
  await expect.element(page.getByRole('button', { name: 'Save my review' })).toHaveFocus();
 } finally { document.documentElement.style.fontSize = before; }
});


it('recovers a lost publication reply after reload and rolls back to its receipt-backed predecessor', async () => {
 await page.viewport(1440, 1000);
 const first = mount({ ...data(), review });
 const requests: Record<string, unknown>[] = [];
 const publishedPointer = { ...pointer, tableVersion: source.tableVersion, snapshotId: 'snapshot-after', generation: 2, publication: { publicationId: applied.publicationId, rawSourceSha256: source.rawSourceSha256 } };
 let loseReply = true;
 vi.spyOn(window, 'fetch').mockImplementation(async (_input, options) => {
  if (!options?.body) {
   if (String(_input).includes('/context')) return Response.json({store:{clientId:source.clientId,name:'Synthetic store',role:'operator'},storeRead:{source:'fixture'},storefrontObservation:{status:'not_observed'},controls:{status:'available',source:{retrievedAt:'2026-10-06T00:00:00Z'},pointer:publishedPointer,program:{state:'clear'},zones:{}}});
   const target={publicationId:pointer.publication.publicationId,action:'publish',targetPublicationId:null,appliedAt:'2026-10-06T00:00:00Z',source:{...source,tableVersion:pointer.tableVersion,rawSourceSha256:pointer.publication.rawSourceSha256,artifactKey:`clients/${source.clientId}/drafts/${pointer.tableVersion}.json`},review:{reviewId:review.reviewId,renderRequestId:jobId,evidenceDigest:identity.evidenceDigest}};
   return Response.json({ok:true,eligibility:'eligible',entries:[target],nextCursor:null,selected:target});
  }
  const body = JSON.parse(String(options?.body));
  if (String(_input).endsWith('/recovery')) return Response.json(recoveryFor(body, 'applied'));
  requests.push(body);
  if (loseReply) { loseReply = false; throw new Error('reply lost after apply'); }
  if (body.action === 'publish') return Response.json({ ok: true, state: { pointer: publishedPointer, publication: applied } });
  return Response.json({ ok: true, state: { program:{state:'clear'},zones:{},pointer: { ...pointer, snapshotId: 'snapshot-rollback', generation: 3, publication: { ...pointer.publication, publicationId: '10000000-0000-4000-8000-000000000010' } }, publication: { ...applied, publicationId: '10000000-0000-4000-8000-000000000010', previousPublicationId: applied.publicationId, action: 'rollback' } } });
 });
 await page.getByRole('button', { name: 'Publish Preview 6' }).click();
 await expect.element(page.getByText(/We do not yet know whether publication was applied/)).toBeVisible();
 first.unmount();
 mount({ ...data(), review, pointer: publishedPointer, publication: applied });
 await expect.element(page.getByRole('button', { name: 'Check publication' })).toBeEnabled();
 await page.getByRole('button', { name: 'Check publication' }).click();
 await page.getByRole('button', { name: 'Recover applied receipt' }).click();
 expect(requests[1]).toEqual(requests[0]);
 expect(requests[1].expectedSnapshotId).toBe('snapshot-before');
 await page.getByRole('button', { name: 'Roll back this change' }).click();
 await page.getByRole('dialog').getByRole('button', {name:'Restore selected version'}).click();
 expect(requests[2]).toMatchObject({ action: 'rollback', publicationId: pointer.publication.publicationId, expectedSnapshotId: 'snapshot-after' });
 await expect.element(page.getByText(/Rollback was applied/)).toBeVisible();
});


it.each([401, 403])('clears exact preview content when publication loses access (%i)', async status => {
 mount({...data(), review});
 vi.spyOn(window, 'fetch').mockResolvedValue(Response.json({ok: false, reason: 'current_authority_required'}, {status}));
 await page.getByRole('button', {name: 'Publish Preview 6'}).click();
 await expect.element(page.getByRole('heading', {name: 'Store access needs to be checked.'})).toBeVisible();
 expect(document.querySelector('iframe')).toBeNull();
 await expect.element(page.getByRole('button', {name: 'Check publication'})).not.toBeInTheDocument();
});

it('does not apply a delayed publication reply to a different preview', async () => {
 const mounted = mount({...data(), review});
 let finish!: (response: Response) => void;
 vi.spyOn(window, 'fetch').mockImplementation(() => new Promise(resolve => {finish = resolve;}));
 await page.getByRole('button', {name: 'Publish Preview 6'}).click();
 const next = data(); next.jobId = '10000000-0000-4000-8000-000000000088';
 await mounted.rerender({data: next});
 finish(Response.json({ok: true, state: {publication: applied, pointer: {...pointer, tableVersion: source.tableVersion, snapshotId: 'after', publication: {publicationId: applied.publicationId, rawSourceSha256: source.rawSourceSha256}}}}));
 await expect.element(page.getByText('Save your review of this exact preview before publishing.')).toBeVisible();
 await expect.element(page.getByRole('button', {name: 'Published', exact: true})).not.toBeInTheDocument();
 await expect.element(page.getByRole('button', {name: 'Save my review'})).toBeDisabled();
});


it('requires a fresh comparison after publication conflicts',async()=>{
 vi.spyOn(window,'fetch').mockImplementation(async(input, options)=> String(input).endsWith('/recovery') ? Response.json({...recoveryFor(JSON.parse(String(options?.body)), 'refused_before_storage'),reason:'conflict'}) : Response.json({ok:false,reason:'conflict'},{status:409}));
 mount({...data(),review});
 await page.getByRole('button',{name:'Publish Preview 6'}).click();
 await expect.element(page.getByRole('button',{name:'Publish Preview 6'})).toBeDisabled();
 await expect.element(page.getByRole('link',{name:'Review this draft against the current live version'})).toHaveAttribute('href',`/stores/${source.clientId}/drafts/${source.compileJobId}`);
});
it('names the off program and separate launch after the first publication',async()=>{
 vi.spyOn(window,'fetch').mockResolvedValue(Response.json({ok:true,state:{publication:{...applied,previousPublicationId:null},pointer:{...pointer,tableVersion:source.tableVersion,publication:{publicationId:applied.publicationId,rawSourceSha256:source.rawSourceSha256}}}}));
 mount({...data(),review});
 await page.getByRole('button',{name:'Publish Preview 6'}).click();
 await expect.element(page.getByText(/program is off and no measured run exists/)).toBeVisible();
 await expect.element(page.getByRole('link',{name:'launch readiness'})).toHaveAttribute('href',`/stores/${source.clientId}/program`);
});

function recoveryFor(command: Record<string, unknown>, outcome = 'unknown') {
 return {outcome,...(outcome==='saved_but_not_live'?{retryable:true}:{}),requestId:command.requestId,command,savedTableVersion:outcome==='saved_but_not_live'?source.tableVersion:null,priorLive:{tableVersion:pointer.tableVersion,publicationId:pointer.publication.publicationId}};
}
it('recovers saved-but-not-live after reload without issuing another write, then retries the exact request', async () => {
 await page.viewport(390,844);
 const first=mount({...data(),review});
 const writes: Record<string,unknown>[]=[];
 let recoveredCommand: Record<string,unknown>|undefined;
 vi.spyOn(window,'fetch').mockImplementation(async(input,options)=>{
  const body=JSON.parse(String(options?.body));
  if(String(input).endsWith('/recovery')) { recoveredCommand=body; return Response.json(recoveryFor(body,'saved_but_not_live')); }
  writes.push(body); throw new Error('lost storage response');
 });
 await page.getByRole('button',{name:'Publish Preview 6'}).click();
 await expect.element(page.getByRole('button',{name:'Check publication'})).toBeEnabled();
 first.unmount(); mount({...data(),review});
 await page.getByRole('button',{name:'Check publication'}).click();
 await expect.element(page.getByText('Saved, but not live',{exact:true})).toBeVisible();
 expect(writes).toHaveLength(1); expect(recoveredCommand).toEqual(writes[0]);
 await expect.element(page.getByText(source.tableVersion,{exact:true})).toBeVisible();
 expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(document.documentElement.clientWidth);
 await commands.capturePublicationScreen('saved-not-live-phone');
 page.getByText('Saved, but not live',{exact:true}).element().scrollIntoView();
 await commands.capturePublicationScreen('saved-not-live-phone-detail');
 await page.viewport(1440,1000);
 await commands.capturePublicationScreen('saved-not-live-desktop');
 await page.getByRole('button',{name:'Retry exact saved request'}).click();
 expect(writes).toHaveLength(2);expect(writes[1]).toEqual(writes[0]);
});
it('keeps retry unavailable when recovery belongs to a different request', async()=>{
 mount({...data(),review});
 vi.spyOn(window,'fetch').mockImplementation(async(input,options)=>{
  const body=JSON.parse(String(options?.body));
  if(String(input).endsWith('/recovery')) return Response.json({...recoveryFor(body),requestId:'other'});
  throw new Error('lost reply');
 });
 await page.getByRole('button',{name:'Publish Preview 6'}).click();
 await page.getByRole('button',{name:'Check publication'}).click();
 await expect.element(page.getByText(/retry is unavailable/)).toBeVisible();
 expect(page.getByRole('button',{name:'Retry exact saved request'}).elements()).toHaveLength(0);
});

it('explains a running-test refusal without exposing its machine reason or offering a retry',async()=>{
 mount({...data(),review});
 vi.spyOn(window,'fetch').mockImplementation(async(input,options)=>{
  const body=JSON.parse(String(options?.body));
  return String(input).endsWith('/recovery') ? Response.json({...recoveryFor(body,'saved_but_not_live'),retryable:false,terminalReason:'running_test_changed'}) : Response.json({ok:false,reason:'running_test_changed'},{status:409});
 });
 await page.getByRole('button',{name:'Publish Preview 6'}).click();
 await expect.element(page.getByText('Saved, but not live',{exact:true})).toBeVisible();
 await expect.element(page.getByText('This table was saved, but it was not made live because this version changes a running section test. This request is closed. It did not change the live version or the running test. Compare with the current live version before starting a new request.',{exact:true})).toBeVisible();
 await expect.element(page.getByText(source.tableVersion,{exact:true})).toBeVisible();
 expect(page.getByText('running_test_changed',{exact:true}).elements()).toHaveLength(0);
 expect(page.getByRole('button',{name:'Retry exact saved request'}).elements()).toHaveLength(0);
 await expect.element(page.getByRole('link',{name:'Review this draft against the current live version'})).toBeVisible();
});
it('keeps the existing conflict terminal-refusal fallback',async()=>{
 mount({...data(),review});
 vi.spyOn(window,'fetch').mockImplementation(async(input,options)=>{
  const body=JSON.parse(String(options?.body));
  return String(input).endsWith('/recovery') ? Response.json({...recoveryFor(body,'saved_but_not_live'),retryable:false,terminalReason:'conflict'}) : Response.json({ok:false,reason:'conflict'},{status:409});
 });
 await page.getByRole('button',{name:'Publish Preview 6'}).click();
 await expect.element(page.getByText('This table was saved, but publication was refused (conflict). This request is closed. Compare with the current live version before starting a new request.',{exact:true})).toBeVisible();
});
