import { handleCopyApproval } from '$lib/server/copy-approval';
import type { RequestHandler } from './$types';

const handle: RequestHandler = ({ request, params, locals }) => handleCopyApproval(request, params.clientId, locals.supabase);
export const GET = handle;
export const POST = handle;
