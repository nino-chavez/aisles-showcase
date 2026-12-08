import { handleConfigurationProposals } from '$lib/server/configuration-proposals';
import type { RequestHandler } from './$types';
const handle: RequestHandler = ({ request, params, locals }) => handleConfigurationProposals(request, params.clientId, locals.supabase);
export const GET = handle;
export const POST = handle;
