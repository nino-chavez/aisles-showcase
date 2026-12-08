import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { handleProgramRun } from './program-run';
const userId='10000000-0000-4000-8000-000000000001', sessionId='20000000-0000-4000-8000-000000000001';
const run={runId:'run',clientId:'store',checkId:'check',holdoutShare:.2,conversionWindowDays:7,refundWindowDays:30,startedAt:'2026-07-15T00:00:00Z',horizon:'2026-10-15T00:00:00Z',plannedReports:2,reportCalendar:{ruleVersion:1,timeZone:'America/Chicago',monthlyCutoffs:['2026-08-01T05:00:00.000Z']},launchedBy:userId,status:'running',endedAt:null};
const request=()=>new Request('https://console.example/api/stores/store/program-runs/run');
function fixture(){
 let live=true;
 const rpc=vi.fn(async()=>({data:live?[{client_id:'store',user_id:userId,session_id:sessionId,role:'merchant'}]:[],error:null}));
 const supabase={auth:{getClaims:async()=>({data:{claims:{sub:userId,session_id:sessionId}},error:null})},rpc} as unknown as SupabaseClient;
 const reader={programRun:vi.fn(async()=>({ok:true,run}))};return {supabase,reader,revoke:()=>{live=false;}};
}
describe('protected saved run schedule',()=>{
 it('allows a currently authorized merchant to read exact saved dates',async()=>{const f=fixture();const response=await handleProgramRun(request(),'store','run',f.supabase,f.reader);expect(response.status).toBe(200);expect((await response.json() as {run:unknown}).run).toEqual(run);});
 it('rejects malformed, foreign and stale authority responses',async()=>{
  const f=fixture(); f.reader.programRun.mockResolvedValueOnce({ok:true,run:{...run,clientId:'other'}});expect((await handleProgramRun(request(),'store','run',f.supabase,f.reader)).status).toBe(503);
  f.reader.programRun.mockResolvedValueOnce({ok:true,run:{...run,plannedReports:9}});expect((await handleProgramRun(request(),'store','run',f.supabase,f.reader)).status).toBe(503);
  f.reader.programRun.mockImplementationOnce(async()=>{f.revoke();return {ok:true,run};});expect((await handleProgramRun(request(),'store','run',f.supabase,f.reader)).status).toBe(403);
 });
 it('never calls Core after authority is removed',async()=>{const f=fixture();f.revoke();expect((await handleProgramRun(request(),'store','run',f.supabase,f.reader)).status).toBe(403);expect(f.reader.programRun).not.toHaveBeenCalled();});
});
