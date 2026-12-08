import { handlePublicationReview, type PublicationEnvironment } from '$lib/server/publication-review';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = ({ request, locals, params, platform }) =>
	handlePublicationReview(request, locals, platform?.env as PublicationEnvironment | undefined, params.clientId);
export const fallback: RequestHandler = POST;
