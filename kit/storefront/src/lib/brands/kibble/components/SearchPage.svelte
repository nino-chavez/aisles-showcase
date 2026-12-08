<script lang="ts">
	import './kibble-reference.css';
	import KibbleProductCard from './KibbleProductCard.svelte';
	import type { KibbleProduct } from '../catalog.js';
	let { query, products }: { query: string; products: KibbleProduct[] } = $props();
</script>

<svelte:head><title>{query ? `Results for ${query}` : 'Search'} | Kibble &amp; Co.</title></svelte:head>
<main id="kibble-main" class="kibble-reference kc-reference-route kc-reference-search-page" aria-labelledby="search-heading">
	<div class="kc-reference-container">
		<nav class="kc-reference-breadcrumbs" aria-label="Breadcrumb"><a href="/">Home</a><span aria-hidden="true">/</span><span aria-current="page">Search</span></nav>
		<form class="kc-reference-search-page__form" method="get" action="/search" role="search"><label for="kibble-search">Search the store</label><div><input id="kibble-search" name="q" type="search" value={query} placeholder="Search products…" /><button type="submit">Search</button></div></form>
		{#if products.length > 0}
			<section aria-labelledby="search-results-heading"><div class="kc-reference-route__header"><div><p class="kc-reference-eyebrow">Search</p><h1 id="search-heading">{query ? `Results for “${query}”` : 'Search'}</h1>{#if query}<p class="kc-reference-route__meta">{products.length} {products.length === 1 ? 'product' : 'products'}.</p>{/if}</div></div><h2 id="search-results-heading" class="kc-reference-sr-only">Search results</h2><div class="kc-reference-search-page__results">{#each products as product (product.slug)}<KibbleProductCard {product} />{/each}</div></section>
		{:else}
			<section class="kc-reference-route__empty" aria-labelledby="search-heading"><p class="kc-reference-eyebrow">Try a routine</p><h1 id="search-heading">{query ? `Nothing came up for “${query}”.` : 'Start with a moment instead.'}</h1><p>Try Morning meal, Small moments, Out the door, or Settle in.</p><div class="kc-reference-routine-links"><a href="/category/dog-food">Morning meal</a><a href="/category/wellness">Small moments</a><a href="/category/gear">Out the door</a><a href="/category/gear">Settle in</a></div></section>
		{/if}
	</div>
</main>
