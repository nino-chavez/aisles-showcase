<script lang="ts">
	import type { CompileSourceSnapshot } from 'aisles-core/compile-jobs';
	import type { RequestDecision } from 'aisles-core';
	import type { RenderReportCollector } from 'aisles-core/sveltekit';
	import { kibbleBrandConfig, kibbleCopyVariants, kibblePageManifest } from 'aisles-core/reference/kibble';
	import type { KibbleDemoAccount } from '$lib/brands/kibble/demo-account.js';

	import Layout from '../../routes/+layout.svelte';
	import HomePage from '../brands/kibble/components/HomePage.svelte';
	import { categories, productsInCategory } from '../brands/kibble/catalog.js';

	type AislesProjection = Pick<RequestDecision, 'segment' | 'group' | 'state' | 'pointer' | 'table'>;

	let { aisles, report, renderSource, demoAccount = null, consentAllows = false }: { aisles: AislesProjection | null; report?: RenderReportCollector; renderSource?: Pick<CompileSourceSnapshot, 'manifest' | 'brandConfig' | 'copyVariants'>; demoAccount?: KibbleDemoAccount | null; consentAllows?: boolean } = $props();
	const featured = productsInCategory('dog-food')!.slice(0, 4);
</script>

<Layout data={{ brand: 'kibble', brandConfig: renderSource?.brandConfig ?? kibbleBrandConfig, copyVariants: renderSource?.copyVariants ?? kibbleCopyVariants, pageManifest: renderSource?.manifest ?? kibblePageManifest, categories: categories(), featured, productOrderFields: { 'featured-category': 'dog-food' }, pageType: 'home', aisles, renderReport: report, demoAccount, consentAllows } as never}>
	<HomePage {featured} categories={categories()} />
</Layout>
