import { handleFreedomProposals } from '$lib/server/freedom-proposals';
import type { RequestHandler } from './$types';
const handle: RequestHandler = ({ request, params, locals }) => handleFreedomProposals(request, params.clientId, locals.supabase);
export const GET = handle;
export const POST = handle;
