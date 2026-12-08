import {afterEach,it,expect,vi} from 'vitest';
import {page} from 'vitest/browser';
import {cleanup,render} from 'vitest-browser-svelte';
import SectionTests from './SectionTests.svelte';
import {sectionOptions,sectionSample,sectionRun} from './section-test-fixture';
afterEach(()=>{cleanup();sessionStorage.clear();vi.restoreAllMocks();});
it('joins published selection to saved sample and start without editable evidence IDs',async()=>{const posts:Record<string,unknown>[]=[];vi.spyOn(window,'fetch').mockImplementation(async(input,init)=>{const url=String(input);if(url.endsWith('/options'))return Response.json(sectionOptions);if(url.includes('/zone-tests?'))return Response.json({ok:true,clientId:'store',run:{...sectionRun,runId:posts[1]?.runId,status:'running'},result:{state:'unavailable',reason:'result_service_unavailable'}});const body=JSON.parse(String(init?.body));posts.push(body);return Response.json(url.endsWith('/sample')?{ok:true,check:sectionSample,digest:'e'.repeat(64),replayed:false}:{ok:true,runId:body.runId,snapshotId:'next'});});render(SectionTests,{props:{clientId:'store',role:'operator'}});await page.getByRole('button',{name:'Calculate section sample'}).click();await page.getByRole('button',{name:'Start section test'}).click();expect(posts[0]).toMatchObject({runId:'program-1',testId:'hero-test'});expect(posts[1]).toMatchObject({sampleCheckId:'sample-1',expectedSampleDigest:'e'.repeat(64),expectedSnapshotId:'snapshot-1'});expect(posts[1]).not.toHaveProperty('alpha');await expect.element(page.getByRole('heading',{name:'Selected test: hero-test'})).toBeVisible();});
it('reloads an insufficient saved comparison without implying lift or pricing',async()=>{let saved=false;vi.spyOn(window,'fetch').mockImplementation(async(input)=>{const url=String(input);if(url.endsWith('/options'))return Response.json({...sectionOptions,savedRuns:[{runId:sectionRun.runId,testId:sectionRun.testId,status:'read',startedAt:sectionRun.startedAt,horizon:sectionRun.horizon}]});if(url.endsWith('/result')){saved=true;return Response.json({ok:true});}return Response.json({ok:true,clientId:'store',run:sectionRun,result:saved?{state:'stored',value:{schemaVersion:1,clientId:'store',run:sectionRun,sourceDigest:'a'.repeat(64),computedAt:'2026-01-13T00:00:00Z',state:'insufficient',report:null,admissionDigest:'b'.repeat(64),resultDigest:'c'.repeat(64)}}:{state:'unavailable',reason:'result_service_unavailable'}});});render(SectionTests,{props:{clientId:'store',role:'principal'}});await page.getByRole('button',{name:'hero-test — Observation finished'}).click();await page.getByRole('button',{name:'Prepare section result'}).click();await expect.element(page.getByText(/No usable order-rate estimate/)).toBeVisible();await expect.element(page.getByText(/does not contribute to program pricing/)).toBeVisible();});
it('does not call protected readers for merchants',async()=>{const fetch=vi.spyOn(window,'fetch');render(SectionTests,{props:{clientId:'store',role:'merchant'}});await expect.element(page.getByText(/An operator or principal starts/)).toBeVisible();expect(fetch).not.toHaveBeenCalled();});

it('waits for the conversion and refund windows before offering a section result', async () => {
 const maturity = Date.parse(sectionRun.horizon) + (sectionRun.admission!.conversionWindowDays + sectionRun.admission!.refundWindowDays) * 86400000;
 vi.spyOn(Date, 'now').mockReturnValue(maturity - 1);
 vi.spyOn(window, 'fetch').mockImplementation(async input => String(input).endsWith('/options')
  ? Response.json({...sectionOptions, savedRuns: [{runId: sectionRun.runId, testId: sectionRun.testId, status: 'read', startedAt: sectionRun.startedAt, horizon: sectionRun.horizon}]})
  : Response.json({ok: true, clientId: 'store', run: sectionRun, result: {state: 'unavailable', reason: 'result_service_unavailable'}}));
 render(SectionTests, {props: {clientId: 'store', role: 'operator'}});
 await page.getByRole('button', {name: 'hero-test — Observation finished'}).click();
 await expect.element(page.getByText('The saved outcome maturity window has not finished.')).toBeVisible();
 await expect.element(page.getByRole('button', {name: 'Prepare section result'})).not.toBeInTheDocument();
 cleanup();
 vi.mocked(Date.now).mockReturnValue(maturity);
 render(SectionTests, {props: {clientId: 'store', role: 'operator'}});
 await page.getByRole('button', {name: 'hero-test — Observation finished'}).click();
 await expect.element(page.getByRole('button', {name: 'Prepare section result'})).toBeEnabled();
});
