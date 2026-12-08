import {handleSectionTestAction} from '$lib/server/section-test-actions';
import type {RequestHandler} from './$types';
export const POST:RequestHandler=({request,params,locals,platform})=>handleSectionTestAction(request,params.clientId,'sample',locals.supabase,platform?.env?.OPERATOR);
