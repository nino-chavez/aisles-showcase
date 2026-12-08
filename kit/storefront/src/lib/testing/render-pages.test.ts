import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';

import HomeDocument from '$lib/testing/HomeDocument.svelte';
import CategoryDocument from '$lib/testing/CategoryDocument.svelte';
import ProductDetailDocument from '$lib/testing/ProductDetailDocument.svelte';
import SearchDocument from '$lib/testing/SearchDocument.svelte';
import { KIBBLE_DEMO_ACCOUNT } from '$lib/demo-account.js';
import { productsInCategory } from '$lib/server/catalog.js';
import { stripHtmlComments } from '$lib/testing/html.js';

const golden = (name: string, actual: string) => {
	const path = join(process.cwd(), 'src/lib/testing/golden', name);
	if (process.env.UPDATE_KIBBLE_GOLDENS === '1') {
		mkdirSync(join(process.cwd(), 'src/lib/testing/golden'), { recursive: true });
		writeFileSync(path, actual);
	}
	return readFileSync(path, 'utf8');
};

describe('Kibble adapter equivalence goldens', () => {
	it('keeps the home baseline identical outside HTML comments', () => {
		const actual = render(HomeDocument).body;
		expect(stripHtmlComments(actual)).toBe(stripHtmlComments(golden('home.html', actual)));
	});

	it('keeps the signed-in home baseline identical outside HTML comments', () => {
		const actual = render(HomeDocument, { props: { demoAccount: KIBBLE_DEMO_ACCOUNT } }).body;
		expect(stripHtmlComments(actual)).toBe(stripHtmlComments(golden('home-signed-in.html', actual)));
		expect(actual).toContain('Demo account');
		expect(actual).toContain('Hello, Marlow');
		expect(actual).toContain('href="/account"');
	});

	it('keeps the dog-food category baseline identical outside HTML comments', () => {
		const products = productsInCategory('dog-food');
		expect(products).toBeDefined();
		const actual = render(CategoryDocument, { props: { category: { slug: 'dog-food', name: 'Dog food' }, products: products! } }).body;
		expect(stripHtmlComments(actual)).toBe(stripHtmlComments(golden('category-dog-food.html', actual)));
	});

	it('keeps the product-detail baseline identical outside HTML comments', () => {
		const actual = render(ProductDetailDocument).body;
		expect(stripHtmlComments(actual)).toBe(stripHtmlComments(golden('product-harbor-harvest.html', actual)));
	});

	it('keeps the search results baseline identical outside HTML comments', () => {
		const actual = render(SearchDocument, { props: { query: 'fish' } }).body;
		expect(stripHtmlComments(actual)).toBe(stripHtmlComments(golden('search-results.html', actual)));
	});

	it('keeps the search empty baseline identical outside HTML comments', () => {
		const actual = render(SearchDocument, { props: { query: 'missing' } }).body;
		expect(stripHtmlComments(actual)).toBe(stripHtmlComments(golden('search-empty.html', actual)));
	});

	it('gives every empty search the four Routine shop recovery links', () => {
		const actual = render(SearchDocument, { props: { query: 'missing' } }).body;
		for (const label of ['Morning meal', 'Small moments', 'Out the door', 'Settle in']) {
			expect(actual).toContain(label);
		}
	});

	it('uses each routine name consistently on the category page and cues routine tiles as links', () => {
		const category = render(CategoryDocument, {
			props: { category: { slug: 'dog-food', name: 'Dog food' }, products: productsInCategory('dog-food')! }
		}).body;
		expect(category).toContain('<nav class="kc-reference-breadcrumbs" aria-label="Breadcrumb"><a href="/">Home</a><span aria-hidden="true">/</span><span aria-current="page">Mealtime</span></nav>');
		expect(category).toContain('<p class="kc-reference-eyebrow">Dog food</p><h1 id="category-header-heading">Mealtime</h1>');

		const home = render(HomeDocument).body;
		expect(home.match(/kc-reference-visual-card__cue/g)).toHaveLength(4);
	});

	it('keeps Search and Bag available on phones and uses the plain store search wording', () => {
		const search = render(SearchDocument, { props: { query: 'fish' } }).body;
		expect(search).toContain('<label for="kibble-search">Search the store</label>');
		expect(search).toContain('<p class="kc-reference-route__meta">1 product.</p>');

		const css = readFileSync(join(process.cwd(), 'src/lib/brands/kibble/components/kibble-reference.css'), 'utf8');
		expect(css).not.toContain('.kc-reference-account-nav > a:first-child,.kc-reference-account { display:none; }');
		expect(css).not.toContain('.kc-reference-account-nav a:nth-child(2) { display:none; }');
		const foreground = [0x61, 0x71, 0x6a].map((channel) => {
			const value = channel / 255;
			return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
		});
		const background = [0xf8, 0xf4, 0xea].map((channel) => {
			const value = channel / 255;
			return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
		});
		const luminance = (channels: number[]) => 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
		expect((luminance(background) + 0.05) / (luminance(foreground) + 0.05)).toBeGreaterThanOrEqual(4.5);
	});
});
