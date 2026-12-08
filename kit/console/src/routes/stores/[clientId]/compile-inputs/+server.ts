import { handleCompilePreparation } from '$lib/server/compile-preparation';
import type { RequestHandler } from './$types';

const handle: RequestHandler = ({ request, params, locals }) => handleCompilePreparation(request, params.clientId, locals.supabase);
export const GET = handle;
export const POST = handle;
