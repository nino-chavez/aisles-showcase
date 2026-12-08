import { error } from '@sveltejs/kit';
import { previewReturnHref } from '$lib/preview/preview-view';
import { PublicationReviewSchema, AppliedPublicationSummarySchema, reviewQualifiesRender } from 'aisles-core';
import { PointerSchema } from 'aisles-core/drafts';
import { loadPinnedPreview } from '$lib/server/pinned-preview';
import { resolveOperatorAuthority } from '$lib/server/operator-authority';
import { readBoundedControlState } from '$lib/server/store-context';
import { publicationStore } from '$lib/server/publication-store';
import type { PublicationEnvironment } from '$lib/server/publication-review';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, platform, url }) => {
	const env = platform?.env as (PublicationEnvironment & { OPERATOR?: { readControlState(clientId: string): Promise<unknown> } }) | undefined;
	const authority = await resolveOperatorAuthority(locals.supabase, params.clientId);
	if (!authority.ok) throw error(authority.code === 'unauthorized' ? 401 : authority.code === 'unavailable' || authority.code === 'invalid-response' ? 503 : 403, 'Store access could not be verified.');
	const preview = await loadPinnedPreview(locals, env?.EDGE_R2, params.clientId, params.jobId);
	const role = authority.authority.role;
	let review = null;
	const reviewId = url.searchParams.get('review');
	if (reviewId && /^[0-9a-f-]{36}$/i.test(reviewId) && role !== 'merchant' && preview.kind === 'ready' && env?.PUBLICATION_HYPERDRIVE) {
		const store = publicationStore(env.PUBLICATION_HYPERDRIVE.connectionString);
		try {
			const saved = await store.readReview(authority.authority, reviewId) as { review?: unknown };
			const parsed = PublicationReviewSchema.safeParse(saved?.review);
			if (parsed.success && reviewQualifiesRender(parsed.data, preview.artifact.render)) review = parsed.data;
		} catch { /* Missing or foreign review never falls forward to another one. */ }
		finally { await store.close().catch(() => undefined); }
	}
	let pointer = null; let publication = null; let controlAvailable = false;
	if (env?.OPERATOR) {
		const state = await readBoundedControlState(env.OPERATOR, params.clientId);
		if (state.status === 'value' && state.value && typeof state.value === 'object' && 'pointer' in state.value) {
			const candidate = PointerSchema.nullable().safeParse(state.value.pointer);
			if (candidate.success && (candidate.data === null || candidate.data.clientId === params.clientId)) { pointer = candidate.data; controlAvailable = true; }
			const applied = AppliedPublicationSummarySchema.safeParse('publication' in state.value ? state.value.publication : null);
			if (applied.success && applied.data.publicationId === pointer?.publication?.publicationId) publication = applied.data;
		}
	}
	return { clientId: params.clientId, jobId: params.jobId, userId: authority.authority.userId, role, preview, review, pointer, publication, controlAvailable,
		selectedPath: url.searchParams.get('page'), returnHref: previewReturnHref(params.clientId,params.jobId,url.searchParams.get('from')), reviewUnavailable: Boolean(reviewId && !review) };
};
