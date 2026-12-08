<script lang="ts">
	import '../../components/openhour-quick-aisle.css';
	import OpenhourProductCard from '../OpenhourProductCard.svelte';
	import { formatPrice } from '../../catalog/openhour-presentation.js';
	import type { OpenhourCategory, OpenhourProduct } from '../../catalog.js';

	type Copy = { eyebrow?: string; headline?: string; body?: string; title?: string };
	let {
		kind,
		copy = {},
		eyebrow,
		headline,
		body,
		title,
		products = [],
		relatedProducts = [],
		categoryTiles = [],
		product
	}: {
		kind: number;
		copy?: Copy;
		eyebrow?: string;
		headline?: string;
		body?: string;
		title?: string;
		products?: OpenhourProduct[];
		relatedProducts?: OpenhourProduct[];
		categoryTiles?: OpenhourCategory[];
		product?: OpenhourProduct;
	} = $props();

	const kindName = $derived(({ 1: 'home-top-banner', 2: 'home-featured-shelf', 3: 'home-service-promises', 4: 'home-category-grid', 5: 'home-category-grid-focused', 6: 'category-header', 7: 'category-filtered-shelf', 8: 'category-specify-message', 9: 'category-stock-message', 10: 'product-compare-message', 11: 'product-first-order-message', 12: 'product-related-shelf', 13: 'search-results-shelf', 14: 'search-empty-state', 15: 'search-reorder-guidance', 16: 'search-specify-guidance', 17: 'search-first-order-guidance', 18: 'search-stock-guidance', 19: 'search-unclear-guidance', 20: 'quick-order-known-skus', 21: 'quick-order-bulk-list' } as Record<number, string>)[kind] ?? 'unknown');
	const zoneId = $derived(({ 'home-top-banner': 'top-banner', 'home-featured-shelf': 'featured-products', 'home-service-promises': 'service-promises', 'home-category-grid': 'category-entry', 'home-category-grid-focused': 'category-entry', 'category-header': 'category-header', 'category-filtered-shelf': 'product-grid', 'category-specify-message': 'featured-message', 'category-stock-message': 'featured-message', 'product-compare-message': 'featured-message', 'product-first-order-message': 'featured-message', 'product-related-shelf': 'related-products', 'search-reorder-guidance': 'search-guidance', 'search-specify-guidance': 'search-guidance', 'search-first-order-guidance': 'search-guidance', 'search-stock-guidance': 'search-guidance', 'search-unclear-guidance': 'search-guidance', 'quick-order-known-skus': 'order-list', 'quick-order-bulk-list': 'order-list' } as Record<string, string>)[kindName] ?? '');
	const heading = $derived(title ?? copy.title ?? headline ?? copy.headline ?? 'Working supply details');
	const detail = $derived(body ?? copy.body ?? 'Use the working details on each product to choose the next supply.');
	const shelf = $derived(products.length ? products : relatedProducts);
	const message = $derived(kindName.includes('first-order')
		? 'Start with the fit, pack size, and the next item the station will need.'
		: kindName.includes('stock')
			? 'Build the list around the supplies that keep the next service moving.'
			: 'Compare the working details before this supply goes on the list.');
	// One heading and line per search-guidance candidate (manifest descriptions: known SKU, compatibility research, new
	// buyer, larger list, unclear). The search page's kit-off markup repeats the default, search-reorder-guidance.
	const guidance: Record<string, { heading: string; detail: string }> = {
		'search-reorder-guidance': { heading: 'Know the SKU? Search it directly.', detail: 'Enter the SKU or item name to go straight to the case you order.' },
		'search-specify-guidance': { heading: 'Check the fit before you order.', detail: 'Compare the working details before this supply goes on the list.' },
		'search-first-order-guidance': { heading: 'New to the aisle?', detail: 'Start with the fit, pack size, and the next item the station will need.' },
		'search-stock-guidance': { heading: 'Stocking up for service?', detail: 'Build the list around the supplies that keep the next service moving.' },
		'search-unclear-guidance': { heading: 'Search by SKU, material, or fit.', detail: 'Use a SKU for an item you know, or a material or fit to compare options.' }
	};
</script>

