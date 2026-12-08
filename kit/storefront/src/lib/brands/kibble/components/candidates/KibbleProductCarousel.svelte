<script lang="ts">
	import '../kibble-reference.css';
	import KibbleProductCard from '../KibbleProductCard.svelte';
	import type { KibbleProduct } from '../../catalog.js';
	let { title, products, itemCount = 4 }: { title: string; products: KibbleProduct[]; showQuickAdd: boolean; itemCount?: 3 | 4 } = $props();
</script>
<section id="aisles-zone-related-products" class="kc-reference-pdp__related" aria-labelledby="related-products-heading"><div class="kc-reference-container"><h2 id="related-products-heading">{title}</h2><div class="kc-reference-product-grid">{#each products.slice(0, itemCount) as product (product.slug)}<KibbleProductCard {product} />{/each}</div></div></section>
