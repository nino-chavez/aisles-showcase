<script lang="ts">
	import KibbleFooter from '$lib/brands/kibble/components/KibbleFooter.svelte';
	import KibbleHeader from '$lib/brands/kibble/components/KibbleHeader.svelte';
	import ProductDetailPage from '$lib/brands/kibble/components/ProductDetailPage.svelte';
	import { categories, productBySlug, relatedProducts } from '$lib/brands/kibble/catalog.js';
	const product = productBySlug('harbor-harvest')!;
	const category = categories().find((item) => item.slug === product.category)!;
	// The deployed store has its Shopify token, so the baseline is the page with the bag (the release suite compares it live).
</script>
<KibbleHeader categories={categories()} />
<ProductDetailPage {product} {category} relatedProducts={relatedProducts(product)} bagAvailable />
<KibbleFooter />
