import { handleEvidenceNotes } from '$lib/server/evidence-notes';
import type { RequestHandler } from './$types';

const handle: RequestHandler = ({ request, params, locals }) => handleEvidenceNotes(request, params.clientId, locals.supabase);
export const GET = handle;
export const POST = handle;
