<script lang="ts">
	import { getBrandPresentation } from '$lib/brands/registry.js';
	import { getBrand } from '$lib/brands/registry.server.js';
	import { openhourPageTitle } from '$lib/brands/openhour/title.js';

	let { brandId, path, signedIn = false }: { brandId: 'kibble' | 'kettlewick' | 'openhour'; path: string; signedIn?: boolean } = $props();
	const brand = $derived(getBrand(brandId)!);
	const presentation = $derived(getBrandPresentation(brandId)!);
	const url = $derived(new URL(path, 'https://release-suite.synthetic'));
	const category = $derived(brand.catalog.categories().find((item) => item.slug === url.pathname.split('/').at(-1)) ?? brand.catalog.categories()[0]!);
	const product = $derived(brand.catalog.productBySlug(url.pathname.split('/').at(-1) ?? '') ?? brand.catalog.productsInCategory(category.slug)![0]!);
	const query = $derived(url.searchParams.get('q')?.trim() ?? '');
	const products = $derived(url.pathname === '/search' ? brand.catalog.searchProducts(query) : brand.catalog.productsInCategory(category.slug)!);
	const featured = $derived(brand.catalog.productsInCategory(brand.id === 'kibble' ? 'dog-food' : brand.catalog.categories()[0]!.slug)!.slice(0, 4));
	const demoAccount = $derived(signedIn ? brand.demoAccount.account(brand.demoAccount.cookieValue) : null);
	const openhourTitle = $derived(brandId === 'openhour' ? openhourPageTitle(
		url.pathname,
		url.pathname.startsWith('/product/') ? { product } : url.pathname.startsWith('/category/') ? { category } : {}
	) : null);
</script>

<svelte:head><title>{openhourTitle ?? ''}</title></svelte:head>
<presentation.Header categories={brand.catalog.categories()} {demoAccount} />
{#if url.pathname === '/'}
	<presentation.HomePage {featured} categories={brand.catalog.categories()} />
{:else if url.pathname.startsWith('/category/')}
	<presentation.CategoryPage {category} {products} />
{:else if url.pathname.startsWith('/product/')}
	<presentation.ProductDetailPage {product} {category} relatedProducts={brand.catalog.relatedProducts(product)} bagAvailable />
{:else if url.pathname === '/search'}
	<presentation.SearchPage {query} {products} />
{:else if url.pathname === '/quick-order' && presentation.QuickOrderPage}
	<presentation.QuickOrderPage products={brand.catalog.categories().flatMap((item) => brand.catalog.productsInCategory(item.slug) ?? []).slice(0, 12)} />
{/if}
<presentation.Footer />
