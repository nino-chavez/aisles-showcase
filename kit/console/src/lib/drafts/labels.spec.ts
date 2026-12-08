import { describe, expect, it } from 'vitest';

import { fixtureLabelsFor } from './fixture-labels';

describe('labelsFor', () => {
	it('uses the Kibble manifest descriptions rather than option IDs', () => {
	const labels = fixtureLabelsFor('kibble-and-co');
		expect(labels.page('product-detail')).toBe('Product page');
		expect(labels.zone('home', 'featured-products')).toBe('Featured product shelf');
		expect(labels.option('home-catalog-grid-two-column')).toBe('category module in its two-column configuration');
		expect(labels.copy('home-hero-headline-visit-fast-path')).toBe('Start with the shelf that fits this visit.');
	});

	it('uses plain labels for the synthetic dense client', () => {
		const labels = fixtureLabelsFor('dense-client');
		expect(labels.page('page-4')).toBe('Page 4');
		expect(labels.zone('page-1', 'zone-3')).toBe('Promotion');
		expect(labels.option('page-1-zone-3-a')).toBe('Option A');
	});
});
