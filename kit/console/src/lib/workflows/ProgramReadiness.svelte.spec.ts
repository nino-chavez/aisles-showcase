import {afterEach,it,expect,vi} from 'vitest';
import {page} from 'vitest/browser';
import {cleanup,render} from 'vitest-browser-svelte';
import ProgramReadiness from './ProgramReadiness.svelte';
afterEach(()=>{cleanup();sessionStorage.clear();vi.restoreAllMocks();});
const option={holdoutShare:.2,visitorsNeeded:10000,days:20};
const check={checkId:'saved-check',clientId:'store',computedAt:'2026-10-06T00:00:00Z',computedBy:'aisles-core/sample-calculation',baselineRate:.1,dailyEligibleVisitors:500,minimumDetectableLift:.2,alpha:.05,power:.8,maxDays:30,options:[option],chosen:option};
it('uses the saved profile and receipt to launch without asking the user for IDs',async()=>{
 const posts:{url:string;body:Record<string,unknown>}[]=[];let sampleId='';
 vi.spyOn(window,'fetch').mockImplementation(async(input,init)=>{const url=String(input);if(url.includes('/measurement-input'))return Response.json({ok:true,eligibility:'eligible',profile:{profileId:'profile',digest:'a'.repeat(64)}});if(url.includes('/sample-calculations')){const body=JSON.parse(String(init?.body));sampleId=body.requestId;posts.push({url,body});return Response.json({ok:true,check,receiptKey:`clients/store/sample-calculations/${sampleId}.json`,checkKey:'clients/store/checks/saved-check.json',replayed:false});}if(url.includes('/launch-readiness'))return Response.json({ok:true,eligibility:'eligible',sampleCalculationRequestId:sampleId,checkId:check.checkId,check,profile:{profileId:'profile',digest:'a'.repeat(64)},config:{configVersion:'config',digest:'b'.repeat(64)},pointer:{snapshotId:'snapshot',tableVersion:'table'},calendar:{timeZone:'America/Chicago'},windows:{conversionWindowDays:7,refundWindowDays:30},orderSource:'checkout'});const body=JSON.parse(String(init?.body));posts.push({url,body});return Response.json({ok:true,state:'applied',runId:body.runId,pointerSnapshotId:'new'});});
 render(ProgramReadiness,{props:{clientId:'store',role:'principal'}});await page.getByRole('button',{name:'Calculate readiness'}).click();await page.getByRole('button',{name:'Launch measured run'}).click();expect(posts).toHaveLength(2);expect(posts[0].body.profileId).toBe('profile');expect(posts[1].body.sampleCalculationRequestId).toBe(posts[0].body.requestId);expect(posts[1].body.expectedSnapshotId).toBe('snapshot');expect(posts[1].body).not.toHaveProperty('baselineRate');await expect.element(page.getByText(/service started this measured run/)).toBeVisible();
});
it.each(['end','close:run-a:report-a:review-a'])('withholds an otherwise eligible launch for this principal’s saved terminal request: %s',async(scope)=>{
 const actor='principal-terminal-recovery';
 const key='aisles-action-v1:'+JSON.stringify([actor,'store','/stores/store/controls',scope]);
 sessionStorage.setItem(key,JSON.stringify({version:1,actor,clientId:'store',endpoint:'/stores/store/controls',body:{action:scope==='end'?'endRun':'finalClose',requestId:'saved-terminal',runId:'run-a',expectedSnapshotId:'snapshot-a'}}));
 let sampleId='';const posts:{url:string;body:Record<string,unknown>}[]=[];
 vi.spyOn(window,'fetch').mockImplementation(async(input,init)=>{const url=String(input);if(url.includes('/measurement-input'))return Response.json({ok:true,eligibility:'eligible',profile:{profileId:'profile',digest:'a'.repeat(64)}});if(url.includes('/sample-calculations')){const body=JSON.parse(String(init?.body));sampleId=body.requestId;posts.push({url,body});return Response.json({ok:true,check,receiptKey:`clients/store/sample-calculations/${sampleId}.json`,checkKey:'clients/store/checks/saved-check.json',replayed:false});}if(url.includes('/launch-readiness'))return Response.json({ok:true,eligibility:'eligible',sampleCalculationRequestId:sampleId,checkId:check.checkId,check,profile:{profileId:'profile',digest:'a'.repeat(64)},config:{configVersion:'config',digest:'b'.repeat(64)},pointer:{snapshotId:'snapshot',tableVersion:'table'},calendar:{timeZone:'America/Chicago'},windows:{conversionWindowDays:7,refundWindowDays:30},orderSource:'checkout'});posts.push({url,body:JSON.parse(String(init?.body))});return Response.json({ok:true});});
 render(ProgramReadiness,{props:{clientId:'store',role:'principal'},context:new Map([['aisles-actor-key',()=>actor]])});
 await page.getByRole('button',{name:'Calculate readiness'}).click();
 await expect.element(page.getByText('An unresolved saved End or Close request must be reconciled before Launch.')).toBeVisible();
 await expect.element(page.getByRole('button',{name:'Launch measured run'})).not.toBeInTheDocument();
 expect(posts).toHaveLength(1);
});
it('shows merchant guidance without calling the operator readers',async()=>{const fetch=vi.spyOn(window,'fetch');render(ProgramReadiness,{props:{clientId:'store',role:'merchant'}});await expect.element(page.getByText(/An operator calculates readiness/)).toBeVisible();expect(fetch).not.toHaveBeenCalled();});
