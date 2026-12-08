import { handleProgramLaunch, isProgramLaunchBinding } from '$lib/server/program-launch';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = ({ request, params, locals, platform }) => {
  const binding = platform?.env.OPERATOR;
  return handleProgramLaunch(request, params.clientId, locals.supabase, isProgramLaunchBinding(binding) ? binding : undefined);
};
