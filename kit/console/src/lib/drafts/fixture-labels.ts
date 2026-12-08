import { ApprovedCopySetSchema, PageManifestSchema } from 'aisles-core/drafts';

import storedManifest from '$lib/fixtures/kibble-reference-3.manifest.json';
import storedCopySet from '$lib/fixtures/synthetic-copy-1.copy-set.json';
import { labelsFromInputs, type DraftLabels } from './labels';

const kibbleManifest = PageManifestSchema.parse(storedManifest);
const kibbleCopySet = ApprovedCopySetSchema.parse(storedCopySet);
const denseZoneLabels = ['Hero', 'Product grid', 'Promotion', 'Recommendations', 'Service details', 'Footer promotion'];

function denseLabels(): DraftLabels {
	const zoneNumber = (id: string): number => Number(id.match(/\d+$/)?.[0] ?? '1');
	const title = (id: string): string => id.split('-').map((word) => word[0]?.toUpperCase() + word.slice(1)).join(' ');
	return {
		page: (id) => `Page ${id.match(/\d+$/)?.[0] ?? id}`,
		state: (id) => ({ unclear: "Unclear shoppers see today's page" })[id] ?? title(id),
		zone: (_page, id) => denseZoneLabels[(zoneNumber(id) - 1) % denseZoneLabels.length] ?? id,
		option: (id) => `Option ${id.endsWith('-a') ? 'A' : 'B'}`,
		copy: (id) => title(id),
		slot: (id) => title(id),
	};
}

/** Fixture-only labels for the explicitly marked sample route. */
export function fixtureLabelsFor(clientId: string): DraftLabels {
	if (clientId === 'dense-client') return denseLabels();
	const archived = labelsFromInputs(kibbleManifest, kibbleCopySet);
	const pages: Record<string, string> = { home: 'Home page', 'category-listing': 'Category page', 'product-detail': 'Product page', search: 'Search page' };
	const zones: Record<string, string> = {
		'home.hero': 'Home hero', 'home.featured-products': 'Featured product shelf', 'home.catalog-entry': 'Category browsing',
		'category-listing.product-grid': 'Product grid', 'category-listing.marketing-block': 'Supporting content',
		'product-detail.related-products': 'Related products', 'product-detail.marketing-block': 'Supporting content', 'search.empty-state': 'Search recovery',
	};
	return { ...archived, page: (id) => pages[id] ?? archived.page(id), zone: (pageId, zoneId) => zones[`${pageId}.${zoneId}`] ?? archived.zone(pageId, zoneId) };
}
