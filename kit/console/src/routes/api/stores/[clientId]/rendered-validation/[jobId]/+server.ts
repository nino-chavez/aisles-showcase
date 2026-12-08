import { handleRenderedEvidence } from '$lib/server/rendered-evidence';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ request, locals, params, platform }) =>
	handleRenderedEvidence(request, locals, platform?.env, params.clientId, params.jobId);

// Keep method refusals on the same no-store JSON path as GET responses.
export const fallback: RequestHandler = GET;
