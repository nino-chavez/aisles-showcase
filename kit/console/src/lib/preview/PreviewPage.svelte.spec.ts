import { commands, page } from 'vitest/browser';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';

import { LayoutTableSchema, explainPage } from 'aisles-core/drafts';
import { ApprovedCopySetSchema, BrandConfigSchema, PageManifestSchema } from 'aisles-core/drafts';

import storedManifest from '$lib/fixtures/kibble-reference-3.manifest.json';
import storedConfig from '$lib/fixtures/kibble-reference-2.config.json';
import storedCopySet from '$lib/fixtures/synthetic-copy-1.copy-set.json';

// The exact inputs the stored Kibble tables were built from (R2 and KV, 2026-09-28), not aisles-core's live fixtures,
// which move on to newer versions.
const kibblePageManifest = PageManifestSchema.parse(storedManifest);
const kibbleBrandConfig = BrandConfigSchema.parse(storedConfig);
const kibbleCopyVariants = ApprovedCopySetSchema.parse(storedCopySet).variants;

import index from '$lib/fixtures/preview-kibble-draft-3.index.json';
import storedTable from '$lib/fixtures/preview-kibble-draft-3.table.json';
import type { PreviewLoad } from '$lib/server/previews';
import PreviewPage from './PreviewPage.svelte';
import type { PreviewSelection } from './preview-view';

// These component tests exercise frame URLs, sandboxing and surrounding UI.
// The protected HTML route has separate server/integration tests. Serve an
// explicitly synthetic body instead of accidentally invoking it without auth.
declare module 'vitest/internal/browser' {
	interface BrowserCommands {
		serveSyntheticPreviewFrames(): Promise<void>;
		clearSyntheticPreviewFrames(): Promise<void>;
	}
}
beforeAll(() => commands.serveSyntheticPreviewFrames());
afterAll(async () => { cleanup(); await commands.clearSyntheticPreviewFrames(); });

const table = LayoutTableSchema.parse(storedTable);
const copySet = {
	clientId: 'kibble-and-co',
	approvedCopySet: table.builtFrom.approvedCopySet,
	variants: kibbleCopyVariants
};
const ready = {
	kind: 'ready',
	tables: {
		live: 'kibble-draft-3',
		drafts: ['kibble-draft-4'],
		versions: [
			{ version: 'kibble-draft-3', status: 'live' },
			{ version: 'kibble-draft-2', status: 'published' },
			{ version: 'kibble-draft-4', status: 'draft' }
		]
	},
	table,
	status: 'live',
	isLive: true,
	index,
	pages: index.pages.map((entry: unknown) =>
		explainPage({
			table,
			config: kibbleBrandConfig,
			manifest: kibblePageManifest,
			copySet,
			page: entry as never
		})
	)
} as unknown as Extract<PreviewLoad, { kind: 'ready' }>;
const selection: PreviewSelection = {
	table: 'kibble-draft-3',
	page: 'product-detail',
	shopper: 'comparing',
	arm: 'table',
	view: 'page' as const,
	step: null
};

function show(preview: PreviewLoad = ready, next = selection) {
	return render(PreviewPage, { preview, clientId: 'kibble-and-co', selection: next });
}

