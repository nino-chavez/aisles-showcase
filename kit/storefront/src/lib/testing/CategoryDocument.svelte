<script lang="ts">
	import KibbleFooter from '$lib/brands/kibble/components/KibbleFooter.svelte';
	import KibbleHeader from '$lib/brands/kibble/components/KibbleHeader.svelte';
	import CategoryPage from '$lib/brands/kibble/components/CategoryPage.svelte';
	import type { KibbleCategory, KibbleProduct } from '$lib/brands/kibble/catalog.js';
	import { categories } from '$lib/brands/kibble/catalog.js';
	let { category, products }: { category: KibbleCategory; products: KibbleProduct[] } = $props();
</script>
<KibbleHeader categories={categories()} />
<CategoryPage {category} {products} />
<KibbleFooter />
