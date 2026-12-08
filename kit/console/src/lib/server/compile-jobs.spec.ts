import { describe, expect, it, vi } from 'vitest';
import { handleCompileJobs } from './compile-jobs.js';

const id = '71000000-0000-4000-8000-000000000012';
const profile = '71000000-0000-4000-8000-000000000013';
const input = '71000000-0000-4000-8000-000000000014';
const hash = 'a'.repeat(64);
const job = { job_id:id,table_version:id,client_id:'store',request_id:'request-1',input_id:input,source_import_id:'71000000-0000-4000-8000-000000000015',source_hash:hash,source_digest:hash,profile_id:profile,profile_digest:hash,requested_at:'2026-10-04T12:00:00.000Z',status:'pending',failed_at:null,failure_code:null,reserved_units:0 };
const url='https://console.test/stores/store/compile-jobs';
const fake=(data:unknown=[job],error:{message:string}|null=null)=>{const rpc=vi.fn(async()=>({data,error}));return {rpc,client:{rpc} as never};};
const post=(body:unknown,headers:Record<string,string>={})=>new Request(url,{method:'POST',headers:{origin:'https://console.test','content-type':'application/json',...headers},body:JSON.stringify(body)});
describe('compile job route boundary',()=>{
	it('accepts only the idempotency and source identifiers',async()=>{const f=fake();const response=await handleCompileJobs(post({requestId:'request-1',inputId:input}),'store',f.client);expect(response.status).toBe(200);expect(f.rpc).toHaveBeenCalledWith('request_compile_job',{p_client_id:'store',p_request_id:'request-1',p_input_id:input});});
	it('reads one route-owned job and rejects caller supplied authority/profile fields',async()=>{const f=fake();expect((await handleCompileJobs(new Request(`${url}?jobId=${id}`),'store',f.client)).status).toBe(200);expect(f.rpc).toHaveBeenCalledWith('read_compile_job',{p_client_id:'store',p_job_id:id});for(const body of [{requestId:'x',inputId:input,profileId:profile},{requestId:'x',inputId:input,actorId:'forged'}])expect((await handleCompileJobs(post(body),'store',f.client)).status).toBe(400);});
	it('rejects malformed receipts and treats lost results as unknown',async()=>{expect((await handleCompileJobs(post({requestId:'request-1',inputId:input}),'store',fake([{...job,client_id:'other'}]).client)).status).toBe(503);const rpc=vi.fn(async()=>{throw new Error('lost')});expect(await (await handleCompileJobs(post({requestId:'request-1',inputId:input}),'store',{rpc} as never)).json()).toMatchObject({reason:'result_unknown_retry_same_request'});});
	it('reports accepted only for the exact private Workflow receipt',async()=>{const start=vi.fn(async()=>({ok:true,jobId:id,instanceId:id}));expect(await (await handleCompileJobs(post({requestId:'request-1',inputId:input}),'store',fake().client,{start} as never)).json()).toMatchObject({dispatch:'accepted'});expect(start).toHaveBeenCalledWith({jobId:id});});
	it('keeps a saved job when the private trigger is absent or inconclusive',async()=>{expect(await (await handleCompileJobs(post({requestId:'request-1',inputId:input}),'store',fake().client)).json()).toMatchObject({ok:true,dispatch:'unavailable'});expect(await (await handleCompileJobs(post({requestId:'request-1',inputId:input}),'store',fake().client,{start:async()=>({ok:true,jobId:id,instanceId:profile})} as never)).json()).toMatchObject({ok:true,dispatch:'unknown'});});
	it('reads without starting and retains admission when starting throws',async()=>{
		const start=vi.fn(async()=>{throw new Error('lost private reply');});
		expect((await handleCompileJobs(new Request(`${url}?jobId=${id}`),'store',fake().client,{start})).status).toBe(200);
		expect(start).not.toHaveBeenCalled();
		const response=await handleCompileJobs(post({requestId:'request-1',inputId:input}),'store',fake().client,{start});
		expect(await response.json()).toMatchObject({ok:true,job,dispatch:'unknown'});
	});
});

