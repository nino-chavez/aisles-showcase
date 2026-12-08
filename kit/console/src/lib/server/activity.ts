import { z } from 'zod';
import { resolveOperatorAuthority, type AuthorityResult } from './operator-authority';
import { READ_DEADLINE_EXPIRED, readWithinDeadline } from './read-deadline';

type AuthorityClient = Parameters<typeof resolveOperatorAuthority>[0];
export interface ActivityReader { history(clientId: string, limit: number): Promise<unknown> }
export interface ActivityDependencies {
 resolveAuthority?: typeof resolveOperatorAuthority;
 now?: () => Date;
 timeoutMs?: number;
 readConsoleRefusals?: (clientId: string, limit: number) => Promise<unknown>;
}
const identifier = z.string().min(1).max(128);
const rowSchema = z.object({
 seq: z.number().int().positive(), clientId: identifier, actor: identifier,
 at: z.string().max(64).refine((value: string) => Number.isFinite(Date.parse(value))),
 action: z.string().min(1).max(64), outcome: z.string().min(1).max(160),
 args: z.record(z.string().max(64), z.string().max(1024)).refine((value: Record<string, string>) => Object.keys(value).length <= 24),
 fromSnapshotId: identifier.nullable(), toSnapshotId: identifier.nullable()
}).strict();
const consoleRefusalSchema = z.object({
 event_id: z.string().uuid(), actor_user_id: z.string().uuid(), refused_at: z.string().max(64).refine((value: string) => Number.isFinite(Date.parse(value))),
 action: z.enum(['controls_request', 'finalClose']),
 reason: z.enum(['invalid_request', 'store_authority_refused', 'final_close_evidence_refused'])
}).strict();
// Only material, established control arguments cross the read boundary. Internal
// session IDs and any future free-form/private arguments stay on the service.
const visibleArguments = new Set(['requestId','role','expectedSnapshotId','tableVersion','program','state','zoneId','runId','checkId','reviewId','reportId','reportDigest','offActionId','approvalId']);
const pending = new Map<string, { reader: ActivityReader; limit: number; work: Promise<unknown> }>();
const headers = { 'Cache-Control': 'no-store' };
const sourceName = 'operator.history';
function denied(result: Exclude<AuthorityResult, {ok:true}>): Response {
 const status = result.code === 'unauthorized' ? 401 : result.code === 'unavailable' || result.code === 'invalid-response' ? 503 : 403;
 return Response.json({ok:false,reason:status===503?'authority_unavailable':'store_access_denied'}, {status,headers});
}
function unavailable(clientId: string, now: () => Date, aggregate = sourceName, failedComponent = sourceName): Response {
 return Response.json({clientId,status:'unavailable',source:{name:aggregate,failedComponent,retrievedAt:null,attemptedAt:now().toISOString()}},{status:503,headers});
}
async function boundedHistory(reader: ActivityReader, clientId: string, limit: number, timeoutMs: number, signal: AbortSignal): Promise<unknown> {
 let entry=pending.get(clientId);
 if (entry && (entry.reader!==reader || entry.limit!==limit)) return READ_DEADLINE_EXPIRED;
 if (!entry) {
  if (pending.size>=2 || signal.aborted) return READ_DEADLINE_EXPIRED;
  const work=Promise.resolve().then(()=>reader.history(clientId,limit));
  entry={reader,limit,work}; pending.set(clientId,entry);
  const clear=()=>{if(pending.get(clientId)?.work===work)pending.delete(clientId);};
  void work.then(clear,clear);
 }
 return readWithinDeadline(()=>entry.work,{timeoutMs,signal,alreadyAdmitted:true});
}

