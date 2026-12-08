import { loadDraftReview } from '$lib/server/draft-review';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, platform, url }) => {
    return {
        view: await loadDraftReview(locals, platform?.env, params.clientId, params.jobId),
        clientId: params.clientId,
        jobId: params.jobId,
        renderRequest: url.searchParams.get('renderRequest'),
    };
};
