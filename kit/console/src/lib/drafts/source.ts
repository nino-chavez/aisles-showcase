import { LayoutTableSchema, type LayoutTable } from 'aisles-core/drafts';
import { reviewFromTables, type DraftReview, type ReadyDraftReview } from './review-model';
export { changeKey } from './review-model';
export type { DraftFailure, DraftReview, FailedDraftReview, ReadyDraftReview } from './review-model';

import changedDraft from '$lib/fixtures/kibble-draft-2.synthetic.json';
import denseDraft from '$lib/fixtures/dense-client.synthetic.json';
import failureFixture from '$lib/fixtures/failure.json';
import firstDraft from '$lib/fixtures/kibble-draft-1.json';

export type DraftFixtureState = 'changed' | 'first' | 'failure' | 'dense';

export interface DraftSource {
	load(state: DraftFixtureState): Promise<DraftReview>;
}

type FixtureFailure = {
	ok: false;
	stage: string;
	reason: unknown;
};

const parseTable = (table: unknown): LayoutTable => LayoutTableSchema.parse(table);


/** Development harness only: production will read drafts from the configured store. */
export const fixtureDraftSource: DraftSource = {
	async load(state) {
		const draftOne = parseTable(firstDraft);
		switch (state) {
			case 'changed':
			return { ...reviewFromTables(parseTable(changedDraft), draftOne, 'Approved copy variant expired.'), state: 'changed' };
			case 'first':
				return { ...reviewFromTables(draftOne, null, 'This is the first draft for this store.'), state: 'first' };
			case 'dense': {
				const draft = parseTable(denseDraft);
				return { ...reviewFromTables(draft, draft, 'Synthetic dense review fixture.'), state: 'dense' };
			}
			case 'failure': {
				const failure = failureFixture as FixtureFailure;
				return {
					kind: 'failure',
					state,
					failure: {
						stage: failure.stage,
						fix: 'Nothing reaches shoppers until a draft compiles. Fix the page manifest defaults or the candidate catalog, then compile a new draft.',
						detail: failure.reason,
					},
				};
			}
		}
	},
};
