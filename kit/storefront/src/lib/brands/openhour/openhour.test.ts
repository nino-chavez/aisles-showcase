import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';

import { resolveBrand, resolveRequestBrand } from '../registry.server.js';
import { createAislesRequestHook } from '$lib/server/aisles.js';
import { openhourBrand } from './brand.server.js';
import { kibbleBrand } from '../kibble/brand.server.js';
import { categories, productsInCategory, productBySlug, relatedProducts, searchProducts, type OpenhourProduct } from './catalog.js';
import HomePage from './components/HomePage.svelte';
import OpenhourHeader from './components/OpenhourHeader.svelte';
import CategoryPage from './components/CategoryPage.svelte';
import ProductDetailPage from './components/ProductDetailPage.svelte';
import SearchPage from './components/SearchPage.svelte';
import QuickOrderPage from './components/QuickOrderPage.svelte';
import { openhourPresentation } from './presentation.js';
import { handle } from '../../../hooks.server.js';
import { openhourPageTitle } from './title.js';
import { addOpenhourQuickOrder } from './quick-order.server.js';
import { categoryFilterFacets, filterOpenhourCategory } from './category-filter.server.js';
import { load as categoryLoad } from '../../../routes/category/[slug]/+page.server.js';

const firstCategory = categories()[0]!;
const products = productsInCategory(firstCategory.slug)!;
const product = products[0]!;

