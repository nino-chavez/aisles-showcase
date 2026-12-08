import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { kibblePageManifest } from 'aisles-core/reference/kibble';

// Every zone the manifest declares for a built page must be wrapped, including a zone whose default is 'none':
// an unwrapped zone is one the kit can never fill.
const pages = {
	home: 'src/lib/brands/kibble/components/HomePage.svelte',
	'category-listing': 'src/lib/brands/kibble/components/CategoryPage.svelte',
	'product-detail': 'src/lib/brands/kibble/components/ProductDetailPage.svelte',
	search: 'src/lib/brands/kibble/components/SearchPage.svelte'
} as const;

describe('Zone coverage of the Kibble manifest', () => {
	it.each(Object.entries(pages))('wraps every %s zone', (pageType, file) => {
		const source = readFileSync(join(process.cwd(), file), 'utf8');
		const zones = kibblePageManifest.pageTypes.find((page) => page.id === pageType)?.zones ?? [];
		const missing = zones.map((zone) => `${pageType}.${zone.id}`).filter((id) =>
			!new RegExp(`<(?:Zone|AnchoredZone) id="${id}"`).test(source)
		);
		expect(missing).toEqual([]);
		if (pageType === 'search') {
			expect(zones).toEqual([]);
			expect(source).toContain('{#if products.length > 0}');
		} else {
			expect(zones.length).toBeGreaterThan(0);
		}
	});
});
