import { handleRenderJobs } from '$lib/server/render-jobs';
import type { RequestHandler } from './$types';
const handle:RequestHandler=({request,params,locals})=>handleRenderJobs(request,params.clientId,locals.supabase);
export const GET=handle;
export const POST=handle;
