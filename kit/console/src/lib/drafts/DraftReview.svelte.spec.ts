import { page, userEvent } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';

import Review from './DraftReview.svelte';
import { fixtureLabelsFor } from './fixture-labels';
import { fixtureDraftSource } from './source';

async function show(state: 'changed' | 'first' | 'failure' | 'dense' = 'changed') {
	const review = await fixtureDraftSource.load(state);
	return render(Review, { review, labels: review.kind === 'ready' ? fixtureLabelsFor(review.draft.clientId) : fixtureLabelsFor('kibble-and-co') });
}

describe('draft review', () => {
	it('identifies both exact versions next to the comparison', async () => {
		const review = await fixtureDraftSource.load('changed');
		if (review.kind !== 'ready' || !review.live) throw new Error('Comparison fixture required');
		render(Review, { review, labels: fixtureLabelsFor(review.draft.clientId) });
		await expect.element(page.getByText(`Live version: ${review.live.tableVersion}`, { exact: true })).toBeVisible();
		await expect.element(page.getByText(`Draft version: ${review.draft.tableVersion}`, { exact: true })).toBeVisible();
	});

	it('states the changed-cell count computed from the diff', async () => {
		await show();
		await expect.element(page.getByText('4 of 20 cells differ from the live version.')).toBeVisible();
	});

	it('lists each live and draft change with a cause', async () => {
		await show();
		const changes = page.getByTestId('change-list');
		await expect.element(changes.getByText('Category page')).toBeVisible();
		// Two of the four changes come from the expired copy variant; the other two are recompile changes.
		await expect.element(changes.getByText('Approved copy variant expired', { exact: true }).first()).toBeVisible();
		expect(changes.getByText('Approved copy variant expired', { exact: true }).elements()).toHaveLength(2);
		await expect.element(changes.getByText('Hidden for this shopper')).toBeVisible();
	});

	it('makes the unclear column a muted today-page default', async () => {
		await show();
		// The column header names the unclear column on wide screens; the test browser is phone-narrow,
		// where each stacked cell names its own shopper state instead.
		await expect.element(page.getByText("Unclear shoppers see today's page")).toBeInTheDocument();
		await expect.element(page.getByText('Unclear shoppers', { exact: true }).first()).toBeVisible();
		// One today's-page mark per page type in the unclear column: Kibble has four page types.
		await expect.element(page.getByText('Today’s page', { exact: true }).first()).toBeVisible();
		expect(page.getByText('Today’s page', { exact: true }).elements()).toHaveLength(4);
	});

	it('moves with arrows, opens with Enter and restores focus with Escape', async () => {
		await show();
		const deciding = page.getByRole('gridcell', { name: 'Open Home page, Deciding' });
		const comparing = page.getByRole('gridcell', { name: 'Open Home page, Comparing' });
		deciding.element().focus();
		await userEvent.keyboard('{ArrowRight}');
		await expect.element(comparing).toHaveFocus();
		await userEvent.keyboard('{Enter}');
		await expect.element(page.getByRole('heading', { name: /Home page/ })).toBeVisible();
		await userEvent.keyboard('{Escape}');
		// Escape must close the panel, not only leave focus where it was.
		await expect.element(page.getByTestId('draft-panel')).not.toBeInTheDocument();
		await expect.element(comparing).toHaveFocus();
	});

	it('shows fixed and hidden zones with their options and approved copy', async () => {
		await show();
		await page.getByRole('gridcell', { name: 'Open Product page, Deciding' }).click();
		const panel = page.getByTestId('draft-panel');
		await expect.element(panel.getByText('Fixed: one approved option')).toBeVisible();
		await expect.element(panel.getByText('Hidden for this shopper')).toBeVisible();
		// Every zone in the cell lists what it offered.
		await expect.element(panel.getByText(/^Options? offered$/).first()).toBeVisible();
		expect(panel.getByText(/^Options? offered$/).elements().length).toBeGreaterThanOrEqual(2);
		// A zone with one approved option does not claim a plural.
		await expect.element(panel.getByText('Option offered', { exact: true }).first()).toBeVisible();
		await expect.element(panel.getByText('Continue the routine', { exact: true })).toBeVisible();
	});

	it('names each cell\'s shopper state when the grid is stacked on a narrow screen', async () => {
		await show();
		// The test browser is phone-narrow, so the column headers are hidden and each cell carries its state.
		await expect.element(page.getByRole('gridcell', { name: 'Open Home page, Comparing' }).getByText('Comparing', { exact: true })).toBeVisible();
	});

	it('takes the reader to the cell detail when it opens below the stacked grid', async () => {
		await show();
		await page.getByRole('gridcell', { name: 'Open Category page, Comparing' }).click();
		await expect.element(page.getByTestId('draft-panel')).toHaveFocus();
	});

	it('sizes the grid to the store\'s own shopper states, not a fixed five', async () => {
		const review = await fixtureDraftSource.load('changed');
		if (review.kind === 'failure') throw new Error('expected a draft');
		// A store configured with four states: drop one from every row.
		for (const row of Object.values(review.draft.rows)) delete (row as Record<string, unknown>).hesitating;
		render(Review, { review, labels: fixtureLabelsFor(review.draft.clientId) });
		const matrix = document.querySelector<HTMLElement>('.matrix')!;
		// Checked at desktop width, where the grid lays out as columns.
		matrix.style.display = 'grid';
		const columns = getComputedStyle(matrix).gridTemplateColumns.split(' ').length;
		expect(columns).toBe(5); // the page column plus four states
	});

	it('keeps raw IDs secondary and never renders None', async () => {
		await show();
		await page.getByRole('gridcell', { name: 'Open Home page, Deciding' }).click();
		await expect.element(page.getByText('ID: hero')).toHaveClass(/secondary/);
		await expect.element(page.getByText('None', { exact: true })).not.toBeInTheDocument();
	});

	it('shows a failure without a grid', async () => {
		await show('failure');
		await expect.element(page.getByRole('heading', { name: 'The draft failed policy checks' })).toBeVisible();
		await expect.element(page.getByRole('grid')).not.toBeInTheDocument();
		await expect.element(page.getByText(/Nothing reaches shoppers until a draft compiles/)).toBeVisible();
	});

	it('labels a first draft without a change list', async () => {
		await show('first');
		await expect.element(page.getByText('First draft: nothing live to compare.')).toBeVisible();
		await expect.element(page.getByRole('heading', { name: 'Live and draft choices' })).not.toBeInTheDocument();
	});
});


