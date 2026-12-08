<script lang="ts">
	import { getBrandPresentation } from '$lib/brands/registry.js';
	let { data, form } = $props();
	const presentation = $derived(getBrandPresentation(data.brand)!);
</script>
{#if presentation.QuickOrderPage}
	<presentation.QuickOrderPage products={data.products} {form} />
{:else}
	<main><h1>Quick order is unavailable for this storefront.</h1></main>
{/if}
