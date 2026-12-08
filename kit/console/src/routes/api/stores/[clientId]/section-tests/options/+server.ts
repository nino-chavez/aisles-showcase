import {handleSectionTestAction} from '$lib/server/section-test-actions';
import type {RequestHandler} from './$types';
export const GET:RequestHandler=({request,params,locals,platform})=>handleSectionTestAction(request,params.clientId,'options',locals.supabase,platform?.env?.OPERATOR);
