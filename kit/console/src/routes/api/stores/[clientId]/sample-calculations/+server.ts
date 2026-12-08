import { handleSampleCalculation, isSampleCalculationBinding } from '$lib/server/sample-calculation';
import type { RequestHandler } from './$types';

export const POST:RequestHandler=({request,params,locals,platform})=>{
 const binding=platform?.env.OPERATOR;
 return handleSampleCalculation(request,params.clientId,locals.supabase,isSampleCalculationBinding(binding)?binding:undefined);
};