function contrast(foreground: string, background: string): number {
	const luminance = (hex: string) => {
		const channels = hex.match(/../g)!.map((value) => parseInt(value, 16) / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
		return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
	};
	const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
	return (light! + 0.05) / (dark! + 0.05);
}

describe('Openhour Supply storefront', () => {
	it('resolves every manifest route on the Openhour hostname to its own brand', () => {
		for (const path of ['/', `/category/${firstCategory.slug}`, `/product/${product.slug}`, '/search?q=OHS', '/quick-order']) {
			const request = new Request(`https://openhour.signalx.studio${path}`);
			const brand = resolveRequestBrand(request);
			expect(brand?.id, path).toBe('openhour');
			expect(brand?.pageTypeOf(new URL(request.url)), path).not.toBeNull();
		}
		expect(resolveBrand('openhour-candidate-aisles-storefront.biq.workers.dev')?.id).toBe('openhour');
	});

	it('returns a 200 Openhour page for every manifest route', async () => {
		const documents = new Map([
			['/', () => render(HomePage, { props: { featured: products.slice(0, 4), categories: categories() } }).body],
			[`/category/${firstCategory.slug}`, () => render(CategoryPage, { props: { category: firstCategory, products } }).body],
			[`/product/${product.slug}`, () => render(ProductDetailPage, { props: { product, category: firstCategory, relatedProducts: relatedProducts(product), bagAvailable: false } }).body],
			['/search', () => render(SearchPage, { props: { query: 'OHS', products: searchProducts('OHS') } }).body],
			['/quick-order', () => render(QuickOrderPage, { props: { products: products.slice(0, 3) } }).body]
		]);
		for (const [path, renderPage] of documents) {
			const locals: Record<string, unknown> = {};
			const response = await handle({ event: { request: new Request(`https://openhour.signalx.studio${path}`), locals }, resolve: async () => new Response(renderPage()) } as never);
			const html = await response.text();
			expect(response.status, path).toBe(200);
			expect(locals.brand).toMatchObject({ id: 'openhour' });
			expect(html, path).toContain('<h1');
			expect(html, path).not.toContain('kibble-reference');
		}
	});

	it('renders one Openhour h1 and the quick-aisle stylesheet for every page type', () => {
		const pages = [
			render(HomePage, { props: { featured: products.slice(0, 4), categories: categories() } }).body,
			render(CategoryPage, { props: { category: firstCategory, products } }).body,
			render(ProductDetailPage, { props: { product, category: firstCategory, relatedProducts: relatedProducts(product), bagAvailable: false } }).body,
			render(SearchPage, { props: { query: 'OHS', products: searchProducts('OHS') } }).body,
			render(QuickOrderPage, { props: { products: products.slice(0, 3) } }).body
		];
		for (const page of pages) {
			expect(page.match(/<h1[ >]/g)).toHaveLength(1);
			expect(page).toContain('openhour-main');
			expect(page).not.toContain('kibble-reference');
			expect(page).not.toContain('Kibble');
		}
		expect(openhourPresentation.stylesheet).toBe('openhour-quick-aisle.css');
	});

	it('leaves only Openhour kit-off when its signing secret is missing', () => {
		expect(createAislesRequestHook({}, openhourBrand)).toBeNull();
		expect(resolveBrand('kibble.signalx.studio')?.id).toBe('kibble');
	});

	it('uses the Concept C contrast palette and local placeholder art', () => {
		const css = readFileSync(join(process.cwd(), 'src/lib/brands/openhour/components/openhour-quick-aisle.css'), 'utf8');
		for (const pair of ['--oh-ink:#17231f', '--oh-ground:#f7f8f3', '--oh-moss:#3d644d', '--oh-focus:#174c86']) expect(css).toContain(pair);
		for (const item of openhourBrand.catalog.searchProducts('')) expect(item.image).toMatch(/^\/openhour-catalog\/.+\.svg$/);
	});

	it('keeps button and every category-tile label above 4.5:1 and visible over the base link rule', () => {
		const css = readFileSync(join(process.cwd(), 'src/lib/brands/openhour/components/openhour-quick-aisle.css'), 'utf8');
		expect(css).toContain('.openhour .oh-button,.openhour .oh-category { color:#fff; }');
		expect(css).toContain('outline:.1875rem solid var(--oh-focus)');
		for (const background of ['17231f', '3d644d', '266c72', '82643c', '625878']) expect(contrast('ffffff', background)).toBeGreaterThanOrEqual(4.5);
	});

	it('renders every category in primary navigation and keeps mobile header overflow contained', () => {
		const header = render(OpenhourHeader, { props: { categories: categories() } }).body;
		const css = readFileSync(join(process.cwd(), 'src/lib/brands/openhour/components/openhour-quick-aisle.css'), 'utf8');
		for (const category of categories()) expect(header).toContain(`>${category.name}</a>`);
		for (const rule of ['.oh-header .oh-header__inner { align-items:start; grid-template-columns:1fr;', 'flex-wrap:wrap', 'overflow-x:auto', 'overscroll-behavior-x:contain']) expect(css).toContain(rule);
	});

	it('uses square, cropped frames for shelf and card art', () => {
		const css = readFileSync(join(process.cwd(), 'src/lib/brands/openhour/components/openhour-quick-aisle.css'), 'utf8');
		expect(css).toContain('.oh-hero-shelf img,.oh-card img { aspect-ratio:1; height:auto; object-fit:contain; }');
	});

	it('formats Openhour page titles without changing Kibble titles', () => {
		expect(openhourPageTitle('/')).toBe('Openhour Supply');
		expect(openhourPageTitle(`/category/${firstCategory.slug}`, { category: firstCategory })).toBe(`${firstCategory.name} · Openhour Supply`);
		expect(openhourPageTitle(`/product/${product.slug}`, { product })).toBe(`${product.name} · Openhour Supply`);
		expect(openhourPageTitle('/search')).toBe('Search · Openhour Supply');
		expect(openhourPageTitle('/quick-order')).toBe('Quick order · Openhour Supply');
		expect(openhourPageTitle('/bag')).toBe('Bag · Openhour Supply');
		expect(openhourPageTitle('/account')).toBe('Account · Openhour Supply');
	});

	it('adds known SKUs to a server-rendered quick-order list and totals list prices', async () => {
		const result = await addOpenhourQuickOrder({ request: new Request('https://openhour.signalx.studio/quick-order?/add', { method: 'POST', body: new URLSearchParams({ skus: 'OHS-EGP-101\nOHS-EGP-102', 'quantity:OHS-EGP-101': '2', 'quantity:OHS-EGP-102': '1' }) }) });
		expect(result).toMatchObject({ total: 78, lines: [{ product: { sku: 'OHS-EGP-101' }, quantity: 2, lineTotal: 36 }, { product: { sku: 'OHS-EGP-102' }, quantity: 1, lineTotal: 42 }] });
	});

	it('returns an inline quick-order error for an unknown SKU', async () => {
		const result = await addOpenhourQuickOrder({ request: new Request('https://openhour.signalx.studio/quick-order?/add', { method: 'POST', body: new URLSearchParams({ skus: 'UNKNOWN-SKU' }) }) });
		expect(result).toMatchObject({ status: 400, data: { message: 'Unknown SKU: UNKNOWN-SKU' } });
	});

	it('derives complete category facets and applies their GET parameters through the optional brand handler', () => {
		const cupProducts = productsInCategory('cups-and-lids')!;
		const facets = categoryFilterFacets(cupProducts);
		expect(facets.find(({ key }) => key === 'material')?.options).toContainEqual({ value: 'paperboard', count: 2 });
		expect(facets.find(({ key }) => key === 'size')?.options.map(({ value }) => value)).toEqual(expect.arrayContaining(['8 oz', '12 oz', '16 oz', '90 mm', '98 mm', 'four cup']));
		expect(filterOpenhourCategory({ products: cupProducts, url: new URL('https://openhour.signalx.studio/category/cups-and-lids?material=paperboard&size=12+oz') }).map(({ sku }) => sku)).toEqual(['OHS-CL-201']);
		const route = categoryLoad({ params: { slug: 'cups-and-lids' }, url: new URL('https://openhour.signalx.studio/category/cups-and-lids?material=paperboard'), locals: { brand: openhourBrand } } as never);
		expect(route.products.map(({ sku }: OpenhourProduct) => sku)).toEqual(['OHS-CL-201', 'OHS-CL-206']);
	});

	it('leaves a brand without the category handler on the original route result', () => {
		const category = kibbleBrand.catalog.categories()[0]!;
		const products = kibbleBrand.catalog.productsInCategory(category.slug)!;
		const result = categoryLoad({ params: { slug: category.slug }, url: new URL(`https://kibble.signalx.studio/category/${category.slug}`), locals: { brand: kibbleBrand } } as never);
		expect(JSON.stringify(result)).toBe(JSON.stringify({ category, products }));
	});

	it('renders a progressively enhanced quick order form with labelled case quantities and a list-price total', () => {
		const page = render(QuickOrderPage, { props: { products: products.slice(0, 3), form: { lines: [{ product, quantity: 2, lineTotal: 36 }], total: 36 } } }).body;
		expect(page).toContain('method="POST"');
		expect(page).toContain('name="skus"');
		expect(page).toContain('Add to list');
		expect(page).toContain('Cases for Portaflow Group Gasket');
		expect(page).toContain('Account pricing applies at checkout');
		expect(page).toMatch(/Portaflow Group Gasket<\/strong><span[^>]*>OHS-EGP-101/);
	});

	it('renders complete GET filters, complete comparison rows, and the responsive review hooks', () => {
		const categoryPage = render(CategoryPage, { props: { category: firstCategory, products } }).body;
		const productPage = render(ProductDetailPage, { props: { product, category: firstCategory, relatedProducts: relatedProducts(product), bagAvailable: false } }).body;
		const home = render(HomePage, { props: { featured: products.slice(0, 4), categories: categories() } }).body;
		const css = readFileSync(join(process.cwd(), 'src/lib/brands/openhour/components/openhour-quick-aisle.css'), 'utf8');
		expect(categoryPage).toContain('method="GET"');
		for (const label of ['Material', 'Size', 'Fit', 'Apply', 'Clear']) expect(categoryPage).toContain(label);
		expect(productPage).toContain('<th>Dimensions</th>');
		expect(productPage).toContain('oh-current');
		expect(productPage.match(/<tbody>/)).not.toBeNull();
		expect(home).toContain('oh-hero-shelf__label');
		expect(home).toContain('<span>Espresso machine parts</span>');
		for (const rule of ['.oh-mobile-categories', 'min-height:2.75rem', '.oh-rail-wrap::after', '.oh-table-wrap', 'white-space:nowrap', '.oh-hero-shelf { display:none; }', '.oh-category span { bottom:1rem; left:1rem; position:absolute;', 'font-family:system-ui', 'flex:1 1 12rem']) expect(css).toContain(rule);
	});
});

describe('Openhour quick order quantities', () => {
	it('starts a newly pasted SKU at one case and keeps a row the buyer set to 0 at 0', async () => {
		const form = new FormData();
		form.set('skus', 'OHS-EGP-101');
		const added = await addOpenhourQuickOrder({ request: new Request('https://openhour.signalx.studio/quick-order?/add', { method: 'POST', body: form }) }) as { lines: { quantity: number; lineTotal: number }[]; total: number };
		expect(added.lines).toHaveLength(1);
		expect(added.lines[0]!.quantity).toBe(1);
		expect(added.total).toBe(added.lines[0]!.lineTotal);
		expect(added.total).toBeGreaterThan(0);

		const zeroed = new FormData();
		zeroed.append('sku', 'OHS-EGP-101');
		zeroed.set('quantity:OHS-EGP-101', '0');
		const kept = await addOpenhourQuickOrder({ request: new Request('https://openhour.signalx.studio/quick-order?/add', { method: 'POST', body: zeroed }) }) as { lines: { quantity: number }[]; total: number };
		expect(kept.lines[0]!.quantity).toBe(0);
		expect(kept.total).toBe(0);
	});
});
