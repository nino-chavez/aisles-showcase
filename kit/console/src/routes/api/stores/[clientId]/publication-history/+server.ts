import { handleProtectedReader } from '$lib/server/protected-readers';
import type { RequestHandler } from './$types';
export const GET: RequestHandler = ({request,params,locals,platform}) => handleProtectedReader(request,params.clientId,'publicationHistory',locals.supabase,platform?.env?.OPERATOR);
