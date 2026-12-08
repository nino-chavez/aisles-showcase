import { handleCompileJobs } from '$lib/server/compile-jobs';
import type { CompileEntrypoint } from 'aisles-core/compile-jobs';
import type { RequestHandler } from './$types';

const handle: RequestHandler = ({ request, params, locals, platform }) => handleCompileJobs(request, params.clientId, locals.supabase, (platform?.env as { COMPILE?: CompileEntrypoint } | undefined)?.COMPILE);
export const GET = handle;
export const POST = handle;
