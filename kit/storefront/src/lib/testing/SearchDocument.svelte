<script lang="ts">
	import KibbleFooter from '$lib/brands/kibble/components/KibbleFooter.svelte';
	import KibbleHeader from '$lib/brands/kibble/components/KibbleHeader.svelte';
	import SearchPage from '$lib/brands/kibble/components/SearchPage.svelte';
	import { categories, searchProducts } from '$lib/brands/kibble/catalog.js';
	let { query }: { query: string } = $props();
</script>
<KibbleHeader categories={categories()} />
<SearchPage {query} products={searchProducts(query)} />
<KibbleFooter />
