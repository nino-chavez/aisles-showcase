import { error } from '@sveltejs/kit';

import { loadDraftReview } from '$lib/server/draft-review';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, params, platform }) => {
	const view = await loadDraftReview(locals, platform?.env, params.clientId, params.jobId);
	if (view.kind !== 'ready') throw error(404, 'The requested draft table is unavailable.');
	return new Response(JSON.stringify(view.review.draft, null, 2), {
		headers: {
			'Cache-Control': 'no-store',
			'Content-Disposition': `attachment; filename="${view.review.draft.tableVersion}.table.json"`,
			'Content-Type': 'application/json; charset=utf-8',
		},
	});
};
