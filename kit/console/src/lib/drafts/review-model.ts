import { diffDrafts, type DraftDifference } from 'aisles-core/drafts';
import type { LayoutTable, TableZone } from 'aisles-core/drafts';

export interface DraftFailure {
	/** `title` is used for honest non-compile states such as a held or unavailable job. */
	title?: string;
	stage: string;
	fix: string;
	detail: unknown;
}

export interface ReadyDraftReview {
	kind: 'ready';
	state?: 'changed' | 'first' | 'dense' | 'compiled';
	draft: LayoutTable;
	live: LayoutTable | null;
	diff: DraftDifference | null;
	comparison?: 'ready' | 'first' | 'unavailable';
	cause: string;
	changeCauses: Record<string, string>;
}

export interface FailedDraftReview { kind: 'failure'; state: 'failure'; failure: DraftFailure; }
export type DraftReview = ReadyDraftReview | FailedDraftReview;

export const changeKey = (pageTypeId: string, stateId: string, zoneId: string, slotId?: string): string =>
	[pageTypeId, stateId, zoneId, slotId].filter(Boolean).join('.');

function displayCause(reason: string | undefined): string {
	return reason?.includes('approved copy variant expired') ? 'Approved copy variant expired' : 'Different choice this compile';
}

function zoneAt(table: LayoutTable, pageTypeId: string, stateId: string, zoneId: string): TableZone | undefined {
	return table.rows[pageTypeId]?.[stateId]?.zones[zoneId];
}

function causesFor(diff: DraftDifference, draft: LayoutTable): Record<string, string> {
	const causes: Record<string, string> = {};
	for (const change of diff.zones) causes[changeKey(change.pageTypeId, change.stateId, change.zoneId)] = displayCause(zoneAt(draft, change.pageTypeId, change.stateId, change.zoneId)?.reason);
	for (const change of diff.copy) causes[changeKey(change.pageTypeId, change.stateId, change.zoneId, change.slotId)] = displayCause(zoneAt(draft, change.pageTypeId, change.stateId, change.zoneId)?.copy?.[change.slotId]?.reason);
	return causes;
}

export function reviewFromTables(draft: LayoutTable, live: LayoutTable | null, cause: string, comparison: ReadyDraftReview['comparison'] = live ? 'ready' : 'first'): ReadyDraftReview {
	const diff = live ? diffDrafts(live, draft) : null;
	return { kind: 'ready', draft, live, diff, comparison, cause, changeCauses: diff ? causesFor(diff, draft) : {} };
}
