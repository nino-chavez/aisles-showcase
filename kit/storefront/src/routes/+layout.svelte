<script lang="ts">
	import type { Pointer } from 'aisles-core';
	import {
		createRenderReportCollector,
		signalsBeaconScript,
		setAislesContext
	} from 'aisles-core/sveltekit';
	import type { BrandConfig, CopyVariant, PageManifest } from 'aisles-core';
	import { page } from '$app/state';
	import { getBrandPresentation } from '$lib/brands/registry.js';
	import { openhourPageTitle } from '$lib/brands/openhour/title.js';
	import type { RenderReportCollector } from 'aisles-core/sveltekit';
	let { children, data } = $props();
	type LayoutExtras = Record<string, unknown> & {
		renderReport?: RenderReportCollector;
		brandConfig?: BrandConfig;
		pageManifest?: PageManifest;
		copyVariants?: CopyVariant[];
	};
	const layoutData = data as typeof data & LayoutExtras;
	const presentation = $derived(getBrandPresentation(data.brand)!);
	// In a route render, child data belongs to $app/state. Direct component renders in
	// the baseline suite do not establish that state, so they keep using layout data.
	const pageData = $derived.by(() => {
		try {
			return { ...layoutData, ...page.data };
		} catch {
			return layoutData;
		}
	});
	const title = $derived.by(() => {
		if (data.brand !== 'openhour') return null;
		try {
			return openhourPageTitle(page.url.pathname, pageData as { category?: { name: string }; product?: { name: string } });
		} catch {
			return null;
		}
	});

	if (data.aisles && data.pageType) {
		setAislesContext({
			decision: { sessionId: '', ...data.aisles, pageType: data.pageType, setCookies: [], background: [] },
			pageType: data.pageType,
			table: data.aisles.table,
			pointer: data.aisles.pointer as Pointer,
			manifest: layoutData.pageManifest ?? presentation.kit.manifest,
			brandConfig: layoutData.brandConfig ?? presentation.kit.brandConfig,
			copyVariants: layoutData.copyVariants ?? presentation.kit.copyVariants,
			approvedAssets: [],
			registry: presentation.createRegistry(pageData),
			report: layoutData.renderReport ?? createRenderReportCollector()
		});
	}
</script>
<svelte:head>{#if title}<title>{title}</title>{/if}</svelte:head>
<presentation.Header categories={data.categories} demoAccount={data.demoAccount} customerAccount={data.customerAccount} bagCount={data.bagCount} />
{@render children()}
<presentation.Footer />
{@html data.consentAllows ? `<script>${signalsBeaconScript(true)}</script>` : ''}
