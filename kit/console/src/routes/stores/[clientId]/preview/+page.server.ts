import { error, redirect } from '@sveltejs/kit';

import { loadRunPreview, type PreviewLoad } from '$lib/server/previews';
import { currentPreviewRequest } from '$lib/server/pinned-preview';
import { resolveOperatorAuthority } from '$lib/server/operator-authority';
import { readBoundedControlState } from '$lib/server/store-context';
import { PointerSchema } from 'aisles-core/drafts';
import type { PreviewView } from '$lib/preview/preview-view';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, platform, url }) => {
	if (!platform) throw error(503, 'Preview storage is unavailable.');
	const authority = await resolveOperatorAuthority(locals.supabase, params.clientId);
	if (!authority.ok) throw error(authority.code === 'unauthorized' ? 401 : authority.code === 'unavailable' || authority.code === 'invalid-response' ? 503 : 403, 'Store access could not be verified.');
	let table = url.searchParams.get('table');
	const render = url.searchParams.get('render');
	if (!render && !table) {
		const state = await readBoundedControlState(platform.env.OPERATOR as never, params.clientId);
		if (state.status === 'value' && state.value && typeof state.value === 'object' && 'pointer' in state.value) {
			const pointer = PointerSchema.safeParse(state.value.pointer);
			if (pointer.success && pointer.data.clientId === params.clientId) table = pointer.data.tableVersion;
		}
	}
	let preview: PreviewLoad;
	if (render) preview = await loadRunPreview(platform.env, locals, params.clientId, render);
	else if (table) {
		const current = await currentPreviewRequest(locals, params.clientId, table);
		if (current.kind === 'selected') { const next = new URL(url); next.searchParams.set('render', current.jobId); throw redirect(303, next.pathname + next.search); }
		preview = { kind: 'failure', tables: { live: null, drafts: [], versions: [] }, message: current.kind === 'cutover-required'
			? 'This preview is waiting for its old preview writer to be stopped and its cutover recorded. No old preview was substituted.'
			: 'No current verified preview is available for this table. Open a completed render request to inspect its saved evidence.' };
	} else preview = { kind: 'empty', tables: { live: null, drafts: [], versions: [] } };
	if (preview.kind === 'ready' && table && preview.table.tableVersion !== table) throw error(409, 'The render does not belong to the selected table.');
	const view: PreviewView = ['side', 'walkthrough'].includes(url.searchParams.get('view') ?? '')
		? (url.searchParams.get('view') as 'side' | 'walkthrough')
		: 'page';
	return {
		preview,
		clientId: params.clientId,
		selection: {
			table: url.searchParams.get('table'),
			page: url.searchParams.get('page'),
			shopper: url.searchParams.get('shopper'),
			arm: url.searchParams.get('arm'),
			view,
			step: Number.isInteger(Number(url.searchParams.get('step'))) ? Number(url.searchParams.get('step')) : null
			,render
		}
	};
};
