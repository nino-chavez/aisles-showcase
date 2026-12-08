import { handleProgramReport, isProgramReportBinding } from '$lib/server/program-report';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = ({ request, params, locals, platform }) => {
  const binding = platform?.env.OPERATOR;
  return handleProgramReport(request, params.clientId, locals.supabase, isProgramReportBinding(binding) ? binding : undefined);
};
