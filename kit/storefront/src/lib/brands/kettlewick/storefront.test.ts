import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';

import { createAislesRequestHook, resetAislesRequestHooksForTest } from '$lib/server/aisles.js';
import { getBrandPresentation } from '../registry.js';
import { handle } from '../../../hooks.server.js';
import CategoryPage from './components/CategoryPage.svelte';
import KettlewickFooter from './components/KettlewickFooter.svelte';
import KettlewickHeader from './components/KettlewickHeader.svelte';
import KettlewickProductCard from './components/KettlewickProductCard.svelte';
import KettlewickEditorialNote from './components/candidates/KettlewickEditorialNote.svelte';
import KettlewickHero from './components/candidates/KettlewickHero.svelte';
import HomePage from './components/HomePage.svelte';
import ProductDetailPage from './components/ProductDetailPage.svelte';
import SearchPage from './components/SearchPage.svelte';
import { categories, kettlewickSyntheticCatalog, productBySlug, productsInCategory, relatedProducts, searchProducts } from './catalog.js';
import { productArt } from './catalog/art.js';
import { kettlewickBrand } from './brand.server.js';
import { kibbleBrand } from '../kibble/brand.server.js';

const baseEnv = {
	AISLES_EDGE_URL: 'https://edge.invalid', AISLES_KEY_ID: 'kibble-key', AISLES_SIGNING_SECRET: 'kibble-secret', AISLES_ASSIGNMENT_SALT: 'AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dw',
	AISLES_KETTLEWICK_EDGE_URL: 'https://edge.invalid', AISLES_KETTLEWICK_KEY_ID: 'kettlewick-key', AISLES_KETTLEWICK_ASSIGNMENT_SALT: 'AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dw'
};

const skillet = productBySlug('harth-pan')!;
const cookware = productsInCategory('cookware')!;

