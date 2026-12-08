import type { SupabaseClient } from '@supabase/supabase-js';
import { CurrentMeasurementInputResultSchema, LaunchReadinessRequestSchema, LaunchReadinessResultSchema, PublicationHistoryRequestSchema, PublicationHistoryResultSchema } from 'aisles-core';
import { resolveOperatorAuthority } from './operator-authority';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline';

type Kind = 'currentMeasurementInput' | 'protectedLaunchReadiness' | 'publicationHistory';
export type ProtectedReader = Partial<Record<Kind, (context: unknown, request: unknown) => Promise<unknown>>>;
const headers = { 'Cache-Control': 'no-store' };
const refuse = (status: number, reason: string) => Response.json({ ok: false, reason }, { status, headers });
export async function handleProtectedReader(request: Request, clientId: string, kind: Kind, supabase: SupabaseClient | undefined, binding: unknown): Promise<Response> {
 if(request.method!=='GET')return refuse(405,'method_not_allowed');
 if(!clientId||clientId.length>128||/[\\/\u0000-\u001f\u007f]/.test(clientId))return refuse(400,'invalid_store');
 const query=new URL(request.url).searchParams;
 if([...query.keys()].some(key=>query.getAll(key).length!==1))return refuse(400,'invalid_request');
 const raw=Object.fromEntries(query);
 let parsed: unknown = null;
 if(kind==='currentMeasurementInput') { if(Object.keys(raw).length===0)parsed={}; }
 else if(kind==='protectedLaunchReadiness') { const input=LaunchReadinessRequestSchema.safeParse(raw); if(input.success)parsed=input.data; }
 else { const input=PublicationHistoryRequestSchema.safeParse({...raw,limit:Number(raw.limit??16),...(raw.cursor?{cursor:Number(raw.cursor)}:{})}); if(input.success)parsed=input.data; }
 if(parsed===null)return refuse(400,'invalid_request');
 if(!supabase)return refuse(401,'sign_in_required');
 const service=binding as ProtectedReader|undefined;
 if(!service||typeof service[kind]!=='function')return refuse(503,'read_unavailable');
 try{
  const before=await resolveOperatorAuthority(supabase,clientId,{signal:request.signal});
  if(!before.ok)return refuse(before.code==='unauthorized'?401:before.code==='refused'?403:503,'authority_unavailable');
  if(before.authority.role==='merchant'||kind==='protectedLaunchReadiness'&&before.authority.role!=='principal')return refuse(403,kind==='protectedLaunchReadiness'?'principal_role_required':'operator_role_required');
  const rawResult=await readWithinDeadline(()=>service[kind]!(before.authority,parsed),{signal:request.signal});
  if(rawResult===READ_DEADLINE_EXPIRED||new TextEncoder().encode(JSON.stringify(rawResult)??'').length>128000)return refuse(503,'read_unavailable');
  const after=await resolveOperatorAuthority(supabase,clientId,{signal:request.signal});
  if(!after.ok||before.authority.userId!==after.authority.userId||before.authority.sessionId!==after.authority.sessionId||before.authority.role!==after.authority.role)return refuse(403,'current_authority_required');
  if(kind==='currentMeasurementInput'){
   const result=CurrentMeasurementInputResultSchema.safeParse(rawResult);if(!result.success)return refuse(503,'read_unavailable');
   return Response.json(result.data,{status:result.data.ok?200:409,headers});
  }
  if(kind==='protectedLaunchReadiness'){
   const result=LaunchReadinessResultSchema.safeParse(rawResult);if(!result.success)return refuse(503,'read_unavailable');
   if(result.data.ok&&(result.data.sampleCalculationRequestId!==raw.sampleCalculationRequestId||result.data.check.clientId!==clientId||result.data.checkId!==result.data.check.checkId))return refuse(503,'read_unavailable');
   return Response.json(result.data,{status:result.data.ok?200:409,headers});
  }
  const result=PublicationHistoryResultSchema.safeParse(rawResult);if(!result.success)return refuse(503,'read_unavailable');
  if(result.data.ok){const value=result.data;if(value.entries.some(entry=>entry.source.clientId!==clientId)||new Set(value.entries.map(entry=>entry.publicationId)).size!==value.entries.length||value.selected&&(value.selected.source.clientId!==clientId||value.selected.publicationId!==raw.selectedPublicationId)||raw.selectedPublicationId&&!value.selected||value.nextCursor!==null&&(!value.entries.length||raw.cursor&&value.nextCursor>=Number(raw.cursor)))return refuse(503,'read_unavailable');}
  return Response.json(result.data,{status:result.data.ok?200:409,headers});
 }catch{return refuse(503,'read_unavailable');}
}
