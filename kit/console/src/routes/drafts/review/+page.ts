import type { PageLoad } from './$types';

import { fixtureDraftSource, type DraftFixtureState } from '$lib/drafts/source';

const states: DraftFixtureState[] = ['changed', 'first', 'failure', 'dense'];

/** Development harness only: `?state=` selects a local fixture until the draft store is connected. */
export const load: PageLoad = async ({ url }) => {
	const requested = url.searchParams.get('state');
	const state = states.includes(requested as DraftFixtureState) ? requested as DraftFixtureState : 'changed';
	return { review: await fixtureDraftSource.load(state) };
};
