import { handleFinalReportReview } from '$lib/server/final-report-review';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ request, params, locals }) => handleFinalReportReview(request, params.clientId, params.reportId, locals.supabase);
export const POST: RequestHandler = ({ request, params, locals }) => handleFinalReportReview(request, params.clientId, params.reportId, locals.supabase);
