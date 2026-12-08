import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { computeSampleSizeCheck } from 'aisles-core/analysis';
import { sampleCalculationCheckId } from 'aisles-core';
import { handleSampleCalculation } from './sample-calculation';
import { resolveOperatorAuthority } from './operator-authority';

vi.mock('./operator-authority',()=>({resolveOperatorAuthority:vi.fn()}));
const current={clientId:'store',userId:'operator',sessionId:'session',role:'operator' as const};
const command={requestId:'calculation',profileId:'reviewed-profile',expectedProfileDigest:'a'.repeat(64)};
const service={sampleCalculation:vi.fn()},supabase={} as never;
function request(body:unknown=command,origin='https://console.test') {return new Request('https://console.test/api/stores/store/sample-calculations',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});}
beforeEach(async()=>{
 vi.resetAllMocks();vi.mocked(resolveOperatorAuthority).mockResolvedValue({ok:true,authority:current});
 const checkId=await sampleCalculationCheckId('store',command.requestId);
 const check=computeSampleSizeCheck({checkId,clientId:'store',computedAt:'2026-01-01T00:00:00Z',computedBy:'aisles-core/sample-calculation',baselineRate:0.025,dailyEligibleVisitors:1,minimumDetectableLift:0.1,alpha:0.05,power:0.8,maxDays:1});
 service.sampleCalculation.mockResolvedValue({ok:true,check,receiptKey:'clients/store/sample-calculations/calculation.json',checkKey:`clients/store/checks/${checkId}.json`,replayed:false});
});

afterEach(()=>vi.useRealTimers());

describe('protected calculation HTTP boundary',()=>{
 it('uses only verified scope and immutable profile identity, including a valid no-fit result',async()=>{
  const response=await handleSampleCalculation(request(),'store',supabase,service);
  expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toBe('no-store');expect(await response.json()).toMatchObject({ok:true,check:{chosen:null}});
  expect(service.sampleCalculation).toHaveBeenCalledExactlyOnceWith(current,command);
 });
 it('refuses numbers, actor injection, wrong origin and merchants before calling Core',async()=>{
  for(const value of [{...command,baselineRate:0.9},{...command,actor:'forged'},{...command,profileId:'../escape'}])expect((await handleSampleCalculation(request(value),'store',supabase,service)).status).toBe(400);
  expect((await handleSampleCalculation(request(command,'https://elsewhere.test'),'store',supabase,service)).status).toBe(403);
  vi.mocked(resolveOperatorAuthority).mockResolvedValue({ok:true,authority:{...current,role:'merchant'}});
  expect((await handleSampleCalculation(request(),'store',supabase,service)).status).toBe(403);expect(service.sampleCalculation).not.toHaveBeenCalled();
 });
 it('does not accept a success belonging to another calculation and checks authority on retry',async()=>{
  const value=await service.sampleCalculation();service.sampleCalculation.mockResolvedValue({...value,check:{...value.check,checkId:'wrong'}});
  expect((await handleSampleCalculation(request(),'store',supabase,service)).status).toBe(503);
  vi.mocked(resolveOperatorAuthority).mockResolvedValue({ok:false,code:'refused',reason:'removed'});
  expect((await handleSampleCalculation(request(),'store',supabase,service)).status).toBe(403);
 });
 it('does not return a saved calculation after current authority was revoked during the call',async()=>{
  const value=await service.sampleCalculation();service.sampleCalculation.mockImplementationOnce(async()=>{vi.mocked(resolveOperatorAuthority).mockResolvedValue({ok:false,code:'refused',reason:'removed'});return value;});
  expect((await handleSampleCalculation(request(),'store',supabase,service)).status).toBe(403);
 });
 it('bounds a stalled request body without starting a calculation',async()=>{
  vi.useFakeTimers();let cancelled=false;
  const req=new Request(request(),{body:new ReadableStream({cancel(){cancelled=true;}}),duplex:'half'} as RequestInit);
  const pending=handleSampleCalculation(req,'store',supabase,service);await vi.advanceTimersByTimeAsync(5000);
  expect((await pending).status).toBe(503);expect(cancelled).toBe(true);expect(service.sampleCalculation).not.toHaveBeenCalled();
 });
 it('keeps a lost reply unknown instead of claiming the calculation failed to save',async()=>{
  service.sampleCalculation.mockRejectedValue(new Error('lost reply'));
  const response=await handleSampleCalculation(request(),'store',supabase,service);
  expect(response.status).toBe(503);expect(await response.json()).toEqual({ok:false,reason:'result_unknown_retry_same_request'});
 });
});
