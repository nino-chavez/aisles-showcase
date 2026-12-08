<script lang="ts">
	import type { RequestDecision } from 'aisles-core';
	import type { RenderReportCollector } from 'aisles-core/sveltekit';

	import type { Brand } from '$lib/brands/types.js';
	import { getBrandPresentation } from '$lib/brands/registry.js';
	import Layout from '../../routes/+layout.svelte';

	type AislesProjection = Pick<RequestDecision, 'segment' | 'group' | 'state' | 'pointer' | 'table'>;
	type RenderPageType = 'home' | 'category-listing' | 'product-detail' | 'search' | 'quick-order';

	let {
		aisles,
		report,
		brand,
		pageType,
		query = 'missing'
	}: {
		aisles: AislesProjection;
		report?: RenderReportCollector;
		brand: Brand;
		pageType: RenderPageType;
		query?: string;
	} = $props();

	const categories = brand.catalog.categories();
	const category = categories[0]!;
	const products = brand.catalog.productsInCategory(category.slug)!;
	const product = products[0]!;
	const relatedProducts = brand.catalog.relatedProducts(product);
	const featured = products.slice(0, 4);
	const presentation = getBrandPresentation(brand.id)!;
	const pageData = pageType === 'home' ? { featured, productOrderFields: { 'featured-category': category.slug } } : pageType === 'product-detail' ? { relatedProducts, productOrderFields: { 'related-category': product.category } } : { products };
</script>

<Layout data={{ brand: brand.id, brandConfig: brand.brandConfig, copyVariants: brand.kit.copyVariants, pageManifest: brand.kit.manifest, categories, category, product, relatedProducts, searchProducts: brand.catalog.searchProducts(query), pageType, aisles, renderReport: report, ...pageData } as never}>
	{#if pageType === 'home'}
		<presentation.HomePage {featured} {categories} />
	{:else if pageType === 'category-listing'}
		<presentation.CategoryPage {category} {products} />
	{:else if pageType === 'product-detail'}
		<presentation.ProductDetailPage {product} {category} {relatedProducts} bagAvailable />
	{:else if pageType === 'search'}
		<presentation.SearchPage {query} products={brand.catalog.searchProducts(query)} />
	{:else if pageType === 'quick-order' && presentation.QuickOrderPage}
		<presentation.QuickOrderPage {products} />
	{/if}
</Layout>
