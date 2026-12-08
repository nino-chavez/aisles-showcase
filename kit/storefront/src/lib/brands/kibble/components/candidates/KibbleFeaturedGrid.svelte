<script lang="ts">
	import '../kibble-reference.css';
	import KibbleProductCard from '../KibbleProductCard.svelte';
	import type { KibbleProduct } from '../../catalog.js';

	// Only the approved copy and the products vary; the browse link's target is the merchant's own, as on today's page.
	type FeaturedProps = {
		copy: { eyebrow: string; title: string; browseAllLabel: string };
		products: KibbleProduct[];
		productHrefs: Record<string, string>;
		subscriptionOffers?: Record<string, unknown>;
	};
	let { copy, products }: FeaturedProps = $props();
</script>

<section id="aisles-zone-featured-products" class="kc-reference-section" aria-labelledby="featured-products-heading">
	<div class="kc-reference-container">
		<div class="kc-reference-section__heading">
			<div>
				<p class="kc-reference-eyebrow">{copy.eyebrow}</p>
				<h2 id="featured-products-heading">{copy.title}</h2>
			</div>
			<a class="kc-reference-button" href="/category/dog-food">{copy.browseAllLabel}</a>
		</div>
		<div class="kc-reference-product-grid">{#each products as product (product.slug)}<KibbleProductCard {product} />{/each}</div>
	</div>
</section>
