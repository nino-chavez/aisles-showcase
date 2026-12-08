import { handleProgramRun, isProgramRunReader } from '$lib/server/program-run';
import type { RequestHandler } from './$types';
export const GET: RequestHandler = ({ request, params, locals, platform }) => {
	const binding = platform?.env?.OPERATOR;
	return handleProgramRun(request, params.clientId, params.runId, locals.supabase, isProgramRunReader(binding) ? binding : undefined);
};
