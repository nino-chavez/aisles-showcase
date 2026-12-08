import { handleZoneTestDefinitions } from '$lib/server/zone-test-definitions';
import type { RequestHandler } from './$types';
const handle: RequestHandler = ({ request, params, locals }) => handleZoneTestDefinitions(request, params.clientId, locals.supabase);
export const GET = handle;
export const POST = handle;