{#if kindName === 'home-top-banner'}
	<section id="aisles-zone-top-banner" class="oh-hero" aria-labelledby="openhour-home-heading"><div class="oh-shell oh-hero__grid"><div><p class="oh-kicker">{eyebrow ?? copy.eyebrow}</p><h1 id="openhour-home-heading">{heading}</h1><p class="oh-copy">{detail}</p><a class="oh-button" href="/quick-order">Start a quick order</a></div><div class="oh-hero-shelf">{#each shelf.slice(0, 4) as item (item.slug)}<figure><img src={item.image} alt={item.alt} width="200" height="200"/><figcaption class="oh-hero-shelf__label">{item.name}</figcaption></figure>{/each}</div></div></section>
{:else if kindName === 'home-featured-shelf' || kindName === 'category-filtered-shelf' || kindName === 'search-results-shelf'}
	<section id={`aisles-zone-${zoneId}`} class="oh-section" aria-labelledby={kindName === 'home-featured-shelf' ? 'featured-heading' : 'product-grid-heading'}><div class="oh-section-head"><div><p class="oh-kicker">For this visit</p><h2 id={kindName === 'home-featured-shelf' ? 'featured-heading' : 'product-grid-heading'}>{heading}</h2></div></div><div class="oh-grid">{#each shelf as item (item.slug)}<OpenhourProductCard product={item}/>{/each}</div></section>
{:else if kindName === 'product-related-shelf'}
	<section id="aisles-zone-related-products" class="oh-section" aria-labelledby="related-heading"><h2 id="related-heading">{heading}</h2><div class="oh-grid">{#each shelf as item (item.slug)}<OpenhourProductCard product={item}/>{/each}</div></section>
{:else if kindName === 'home-category-grid' || kindName === 'home-category-grid-focused'}
	<section id={`aisles-zone-${zoneId}`} class="oh-section" aria-labelledby="category-entry-heading"><p class="oh-kicker">Browse</p><h2 id="category-entry-heading">{heading}</h2><div class="oh-categories">{#each categoryTiles.slice(0, kindName === 'home-category-grid-focused' ? 2 : 4) as category}<a class="oh-category" href={`/category/${category.slug}`}><span>{category.name}</span></a>{/each}</div></section>
{:else if kindName === 'category-header'}
	<section id={`aisles-zone-${zoneId}`} class="oh-category-head" aria-labelledby="category-heading"><div><p class="oh-kicker">Trade category</p><h1 id="category-heading">Working supply shelf</h1><p class="oh-copy">{detail}</p></div><p>{shelf.length} products</p></section>
{:else if kindName === 'product-compare-message'}
	<section id="aisles-zone-featured-message" class="oh-section" aria-labelledby="comparison-heading"><h2 id="comparison-heading">One aisle, clear differences.</h2><div class="oh-table-wrap"><table class="oh-table"><thead><tr><th>Supply</th><th>Dimensions</th><th>Material</th><th>Compatibility</th><th>Case pack</th><th>List price</th></tr></thead><tbody>{#each [product, ...relatedProducts].filter(Boolean) as item (item!.slug)}<tr class:oh-current={item!.slug === product?.slug}><th scope="row"><a href={`/product/${item!.slug}`}>{item!.name}</a></th><td>{item!.specifications.dimensions}</td><td>{item!.specifications.material}</td><td>{item!.specifications.compatibility}</td><td>{item!.packSize}</td><td>{formatPrice(item!.price)}</td></tr>{/each}</tbody></table></div></section>
{:else if kindName === 'quick-order-known-skus' || kindName === 'quick-order-bulk-list'}
	<section id={`aisles-zone-${zoneId}`} class="oh-quick-order__suggestions" aria-labelledby="quick-order-heading"><p class="oh-kicker">Suggested supplies</p><h2 id="quick-order-heading">{heading}</h2><div class="oh-order-list">{#each shelf as item (item.slug)}<div class="oh-order-row"><div><strong><a href={`/product/${item.slug}`}>{item.name}</a></strong><span class="oh-muted oh-sku">{item.sku}</span><span class="oh-muted">{item.packSize}</span></div><span class="oh-price">{formatPrice(item.price)}</span><button class="oh-button" type="submit" name="skus" value={item.sku}>Add to list</button></div>{/each}</div></section>
{:else if guidance[kindName]}
	<section id="aisles-zone-search-guidance" class="oh-section" aria-label="Search guidance"><p class="oh-kicker">Search guidance</p><h2>{guidance[kindName].heading}</h2><p class="oh-copy">{guidance[kindName].detail}</p></section>
{:else}
	<section id={zoneId ? `aisles-zone-${zoneId}` : undefined} class="oh-section"><p class="oh-kicker">Openhour Supply</p><h2>{heading}</h2><p class="oh-copy">{kindName.includes('message') ? message : detail}</p></section>
{/if}