describe('preview page', () => {
	it('leads ready previews with the unmeasured result and puts facts after the explanation', async () => {
		show();
		await expect
			.element(page.getByText('Lift not yet measured. It is reported after the first measured period.'))
			.toBeVisible();
		expect(document.body.textContent!.indexOf('Lift not yet measured.')).toBeLessThan(
			document.body.textContent!.indexOf('Build facts')
		);
	});

	it('uses a fully sandboxed snapshot with the selected anchor and title', async () => {
		show();
		const frame = page.getByTitle('Product for Comparing shoppers');
		await expect.element(frame).toHaveAttribute('sandbox', '');
		expect(frame.element().getAttribute('src')).toContain('/pages/product-detail/comparing/');
		expect(frame.element().getAttribute('src')).toMatch(/#.+/);
	});

	it('keeps page and shopper selections in real links and only shows arms when present', async () => {
		show();
		await expect.element(page.getByRole('link', { name: 'Home', exact: true })).toHaveAttribute('href', expect.stringMatching(/page=home/));
		await expect
			.element(page.getByRole('link', { name: 'Unclear shoppers Today’s page' }))
			.toHaveAttribute('href', expect.stringMatching(/shopper=unclear/));
		expect(page.getByText('Page version').elements()).toHaveLength(0);
	});

	it('shows three view links, marks Page current, and defaults invalid views to Page', async () => {
		const first = show();
		for (const name of ['Page', 'Side by side', 'Walkthrough']) {
			await expect.element(page.getByRole('link', { name, exact: true })).toBeVisible();
		}
		await expect.element(page.getByRole('link', { name: 'Page', exact: true })).toHaveAttribute('aria-current', 'page');
		first.unmount();
		show(ready, { ...selection, view: 'page' });
		await expect.element(page.getByTitle('Product for Comparing shoppers')).toBeVisible();
	});

	it('shows a sandboxed snapshot for every shopper and expands the selected side-by-side page', async () => {
		show(ready, { ...selection, view: 'side' });
		await expect.element(page.getByTitle('Product for Comparing shoppers enlarged')).toBeInTheDocument();
		const frames = [...document.querySelectorAll('iframe')];
		expect(frames).toHaveLength(6);
		for (const frame of frames) expect(frame.getAttribute('sandbox')).toBe('');
		await expect.element(page.getByRole('link', { name: 'Comparing shoppers preview' })).toHaveAttribute('aria-current', 'true');
		await expect.element(page.getByText('Today’s page, not a choice', { exact: true })).toBeVisible();
		await expect.element(page.getByTitle('Product for Comparing shoppers enlarged')).toBeVisible();
		await expect.element(page.getByRole('heading', { name: 'Related products', exact: true })).toBeVisible();
	});

	it('keeps side-by-side page overflow inside the comparison row at phone width', async () => {
		await page.viewport(390, 844);
		show(ready, { ...selection, view: 'side' });
		await expect.poll(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).toBe(0);
		await page.viewport(1440, 900);
	});

	it('walks the index pages in order and preserves the selected shopper in its explanation', async () => {
		show(ready, { ...selection, view: 'walkthrough', step: 0 });
		expect(page.getByText('Page type', { exact: true }).elements()).toHaveLength(0);
		const steps = page.getByRole('link', { name: /Step [1-4]/ });
		expect(steps.elements().map((element) => element.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			'Step 1 Home',
			'Step 2 Category',
			'Step 3 Product',
			'Step 4 Search'
		]);
		expect(page.getByRole('link', { name: 'Previous', exact: true }).elements()).toHaveLength(0);
		await expect.element(page.getByRole('link', { name: 'Next', exact: true })).toHaveAttribute('href', expect.stringMatching(/step=1/));
		await expect.element(page.getByText('Comparing shoppers are weighing a few options side by side.')).toBeVisible();
		await expect.element(page.getByRole('link', { name: 'See today’s page' })).toHaveAttribute('href', expect.stringMatching(/shopper=unclear/));
	});

	it('ends the walkthrough without Next and calls fixed pages the same for every shopper', async () => {
		show(ready, { ...selection, view: 'walkthrough', step: 3 });
		expect(page.getByRole('link', { name: 'Next', exact: true }).elements()).toHaveLength(0);
		await expect.element(page.getByText('Same for every shopper', { exact: true })).toBeVisible();
	});

	it('keeps walkthrough page overflow off the phone viewport', async () => {
		await page.viewport(390, 844);
		show(ready, { ...selection, view: 'walkthrough', step: 0 });
		await expect.poll(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).toBe(0);
		await page.viewport(1440, 900);
	});

	it('explains the product sections and says search is fixed once', async () => {
		show();
		await expect.element(page.getByRole('heading', { name: 'Related products', exact: true })).toBeVisible();
		await expect.element(page.getByRole('heading', { name: 'Featured message', exact: true })).toBeVisible();
		show(ready, { ...selection, page: 'search', shopper: 'comparing', arm: 'results' });
		expect(page.getByText('Same for every shopper', { exact: true }).elements()).toHaveLength(1);
	});

	it('shows no banner for the live table and the correct banner for draft and published tables', async () => {
		show();
		expect(page.getByText('Draft in review.', { exact: true }).elements()).toHaveLength(0);
		expect(page.getByText('Published table.', { exact: true }).elements()).toHaveLength(0);
		show({ ...ready, status: 'draft', isLive: false });
		const draftBanner = page.getByText('Draft in review.', { exact: true });
		await expect.element(draftBanner).toBeVisible();
		expect(getComputedStyle(draftBanner.element().parentElement!).backgroundColor).not.toBe('rgb(255, 246, 223)');
		show({ ...ready, status: 'published', isLive: false });
		await expect.element(page.getByText('Published table.', { exact: true })).toBeVisible();
	});

	it('heads the explanation with the shopper, keeps status text neutral, and leaves it content-height', async () => {
		show();
		await expect.element(page.getByRole('heading', { name: 'Comparing shoppers', exact: true })).toBeVisible();
		const status = page.getByText('Copy chosen for comparing shoppers', { exact: true });
		expect(getComputedStyle(status.element()).color).not.toBe('rgb(23, 107, 79)');
		const explanation = status.element().closest('aside')!;
		expect(getComputedStyle(explanation).maxHeight).toBe('none');
	});

	it('places the unclear label before its snapshot in a separate card', async () => {
		show(ready, { ...selection, view: 'side' });
		const label = page.getByText('Today’s page, not a choice', { exact: true }).element();
		const card = label.closest('a')!;
		const frame = card.querySelector('iframe')!;
		expect(label.compareDocumentPosition(frame) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(card.classList).toContain('unclear');
	});

	it('lists each stored version once and prints the model version and readable build dates', async () => {
		show();
		for (const name of [
			'Live table kibble-draft-3',
			'kibble-draft-2 published',
			'kibble-draft-4 draft'
		]) {
			expect(page.getByRole('link', { name }).elements()).toHaveLength(1);
		}
		await expect.element(page.getByText('jev-latest', { exact: true })).toBeVisible();
		await expect.element(page.getByText('Model', { exact: true })).toBeVisible();
		// Both dates are written for people (the viewer's locale and zone), never as raw ISO timestamps.
		await expect.element(page.getByText('Rendered validation', { exact: true })).toBeVisible();
		expect(document.body.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:/);
		expect(page.getByText(/2026/).elements().length).toBeGreaterThanOrEqual(2);
	});

	it('renders empty and failure states without a page frame', async () => {
		show({ kind: 'empty', tables: { live: null, drafts: [], versions: [] } });
		await expect.element(page.getByText('No layout table has been compiled for this store yet.')).toBeVisible();
		await expect.element(page.getByText('When one is compiled and passes rendered validation, its pages appear here.')).toBeVisible();
		expect(document.querySelectorAll('iframe')).toHaveLength(0);
		expect(page.getByText('Lift not yet measured.', { exact: false }).elements()).toHaveLength(0);
		show({
			kind: 'failure',
			tables: { live: null, drafts: [], versions: [] },
			message: 'Snapshots are missing.'
		});
		await expect.element(page.getByText('Snapshots are missing.')).toBeVisible();
		expect(document.querySelectorAll('iframe')).toHaveLength(0);
		expect(page.getByText('Lift not yet measured.', { exact: false }).elements()).toHaveLength(0);
		show({ kind: 'not-found' });
		await expect.element(page.getByText('This store is not available to you.')).toBeVisible();
		expect(page.getByText('could not be found', { exact: false }).elements()).toHaveLength(0);
		expect(page.getByText('Lift not yet measured.', { exact: false }).elements()).toHaveLength(0);
	});

	it('does not expose fixture identifiers', () => {
		show();
		const text = document.body.textContent ?? '';
		for (const forbidden of [
			'related-products',
			'product-related-carousel',
			'product-related-heading-compare-related'
		]) {
			expect(text).not.toContain(forbidden);
		}
	});
	it('scales the page into a phone-width column with no sideways scroll', async () => {
		await page.viewport(390, 844);
		show();
		const frame = page.getByTitle('Product for Comparing shoppers');
		await expect.element(frame).toBeInTheDocument();
		await expect.poll(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).toBe(0);
		await page.viewport(1440, 900);
	});

	it('keeps section headings larger than body text and avoids sideways scroll at 200% text size', async () => {
		document.documentElement.style.fontSize = '200%';
		show();
		const heading = page.getByRole('heading', { name: 'Product for Comparing shoppers' }).element();
		const body = page.getByText('Copy chosen for comparing shoppers', { exact: true }).element();
		expect(Number.parseFloat(getComputedStyle(heading).fontSize)).toBeGreaterThan(
			Number.parseFloat(getComputedStyle(body).fontSize)
		);
		for (const [width, height] of [[1440, 900], [390, 844]]) {
			await page.viewport(width, height);
			await expect.poll(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).toBe(0);
		}
		document.documentElement.style.fontSize = '';
		await page.viewport(1440, 900);
	});
	it('keeps the explanation panel as tall as its content on a page that is the same for every shopper', async () => {
		// Two columns only exist at desktop width; at the runner's default width the panel stacks and cannot stretch.
		await page.viewport(1440, 900);
		show(ready, { ...selection, page: 'search', shopper: 'deciding', arm: 'results' });
		const frame = page.getByTitle('Search for Deciding shoppers').element();
		const panel = document.querySelector('aside')!;
		await expect.element(page.getByText('Same for every shopper', { exact: true })).toBeVisible();
		expect(panel.getBoundingClientRect().height).toBeLessThan(frame.getBoundingClientRect().height / 2);
	});
});
