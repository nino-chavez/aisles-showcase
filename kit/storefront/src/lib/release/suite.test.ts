import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { JSDOM } from 'jsdom';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';

import { getBrand } from '../brands/registry.server.ts';
import ReleaseSuiteDocument from '../testing/ReleaseSuiteDocument.svelte';
import { stripHtmlComments } from '../testing/html.ts';
import { parseReleaseSuiteArguments, releaseSuites } from './suite.ts';

function rendered(brand: 'kibble' | 'kettlewick' | 'openhour', path: string, signedIn = false) {
	return render(ReleaseSuiteDocument, { props: { brandId: brand, path, signedIn } });
}

function golden(name: string, actual: string): string {
	const path = join(process.cwd(), 'src/lib/testing/golden', name);
	if (process.env.UPDATE_RELEASE_SUITE_GOLDENS === '1' && name.includes('/')) {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, actual);
	}
	return readFileSync(path, 'utf8');
}

function title(html: string): string {
	return new JSDOM(`<html><head>${html}</head></html>`).window.document.title;
}

describe('release suite arguments', () => {
	it('defaults to Kibble and accepts each supported brand', () => {
		expect(parseReleaseSuiteArguments([])).toEqual({ brand: 'kibble' });
		for (const brand of ['kibble', 'kettlewick', 'openhour']) {
			expect(parseReleaseSuiteArguments(['--brand', brand])).toEqual({ brand });
		}
	});

	it('rejects an absent or unsupported brand value', () => {
		expect(() => parseReleaseSuiteArguments(['--brand'])).toThrow('Invalid --brand value: (missing)');
		expect(() => parseReleaseSuiteArguments(['--brand', 'unknown'])).toThrow('Expected kibble, kettlewick, or openhour.');
	});
});

describe('brand release-suite definitions', () => {
	it('keeps Kibble byte-for-byte equivalent to its former route constants', () => {
		expect(JSON.stringify(releaseSuites.kibble)).toBe(JSON.stringify({
			brand: 'kibble', clientId: 'kibble-and-co',
			timingRoutes: ['/', '/category/dog-food', '/product/harbor-harvest', '/search?q=dog', '/search?q=zzz'],
			smokeRoutes: [
				{ path: '/', status: 200, title: 'Kibble & Co.' },
				{ path: '/category/dog-food', status: 200, title: 'Mealtime | Kibble & Co.' },
				{ path: '/product/harbor-harvest', status: 200, title: 'Harbor Harvest Recipe | Kibble & Co.' },
				{ path: '/search?q=dog', status: 200, title: 'Results for dog | Kibble & Co.' },
				{ path: '/search?q=zzz', status: 200, title: 'Results for zzz | Kibble & Co.' },
				{ path: '/product/nope', status: 404 }, { path: '/category/nope', status: 404 }
			],
			equivalenceCases: [
				{ path: '/', golden: 'home.html', session: 'signed-out' },
				{ path: '/category/dog-food', golden: 'category-dog-food.html', session: 'signed-out' },
				{ path: '/product/harbor-harvest', golden: 'product-harbor-harvest.html', session: 'signed-out' },
				{ path: '/search?q=fish', golden: 'search-results.html', session: 'signed-out' },
				{ path: '/search?q=missing', golden: 'search-empty.html', session: 'signed-out' },
				{ path: '/', golden: 'home-signed-in.html', session: 'demo-signed-in' }
			],
			productPath: '/product/harbor-harvest', relatedHeading: 'You may also like', relatedHeadingSelector: '#related-products-heading',
			segmentMarkerSelector: '#aisles-zone-routine-context h2',
			defaultSegmentMarker: 'You may also like | no routine context',
			renderedDocument: { header: 'header.kc-reference-header', main: 'main#kibble-main', footer: 'footer.kc-reference-footer' }
		}));
	});

	it.each([
		['kibble', 'product-harbor-harvest.html'],
		['kettlewick', 'kettlewick/product-harth-pan.html'],
		['openhour', 'openhour/product-portaflow-group-gasket.html']
	] as const)('keeps $0 default segment marker aligned with its kit-off product golden', (brand, productGolden) => {
		const suite = releaseSuites[brand];
		const document = new JSDOM(golden(productGolden, '')).window.document;
		const heading = document.querySelector(suite.relatedHeadingSelector)?.textContent?.trim();
		const context = document.querySelector(suite.segmentMarkerSelector)?.textContent?.trim() ?? 'no routine context';
		expect(`${heading} | ${context}`).toBe(suite.defaultSegmentMarker);
	});

	it.each(Object.values(releaseSuites))('$brand uses existing catalog routes, rendered titles, and kit-off goldens', (suite) => {
		const brand = getBrand(suite.brand)!;
		for (const path of [...suite.timingRoutes, ...suite.smokeRoutes.map(({ path }) => path)]) {
			const url = new URL(path, 'https://release-suite.synthetic');
			if (url.pathname.startsWith('/category/') && !url.pathname.endsWith('/nope')) {
				expect(brand.catalog.productsInCategory(url.pathname.split('/').at(-1)!), path).toBeDefined();
			}
			if (url.pathname.startsWith('/product/') && !url.pathname.endsWith('/nope')) {
				expect(brand.catalog.productBySlug(url.pathname.split('/').at(-1)!), path).toBeDefined();
			}
			if (url.pathname === '/search') {
				const results = brand.catalog.searchProducts(url.searchParams.get('q'));
				if (url.searchParams.get('q') === 'missing' || url.searchParams.get('q') === 'zzz') expect(results.length, path).toBe(0);
				else expect(results.length, path).toBeGreaterThan(0);
			}
		}
		for (const route of suite.smokeRoutes.filter((route) => route.status === 200)) {
			expect(title(rendered(suite.brand, route.path).head), route.path).toBe(route.title);
		}
		for (const expected of suite.equivalenceCases) {
			const actual = rendered(suite.brand, expected.path, expected.session === 'demo-signed-in').body;
			expect(stripHtmlComments(actual), expected.golden).toBe(stripHtmlComments(golden(expected.golden, actual)));
		}
	});
});