function contrast(foreground: string, background: string): number {
	const luminance = (hex: string) => {
		const channels = hex.match(/../g)!.map((value) => parseInt(value, 16) / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
		return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
	};
	const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
	return (light! + 0.05) / (dark! + 0.05);
}

function page(pathname: string): string {
	if (pathname === '/') return render(HomePage, { props: { featured: cookware.slice(0, 4), categories: categories() } }).body;
	if (pathname.startsWith('/category/')) return render(CategoryPage, { props: { category: categories()[0]!, products: cookware } }).body;
	if (pathname.startsWith('/product/')) return render(ProductDetailPage, { props: { product: skillet, category: categories()[0]!, relatedProducts: relatedProducts(skillet) } }).body;
	return render(SearchPage, { props: { query: 'steel', products: searchProducts('steel') } }).body;
}

async function request(pathname: string) {
	resetAislesRequestHooksForTest();
	vi.spyOn(console, 'warn').mockImplementation(() => undefined);
	const request = new Request(`https://kettlewick.signalx.studio${pathname}`);
	const event = { request, locals: {}, platform: { env: { AISLES_KETTLEWICK_EDGE_URL: baseEnv.AISLES_KETTLEWICK_EDGE_URL, AISLES_KETTLEWICK_KEY_ID: baseEnv.AISLES_KETTLEWICK_KEY_ID, AISLES_KETTLEWICK_ASSIGNMENT_SALT: baseEnv.AISLES_KETTLEWICK_ASSIGNMENT_SALT } } };
	const response = await handle({ event, resolve: (next: { request: Request; locals: { brand?: { id: string } } }) => next.locals.brand?.id === 'kettlewick' ? new Response(page(new URL(next.request.url).pathname)) : new Response('Kibble markup') } as never);
	vi.restoreAllMocks();
	return response;
}

describe('Kettlewick storefront host', () => {
	it.each([
		['/', 'Cook, gather, and keep a well-used home in view.'],
		['/category/cookware', 'Cookware'],
		['/product/harth-pan', 'Harth Skillet'],
		['/search?q=steel', 'Results for “steel”']
	])('returns Kettlewick %s without Kibble markup', async (path, heading) => {
		const response = await request(path);
		const html = await response.text();
		expect(response.status).toBe(200);
		expect(html).toContain(`<h1`);
		expect(html).toContain(heading);
		expect(html).toContain('class="kw');
		expect(html).not.toMatch(/Kibble|kc-reference|kibble-reference/);
	});

	it('registers the Kettlewick stylesheet alongside the Kibble presentation', () => {
		expect(getBrandPresentation('kettlewick')?.stylesheet).toBe('kettlewick-editorial-pantry.css');
		expect(getBrandPresentation('kibble')?.stylesheet).toBe('kibble-reference.css');
	});

	it('keeps page backgrounds on the brand document, with Kettlewick paper unchanged', () => {
		const kibble = readFileSync(join(process.cwd(), 'src/lib/brands/kibble/components/kibble-reference.css'), 'utf8');
		const kettlewick = readFileSync(join(process.cwd(), 'src/lib/brands/kettlewick/components/kettlewick-editorial-pantry.css'), 'utf8');
		const openhour = readFileSync(join(process.cwd(), 'src/lib/brands/openhour/components/openhour-quick-aisle.css'), 'utf8');
		for (const css of [kibble, kettlewick, openhour]) {
			expect(css).not.toMatch(/(^|})\s*html\s*\{/);
			expect(css).not.toMatch(/(^|})\s*body\s*\{/);
			expect(css).not.toMatch(/(^|})\s*body\s+main\s*\{/);
		}
		expect(kibble).toContain('html[data-brand="kibble"] { background:var(--paper); color:var(--ink); font-family:var(--font-body); }');
		expect(kibble).toContain('html[data-brand="kibble"] body { display:flex; flex-direction:column; margin:0; min-height:100vh; min-width:20rem; }');
		expect(kibble).toContain('html[data-brand="kibble"] body main { flex:1 0 auto; }');
		expect(kibble).toContain('--paper:#f8f4ea');
		expect(kettlewick).toContain('html[data-brand="kettlewick"] { background:var(--kw-paper); color:var(--kw-ink); font-family:\'DM Sans\',sans-serif; }');
		expect(kettlewick).toContain('html[data-brand="kettlewick"] body { margin:0; min-width:20rem; }');
		expect(kettlewick).toContain('--kw-paper:#eef0e9');
		// Openhour once borrowed body { margin:0 } from the other brands' unscoped rules; it owns its page rules now.
		expect(openhour).toContain('html[data-brand="openhour"] { background:var(--oh-ground); } html[data-brand="openhour"] body { margin:0; }');
		// Brand-colored focus rings stay on their own brand: unscoped, Kibble's more specific a:focus-visible
		// painted its clay ring on Kettlewick links, and Kettlewick's sun ring reached the other hosts.
		for (const css of [kibble, kettlewick]) expect(css).not.toMatch(/(^|[},]\s*)(a|button|input)?:focus-visible[^{]*\{/);
		expect(kibble).toContain('html[data-brand="kibble"] :is(a, button, input):focus-visible { outline:.1875rem solid var(--clay)');
		expect(kettlewick).toContain('html[data-brand="kettlewick"] :focus-visible { outline:.1875rem solid var(--kw-sun)');
	});

	it('keeps every Kettlewick text color used by the presentation above 4.5:1', () => {
		for (const [foreground, background] of [['173843', 'eef0e9'], ['744f5e', 'eef0e9'], ['42575c', 'eef0e9'], ['fbfcf8', '173843'], ['d3b847', '173843']]) {
			expect(contrast(foreground, background)).toBeGreaterThanOrEqual(4.5);
		}
	});

	it('keeps product names in the image alt text instead of drawing them into product art', () => {
		for (const product of kettlewickSyntheticCatalog.products) {
			const art = decodeURIComponent(productArt(product.slug as Parameters<typeof productArt>[0]).split(',')[1]!);
			expect(art, product.slug).not.toContain('<text');
			expect(productBySlug(product.slug)?.alt).toContain(product.name);
		}
	});

	it('keeps the hero still life inside a padded frame at every width', () => {
		const css = readFileSync(join(process.cwd(), 'src/lib/brands/kettlewick/components/kettlewick-editorial-pantry.css'), 'utf8');
		const frame = css.match(/\.kw-hero__still-life \{([^}]*)\}/)?.[1] ?? '';
		const image = css.match(/\.kw-hero__still-life img \{([^}]*)\}/)?.[1] ?? '';
		expect(frame).toContain('padding:clamp(1rem,3vw,3rem);');
		expect(image).toContain('object-fit:contain;');
	});

	it('puts exact-name search results before incidental description matches and shows the result count', () => {
		const results = searchProducts('linen');
		expect(results[0]?.slug).toBe('linen-weave-napkin');
		const html = render(SearchPage, { props: { query: 'linen', products: results } }).body;
		expect(html).toContain(`${results.length} results for “linen”`);
	});

	it('renders phone category navigation, descriptive art captions, use labels, and category footer links', () => {
		const header = render(KettlewickHeader, { props: { categories: categories() } }).body;
		expect(header).toContain('kw-nav--mobile');
		expect(header).toContain('aria-label="Shop categories"');
		const card = render(KettlewickProductCard, { props: { product: productBySlug('window-cloth')! } }).body;
		expect(card).toContain('tea towel');
		expect(card).toContain('Use: Set the room');
		const footer = render(KettlewickFooter).body;
		for (const category of categories()) expect(footer).toContain(`/category/${category.slug}`);
		expect(footer).toContain('Kettlewick is a fictional reference store.');
	});

	it('uses distinct cookware and editorial-note naming', () => {
		const home = render(HomePage, { props: { featured: cookware.slice(0, 4), categories: categories() } }).body;
		expect(home).toContain('Shop cookware');
		const category = render(CategoryPage, { props: { category: categories()[0]!, products: cookware } }).body;
		expect(category).toContain('At the stove');
		expect(category).toContain('Kettlewick notes');
		const product = render(ProductDetailPage, { props: { product: skillet, category: categories()[0]!, relatedProducts: relatedProducts(skillet) } }).body;
		expect(product).toContain('Kettlewick notes');
	});

	it('keeps the cold-review mobile navigation, card, link, art, and note spacing rules', () => {
		const css = readFileSync(join(process.cwd(), 'src/lib/brands/kettlewick/components/kettlewick-editorial-pantry.css'), 'utf8');
		expect(css).toContain('.kw-nav--mobile');
		expect(css).toContain('overflow-x:auto');
		expect(css).toContain('min-height:2.75rem');
		expect(css).toMatch(/\.kw-card__art\s*\{[^}]*padding:8%/);
		expect(css).toContain('object-fit:contain');
		expect(css).toContain('.kw-card__name{min-height:2.16em}');
		expect(css).toContain('margin:0 0 1.25rem');
		expect(css).toContain('margin-bottom:3rem');
		const home = render(HomePage, { props: { featured: cookware.slice(0, 4), categories: categories() } }).body;
		expect(home).toContain('kw-section-link');
		expect(home).toContain('Browse cookware <span aria-hidden="true">→</span>');
	});

	it('keeps candidate hero and note copy aligned with the active pages', () => {
		expect(render(KettlewickHero).body).toContain('Shop cookware');
		expect(render(KettlewickEditorialNote).body).toContain('Kettlewick notes');
	});

	it('renders page titles that identify every Kettlewick route', () => {
		expect(render(HomePage, { props: { featured: cookware.slice(0, 4), categories: categories() } }).head).toContain('<title>Kettlewick</title>');
		expect(render(CategoryPage, { props: { category: categories()[0]!, products: cookware } }).head).toContain('<title>Cookware · Kettlewick</title>');
		expect(render(ProductDetailPage, { props: { product: skillet, category: categories()[0]!, relatedProducts: relatedProducts(skillet) } }).head).toContain('<title>Harth Skillet · Kettlewick</title>');
		expect(render(SearchPage, { props: { query: 'steel', products: searchProducts('steel') } }).head).toContain('<title>Search · Kettlewick</title>');
	});

	it('leaves only Kettlewick kit-off when its signing secret is absent', () => {
		const env = { ...baseEnv };
		expect(createAislesRequestHook(env, kettlewickBrand)).toBeNull();
		expect(createAislesRequestHook(env, kibbleBrand)).not.toBeNull();
	});
});

describe('Kettlewick hostname', () => {
	it('resolves every manifest route on the Kettlewick hostname to its own brand, and leaves Kibble on its hosts', async () => {
		const { resolveBrand, resolveRequestBrand } = await import('../registry.server.js');
		const { categories, productsInCategory } = await import('./catalog.js');
		const category = categories()[0]!;
		const product = productsInCategory(category.slug)![0]!;
		for (const path of ['/', `/category/${category.slug}`, `/product/${product.slug}`, '/search?q=linen']) {
			const request = new Request(`https://kettlewick.signalx.studio${path}`);
			const brand = resolveRequestBrand(request);
			expect(brand?.id, path).toBe('kettlewick');
			expect(brand?.pageTypeOf(new URL(request.url)), path).not.toBeNull();
		}
		expect(resolveBrand('kettlewick-candidate-aisles-storefront.biq.workers.dev')?.id).toBe('kettlewick');
		expect(resolveBrand('aisles-storefront.biq.workers.dev')?.id).toBe('kibble');
		expect(resolveBrand('kibble.signalx.studio')?.id).toBe('kibble');
	});
});
