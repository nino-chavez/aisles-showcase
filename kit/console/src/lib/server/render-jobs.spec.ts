import {afterEach,expect,it,vi} from 'vitest';
import {handleRenderJobs} from './render-jobs';
const id='71000000-0000-4000-8000-000000000012',compile='71000000-0000-4000-8000-000000000013';
const job={job_id:id,compile_job_id:compile,client_id:'store',request_id:'request-1',table_version:compile,source_digest:'a'.repeat(64),content_hash:'b'.repeat(64),artifact_key:`clients/store/drafts/${compile}.json`,status:'pending',requested_at:'2026-10-06T20:00:00Z',result:null};
const url='https://console.test/stores/store/render-jobs';
const post=(body:unknown,headers={})=>new Request(url,{method:'POST',headers:{origin:'https://console.test','content-type':'application/json',...headers},body:JSON.stringify(body)});
function fake(data:unknown=[job],error:unknown=null){const rpc=vi.fn(()=>{const result=Promise.resolve({data,error});return Object.assign(result,{abortSignal:()=>result});});return{rpc,client:{rpc} as never};}
afterEach(()=>vi.useRealTimers());
it('requests the exact completed compile with route-owned store and saved request identity',async()=>{const f=fake();const response=await handleRenderJobs(post({requestId:'request-1',compileJobId:compile}),'store',f.client);expect(response.status).toBe(200);expect(await response.json()).toEqual({ok:true,job});expect(f.rpc).toHaveBeenCalledWith('request_rendered_validation_job',{p_client_id:'store',p_request_id:'request-1',p_compile_job_id:compile});expect(response.headers.get('cache-control')).toBe('private, no-store');});
it('reads a saved request without submitting another',async()=>{const f=fake();expect((await handleRenderJobs(new Request(`${url}?jobId=${id}`),'store',f.client)).status).toBe(200);expect(f.rpc).toHaveBeenCalledOnce();expect(f.rpc).toHaveBeenCalledWith('read_rendered_validation_job',{p_client_id:'store',p_job_id:id});});
it.each([{client_id:'foreign'},{compile_job_id:id},{request_id:'other'},{artifact_key:'clients/foreign/drafts/x.json'},{status:'passed',result:null}])('keeps inconsistent receipts unknown: %j',async change=>{const response=await handleRenderJobs(post({requestId:'request-1',compileJobId:compile}),'store',fake([{...job,...change}]).client);expect(response.status).toBe(503);expect(await response.json()).toEqual({ok:false,reason:'result_unknown_retry_same_request'});});
it('rejects extra authority, wrong origin, large bodies, missing auth and duplicate read IDs',async()=>{
 const f=fake(),body={requestId:'request-1',compileJobId:compile};
 expect((await handleRenderJobs(post({...body,actorId:'forged'}),'store',f.client)).status).toBe(400);
 expect((await handleRenderJobs(post(body,{origin:'https://foreign.test'}),'store',f.client)).status).toBe(403);
 expect((await handleRenderJobs(post({...body,requestId:'x'.repeat(3000)}),'store',f.client)).status).toBe(413);
 expect((await handleRenderJobs(post(body),'store',undefined)).status).toBe(401);
 expect((await handleRenderJobs(new Request(`${url}?jobId=${id}&jobId=${id}`),'store',f.client)).status).toBe(400);expect(f.rpc).not.toHaveBeenCalled();
});
it.each([['40001',409],['22023',400],['XX000',503]])('maps SQL refusal %s without claiming a queued request',async(code,status)=>{const response=await handleRenderJobs(post({requestId:'request-1',compileJobId:compile}),'store',fake(null,{code}).client);expect(response.status).toBe(status);expect(await response.json()).toEqual({ok:false,reason:'render_request_refused'});});
it('bounds a stuck protected read and keeps its outcome unknown',async()=>{vi.useFakeTimers();const result=new Promise(()=>{});const rpc=vi.fn(()=>({abortSignal:()=>result}));const pending=handleRenderJobs(new Request(`${url}?jobId=${id}`),'store',{rpc} as never);await vi.advanceTimersByTimeAsync(5001);expect((await pending).status).toBe(503);});

it.each(['GET','POST'])('keeps a %s missing-job refusal separate from verified access loss',async(method)=>{
 const f=fake(null,{code:'42501'});
 const user='71000000-0000-4000-8000-000000000014',session='71000000-0000-4000-8000-000000000015';
 const client={rpc:(name:string,...args:unknown[])=>name==='operator_control_authority'?Promise.resolve({data:[{client_id:'store',user_id:user,session_id:session,role:'principal'}],error:null}):f.rpc(...args as []),auth:{getClaims:async()=>({data:{claims:{sub:user,session_id:session}}})}};
 const request=method==='GET'?new Request(`${url}?jobId=${id}`):post({requestId:'request-1',compileJobId:compile});
 expect((await handleRenderJobs(request,'store',client as never)).status).toBe(409);
});

it.each([['signed-out',401],['membership-removed',403],['authority-outage',503]])('keeps %s distinct while resolving an ambiguous SQL refusal',async(kind,status)=>{
 const user='71000000-0000-4000-8000-000000000014',session='71000000-0000-4000-8000-000000000015';
 const client={auth:{getClaims:async()=>({data:kind==='signed-out'?null:{claims:{sub:user,session_id:session}}})},rpc:(name:string)=>{
  const result=Promise.resolve(name==='operator_control_authority'?{data:kind==='authority-outage'?null:[],error:kind==='authority-outage'?{code:'XX000'}:null}:{data:null,error:{code:'42501'}});
  return Object.assign(result,{abortSignal:()=>result});
 }};
 expect((await handleRenderJobs(new Request(`${url}?jobId=${id}`),'store',client as never)).status).toBe(status);
});
