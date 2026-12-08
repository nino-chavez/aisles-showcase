import { PointerSchema, type LayoutTable } from 'aisles-core/drafts';
import { readCompiledDraftForReview, readPublishedTableForReview, type ReviewInputs } from 'aisles-core/draft-review';

import { reviewFromTables, type DraftReview, type ReadyDraftReview } from '$lib/drafts/review-model';
import { readCompileJobForDraft } from './compile-jobs';

type Operator = { readPointer(clientId: string): Promise<unknown> };

export type DraftReviewLoad =
	| { kind: 'ready'; review: ReadyDraftReview; manifest: import('aisles-core/drafts').PageManifest; copySet: import('aisles-core/drafts').ApprovedCopySet; config: import('aisles-core/drafts').BrandConfig; facts: ReviewFacts; liveInputs: ReviewInputs | null }
	| { kind: 'unavailable'; review: DraftReview };

export type ReviewFacts = { store: string; job: string; version: string; structural: string; rendered: string; reviewStatus: string };

function unavailable(title: string, fix: string, detail: Record<string, string>): DraftReviewLoad {
	return { kind: 'unavailable', review: { kind: 'failure', state: 'failure', failure: { title, stage: 'review', fix, detail } } };
}

function renderedStatus(table: LayoutTable): string {
	return table.validation.rendered ? `Passed ${table.validation.rendered.passedAt}` : 'Not recorded';
}

function reviewStatus(table: LayoutTable): string {
	return table.review ? `Recorded ${table.review.at}` : 'Not recorded';
}

/**
 * Authorizes the exact job before any immutable artifact read. Core owns every
 * artifact schema, key, hash and archive integrity check used below.
 */
export async function loadDraftReview(
	locals: App.Locals,
	env: Pick<Env, 'EDGE_R2' | 'OPERATOR'> | undefined,
	clientId: string,
	jobId: string,
): Promise<DraftReviewLoad> {
	const receipt = await readCompileJobForDraft(locals.supabase, clientId, jobId);
	if (receipt.kind !== 'ready') {
		if (receipt.kind === 'denied') return unavailable('You cannot open this draft.', 'Open a draft for a store where you have current access.', { state: 'denied' });
		if (receipt.kind === 'missing') return unavailable('This compile job was not found.', 'Check the store and job in this link, then reload.', { state: 'missing' });
		return unavailable('The compile job cannot be checked right now.', 'Reload this review. No draft was opened.', { state: 'unavailable' });
	}
	if (receipt.job.status === 'pending') return unavailable('This job is waiting for the compiler.', 'No completed draft has been saved. Reload to check again.', { state: 'pending' });
	if (receipt.job.status === 'held') return unavailable('The compiler has not finished this draft.', 'No completed draft has been saved. Reload to check again.', { state: 'held' });
	if (receipt.job.status === 'failed') return unavailable('This compile job failed.', 'Fix the recorded compile problem, then start a new job.', { state: 'failed', reason: receipt.job.failure_code ?? 'unknown' });
	if (!env) return unavailable('Draft storage is unavailable.', 'Reload this review when storage is available.', { state: 'unavailable' });

	const compiled = await readCompiledDraftForReview(env.EDGE_R2, {
		clientId: receipt.job.client_id,
		tableVersion: receipt.job.table_version,
		sourceDigest: receipt.job.source_digest,
        contentHash: receipt.contentHash ?? '',
	});
	if (!compiled.ok) return unavailable('The saved draft cannot be opened.', 'The compiled record or one of its saved inputs is unavailable or no longer valid.', { state: compiled.reason });

	let live: LayoutTable | null = null;
    let liveInputs: ReviewInputs | null = null;
	let comparison: ReadyDraftReview['comparison'] = 'first';
	let cause = 'This compiled draft is ready for review.';
	try {
		const rawPointer = await (env.OPERATOR as unknown as Operator).readPointer(clientId);
		const pointer = PointerSchema.safeParse(rawPointer);
		if (rawPointer === null) {
			cause = 'This is the first draft for this store.';
		} else if (!pointer.success || pointer.data.clientId !== clientId) {
			comparison = 'unavailable';
			cause = 'The current live version could not be checked.';
		} else if (pointer.data.tableVersion) {
			const published = await readPublishedTableForReview(env.EDGE_R2, { clientId, tableVersion: pointer.data.tableVersion });
			if (published.ok) {
				live = published.table;
                liveInputs = published.inputs;
				comparison = 'ready';
			} else {
				comparison = 'unavailable';
				cause = 'The current live version could not be checked.';
			}
		}
	} catch {
		comparison = 'unavailable';
		cause = 'The current live version could not be checked.';
	}

	return {
		kind: 'ready',
        liveInputs,
		review: { ...reviewFromTables(compiled.draft, live, cause, comparison), state: 'compiled' },
		manifest: compiled.manifest,
		copySet: compiled.copySet,
		config: compiled.config,
		facts: {
			store: clientId,
			job: receipt.job.job_id,
			version: compiled.draft.tableVersion,
			structural: `Passed ${compiled.draft.validation.structural.passedAt}`,
			rendered: renderedStatus(compiled.draft),
			reviewStatus: reviewStatus(compiled.draft),
		},
	};
}
