import { handleWorkflowInventory } from '$lib/server/workflow-inventory';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ request, params, locals }) => handleWorkflowInventory(request, params.clientId, locals.supabase);
