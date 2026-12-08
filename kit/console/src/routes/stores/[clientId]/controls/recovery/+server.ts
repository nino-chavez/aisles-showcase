import { handleOperatorControls, isOperatorControlBinding } from '$lib/server/operator-controls';
import { createConsoleRefusalAuditWriter, refusalAuditServerSecret } from '$lib/server/refusal-audit';
import { supabaseSettings } from '$lib/server/supabase';
import type { RequestHandler } from './$types';

/** Read the saved operation, without repeating its write. */
export const POST: RequestHandler = ({ request, params, locals, platform }) => {
	const binding = platform?.env.OPERATOR;
	const settings = supabaseSettings(platform?.env.PUBLIC_SUPABASE_URL, platform?.env.PUBLIC_SUPABASE_PUBLISHABLE_KEY);
	const audit = createConsoleRefusalAuditWriter(settings, refusalAuditServerSecret(platform?.env));
	return handleOperatorControls(request, params.clientId, locals.supabase, isOperatorControlBinding(binding) ? binding : undefined, true, audit);
};
