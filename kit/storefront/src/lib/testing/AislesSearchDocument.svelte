<script lang="ts">
	import type { CompileSourceSnapshot } from 'aisles-core/compile-jobs';
	import type { RequestDecision } from 'aisles-core';
	import type { RenderReportCollector } from 'aisles-core/sveltekit';
	import { kibbleBrandConfig, kibbleCopyVariants, kibblePageManifest } from 'aisles-core/reference/kibble';
	import Layout from '../../routes/+layout.svelte';
	import SearchPage from '../brands/kibble/components/SearchPage.svelte';
	import { categories, searchProducts } from '../brands/kibble/catalog.js';
	type AislesProjection = Pick<RequestDecision, 'segment' | 'group' | 'state' | 'pointer' | 'table'>;
	let { aisles, report, renderSource, query = 'fish' }: { aisles: AislesProjection | null; report?: RenderReportCollector; renderSource?: Pick<CompileSourceSnapshot, 'manifest' | 'brandConfig' | 'copyVariants'>; query?: string } = $props();
	const products = searchProducts(query);
</script>
<Layout data={{ brand: 'kibble', brandConfig: renderSource?.brandConfig ?? kibbleBrandConfig, copyVariants: renderSource?.copyVariants ?? kibbleCopyVariants, pageManifest: renderSource?.manifest ?? kibblePageManifest, categories: categories(), searchProducts: products, pageType: 'search', aisles, renderReport: report } as never}>
	<SearchPage {query} {products} />
</Layout>