/** Membership is checked before and after reading the private service. */
export async function handleActivity(request: Request, clientId: string, supabase: AuthorityClient, reader?: ActivityReader, dependencies: ActivityDependencies = {}): Promise<Response> {
 if(request.method!=='GET')return Response.json({ok:false,reason:'method_not_allowed'},{status:405,headers:{...headers,Allow:'GET'}});
 const query=new URL(request.url).searchParams;
 const rawLimit=query.get('limit') ?? '50';
 if(!identifier.safeParse(clientId).success || /[\\/\u0000-\u001f\u007f]/.test(clientId) || clientId.trim()!==clientId || [...query.keys()].some(key=>key!=='limit') || query.getAll('limit').length>1 || !/^[1-9][0-9]?$|^100$/.test(rawLimit)) {
  return Response.json({ok:false,reason:'invalid_request'},{status:400,headers});
 }
 const aggregate=dependencies.readConsoleRefusals?'console.store_activity':sourceName;
 const limit=Number(rawLimit),now=dependencies.now??(()=>new Date()),authority=dependencies.resolveAuthority??resolveOperatorAuthority;
 let first:AuthorityResult;
 try{first=await authority(supabase,clientId,{signal:request.signal});}catch{return unavailable(clientId,now,aggregate,'store_authority');}
 if(!first.ok)return first.code==='unavailable'||first.code==='invalid-response'?unavailable(clientId,now,aggregate,'store_authority'):denied(first);
 if(!reader)return unavailable(clientId,now,aggregate,sourceName);
 const [rows, consoleRefusals] = await Promise.all([
  boundedHistory(reader,clientId,limit,dependencies.timeoutMs??5_000,request.signal),
  dependencies.readConsoleRefusals
   ? readWithinDeadline(() => dependencies.readConsoleRefusals!(clientId,limit), { timeoutMs: dependencies.timeoutMs ?? 5_000, signal: request.signal })
   : Promise.resolve([])
 ]);
 const retrievedAt=now().toISOString();
 let final:AuthorityResult;
 try{final=await authority(supabase,clientId,{signal:request.signal});}catch{return unavailable(clientId,now,aggregate,'store_authority');}
 if(!final.ok)return final.code==='unavailable'||final.code==='invalid-response'?unavailable(clientId,now,aggregate,'store_authority'):denied(final);
 if(JSON.stringify(first.authority)!==JSON.stringify(final.authority))return Response.json({ok:false,reason:'store_access_denied'},{status:403,headers});
 if(rows===READ_DEADLINE_EXPIRED || !Array.isArray(rows) || rows.length>limit)return unavailable(clientId,now,aggregate,sourceName);
 if(consoleRefusals===READ_DEADLINE_EXPIRED)return unavailable(clientId,now,aggregate,'console.refusal_audit');
 const parsed=z.array(rowSchema).max(100).safeParse(rows);
 const parsedConsole=z.array(consoleRefusalSchema).max(100).safeParse(consoleRefusals);
 if(!parsed.success)return unavailable(clientId,now,aggregate,sourceName);
 if(!parsedConsole.success)return unavailable(clientId,now,aggregate,'console.refusal_audit');
 let previous=Number.POSITIVE_INFINITY;
 for(const row of parsed.data){
  if(row.clientId!==clientId || row.seq>=previous || (row.outcome!=='applied' && row.toSnapshotId!==null))return unavailable(clientId,now,aggregate,sourceName);
  previous=row.seq;
 }
 const visible=[
  ...parsed.data.map((row: z.infer<typeof rowSchema>)=>({
   ...row,
   source: sourceName,
   eventKey: `${sourceName}:${row.seq}`,
   eventReference: `${sourceName}:${row.seq}`,
   sourceLabel: 'Control service',
   args:Object.fromEntries(Object.entries(row.args).filter(([key])=>visibleArguments.has(key)))
  })),
  ...parsedConsole.data.map((row: z.infer<typeof consoleRefusalSchema>)=>({
   clientId,
   source: 'console.refusal_audit',
   eventKey: `console.refusal_audit:${row.event_id}`,
   eventReference: row.event_id,
   sourceLabel: 'Console',
   at: row.refused_at,
   actor: row.actor_user_id,
   action: row.action,
   outcome: row.reason,
   args: {},
   fromSnapshotId: null,
   toSnapshotId: null
  }))
 ].sort((left,right) => Date.parse(right.at) - Date.parse(left.at) || left.eventKey.localeCompare(right.eventKey)).slice(0,limit);
 return Response.json({clientId,status:visible.length?'available':'empty',source:{name:dependencies.readConsoleRefusals?'console.store_activity':sourceName,retrievedAt,includesConsoleRefusals:Boolean(dependencies.readConsoleRefusals)},rows:visible},{headers});
}
