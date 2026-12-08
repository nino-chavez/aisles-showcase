<script lang="ts">
	import type { CompileSourceSnapshot } from 'aisles-core/compile-jobs';
	import type { RequestDecision } from 'aisles-core';
	import type { RenderReportCollector } from 'aisles-core/sveltekit';
	import { kibbleBrandConfig, kibbleCopyVariants, kibblePageManifest } from 'aisles-core/reference/kibble';
	import Layout from '../../routes/+layout.svelte';
	import ProductDetailPage from '../brands/kibble/components/ProductDetailPage.svelte';
	import { categories, productBySlug, relatedProducts } from '../brands/kibble/catalog.js';
	type AislesProjection = Pick<RequestDecision, 'segment' | 'group' | 'state' | 'pointer' | 'table'>;
	let { aisles, report, renderSource }: { aisles: AislesProjection | null; report?: RenderReportCollector; renderSource?: Pick<CompileSourceSnapshot, 'manifest' | 'brandConfig' | 'copyVariants'> } = $props();
	const product = productBySlug('harbor-harvest')!;
	const category = categories().find((item) => item.slug === product.category)!;
	const related = relatedProducts(product);
	// The deployed store has its Shopify token, so the baseline is the page with the bag (the release suite compares it live).
</script>
<Layout data={{ brand: 'kibble', brandConfig: renderSource?.brandConfig ?? kibbleBrandConfig, copyVariants: renderSource?.copyVariants ?? kibbleCopyVariants, pageManifest: renderSource?.manifest ?? kibblePageManifest, categories: categories(), product, category, productOrderFields: { 'related-category': product.category }, relatedProducts: related, pageType: 'product-detail', aisles, renderReport: report } as never}>
	<ProductDetailPage {product} {category} relatedProducts={related} bagAvailable />
</Layout>