it('shows the exact runtime proof gaps and never borrows draft copy labels for live choices', async () => {
    const review = await fixtureDraftSource.load('changed');
    if (review.kind !== 'ready') throw new Error('expected fixture');
    const labels = { page: (id: string) => id, state: (id: string) => id, zone: (_page: string, id: string) => id, option: (id: string) => id, slot: (id: string) => id, copy: (_id: string) => 'Draft text' };
    render(Review, { props: { review, labels, liveLabels: { ...labels, copy: (id: string) => `Copy ID: ${id}` }, context: { store: 'synthetic-store', job: 'synthetic-job' }, facts: { store: 'synthetic-store', job: 'synthetic-job', version: 'exact-compiled-version', structural: 'Passed 2026-10-04', rendered: 'Not recorded', reviewStatus: 'Not recorded' }, downloadHref: '/stores/synthetic-store/drafts/synthetic-job/table.json' } });
    await expect.element(page.getByText('exact-compiled-version')).toBeInTheDocument();
    expect(page.getByText('Not recorded').elements()).toHaveLength(2);
    await expect.element(page.getByRole('button', { name: 'Publish draft' })).toBeDisabled();
    await expect.element(page.getByRole('link', { name: 'Download draft for storefront checks' })).toHaveAttribute('href', '/stores/synthetic-store/drafts/synthetic-job/table.json');
    await expect.element(page.getByText(/Copy ID:/).first()).toBeInTheDocument();
});
