<script lang="ts">
	import './kibble-reference.css';
	import type { KibbleCategory, KibbleProduct } from '../catalog.js';
	import { routineNameForCategory } from '../catalog/kibble-presentation.js';
	import KibbleProductCard from './KibbleProductCard.svelte';
	import AnchoredZone from '$lib/aisles/AnchoredZone.svelte';
	let { category, products }: { category: KibbleCategory; products: KibbleProduct[] } = $props();
	let availableCount = $derived(products.filter((product) => product.inStock).length);
</script>
<svelte:head><title>{routineNameForCategory(category.slug)} | Kibble &amp; Co.</title></svelte:head>
<main id="kibble-main" class="kibble-reference">
	<div class="kc-reference-container"><nav class="kc-reference-breadcrumbs" aria-label="Breadcrumb"><a href="/">Home</a><span aria-hidden="true">/</span><span aria-current="page">{routineNameForCategory(category.slug)}</span></nav></div>
	<AnchoredZone id="category-listing.category-header">
		<section id="aisles-zone-category-header" class="kc-reference-category-header" aria-labelledby="category-header-heading">
			<div class="kc-reference-container"><div><p class="kc-reference-eyebrow">{category.name}</p><h1 id="category-header-heading">{routineNameForCategory(category.slug)}</h1></div><p class="kc-reference-category-header__count">{availableCount} {availableCount === 1 ? 'product' : 'products'} available now.</p></div>
		</section>
	</AnchoredZone>
	<AnchoredZone id="category-listing.product-grid">
		<section id="aisles-zone-product-grid" class="kc-reference-category-grid" aria-labelledby="product-grid-heading">
			<div class="kc-reference-container"><h2 id="product-grid-heading" class="kc-reference-sr-only">{category.name} products</h2><div class="kc-reference-product-grid">{#each products as product (product.slug)}<KibbleProductCard {product} />{/each}</div></div>
		</section>
	</AnchoredZone>
	<AnchoredZone id="category-listing.routine-context" />
</main>
