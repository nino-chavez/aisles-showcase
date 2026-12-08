import type { SupabaseClient } from '@supabase/supabase-js';
import { SampleCalculationRequestSchema, SampleCalculationResultSchema, sampleCalculationCheckId, type OperatorSampleCalculationBinding } from 'aisles-core';
import { resolveOperatorAuthority } from './operator-authority';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline';

const headers = { 'Cache-Control': 'no-store' };
const refusal = (status: number, reason: string) => Response.json({ ok: false, reason }, { status, headers });

async function boundedJson(request: Request): Promise<unknown> {
 if (!request.body) throw new Error('invalid_request');
 const reader=request.body.getReader();const bytes=new Uint8Array(2048);let length=0,chunks=0,expired=false;
 let cancellation:Promise<unknown>|undefined;
 const cancel=()=>{cancellation??=reader.cancel().catch(()=>{});};
 const timer=setTimeout(()=>{expired=true;cancel();},5000);
 try {while(true){const part=await reader.read();if(expired)throw new Error('deadline');if(part.done)break;if(!part.value.length||++chunks>256||part.value.length>bytes.length-length)throw new Error('request_too_large');bytes.set(part.value,length);length+=part.value.length;}}
 finally {clearTimeout(timer);cancel();await cancellation;reader.releaseLock();}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length)));
}

export function isSampleCalculationBinding(value:unknown):value is OperatorSampleCalculationBinding {
 return value!==null && typeof value==='object' && typeof (value as Partial<OperatorSampleCalculationBinding>).sampleCalculation==='function';
}

/** The browser chooses an exact approved source profile; Core supplies all calculation values. */
export async function handleSampleCalculation(request:Request,clientId:string,supabase:SupabaseClient|undefined,service:OperatorSampleCalculationBinding|undefined):Promise<Response> {
 if(!clientId || /[\\/\u0000-\u001f\u007f]/.test(clientId))return refusal(400,'invalid_store');
 if(request.method!=='POST')return refusal(405,'method_not_allowed');
 if(request.headers.get('origin')!==new URL(request.url).origin)return refusal(403,'invalid_origin');
 if(request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()!=='application/json')return refusal(415,'json_required');
 if(!supabase)return refusal(401,'sign_in_required');
 if(!service)return refusal(503,'calculation_service_unavailable');
 let body:unknown;
 try{body=await boundedJson(request);}catch(error){return error instanceof Error && error.message==='deadline' ? refusal(503,'result_unknown_retry_same_request') : refusal(error instanceof Error&&error.message==='request_too_large'?413:400,'invalid_request');}
 const parsed=SampleCalculationRequestSchema.safeParse(body);if(!parsed.success)return refusal(400,'invalid_request');
 try{
  const current=await resolveOperatorAuthority(supabase,clientId,{signal:request.signal});
  if(!current.ok)return refusal(current.code==='unauthorized'?401:current.code==='unavailable'||current.code==='invalid-response'?503:403,current.reason);
  if(current.authority.role==='merchant')return refusal(403,'operator_role_required');
  const raw=await readWithinDeadline(()=>service.sampleCalculation(current.authority,parsed.data),{signal:request.signal});
  if(raw===READ_DEADLINE_EXPIRED)return refusal(503,'result_unknown_retry_same_request');
  const result=SampleCalculationResultSchema.safeParse(raw);
  const after=await resolveOperatorAuthority(supabase,clientId,{signal:request.signal});
  if(!after.ok||after.authority.userId!==current.authority.userId||after.authority.sessionId!==current.authority.sessionId||after.authority.role!==current.authority.role)return refusal(403,'current_authority_required');
  if(!result.success)return refusal(503,'result_unknown_retry_same_request');
  if(!result.data.ok)return refusal(result.data.reason==='storage_unavailable'?503:409,result.data.reason);
  const value=result.data,checkId=await sampleCalculationCheckId(clientId,parsed.data.requestId);
  if(value.check.clientId!==clientId || value.check.checkId!==checkId || value.check.computedBy!=='aisles-core/sample-calculation'
   || value.receiptKey!==`clients/${clientId}/sample-calculations/${parsed.data.requestId}.json` || value.checkKey!==`clients/${clientId}/checks/${checkId}.json`)return refusal(503,'result_unknown_retry_same_request');
  return Response.json(value,{headers});
 }catch{return refusal(503,'result_unknown_retry_same_request');}
}
