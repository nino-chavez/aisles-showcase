import type { SupabaseClient } from '@supabase/supabase-js';
import { parseRenderedValidationJob } from 'aisles-core/rendered-validation-job';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline';
import { resolveOperatorAuthority } from './operator-authority';

const headers = {'Cache-Control':'private, no-store'};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const refuse = (status:number,reason:string) => Response.json({ok:false,reason},{status,headers});
async function body(request:Request,signal:AbortSignal):Promise<unknown> {
 if(!request.body)throw new Error('invalid');
 const reader=request.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 const cancel=()=>{void reader.cancel().catch(()=>{});};signal.addEventListener('abort',cancel,{once:true});
 try {
  while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>2048)throw new Error('large');chunks.push(part.value);}
  if(signal.aborted)throw new Error('timeout');
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 }finally{signal.removeEventListener('abort',cancel);void reader.cancel().catch(()=>{});reader.releaseLock();}
}

/** Current actor/session, immutable compile completion and replay ownership stay in the protected SQL RPC. */
export async function handleRenderJobs(request:Request,clientId:string,supabase:SupabaseClient|undefined):Promise<Response>{
 if(!clientId||/[\\/\u0000-\u001f]/.test(clientId))return refuse(400,'invalid_store');
 if(!supabase)return refuse(401,'sign_in_required');
 const signal=AbortSignal.any([request.signal,AbortSignal.timeout(5000)]);
 try{
  let name:string,args:Record<string,string>,requestId:string|undefined,compileJobId:string|undefined,jobId:string|undefined;
  if(request.method==='POST'){
   if(request.headers.get('origin')!==new URL(request.url).origin)return refuse(403,'invalid_origin');
   if(request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()!=='application/json')return refuse(415,'json_required');
   let raw:unknown;try{raw=await body(request,signal);}catch(e){return signal.aborted?refuse(503,'result_unknown_retry_same_request'):refuse(e instanceof Error&&e.message==='large'?413:400,'invalid_request');}
   if(!raw||typeof raw!=='object'||Array.isArray(raw))return refuse(400,'invalid_request');
   const value=raw as Record<string,unknown>;
   if(Object.keys(value).length!==2||typeof value.requestId!=='string'||value.requestId.trim()!==value.requestId||value.requestId.length<1||value.requestId.length>128||typeof value.compileJobId!=='string'||!uuid.test(value.compileJobId))return refuse(400,'invalid_request');
   requestId=value.requestId;compileJobId=value.compileJobId;name='request_rendered_validation_job';args={p_client_id:clientId,p_request_id:requestId,p_compile_job_id:compileJobId};
  }else if(request.method==='GET'){
   const params=new URL(request.url).searchParams;jobId=params.get('jobId')??undefined;
   if([...params.keys()].length!==1||!jobId||!uuid.test(jobId))return refuse(400,'invalid_request');
   name='read_rendered_validation_job';args={p_client_id:clientId,p_job_id:jobId};
  }else return refuse(405,'method_not_allowed');
  const result=await readWithinDeadline(()=>supabase.rpc(name,args).abortSignal(signal),{signal});
  if(result===READ_DEADLINE_EXPIRED)return refuse(503,'result_unknown_retry_same_request');
  if(result.error){
   // These SQL entrypoints deliberately use 42501 for both missing jobs and
   // revoked authority. Verify the actor before telling the shell to clear access.
   if(result.error.code==='42501'){
    const current=await resolveOperatorAuthority(supabase,clientId,{signal});
    if(current.ok)return refuse(409,'render_request_refused');
    return refuse(current.code==='unauthorized'?401:current.code==='refused'?403:503,'render_authority_unavailable');
   }
   return refuse(result.error.code==='40001'?409:result.error.code==='22023'?400:503,'render_request_refused');
  }
  const raw=Array.isArray(result.data)&&result.data.length===1?result.data[0]:null;
  const job=parseRenderedValidationJob(raw,{clientId,jobId:jobId??raw?.job_id});
  if(!job||requestId&&job.request_id!==requestId||compileJobId&&job.compile_job_id!==compileJobId)return refuse(503,'result_unknown_retry_same_request');
  return Response.json({ok:true,job},{headers});
 }catch{return refuse(503,'result_unknown_retry_same_request');}
}
