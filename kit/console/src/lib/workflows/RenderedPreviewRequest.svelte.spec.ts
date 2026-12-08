import {afterEach,expect,it,vi} from 'vitest';
import {page} from 'vitest/browser';
import {cleanup,render} from 'vitest-browser-svelte';
import RenderedPreviewRequest from './RenderedPreviewRequest.svelte';
const id='71000000-0000-4000-8000-000000000012',compile='71000000-0000-4000-8000-000000000013';
const job={job_id:id,compile_job_id:compile,client_id:'store',request_id:'request-1',table_version:compile,source_digest:'a'.repeat(64),content_hash:'b'.repeat(64),artifact_key:`clients/store/drafts/${compile}.json`,status:'pending',requested_at:'2026-10-06T20:00:00Z',result:null};
afterEach(()=>{cleanup();sessionStorage.clear();vi.restoreAllMocks();history.replaceState(history.state,'',location.pathname);});
it('saves one request and reads rendering progress before offering the exact preview',async()=>{
 const posts:unknown[]=[];
 vi.spyOn(window,'fetch').mockImplementation(async(input,init)=>{
  if(init?.method==='POST'){const body=JSON.parse(String(init.body));posts.push(body);return Response.json({ok:true,job:{...job,request_id:body.requestId}});}
  return Response.json({ok:true,job:{...job,status:'passed',result:{serviceOutcome:'succeeded',validationStatus:'passed',resultDigest:'c'.repeat(64),resultReference:`clients/store/rendered-validation/${id}/evidence.json`,rendererVersion:'synthetic',capabilityReference:'synthetic',completedAt:'2026-10-06T20:01:00Z',evidenceClass:'service-attested'}}});
 });
 render(RenderedPreviewRequest,{props:{clientId:'store',compileJobId:compile,canRequest:true}});
 await page.getByRole('button',{name:'Request rendered preview'}).click();
 await expect.element(page.getByText('Waiting for the renderer.')).toBeVisible();
 expect(posts).toEqual([expect.objectContaining({compileJobId:compile})]);
 await expect.element(page.getByRole('button',{name:'Request rendered preview'})).toBeDisabled();
 await page.getByRole('button',{name:'Check preview request'}).click();
 await expect.element(page.getByRole('link',{name:'Open rendered preview'})).toHaveAttribute('href',`/stores/store/renders/${id}`);
 expect(posts).toHaveLength(1);
});
it('does not expose a request control to a merchant',async()=>{const fetch=vi.spyOn(window,'fetch');render(RenderedPreviewRequest,{props:{clientId:'store',compileJobId:compile,canRequest:false}});await expect.element(page.getByRole('button',{name:'Request rendered preview'})).not.toBeInTheDocument();expect(fetch).not.toHaveBeenCalled();});
it('keeps an unrelated accepted receipt unknown',async()=>{vi.spyOn(window,'fetch').mockResolvedValue(Response.json({ok:true,job:{...job,compile_job_id:id}}));render(RenderedPreviewRequest,{props:{clientId:'store',compileJobId:compile,canRequest:true}});await page.getByRole('button',{name:'Request rendered preview'}).click();await expect.element(page.getByRole('button',{name:'Check current state'})).toBeVisible();await expect.element(page.getByRole('link',{name:'Open saved preview request'})).not.toBeInTheDocument();});
