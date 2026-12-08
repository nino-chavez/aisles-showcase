<script lang="ts">
	import type { CompileSourceSnapshot } from 'aisles-core/compile-jobs';
	import type { RequestDecision } from 'aisles-core';
	import type { RenderReportCollector } from 'aisles-core/sveltekit';
	import { kibbleBrandConfig, kibbleCopyVariants, kibblePageManifest } from 'aisles-core/reference/kibble';
	import Layout from '../../routes/+layout.svelte';
	import CategoryPage from '../brands/kibble/components/CategoryPage.svelte';
	import { categories, productsInCategory } from '../brands/kibble/catalog.js';

	type AislesProjection = Pick<RequestDecision, 'segment' | 'group' | 'state' | 'pointer' | 'table'>;
	let { aisles, report, renderSource }: { aisles: AislesProjection; report?: RenderReportCollector; renderSource?: Pick<CompileSourceSnapshot, 'manifest' | 'brandConfig' | 'copyVariants'> } = $props();
	const category = categories().find((item) => item.slug === 'dog-food')!;
	const products = productsInCategory('dog-food')!;
</script>

<Layout data={{ brand: 'kibble', brandConfig: renderSource?.brandConfig ?? kibbleBrandConfig, copyVariants: renderSource?.copyVariants ?? kibbleCopyVariants, pageManifest: renderSource?.manifest ?? kibblePageManifest, categories: categories(), category, products, pageType: 'category-listing', aisles, renderReport: report } as never}>
	<CategoryPage {category} {products} />
</Layout>
