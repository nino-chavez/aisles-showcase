import type {SupabaseClient} from '@supabase/supabase-js';
import {ZoneTestSampleRequestSchema,ZoneTestSampleResultSchema,ZoneTestStartRequestSchema,ZoneTestResultRequestSchema,ZoneTestResultActionSchema,SectionTestOptionsResultSchema} from 'aisles-core';
import {PointerSchema} from 'aisles-core/drafts';
import {resolveOperatorAuthority} from './operator-authority';
import {readWithinDeadline,READ_DEADLINE_EXPIRED} from './read-deadline';
type Action='sample'|'start'|'result'|'options';
const methods={sample:'calculateZoneTestSample',start:'startZoneTest',result:'generateZoneTestResult',options:'sectionTestOptions'} as const;
type Binding=Partial<Record<typeof methods[Action],(context:unknown,request:unknown)=>Promise<unknown>>>;
const headers={'Cache-Control':'no-store'};
const refuse=(status:number,reason:string)=>Response.json({ok:false,reason},{status,headers});
async function body(request:Request,signal:AbortSignal){if(!request.body)throw new Error('invalid_request');const reader=request.body.getReader(),bytes=new Uint8Array(4096);let at=0,chunks=0;let cancellation:Promise<unknown>|undefined;const cancel=()=>{cancellation??=reader.cancel().catch(()=>{});};signal.addEventListener('abort',cancel,{once:true});try{for(;;){if(signal.aborted)throw new Error('deadline');const part=await reader.read();if(signal.aborted)throw new Error('deadline');if(part.done)break;if(!part.value.length||++chunks>256||part.value.length>bytes.length-at)throw new Error('invalid_request');bytes.set(part.value,at);at+=part.value.length;}return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,at)));}finally{signal.removeEventListener('abort',cancel);cancel();await cancellation;reader.releaseLock();}}
export async function handleSectionTestAction(request:Request,clientId:string,action:Action,supabase:SupabaseClient|undefined,binding:unknown):Promise<Response>{
 if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(clientId))return refuse(400,'invalid_store');
 if(request.method!==(action==='options'?'GET':'POST'))return refuse(405,'method_not_allowed');
 if(action!=='options'&&request.headers.get('origin')!==new URL(request.url).origin)return refuse(403,'invalid_origin');
 if(action!=='options'&&request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return refuse(415,'json_required');
 if(!supabase)return refuse(401,'sign_in_required');
 const service=binding as Binding|undefined;const method=methods[action];if(!service||typeof service[method]!=='function')return refuse(503,'section_test_service_unavailable');
 const controller=new AbortController(),signal=AbortSignal.any([controller.signal,request.signal]),timer=setTimeout(()=>controller.abort(),5000);const ends=Date.now()+5000;const deadline=()=>({signal,timeoutMs:Math.max(0,ends-Date.now())});
 const run=async()=>{
  let command:unknown;try{command=action==='options'?{}:await body(request,signal);}catch{return refuse(signal.aborted?503:400,signal.aborted?'result_unknown_retry_same_request':'invalid_request');}
  const parsed=action==='sample'?ZoneTestSampleRequestSchema.safeParse(command):action==='start'?ZoneTestStartRequestSchema.safeParse(command):action==='result'?ZoneTestResultRequestSchema.safeParse(command):new URL(request.url).search?{success:false as const}:{success:true as const,data:{}};
  if(!parsed.success)return refuse(400,'invalid_request');
  const before=await resolveOperatorAuthority(supabase,clientId,deadline());if(!before.ok)return refuse(before.code==='unauthorized'?401:before.code==='refused'?403:503,'authority_unavailable');if(before.authority.role==='merchant')return refuse(403,'operator_role_required');
  if(signal.aborted)return refuse(503,'result_unknown_retry_same_request');
  const raw=await service[method]!(before.authority,parsed.data);
  const after=await resolveOperatorAuthority(supabase,clientId,deadline());if(!after.ok||after.authority.userId!==before.authority.userId||after.authority.sessionId!==before.authority.sessionId||after.authority.role!==before.authority.role)return refuse(403,'current_authority_required');
  if(signal.aborted||new TextEncoder().encode(JSON.stringify(raw)??'').length>128000)return refuse(503,'result_unknown_retry_same_request');
  const input=parsed.data as Record<string,unknown>;
  if(action==='options'){const result=SectionTestOptionsResultSchema.safeParse(raw);if(!result.success||result.data.ok&&result.data.clientId!==clientId)return refuse(503,'read_unavailable');return Response.json(result.data,{status:result.data.ok?200:409,headers});}
  if(action==='sample'){const result=ZoneTestSampleResultSchema.safeParse(raw);if(!result.success||result.data.ok&&(result.data.check.clientId!==clientId||result.data.check.programRunId!==input.runId||result.data.check.testId!==input.testId))return refuse(503,'result_unknown_retry_same_request');return Response.json(result.data,{status:result.data.ok?200:result.data.reason.includes('unavailable')?503:409,headers});}
  if(action==='result'){const result=ZoneTestResultActionSchema.safeParse(raw);if(!result.success||result.data.ok&&(result.data.requestId!==input.requestId||result.data.runId!==input.runId))return refuse(503,'result_unknown_retry_same_request');return Response.json(result.data,{status:result.data.ok?200:result.data.reason.includes('unavailable')?503:409,headers});}
  const value=raw&&typeof raw==='object'?raw as {ok?:unknown;reason?:unknown;state?:{pointer?:unknown}}:null;
  if(value?.ok===false&&typeof value.reason==='string')return refuse(value.reason.includes('unavailable')?503:409,value.reason);
  const pointer=PointerSchema.safeParse(value?.state?.pointer);
  if(value?.ok!==true||!pointer.success||pointer.data.clientId!==clientId||!pointer.data.zoneTests.some(test=>test.runId===input.runId&&test.testId===input.testId))return refuse(503,'result_unknown_retry_same_request');
  return Response.json({ok:true,runId:input.runId,snapshotId:pointer.data.snapshotId},{headers});
 };
 try{const value=await readWithinDeadline(run,deadline());return value===READ_DEADLINE_EXPIRED?refuse(503,'result_unknown_retry_same_request'):value;}catch{return refuse(503,'result_unknown_retry_same_request');}finally{clearTimeout(timer);controller.abort();}
}