describe('compile job receipt integrity', () => {
 for (const [label, change] of Object.entries({
  input: { input_id: profile }, request: { request_id: 'other' }, store: { client_id: 'other' },
  job: { job_id: 'bad' }, table: { table_version: 'bad' }, profile: { profile_id: 'bad' },
  source: { source_hash: 'bad' }, digest: { source_digest: 'bad' }, profileDigest: { profile_digest: 'bad' },
  date: { requested_at: '2026-02-30T12:00:00Z' }, time: { requested_at: '2026-10-04T25:00:00Z' },
  units: { reserved_units: -1 }, fractional: { reserved_units: 1.5 }, unsafe: { reserved_units: Number.MAX_SAFE_INTEGER },
  pendingBudget: { reserved_units: 1 }, pendingFailure: { failed_at: '2026-10-04T12:00:00Z' }, pendingCode: { failure_code: 'bad' },
  failureMissing: { status: 'failed' }, failureOld: { status: 'failed', failed_at: '2026-10-03T12:00:00Z', failure_code: 'failed' },
  failureWhitespace: { status: 'failed', failed_at: '2026-10-04T12:00:00Z', failure_code: ' failed ' },
  extra: { secret: 'must-not-leak' }
 })) {
  it(`refuses inconsistent ${label}`, async () => {
   const response = await handleCompileJobs(post({ requestId: 'request-1', inputId: input }), 'store', fake([{ ...job, ...change }]).client);
   expect(response.status).toBe(503);
   expect(await response.json()).toEqual({ ok: false, reason: 'result_unknown_retry_same_request' });
  });
 }
 it('accepts a consistent terminal receipt', async () => {
  const response = await handleCompileJobs(post({requestId:'request-1',inputId:input}), 'store', fake([{...job,status:'failed',failed_at:'2026-10-04T12:01:00.000Z',failure_code:'provider_refused',reserved_units:2}]).client);
  expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
 });
 it('rejects an unexpected GET job identity', async () => {
  expect((await handleCompileJobs(new Request(`${url}?jobId=${profile}`), 'store', fake().client)).status).toBe(503);
 });
});

describe('compile job request limits', () => {
 for (const field of ['profileId', 'actorId', 'provider', 'budget', 'tableVersion', 'sessionId', 'clientId']) {
  it(`refuses caller-owned ${field}`, async () => {
   const f = fake();
   expect((await handleCompileJobs(post({requestId:'request-1',inputId:input,[field]:'forged'}), 'store', f.client)).status).toBe(400);
   expect(f.rpc).not.toHaveBeenCalled();
  });
 }
 it('refuses foreign origins, media type and oversized streamed bodies', async () => {
  const f=fake();
  expect((await handleCompileJobs(post({requestId:'request-1',inputId:input},{origin:'https://other.test'}),'store',f.client)).status).toBe(403);
  expect((await handleCompileJobs(post({requestId:'request-1',inputId:input},{'content-type':'text/plain'}),'store',f.client)).status).toBe(415);
  expect((await handleCompileJobs(post({requestId:'x'.repeat(5000),inputId:input}),'store',f.client)).status).toBe(413);
  expect(f.rpc).not.toHaveBeenCalled();
 });
 it('refuses missing auth, malformed JSON and duplicate query parameters', async () => {
  expect((await handleCompileJobs(post({requestId:'request-1',inputId:input}),'store',undefined)).status).toBe(401);
  const f=fake();
  const malformed=new Request(url,{method:'POST',headers:{origin:'https://console.test','content-type':'application/json'},body:'{'});
  expect((await handleCompileJobs(malformed,'store',f.client)).status).toBe(400);
  expect((await handleCompileJobs(new Request(`${url}?jobId=${id}&jobId=${id}`),'store',f.client)).status).toBe(400);
  expect(f.rpc).not.toHaveBeenCalled();
 });
});
