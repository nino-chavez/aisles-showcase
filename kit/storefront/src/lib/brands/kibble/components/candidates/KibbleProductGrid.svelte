<script lang="ts">
	import '../kibble-reference.css';
	import KibbleProductCard from '../KibbleProductCard.svelte';
	import type { KibbleProduct } from '../../catalog.js';

	type ProductGridProps = { columns: 2 | 3 | 4; products: KibbleProduct[]; imageRatio?: 'square'; showDescription: boolean; showSpecs: boolean; showQuickAdd: boolean };
	let { columns, products }: ProductGridProps = $props();
</script>

<section id="aisles-zone-product-grid" class="kc-reference-section" aria-labelledby="product-grid-heading"><div class="kc-reference-container"><h2 id="product-grid-heading" class="kc-reference-sr-only">Products</h2><div class="kc-reference-product-grid" style:--kc-product-columns={columns}>{#each products as product (product.slug)}<KibbleProductCard {product} />{/each}</div></div></section>
