import { handleActivity, type ActivityReader } from '$lib/server/activity';
import type { RequestHandler } from './$types';
const handle: RequestHandler = ({request,params,locals,platform}) => {
 const binding:unknown=platform?.env.OPERATOR;
 const reader=binding && typeof (binding as ActivityReader).history==='function' ? binding as ActivityReader : undefined;
 return handleActivity(request,params.clientId,locals.supabase,reader,{
  readConsoleRefusals: async (clientId, limit) => {
   const result = await locals.supabase.rpc('read_console_refusal_activity',{p_client_id:clientId,p_limit:limit});
   if (result.error) throw result.error;
   return result.data;
  }
 });
};
export const GET=handle;
export const fallback=handle;
